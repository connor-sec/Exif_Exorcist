# Options, reports, and the command line

The [README](../README.md) covers the basics, and the [walkthrough](../WALKTHROUGH.md) goes through a first file step by step.

## Options

Every option is off until you turn it on. Each one keeps something or removes something that the default leaves alone.

* **Keep the orientation flag.** JPEG, PNG, and WebP. A photo taken in portrait stores a flag that tells a viewer to turn it. The flag lives in the EXIF block, so it goes with it, and the photo can then display sideways. With this option the output carries a new EXIF block that holds the orientation and nothing else. The re-scan shows it as its own row and does not count it as metadata. ExifTool will list one tag, `Orientation`. TIFF and HEIC keep their orientation without this option.
* **Accept tracked changes.** Word, Excel, and OpenDocument. Inserted text stays, deleted text is removed for good, moved text stays where it was moved to, and formatting changes keep the new formatting. Excel's shared-workbook change log is removed. In Word, a deleted paragraph mark is cleared without joining the two paragraphs, and a tracked cell deletion or merge is left in place and still reported.
* **Remove comments.** Word, Excel, PowerPoint, and OpenDocument. The comment parts, their author lists, and the marks that anchor them in the text are removed. In Excel the note shapes go too, unless the same drawing part also holds form controls.
* **Remove custom XML parts.** Word, Excel, and PowerPoint. These parts can hold document-library properties. A content control bound to one keeps the text it last showed.

Without these options, tracked changes, comments, and custom XML parts are left in place and reported, and the file comes back as still carrying metadata.

## Clean pack

A clean pack is the zip you attach to a report: the stripped files, plus a manifest of what was removed.

1. Drop the files, or use **Choose a folder**. The page reads them locally. A dropped folder is read in the browser, including subfolders when the browser allows it.
2. Strip and re-scan. The pack is built from that result. Files you add after the strip are left out until you strip again.
3. Leave **Neutral filenames** on unless the zip should keep the original file names. Outputs are then `photo-001.jpg`, `photo-002.jpg`, and so on. The prefix is whatever you type, reduced to letters, digits, hyphens, and underscores, up to 40 characters. An empty prefix becomes `photo`. The sequence counts outputs, so a file that could not be stripped does not take a number.
4. **Download clean pack.** The zip contains the outputs and three copies of the same manifest: `manifest.json`, `manifest.csv`, and `manifest.txt`. The text file is written so it can sit in an appendix. The CSV is UTF-8 with a byte-order mark so a spreadsheet reads the field names as Unicode.

For each file the manifest lists the output filename, the SHA-256 of the cleaned bytes, the format, the re-scan result, and the metadata categories and field names that were removed or are still present. A removed GPS field is recorded as `GPSLatitude removed`, not as the coordinate that was stored there. Values are not written into the manifest.

Two boxes are off unless you turn them on:

* **Original filenames.** Adds the file's own name. The folder it came from is not included, and it is not included unless this box is on.
* **SHA-256 of the original file.** Adds a hash of the bytes you dropped. The original bytes are not put in the zip.

If neutral filenames are off, the output filename itself still carries the original name. The checkbox only controls the extra manifest column.

The hash is SHA-256. The page uses Web Crypto (`crypto.subtle`) when the browser provides it. Opening the file from a `file://` URL is not a secure context in every browser, and those browsers hide Web Crypto; the page then uses a SHA-256 implementation that ships in the file. Both are checked against the same test vectors. Nothing is fetched to compute a hash.

Files that could not be stripped are listed in the manifest and left out of the outputs. Best-effort formats are still not certified. **Download** and **Download zip** are unchanged: those names still use the original file name plus `-stripped`.

The page still shows metadata values on screen while you review a file. That list stays in the browser. It is not copied into the pack.

## Scan report

**Download scan report** writes `exif-exorcist-scan-report.zip` with `scan-report.json` and `scan-report.csv`. It is the opposite of the clean pack manifest: it lists every field the scan read, with its value, for someone who is examining files. Nothing is stripped.

For each file it gives the file's own name (never the folder), its SHA-256, size, format, and the fields found. When a file carries a GPS position, the report also gives it as signed decimal degrees. The report holds the same personal data the files do. Treat it the same way.

## Command line

`scripts/exif-exorcist.mjs` runs the engine from `src/` under Node 18 or later. It fetches nothing.

```
node scripts/exif-exorcist.mjs scan  <path...> [--json] [--report report.zip]
node scripts/exif-exorcist.mjs strip <path...> --out <dir> [options]
```

A path is a file or a folder. Folders are read with their subfolders. `scan` changes nothing. `strip` writes a stripped copy of each file into `--out` and leaves the originals as they were. It does not replace a file that is already in `--out` unless `--force` is given.

| Option | What it does |
| --- | --- |
| `--pack` | Write one clean pack zip to `--out` in place of separate files. |
| `--prefix <text>` | With `--pack`: neutral filenames, `<text>-001` and so on. |
| `--manifest-names`, `--original-hashes` | With `--pack`: the two opt-in manifest columns. |
| `--keep-orientation`, `--accept-changes`, `--remove-comments`, `--remove-custom-xml` | The same [options](#options) the page has. |
| `--require-clear` | Exit with status 2 unless every file ends as "No metadata detected". For CI. |

Exit status is 0 when the run finished, 1 when it could not run, and 2 when `--require-clear` was not met.
