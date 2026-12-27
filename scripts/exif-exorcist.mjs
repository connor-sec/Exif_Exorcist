#!/usr/bin/env node
// Command-line runner for Exif Exorcist. It loads the same engine the page
// uses, from src/, and runs it on files and folders. Nothing is fetched.
//
//   node scripts/exif-exorcist.mjs scan  <path...> [--json] [--report <file.zip>]
//   node scripts/exif-exorcist.mjs strip <path...> --out <dir> [options]
//
// Run it with --help for the options.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const HELP = `Exif Exorcist command line

Usage:
  exif-exorcist scan  <path...> [--json] [--report <file.zip>]
  exif-exorcist strip <path...> --out <dir> [options]

A path is a file or a folder. Folders are read with their subfolders.

scan
  Lists the metadata found in each file. Nothing is changed.
  --json               Print the scan report as JSON.
  --report <file.zip>  Write the scan report (JSON and CSV, with values) to a zip.

strip
  Writes a stripped copy of each file into --out. Originals are not changed.
  --out <dir>          Folder for the outputs. Created if it is missing.
  --pack               Write one clean pack zip (outputs and manifest) to --out
                       in place of separate files.
  --prefix <text>      With --pack: neutral names, <text>-001 and so on.
  --manifest-names     With --pack: include original filenames in the manifest.
  --original-hashes    With --pack: include a SHA-256 of each original file.
  --keep-orientation   Keep the orientation flag in JPEG, PNG, and WebP.
  --accept-changes     Office files: accept tracked changes.
  --remove-comments    Office files: remove comments.
  --remove-custom-xml  Office files: remove custom XML parts.
  --require-clear      Exit with status 2 unless every file ends as
                       "No metadata detected".
  --force              Replace files that already exist in --out.

