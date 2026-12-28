<p align="center"><img src="assets/logo.png" alt="Exif Exorcist logo" width="300"></p>

# Exif Exorcist

An offline, single-file HTML tool that strips metadata from files in your browser. Drag files in, read what it found, strip the containers that hold it, and re-scan before you download. No network, no install, nothing leaves the page.

Maintained by [@connor-sec](https://github.com/connor-sec).

> **Download:** get `Exif-Exorcist-vX.Y.html` from the [latest release](https://github.com/connor-sec/Exif_Exorcist/releases/latest), where `X.Y` is the version number. It is one file, ready to open.

For anyone about to share a photo or document who doesn't want its location, author or camera details going with it.

<p align="center"><img src="assets/screenshot.png" alt="A photo's camera make and GPS position found, then the same photo scanned again after stripping with no metadata found" width="752"></p>

## Usage

1. Open the downloaded file in any modern browser. There is no install and no server, and it works from a `file://` URL.
2. Drop files on the page, or choose a folder. It lists the metadata it found and marks GPS positions and serial numbers.
3. Click **Strip and re-scan**. Each file is stripped, then read again, and the page tells you if anything is left.
4. Download one file, all of them as a zip, or a clean pack.

More detail:

* [Walkthrough](WALKTHROUGH.md): a first file, step by step.
* [Options, reports, and the command line](docs/USAGE.md): keeping photo orientation, tracked changes and comments, the clean pack for a report, and running it under Node.
* [Supported formats](docs/FORMATS.md): what is removed from each format, and what is not.

## ⚠️ Authorized use only — and what this tool will not promise

**Authorized use.** Exif Exorcist rewrites files you choose and keeps the work in your browser. It does not upload them. Use it only on files you are allowed to modify. Stripping metadata from a file you do not have rights to, or removing metadata you are required to keep, may violate law, contract, or policy.

**What a result means.** Lossless mode deletes metadata containers (segments, chunks, atoms, tags, document properties) and then reads the file again. “No metadata detected” is that second read, and only for a format the lossless stripper covers fully. Best-effort formats are never given that result, even when the re-scan is empty. If the re-scan still finds metadata, the file is reported as still carrying it. Do not treat an output as clean until you have checked it with an independent tool such as [ExifTool](https://exiftool.org/).

**Not a visual redaction tool.** Pixels, page text, and filenames stay. A photo with the GPS tags removed can still show a street sign, a face, or a screen.

**Warranty and trademarks.** Provided "as is", without warranty of any kind. This is not legal advice. Not affiliated with or endorsed by Phil Harvey, Adobe, Apple, Google, Microsoft, or any other vendor. Product names belong to their owners.

## Supported formats

| Level | Formats |
| --- | --- |
| Full | JPEG, PNG, WebP, GIF, baseline TIFF, HEIC and AVIF stills, SVG, PDF, Word, Excel, PowerPoint, OpenDocument, MP3, FLAC, Ogg Vorbis, Opus, WAV |
| Best effort, never certified | MP4, MOV, M4A, HEIC and AVIF image sequences, and the old `.doc`, `.xls`, and `.ppt` |
| Refused, left unmodified | Encrypted PDF, BigTIFF, XLSB, ZIP64, and ZIP files that are not Office or OpenDocument |

[The full table](docs/FORMATS.md) says how each format is recognized and what is removed from it.

## Limitations

* Some things are part of the document and are not removed: tracked changes and their deleted text, macros, embedded OLE objects, PDF attachments, spreadsheet data connections, links to files on the author's machine, and custom XML parts. The scan lists them, and a file that still has one is reported as still carrying metadata. Resolve them in the application that made the file, then strip again.
* The whole file is held in memory while it is worked on, so very large videos need a machine with memory to match.
* An EXIF orientation flag goes with the EXIF block in JPEG, PNG, and WebP. The pixels are not rotated, so a photo taken in portrait can display sideways. The result notes say when this happened. Turn on **Keep the orientation flag** to keep it.
* ICC profiles are removed from JPEG, PNG, WebP, and TIFF. Colors can shift. HEIC and AVIF keep theirs. The Adobe JPEG APP14 marker is kept so CMYK files still decode.
* Canvas re-encode is a different file. It is the right tool when you accept quality loss. It is the wrong tool when you need the original encoding.
* This page does not remove faces, plates, or screens. The files on disk keep their names. A clean pack can give the downloaded copies neutral filenames. Text that is visible in the picture stays.
* The manifest is not a certification. It records the field names this tool's scan could read. Check the outputs with ExifTool before you rely on them.

Some formats have [limits of their own](docs/FORMATS.md#limits-for-particular-formats). Check a result with ExifTool before you rely on it.

## Verify a release

Each release has two files: `Exif-Exorcist-vX.Y.html` and `Exif-Exorcist-vX.Y.html.sha256`. Put them in one folder and check the page against its checksum before you open it:

```
sha256sum -c Exif-Exorcist-vX.Y.html.sha256
```

On macOS use `shasum -a 256 -c`. On Windows, `Get-FileHash Exif-Exorcist-vX.Y.html` prints the hash to compare by eye. The build is reproducible, so `node scripts/build_html.mjs vX.Y` on a checkout of the tag writes the same bytes.

That needs the source files with LF line endings. Git on Windows may convert them; on versions after v1.2 the repository prevents that.

## Development

The page is built from `src/` and is not committed. The engine is three files that run as one script: `engine-raster.js` (shared helpers, JPEG, PNG, GIF, WebP, TIFF), `engine-formats.js` (FLAC, WAV, Ogg, old Office), and `engine-containers.js` (MP4 and HEIC, PDF, Office packages, clean pack, scan report, public API). `shell.html` and `ui.js` are the page around it.

```
node scripts/build_html.mjs          # the development page, which the tests use
node scripts/build_html.mjs vX.Y     # a release page, stamped with that version
node tests/run_tests.mjs             # the engine
cd tests/browser && npm ci && npx playwright install chromium firefox && npm test
```

Build the development page before running either test. The engine tests strip generated sample files and check the outputs with ExifTool. They need `exiftool`, `ffmpeg` (with `ffprobe` and the Vorbis and Opus encoders), `qpdf`, `unzip`, Python 3, Pillow, and piexif. The browser tests open the page in Chromium and Firefox and work its controls: adding files and folders, stripping, cancelling, and each download.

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
