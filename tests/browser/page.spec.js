// Opens the built page from file://, the way people use it, and works its
// controls. What the engine removes from each format is tested in run_tests.mjs.
import { test as base, expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PAGE = new URL('../../Exif-Exorcist-v1.0.html', import.meta.url).href;
globalThis.eval(readFileSync(fileURLToPath(PAGE), 'utf8')
  .split('/* EXIF_EXORCIST_ENGINE_START */')[1].split('/* EXIF_EXORCIST_ENGINE_END */')[0]);
const EE = globalThis.ExifExorcist;

/* EXIF with a camera make and a GPS position (51.5 N, 0.125 W). */
function exif() {
  const b = Buffer.alloc(178);
  const entry = (at, tag, type, count, value) => {
    b.writeUInt16LE(tag, at); b.writeUInt16LE(type, at + 2); b.writeUInt32LE(count, at + 4);
    if (typeof value === 'string') b.write(value, at + 8, 'latin1'); else b.writeUInt32LE(value, at + 8);
  };
  b.write('II*\0', 0, 'latin1'); b.writeUInt32LE(8, 4);
  b.writeUInt16LE(2, 8);
  entry(10, 0x010f, 2, 8, 38);        // Make
  entry(22, 0x8825, 4, 1, 46);        // GPS directory
  b.write('TestCam\0', 38, 'latin1');
  b.writeUInt16LE(4, 46);
  entry(48, 1, 2, 2, 'N\0');
  entry(60, 2, 5, 3, 100);
  entry(72, 3, 2, 2, 'W\0');
  entry(84, 4, 5, 3, 124);
  [51, 1, 30, 1, 0, 1, 0, 1, 7, 1, 30, 1].forEach((n, i) => b.writeUInt32LE(n, 100 + i * 4));
  return b;
}

/* The page's own canvas makes the picture, so no image library is needed. */
async function photo(page, name = 'holiday.jpg') {
  const base64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    c.getContext('2d').fillRect(2, 2, 9, 5);
    return c.toDataURL('image/jpeg').split(',')[1];
  });
  const jpeg = Buffer.from(base64, 'base64');
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exif()]);
  const app1 = Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]);
  return { name, mimeType: 'image/jpeg', buffer: Buffer.concat([jpeg.subarray(0, 2), app1, body, jpeg.subarray(2)]) };
}

async function save(page, button) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return { name: download.suggestedFilename(), bytes: readFileSync(await download.path()) };
}

/* Every test fails on a script error, a CSP violation, or a request that
   leaves the page. */
const test = base.extend({
  page: async ({ page }, use) => {
    const problems = [];
    page.on('pageerror', (e) => problems.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    page.on('request', (r) => { if (!/^(file|blob|data):/.test(r.url())) problems.push('request to ' + r.url()); });
    await page.addInitScript(() => {
      // Counts strips done in the worker, and can hold them so that Cancel is tested without a race.
      window.workerStrips = 0;
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (m, ...rest) {
        if (m.op === 'strip') { if (window.holdStrips) return; window.workerStrips++; }
        return post.call(this, m, ...rest);
      };
    });
    await page.goto(PAGE);
    await use(page);
    expect(problems).toEqual([]);
  }
});

/* Waits for the scan: when it ends, the page moves focus and scrolls. */
async function add(page, files) {
  await page.getByLabel('Choose files', { exact: true }).setInputFiles(files);
  await expect(page.locator('#status')).toContainText('scanned.');
}
const strip = (page) => page.getByRole('button', { name: 'Strip and re-scan' });

test('scans a photo, strips it in the worker, and saves a clean copy', async ({ page }) => {
  await expect(strip(page)).toBeDisabled();
  await add(page, await photo(page));
  await expect(page.locator('#status')).toContainText('1 file scanned.');
  await expect(page.locator('tr.gps').first()).toContainText('GPS');
  await expect(page.locator('.card')).toContainText('TestCam');

  await strip(page).click();
  await expect(page.locator('.verdict')).toContainText('No metadata detected');
  await expect(page.locator('.verdict')).toHaveClass(/clear/);
  expect(await page.evaluate(() => window.workerStrips)).toBe(1);

  const out = await save(page, page.getByRole('button', { name: 'Download holiday-stripped.jpg' }));
  expect(out.name).toBe('holiday-stripped.jpg');
  expect(out.bytes.includes('TestCam')).toBe(false);
  expect((await EE.scan(new Uint8Array(out.bytes))).items).toEqual([]);
});

test('takes a dropped file and a chosen folder', async ({ page }, info) => {
  const one = await photo(page, 'dropped.jpg');
  const data = await page.evaluateHandle(({ name, bytes }) => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array(bytes)], name));
    return d;
  }, { name: one.name, bytes: [...one.buffer] });
  await page.locator('#drop').dispatchEvent('drop', { dataTransfer: data });
  await expect(page.locator('.card h3')).toHaveText(['dropped.jpg']);

  const folder = info.outputPath('trip');
  mkdirSync(folder + '/day2', { recursive: true });
  writeFileSync(folder + '/a.jpg', one.buffer);
  writeFileSync(folder + '/day2/b.jpg', one.buffer);
  await page.getByLabel('Choose a folder of files').setInputFiles(folder);
  await expect(page.locator('.card')).toHaveCount(3);
  expect((await page.locator('.card h3').allTextContents()).sort()).toEqual(['a.jpg', 'b.jpg', 'dropped.jpg']);
});

