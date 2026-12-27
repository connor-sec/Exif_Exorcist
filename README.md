<p align="center"><img src="assets/logo.png" alt="Exif Exorcist logo" width="300"></p>

# Exif Exorcist

An offline, single-file HTML tool that strips metadata from files in your browser. Drag files in, read what it found, strip the containers that hold it, and re-scan before you download. No network, no install, nothing leaves the page.

Maintained by [@connor-sec](https://github.com/connor-sec).

> **Download:** the built HTML is not stored in this repository. Run `node scripts/build_html.mjs` to write `Exif-Exorcist-v1.0.html` (see [Development](#development)), or download the HTML file attached to a [Release](https://github.com/connor-sec/Exif_Exorcist/releases).

## Usage

Open the built `Exif-Exorcist-v1.0.html`, or the HTML file from a release, in any modern browser. That's it — no install, no server. It also works from a `file://` URL.

To prepare a folder of photos for a report, choose the folder, strip, then download a clean pack. The pack is a zip of the stripped files and a manifest. [Clean pack](#clean-pack) describes what that zip contains and what it leaves out.

## ⚠️ Authorized use only — and what this tool will not promise

**Authorized use.** Exif Exorcist rewrites files you choose and keeps the work in your browser. It does not upload them. Use it only on files you are allowed to modify. Stripping metadata from a file you do not have rights to, or removing metadata you are required to keep, may violate law, contract, or policy.

**What a result means.** Lossless mode deletes metadata containers (segments, chunks, atoms, tags, document properties) and then reads the file again. “No metadata detected” is that second read, and only for a format the lossless stripper covers fully. Best-effort formats are never given that result, even when the re-scan is empty. If the re-scan still finds metadata, the file is reported as still carrying it. Do not treat an output as clean until you have checked it with an independent tool such as [ExifTool](https://exiftool.org/).

**Not a visual redaction tool.** Pixels, page text, and filenames stay. A photo with the GPS tags removed can still show a street sign, a face, or a screen.

**Warranty and trademarks.** Provided "as is", without warranty of any kind. This is not legal advice. Not affiliated with or endorsed by Phil Harvey, Adobe, Apple, Google, Microsoft, or any other vendor. Product names belong to their owners.

## Features

* **Drag and drop, several files at once.** The type is detected from magic bytes, not the filename.
* **A metadata report before anything is changed.** GPS fields and serial numbers are marked in the table.
* **Lossless stripping by removing the container,** not by re-encoding the picture. JPEG segments, PNG chunks, WebP chunks, GIF extensions, TIFF tags, PDF Info/XMP, Office properties, ODF `meta.xml`, ID3/APE, and QuickTime user-data atoms.
* **An optional canvas re-encode for images,** with the quality loss stated next to the control: a new PNG, first frame only, color and bit depth can change.
* **A before/after report from a fresh scan of the output.** The page does not call a file clean when that scan still finds metadata.
* **Download one file, or all of them as a zip.** The zip writer is in the page. Nothing is fetched to build it. Those names keep the original file name plus `-stripped`.
* **Options, all off until you turn them on.** Keep the orientation flag, accept tracked changes, remove comments, and remove custom XML parts. [Options](#options) says what each one does.
* **A scan report.** A zip with what was found in each file, values included, as JSON and CSV. Nothing is stripped. See [Scan report](#scan-report).
* **Work happens off the page.** Scanning and stripping run in a background worker built from the page's own script, so a large file does not freeze the page. A progress bar shows where a run is, and Cancel stops it.
* **A command line.** The same engine runs under Node for batches and CI. See [Command line](#command-line).
* **Choose a folder.** The file list already takes several files at once. **Choose a folder** adds every file the browser lists, including files in subfolders.
* **Clean pack.** After a strip, download a zip of the outputs plus a JSON, CSV, and plain-text manifest. Output names can be a prefix and a sequence number. The manifest records field names that were removed, not the values.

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

## Options

Every option is off until you turn it on. Each one keeps something or removes something that the default leaves alone.

* **Keep the orientation flag.** JPEG, PNG, and WebP. A photo taken in portrait stores a flag that tells a viewer to turn it. The flag lives in the EXIF block, so it goes with it, and the photo can then display sideways. With this option the output carries a new EXIF block that holds the orientation and nothing else. The re-scan shows it as its own row and does not count it as metadata. ExifTool will list one tag, `Orientation`. TIFF and HEIC keep their orientation without this option.
* **Accept tracked changes.** Word, Excel, and OpenDocument. Inserted text stays, deleted text is removed for good, moved text stays where it was moved to, and formatting changes keep the new formatting. Excel's shared-workbook change log is removed. In Word, a deleted paragraph mark is cleared without joining the two paragraphs, and a tracked cell deletion or merge is left in place and still reported.
* **Remove comments.** Word, Excel, PowerPoint, and OpenDocument. The comment parts, their author lists, and the marks that anchor them in the text are removed. In Excel the note shapes go too, unless the same drawing part also holds form controls.
* **Remove custom XML parts.** Word, Excel, and PowerPoint. These parts can hold document-library properties. A content control bound to one keeps the text it last showed.

Without these options, tracked changes, comments, and custom XML parts are left in place and reported, and the file comes back as still carrying metadata.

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

## Verify a release

Each release has two files: `Exif-Exorcist-vX.Y.html` and `Exif-Exorcist-vX.Y.html.sha256`. Put them in one folder and check the page against its checksum before you open it:

```
sha256sum -c Exif-Exorcist-vX.Y.html.sha256
```

On macOS use `shasum -a 256 -c`. On Windows, `Get-FileHash Exif-Exorcist-vX.Y.html` prints the hash to compare by eye. The build is reproducible, so `node scripts/build_html.mjs vX.Y` on a checkout of the tag writes the same bytes.

## Supported formats

| Format | How it is recognized | What lossless mode does | Level |
| --- | --- | --- | --- |
| JPEG | `FF D8 FF` | Removes APP segments (keeps the 12-byte Adobe APP14 color marker), COM comments, and segments no decoder needs. Embedded EXIF, XMP, IPTC, ICC, and MPF go with the segment. | Full |
| PNG | PNG signature | Removes text, time, EXIF, ICC, and other chunks that are not needed to draw the image. `tRNS` and the color-rendering chunks that are not profiles stay. | Full |
| WebP | `RIFF` / `WEBP` | Removes EXIF, XMP, and ICCP chunks and clears those flags in `VP8X`. Removes chunks inside an animation frame that are not picture data. | Full |
| GIF | `GIF87a` / `GIF89a` | Removes comment, plain text, application, and unrecognized extensions. Netscape and animation extensions stay, so a multi-frame GIF still animates. | Full |
| TIFF | `II*` or `MM*` | Rebuilds a baseline TIFF with image tags only (strips or tiles, photometric interpretation, orientation, resolution). EXIF, GPS, XMP, IPTC, and ICC are not copied. Comment and application segments inside JPEGTables are removed. BigTIFF is refused and left untouched, and so is a file whose directory is cut off by the end of the file. | Full for baseline TIFF |
| HEIC / HEIF, AVIF | `ftyp` brand `heic`, `heix`, `hevc`, `hevx`, `mif1`, `msf1`, `avif`, and the related brands | Removes the EXIF and XMP items from the item tables (item list, locations, references, property links) and overwrites their data with zeros. The space the entries took becomes a free box, so the tables keep their size and no stored offset moves. Clears item names, description and alt-text properties, and XMP `uuid` boxes. The color profile is kept. An item of a type this tool does not know, or metadata stored in a way it does not rewrite, keeps the file from being called clear. | Full for stills. Image sequences are best effort |
| SVG | Text that starts like XML with an `svg` element near the top | Removes the `metadata` element, Inkscape and Sodipodi attributes (file name, export path), and comments. `title` and `desc` are part of the drawing and stay. A picture stored inside the SVG as text is not checked, and such a file is not called clear. | Full |
| PDF | `%PDF` | Rewrites unencrypted files it can parse, including cross-reference streams and object streams. Writes a new header, so text in the comment lines at the top of the file is not copied. Clears the Info dictionary, drops XMP metadata streams, and strips EXIF from embedded JPEG images, also when a second filter wraps them, and text boxes from JPEG 2000. Leaves out objects the document no longer uses, such as an older Info dictionary. Removes digital signatures, which any rewrite breaks and which name the signer. Clears the author, dates, and id on comment and markup annotations, and removes PieceInfo and page last-modified times. File attachments are left in place and reported. Encrypted PDFs are refused. | Full when the parser accepts the file |
| DOCX, XLSX, PPTX, and their template, slide show, and macro-enabled kinds | ZIP package plus `[Content_Types].xml` | Removes `docProps` (including the thumbnail), property parts kept elsewhere in the package, digital signatures, and printer settings. Clears `author` attributes, revision dates and save ids, the attached template, and the mail merge source. Removes the document id Word and Excel store, and the PowerPoint change log (`changesInfos`, `revisionInfo`), which names each editor. Only attributes on tags are changed: a sentence in the document such as `userName="admin"` is left as written. Runs the image stripper on embedded media and removes editor data from SVG pictures. Macros, embedded OLE objects, tracked changes, data connections, links to local files, and custom XML parts are left in place and reported. | Full |
| ODT, ODS, ODP | ZIP package plus the ODF `mimetype` entry | Replaces `meta.xml` with an empty `office:meta`, also inside embedded objects. Removes digital signatures. Clears comment and change-tracking authors, resets their dates, and clears the printer and data source names in `settings.xml`. Tracked changes are left in place and reported. The mimetype entry stays first and uncompressed. | Full |
| MP3 | `ID3` or a valid MPEG frame sync | Removes ID3v2 (at the start or the end), ID3v1, Lyrics3, and an APEv2 tag at the end. A file with an ID3 tag in front of something that is not MPEG audio (FLAC or AAC, for example) is refused. | Full |
| FLAC | `fLaC`, also behind an ID3 tag | Removes tags, pictures, application blocks, cue sheets, padding, and ID3 tags in front of or after the stream. Stream information and the seek table stay. | Full |
| Ogg Vorbis, Opus | `OggS` | Replaces the tag packet of each stream with an empty one (no tags, no encoder name), lays the header pages out again, and renumbers and re-checksums every page. A file with a stream that is not Vorbis or Opus audio is refused. | Full |
| WAV | `RIFF` / `WAVE` | Keeps the format, sample data, sample count, cue, loop, and peak chunks. Removes everything else: INFO lists, the broadcast extension, iXML and XMP, ID3. | Full |
| DOC, XLS, PPT | OLE compound file with a Word, Excel, or PowerPoint stream | Overwrites the two property streams with an empty property set of the same size, so no sector moves. Blanks the user name Excel and PowerPoint store, and in Word the document dates, comment author names, and the list of people who last saved the file with the paths they saved to. Names in tracked changes, the template path, and embedded objects are not touched. | Best effort |
| MP4, MOV, M4A | `ftyp`, or a QuickTime `moov` / `mdat` / `wide` atom | Removes `udta`, iTunes `meta`, and XMP (`uuid` and `XMP_`). Removes timed metadata tracks (the tracks a camera, phone, or drone writes GPS and motion into) and overwrites their samples with zeros. Zeros creation and modification times in `mvhd`, `tkhd`, and `mdhd`. Rewrites `stco` / `co64` after the file shrinks. Subtitle and text tracks are left in place and reported. | Best effort |

BigTIFF, XLSB, encrypted PDF, ZIP64, OLE files that are not Word, Excel, or PowerPoint documents, and ZIP files that are not Office or ODF packages are recognized only so they can be refused. They are not modified, and they are not reported as clear.

## Limitations

* Best-effort output is not a certification. In a fragmented MP4, or one whose sample tables this tool cannot follow, a timed metadata track is taken off the track list but its recorded data stays in the file. The notes say when that happened.
* A subtitle or text track in a video is content, so it stays. Some drones and dash cameras write GPS into one. The scan reports the track, and a file that has one is reported as still carrying metadata.
* Old Office files (`.doc`, `.xls`, `.ppt`) are best effort. Save the file in the newer format and strip that when you need a full clean.
* Codec and handler strings inside an MP4 sample description are part of the media structure and are not scrubbed.
* Some things are part of the document and are not removed: tracked changes and their deleted text, macros, embedded OLE objects, PDF attachments, spreadsheet data connections, links to files on the author's machine, and custom XML parts. The scan lists them, and a file that still has one is reported as still carrying metadata. Resolve them in the application that made the file, then strip again.
* A rewritten Office or ODF file is compressed again when the browser provides `CompressionStream`, so it stays close to the size it was. Without it the parts are written uncompressed and the file is larger. It opens the same either way.
* A part inside an Office or ODF file that this tool cannot look into, such as an EMF or WMF picture, keeps the file from being called clear. The notes name it.
* A "digitally signed by" block printed on a PDF page is page content. The signature goes, the printed text stays.
* The encoder name that LAME and similar tools write inside the first MP3 frame is not removed.
* PDF layer (optional content) creator names and form field values are not examined.
* The whole file is held in memory while it is worked on, so very large videos need a machine with memory to match.
* An EXIF orientation flag goes with the EXIF block in JPEG, PNG, and WebP. The pixels are not rotated, so a photo taken in portrait can display sideways. The result notes say when this happened. Turn on **Keep the orientation flag** to keep it.
* ICC profiles are removed from JPEG, PNG, WebP, and TIFF. Colors can shift. HEIC and AVIF keep theirs. The Adobe JPEG APP14 marker is kept so CMYK files still decode.
* A Word document that talks about GPS in its own paragraph still contains that sentence. If the text contains a marker such as `GPSLatitude`, the re-scan says metadata remains.
* Canvas re-encode is a different file. It is the right tool when you accept quality loss. It is the wrong tool when you need the original encoding.
* This page does not remove faces, plates, or screens. The files on disk keep their names. A clean pack can give the downloaded copies neutral filenames. Text that is visible in the picture stays.
* The manifest is not a certification. It records the field names this tool's scan could read. Check the outputs with ExifTool before you rely on them.
* Verify with ExifTool before you rely on a result.

## Development

The page is one file, built from `src/`. It is not committed. `src/engine-raster.js` is the utilities and the JPEG, PNG, GIF, WebP, and TIFF strip and scan helpers. `src/engine-formats.js` is FLAC, WAV, Ogg, and the old Office formats. `src/engine-containers.js` is the containers (ISO-BMFF), PDF, Office packages, clean pack, scan report, and the public API. They are one script, in that order, split so the tests can read it. `node scripts/build_html.mjs` concatenates those files with `src/shell.html` and `src/ui.js` and writes `Exif-Exorcist-v1.0.html`. Pass a version tag to build a release file: `node scripts/build_html.mjs v1.1` writes `Exif-Exorcist-v1.1.html` and sets the badge, the title, the engine `VERSION`, and the other v1.0 labels on the page for that tag. A two-part tag uses patch 0, so `v1.1` is engine `1.1.0`. The test fails if the default HTML and `src/` drift.

```
node scripts/build_html.mjs
node tests/run_tests.mjs
```

The tests generate sample files, strip them with the script inside the HTML file, and check the outputs with ExifTool. They expect `exiftool`, `ffmpeg` (with its `ffprobe`, and the Vorbis and Opus encoders), `qpdf`, `unzip`, Python 3, Pillow, and piexif on the machine running them. Build the HTML before running the tests.

The tests run the engine under Node. They do not open the page in a browser, so check the page by hand after a change to `src/ui.js` or `src/shell.html`: drop a few files, strip them, cancel a run, and download each kind of zip.

## Acknowledgments & Credits

This project stands on work other people published.

### Phil Harvey

ExifTool is the tool the test suite checks against, and it is still the reference for where metadata actually lives in these formats. Thank you, Phil Harvey, for making that knowledge usable.

### The format authors

JPEG, PNG, TIFF, GIF, WebP, ISO BMFF, HEIF, PDF, ID3, FLAC, Ogg, RIFF, ECMA-376, ODF, and the old Office binary formats are documented well enough that a browser can remove the containers without a server. The stripper follows those public layouts.

### mat2

The [mat2](https://0xacab.org/jvoisin/mat2) project wrote down, in public, which chunks and atoms carry metadata and which ones have to stay if the file is still supposed to open. That writeup was a useful map.

## License

Released under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0).

This is a strong copyleft license: anyone who distributes this code or runs a modified version as a network/hosted service must make their complete source available under the same AGPL-3.0 terms. Copyright and license notices must be preserved.