Exit status: 0 done, 1 could not run, 2 --require-clear was not met.
`;

function fail(message) {
  console.error('exif-exorcist: ' + message);
  process.exit(1);
}

function loadEngine() {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const code = ['engine-raster.js', 'engine-formats.js', 'engine-containers.js'].map((f) => readFileSync(join(src, f), 'utf8')).join('\n');
  (0, eval)(code);
  return globalThis.ExifExorcist;
}

function parseArgs(argv) {
  const flags = {};
  const paths = [];
  const takesValue = { '--out': 1, '--prefix': 1, '--report': 1 };
  const known = new Set(['--json', '--pack', '--manifest-names', '--original-hashes', '--keep-orientation', '--accept-changes', '--remove-comments', '--remove-custom-xml', '--require-clear', '--force', '--help', '-h', ...Object.keys(takesValue)]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { paths.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('-') && a !== '-') {
      if (!known.has(a)) fail('unknown option ' + a + '. Run with --help.');
      if (takesValue[a]) {
        if (i + 1 >= argv.length) fail(a + ' needs a value.');
        flags[a] = argv[++i];
      } else flags[a] = true;
    } else paths.push(a);
  }
  return { flags, paths };
}

function collect(paths) {
  const files = [];
  function walk(p) {
    let st;
    try { st = statSync(p); } catch (e) { fail('cannot read ' + p); }
    if (st.isDirectory()) {
      for (const name of readdirSync(p).sort()) walk(join(p, name));
    } else if (st.isFile()) files.push(p);
  }
  paths.forEach(walk);
  return files;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, paths } = parseArgs(rest);
  if (!command || command === 'help' || command === '--help' || command === '-h' || flags['--help'] || flags['-h']) {
    process.stdout.write(HELP);
    return 0;
  }
  if (command !== 'scan' && command !== 'strip') fail('unknown command ' + command + '. Use scan or strip.');
  if (!paths.length) fail('give at least one file or folder.');
  const EE = loadEngine();
  const files = collect(paths);
  if (!files.length) fail('no files found.');

  if (command === 'scan') {
    const scanned = [];
    for (const path of files) {
      const bytes = new Uint8Array(readFileSync(path));
      scanned.push({ name: basename(path), bytes, scan: await EE.scan(bytes) });
    }
    const report = await EE.scanReport(scanned);
    if (flags['--report']) writeFileSync(flags['--report'], report.zip);
    if (flags['--json']) process.stdout.write(report.json);
    else {
      for (const f of report.report.files) {
        console.log(f.filename + '  [' + f.format + ', ' + f.support + ']  ' + f.itemCount + ' field' + (f.itemCount === 1 ? '' : 's') + (f.gps ? '  GPS ' + f.gps.latitude + ', ' + f.gps.longitude : ''));
        for (const it of f.items) console.log('    ' + it.field + ': ' + it.value.replace(/\s+/g, ' ').slice(0, 120) + (it.flag ? '  (' + it.flag + ')' : ''));
      }
      if (flags['--report']) console.log('Scan report written to ' + flags['--report']);
    }
    return 0;
  }

  if (!flags['--out']) fail('strip needs --out <dir>.');
  const outDir = resolve(flags['--out']);
  mkdirSync(outDir, { recursive: true });
  const options = {
    keepOrientation: !!flags['--keep-orientation'],
    acceptChanges: !!flags['--accept-changes'],
    removeComments: !!flags['--remove-comments'],
    removeCustomXml: !!flags['--remove-custom-xml']
  };
  const records = [];
  const used = Object.create(null);
  const counts = { clear: 0, unverified: 0, residual: 0, failed: 0 };
  for (const path of files) {
    const bytes = new Uint8Array(readFileSync(path));
    const before = await EE.scan(bytes);
    const stripped = await EE.stripLossless(bytes, options);
    const after = stripped.ok ? await EE.scan(stripped.bytes) : before;
    const verdict = EE.judge(stripped, after);
    counts[verdict.level]++;
    let wrote = '';
    if (stripped.ok && !flags['--pack']) {
      const name = EE.uniqueZipName(EE.outputFilename(basename(path), stripped.format), used);
      const target = join(outDir, name);
      if (existsSync(target) && !flags['--force']) fail(target + ' already exists. Use --force to replace it.');
      writeFileSync(target, stripped.bytes);
      wrote = '  ->  ' + name;
    }
    console.log(verdict.title + ':  ' + path + wrote + (stripped.ok ? '' : '  (' + stripped.reason + ')'));
    records.push({
      originalName: basename(path),
      originalBytes: flags['--original-hashes'] ? bytes : null,
      outputBytes: stripped.ok ? stripped.bytes : null,
      format: stripped.ok ? stripped.format : before.detected.format,
      label: before.detected.label || '',
      support: stripped.ok ? stripped.support : before.detected.support,
      verdict,
      beforeItems: before.items || [],
      afterItems: (after && after.items) || [],
      ok: !!stripped.ok,
      method: 'lossless'
    });
  }
  if (flags['--pack']) {
    const pack = await EE.cleanPack(records, {
      neutralNames: typeof flags['--prefix'] === 'string',
      prefix: flags['--prefix'],
      includeOriginalNames: !!flags['--manifest-names'],
      includeOriginalHashes: !!flags['--original-hashes']
    });
    const target = join(outDir, 'exif-exorcist-clean-pack.zip');
    if (existsSync(target) && !flags['--force']) fail(target + ' already exists. Use --force to replace it.');
    writeFileSync(target, pack.zip);
    console.log('Clean pack written to ' + target);
  }
  console.log(counts.clear + ' with no metadata detected, ' + counts.unverified + ' not certified, ' + counts.residual + ' still carrying metadata, ' + counts.failed + ' not modified.');
  if (flags['--require-clear'] && (counts.unverified || counts.residual || counts.failed)) return 2;
  return 0;
}

main().then((code) => process.exit(code), (err) => fail(err && err.message ? err.message : String(err)));