test('downloads each kind of zip', async ({ page }) => {
  await add(page, [await photo(page, 'one.jpg'), await photo(page, 'two.jpg')]);
  const report = await save(page, page.getByRole('button', { name: 'Download scan report' }));
  expect(report.name).toBe('exif-exorcist-scan-report.zip');
  expect(report.bytes.includes('scan-report.csv')).toBe(true);

  await strip(page).click();
  await expect(page.locator('#summary')).toContainText('2 with no metadata detected');
  const zip = await save(page, page.getByRole('button', { name: 'Download zip' }));
  expect(zip.bytes.includes('one-stripped.jpg') && zip.bytes.includes('two-stripped.jpg')).toBe(true);

  await page.getByRole('textbox', { name: 'Prefix' }).fill('site');
  const pack = await save(page, page.getByRole('button', { name: 'Download clean pack' }));
  for (const name of ['site-001.jpg', 'site-002.jpg', 'manifest.json', 'manifest.csv', 'manifest.txt']) {
    expect(pack.bytes.includes(name), name).toBe(true);
  }
  expect(pack.bytes.includes('one.jpg'), 'original name stays out').toBe(false);
});

test('cancels a run and can strip again', async ({ page }) => {
  await add(page, await photo(page));
  await page.evaluate(() => { window.holdStrips = true; });
  await strip(page).click();
  await expect(strip(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#status')).toContainText('Cancelled after 0 of 1 file.');
  await expect(page.locator('.verdict')).toHaveCount(0);

  await page.evaluate(() => { window.holdStrips = false; });
  await strip(page).click();
  await expect(page.locator('.verdict')).toContainText('No metadata detected');
});

test('re-encodes through the canvas and removes a file from the list', async ({ page }) => {
  await add(page, await photo(page));
  await page.getByRole('radio', { name: 'Canvas re-encode' }).check();
  await expect(page.locator('#mode-note')).toContainText('Canvas re-encode is on');
  await strip(page).click();
  const out = await save(page, page.getByRole('button', { name: 'Download holiday-stripped.png' }));
  expect(out.bytes.subarray(1, 4).toString()).toBe('PNG');
  await page.getByRole('button', { name: 'Remove from list' }).click();
  await expect(page.locator('#empty')).toBeVisible();
  await expect(strip(page)).toBeDisabled();
});

test('shows a hostile file name as text and refuses an unknown file', async ({ page }) => {
  const name = '<img src=x onerror=alert(1)>.bin';
  await add(page, { name, mimeType: 'application/octet-stream', buffer: Buffer.from('not a known format') });
  await expect(page.locator('.card h3')).toHaveText(name);
  await expect(page.locator('.card img')).toHaveCount(0);
  await strip(page).click();
  await expect(page.locator('.verdict')).toHaveClass(/failed/);
  await expect(page.getByRole('button', { name: /^Download .*-stripped/ })).toHaveCount(0);
});
