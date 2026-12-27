/*!
 * Exif Exorcist v1.0 — offline metadata stripper
 * Copyright (C) 2026 connor-sec
 * License: AGPL-3.0-only
 *
 * Lossless mode removes metadata containers (JPEG segments, PNG chunks,
 * GIF extensions, WebP chunks, TIFF IFD tags, ISO-BMFF atoms, PDF info/XMP,
 * OOXML docProps, ODF meta.xml, ID3/APE). It does not redraw pixels.
 * Canvas re-encode lives in the HTML UI and is a separate, lossy path.
 */
(function (root) {
  'use strict';

  var VERSION = '1.0.0';

  function concat(parts) {
    var n = 0;
    var i;
    for (i = 0; i < parts.length; i++) n += parts[i].length;
    var out = new Uint8Array(n);
    var o = 0;
    for (i = 0; i < parts.length; i++) {
      out.set(parts[i], o);
      o += parts[i].length;
    }
    return out;
  }

  function ascii(bytes, off, len) {
    var s = '';
    var end = Math.min(bytes.length, off + len);
    for (var i = off; i < end; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }

  function latin1(bytes) {
    var s = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + chunk)));
    }
    return s;
  }

  function fromLatin1(s) {
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
    return out;
  }

  function u16be(b, o) { return (b[o] << 8) | b[o + 1]; }
  function u16le(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
  function u32le(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  function setU16be(b, o, v) { b[o] = (v >> 8) & 255; b[o + 1] = v & 255; }
  function setU32be(b, o, v) {
    b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255;
  }
  function setU32le(b, o, v) {
    b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255;
  }

  function u64be(b, o) {
    var hi = u32be(b, o);
    var lo = u32be(b, o + 4);
    return hi * 0x100000000 + lo;
  }
  function setU64be(b, o, v) {
    var hi = Math.floor(v / 0x100000000);
    var lo = v >>> 0;
    setU32be(b, o, hi);
    setU32be(b, o + 4, lo);
  }

  function indexOfBytes(hay, needle, from) {
    from = from || 0;
    if (!needle.length) return from;
    var last = hay.length - needle.length;
    outer: for (var i = from; i <= last; i++) {
      for (var j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  }

  function lastIndexOfAscii(hay, s) {
    var n = s.length;
    outer: for (var i = hay.length - n; i >= 0; i--) {
      for (var j = 0; j < n; j++) if (hay[i + j] !== s.charCodeAt(j)) continue outer;
      return i;
    }
    return -1;
  }

  function fourcc(s) {
    return [s.charCodeAt(0), s.charCodeAt(1), s.charCodeAt(2), s.charCodeAt(3)];
  }

  function bytesEq(b, off, arr) {
    if (off < 0 || off + arr.length > b.length) return false;
    for (var i = 0; i < arr.length; i++) if (b[off + i] !== arr[i]) return false;
    return true;
  }

  function startsWith(b, arr) { return bytesEq(b, 0, arr); }

  /* Decompression is capped so a small crafted file cannot expand until the tab dies. */
  var MAX_INFLATE = 512 * 1024 * 1024;

  async function inflate(bytes, format, limit) {
    if (!bytes.length) return new Uint8Array(0);
    var max = limit > 0 ? limit : MAX_INFLATE;
    var ds = new DecompressionStream(format);
    var reader = new Blob([bytes]).stream().pipeThrough(ds).getReader();
    var parts = [];
    var total = 0;
    for (;;) {
      var step = await reader.read();
      if (step.done) break;
      total += step.value.length;
      if (total > max) {
        reader.cancel().catch(function () { /* already failing */ });
        throw new Error('Compressed data expands past the ' + Math.ceil(max / 1048576) + ' MB safety limit.');
      }
      parts.push(step.value);
    }
    return concat(parts);
  }

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function sensitivity(tag) {
    var t = String(tag || '').toLowerCase();
    if (t.indexOf('gps') >= 0 || t.indexOf('latitude') >= 0 || t.indexOf('longitude') >= 0 ||
        t.indexOf('iso6709') >= 0 || t === 'location' || t.indexOf('coordinates') >= 0) return 'gps';
    if (t.indexOf('serial') >= 0 || t.indexOf('uniqueid') >= 0 || t.indexOf('imageunique') >= 0) return 'serial';
    return null;
  }

  function item(tag, value, group, source, extra) {
    var o = {
      tag: String(tag),
      value: value == null ? '' : String(value),
      group: group || '',
      source: source || '',
      sensitive: sensitivity(tag),
      structural: false
    };
    if (extra) {
      if (extra.sensitive) o.sensitive = extra.sensitive;
      if (extra.structural) o.structural = true;
    }
    if (group === 'GPS' && !o.sensitive) o.sensitive = 'gps';
    return o;
  }

  function dedupe(items) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || !it.value) continue;
      var k = it.tag + '\0' + it.value + '\0' + it.source;
      if (seen[k]) continue;
      seen[k] = 1;
      out.push(it);
    }
    return out;
  }

  function decodeXml(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }

  function parseXmp(data, source) {
    var text = typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: false }).decode(data);
    var items = [];
    var MAX_ITEMS = 500;
    /* Simple properties: <ns:Name>value</ns:Name>, with or without attributes on the tag. */
    var re = /<([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)(?:\s[^<>]*)?>([^<]{1,800})<\/\1:\2>/g;
    var m;
    var skip = { li: 1, Seq: 1, Alt: 1, Bag: 1, Description: 1, RDF: 1, xmpmeta: 1 };
    while ((m = re.exec(text)) && items.length < MAX_ITEMS) {
      if (skip[m[2]]) continue;
      var value = decodeXml(m[3]).trim();
      if (!value) continue;
      items.push(item(m[2], value, 'XMP', source));
    }
    /* Array properties: <dc:creator><rdf:Seq><rdf:li>value</rdf:li></rdf:Seq></dc:creator>.
       This is how creator, subject, title, and rights are normally written. */
    var arr = /<([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)(?:\s[^<>]*)?>\s*<rdf:(?:Seq|Alt|Bag)(?:\s[^<>]*)?>([\s\S]{0,8000}?)<\/rdf:(?:Seq|Alt|Bag)>/g;
    var li = /<rdf:li(?:\s[^<>]*)?>([^<]{1,800})<\/rdf:li>/g;
    var lm;
    while ((m = arr.exec(text)) && items.length < MAX_ITEMS) {
      li.lastIndex = 0;
      while ((lm = li.exec(m[3])) && items.length < MAX_ITEMS) {
        var lv = decodeXml(lm[1]).trim();
        if (lv) items.push(item(m[2], lv, 'XMP', source));
      }
    }
    /* Attribute form: any namespace (aux:SerialNumber, xmpMM:DocumentID, exifEX:..., and so on). */
    var skipPrefix = { xmlns: 1, xml: 1, rdf: 1 };
    var attr = /\s([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    while ((m = attr.exec(text)) && items.length < MAX_ITEMS) {
      if (skipPrefix[m[1]]) continue;
      var v = decodeXml(m[3] != null ? m[3] : m[4]).trim();
      if (!v) continue;
      items.push(item(m[2], v, 'XMP', source));
    }
    return items;
  }

  function findIso6709(bytes) {
    /* Scan in windows. One string for the whole file fails outright on large files
       (engines cap string length) and that would take the whole scan down with it. */
    var re = /[+-]\d{2}\.\d{2,}[+-]\d{2,3}\.\d{2,}/;
    var step = 0x100000;
    var overlap = 64;
    for (var i = 0; i < bytes.length; i += step) {
      var last = i + step >= bytes.length;
      var m = latin1(bytes.subarray(i, Math.min(bytes.length, i + step + overlap))).match(re);
      /* A hit that starts in the overlap is read again, whole, by the next window. */
      if (m && (last || m.index < step)) return m[0];
    }
    return null;
  }

  function hasExifHeader(bytes) {
    var sig = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
    var from = 0;
    while (from < bytes.length) {
      var i = indexOfBytes(bytes, sig, from);
      if (i < 0) return false;
      var o = i + 6;
      if (o + 4 <= bytes.length) {
        var ii = bytes[o] === 0x49 && bytes[o + 1] === 0x49 && bytes[o + 2] === 0x2a && bytes[o + 3] === 0x00;
        var mm = bytes[o] === 0x4d && bytes[o + 1] === 0x4d && bytes[o + 2] === 0x00 && bytes[o + 3] === 0x2a;
        if (ii || mm) return true;
      }
      from = i + 1;
    }
    return false;
  }

  function safetyScan(bytes) {
    var found = [];
    function hit(asciiNeedle, tag, value, sens) {
      var n = fromLatin1(asciiNeedle);
      if (indexOfBytes(bytes, n) >= 0) found.push(item(tag, value, 'Signature', 'byte signature', sens ? { sensitive: sens } : null));
    }
    if (hasExifHeader(bytes)) {
      found.push(item('EXIF header', 'Exif header signature still present', 'Signature', 'byte signature'));
    }
    hit('<?xpacket', 'XMP packet', 'XMP packet still present');
    hit('<x:xmpmeta', 'XMP packet', 'XMP metadata element still present');
    hit('http://ns.adobe.com/xap/1.0/', 'XMP packet', 'XMP namespace still present');
    hit('GPSLatitude', 'GPSLatitude', 'GPSLatitude marker still present', 'gps');
    hit('GPSLongitude', 'GPSLongitude', 'GPSLongitude marker still present', 'gps');
    hit('BodySerialNumber', 'BodySerialNumber', 'BodySerialNumber marker still present', 'serial');
    hit('LensSerialNumber', 'LensSerialNumber', 'LensSerialNumber marker still present', 'serial');
    hit('CameraSerialNumber', 'CameraSerialNumber', 'CameraSerialNumber marker still present', 'serial');
    var iso = findIso6709(bytes);
    if (iso) found.push(item('ISO6709', iso, 'Location', 'byte signature', { sensitive: 'gps' }));
    return found;
  }

  function mergeSafety(items, bytes) {
    var safety = safetyScan(bytes);
    var hasExif = items.some(function (i) { return /exif|tiff|app1/i.test(i.source || ''); });
    var hasXmp = items.some(function (i) { return i.group === 'XMP' || /xmp/i.test(i.source || ''); });
    var hasGps = items.some(function (i) { return i.sensitive === 'gps'; });
    var hasSerial = items.some(function (i) { return i.sensitive === 'serial'; });
    for (var i = 0; i < safety.length; i++) {
      var s = safety[i];
      if (s.tag === 'EXIF header' && hasExif) continue;
      if (s.tag === 'XMP packet' && hasXmp) continue;
      if (s.sensitive === 'gps' && hasGps) continue;
      if (s.sensitive === 'serial' && hasSerial) continue;
      items.push(s);
    }
    return dedupe(items);
  }

  /* ------------------------------------------------------------------ TIFF / EXIF */

  var TIFF_TAGS = {
    270: 'ImageDescription', 271: 'Make', 272: 'Model', 274: 'Orientation',
    282: 'XResolution', 283: 'YResolution', 296: 'ResolutionUnit',
    305: 'Software', 306: 'DateTime', 315: 'Artist', 316: 'HostComputer',
    33432: 'Copyright', 33434: 'ExposureTime', 33437: 'FNumber',
    34850: 'ExposureProgram', 34855: 'ISO', 36867: 'DateTimeOriginal',
    36868: 'DateTimeDigitized', 36880: 'OffsetTime', 36881: 'OffsetTimeOriginal',
    36882: 'OffsetTimeDigitized', 37386: 'FocalLength', 37500: 'MakerNote',
    37510: 'UserComment', 37520: 'SubSecTime', 37521: 'SubSecTimeOriginal',
    37522: 'SubSecTimeDigitized', 40962: 'PixelXDimension', 40963: 'PixelYDimension',
    41728: 'FileSource', 41729: 'SceneType', 41986: 'ExposureMode',
    41987: 'WhiteBalance', 41990: 'SceneCaptureType', 42016: 'ImageUniqueID',
    42033: 'BodySerialNumber', 42035: 'LensMake', 42036: 'LensModel',
    42037: 'LensSerialNumber', 50708: 'UniqueCameraModel', 50735: 'CameraSerialNumber'
  };
  var GPS_TAGS = {
    0: 'GPSVersionID', 1: 'GPSLatitudeRef', 2: 'GPSLatitude', 3: 'GPSLongitudeRef',
    4: 'GPSLongitude', 5: 'GPSAltitudeRef', 6: 'GPSAltitude', 7: 'GPSTimeStamp',
    8: 'GPSSatellites', 9: 'GPSStatus', 10: 'GPSMeasureMode', 11: 'GPSDOP',
    12: 'GPSSpeedRef', 13: 'GPSSpeed', 16: 'GPSImgDirectionRef', 17: 'GPSImgDirection',
    18: 'GPSMapDatum', 29: 'GPSDateStamp', 31: 'GPSHPositioningError'
  };
  var STRUCTURAL_TAGS = {
    256: 1, 257: 1, 258: 1, 259: 1, 262: 1, 273: 1, 277: 1, 278: 1, 279: 1,
    284: 1, 317: 1, 320: 1, 322: 1, 323: 1, 324: 1, 325: 1, 338: 1, 339: 1,
    274: 1, 282: 1, 283: 1, 296: 1, 513: 1, 514: 1, 512: 1, 517: 1, 518: 1,
    519: 1, 520: 1, 521: 1, 529: 1, 530: 1, 531: 1, 532: 1, 33421: 1, 33422: 1,
    36864: 1, 37121: 1, 40960: 1, 40961: 1, 0: 0,
    254: 1, 255: 1, 266: 1, 292: 1, 293: 1, 297: 1, 301: 1, 318: 1, 319: 1,
    332: 1, 334: 1, 336: 1, 340: 1, 341: 1, 347: 1
  };
  var KEEP_TIFF = {
    256: 1, 257: 1, 258: 1, 259: 1, 262: 1, 273: 1, 277: 1, 278: 1, 279: 1,
    284: 1, 317: 1, 320: 1, 322: 1, 323: 1, 324: 1, 325: 1, 338: 1, 339: 1,
    274: 1, 282: 1, 283: 1, 296: 1, 513: 1, 514: 1, 512: 1, 517: 1, 518: 1,
    529: 1, 530: 1, 531: 1, 532: 1, 33421: 1, 33422: 1,
    /* Needed to decode or order the picture, and carry no descriptive text:
       subfile type, fill order, CCITT T4/T6 options, page number, transfer function,
       white point, primaries, ink set, ink count, dot range, sample min/max, JPEG tables.
       Dropping fill order, the T4/T6 options, or JPEGTables leaves a file that no longer decodes. */
    254: 1, 255: 1, 266: 1, 292: 1, 293: 1, 297: 1, 301: 1, 318: 1, 319: 1,
    332: 1, 334: 1, 336: 1, 340: 1, 341: 1, 347: 1
  };

  function typeSize(type) {
    return ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 })[type] || 0;
  }

  function tiffView(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  function readTiffHeader(bytes, base) {
    if (base + 8 > bytes.length) return null;
    var endian = ascii(bytes, base, 2);
    if (endian !== 'II' && endian !== 'MM') return null;
    var le = endian === 'II';
    var view = tiffView(bytes);
    if (view.getUint16(base + 2, le) !== 42) return null;
    return { endian: endian, le: le, view: view, first: view.getUint32(base + 4, le) };
  }

  function readInlineOrPointed(bytes, hdr, base, type, count, valueOff) {
    var sz = typeSize(type) * count;
    if (!sz || sz < 0 || sz > 50 * 1024 * 1024) return null;
    if (sz <= 4) return bytes.slice(valueOff, valueOff + sz);
    var off = hdr.view.getUint32(valueOff, hdr.le);
    var start = base + off;
    if (start < 0 || start + sz > bytes.length) return null;
    return bytes.slice(start, start + sz);
  }

  function readNumbers(data, le, type, count) {
    if (!data) return [];
    var view = tiffView(data);
    var out = [];
    var i;
    var size = typeSize(type);
    /* Never read past the bytes that were actually fetched. */
    if (size && count > Math.floor(data.length / size)) count = Math.floor(data.length / size);
    if (type === 1 || type === 7) {
      for (i = 0; i < count; i++) out.push(data[i]);
    } else if (type === 6) {
      for (i = 0; i < count; i++) out.push(view.getInt8(i));
    } else if (type === 3) {
      for (i = 0; i < count; i++) out.push(view.getUint16(i * 2, le));
    } else if (type === 8) {
      for (i = 0; i < count; i++) out.push(view.getInt16(i * 2, le));
    } else if (type === 4 || type === 13) {
      for (i = 0; i < count; i++) out.push(view.getUint32(i * 4, le));
    } else if (type === 9) {
      for (i = 0; i < count; i++) out.push(view.getInt32(i * 4, le));
    } else if (type === 5) {
      for (i = 0; i < count; i++) {
        var n = view.getUint32(i * 8, le);
        var d = view.getUint32(i * 8 + 4, le) || 1;
        out.push(n / d);
      }
    } else if (type === 10) {
      for (i = 0; i < count; i++) {
        var sn = view.getInt32(i * 8, le);
        var sd = view.getInt32(i * 8 + 4, le) || 1;
        out.push(sn / sd);
      }
    }
    return out;
  }

  function asciiFrom(data) {
    if (!data) return '';
    var s = latin1(data).replace(/\u0000+$/g, '').replace(/\u0000/g, ' ').trim();
    if (/^[\x09\x0a\x0d\x20-\x7e]*$/.test(s)) return s;
    var printable = '';
    for (var i = 0; i < data.length && printable.length < 80; i++) {
      var c = data[i];
      if (c === 0) break;
      printable += (c >= 32 && c < 127) ? String.fromCharCode(c) : '.';
    }
    return printable || ('(' + data.length + ' bytes)');
  }

  function formatNumbers(tag, group, nums) {
    if ((tag === 2 || tag === 4 || tag === 20 || tag === 22) && group === 'GPS' && nums.length >= 3) {
      var dec = nums[0] + nums[1] / 60 + nums[2] / 3600;
      return nums[0] + ' deg ' + nums[1] + "' " + nums[2] + '" (' + dec.toFixed(5) + ' deg)';
    }
    if (nums.length > 8) return nums.slice(0, 8).join(', ') + '… (' + nums.length + ')';
    return nums.map(function (n) {
      if (typeof n === 'number' && !isFinite(n)) return String(n);
      if (typeof n === 'number' && Math.abs(n) >= 1 && Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
      if (typeof n === 'number') return String(Math.round(n * 100000) / 100000);
      return String(n);
    }).join(', ');
  }

  function tagLabel(tag, group) {
    if (group === 'GPS' && GPS_TAGS[tag]) return GPS_TAGS[tag];
    if (TIFF_TAGS[tag]) return TIFF_TAGS[tag];
    return 'Tag' + tag;
  }

  function parseTiffMetadata(bytes, base, source) {
    var items = [];
    var hdr = readTiffHeader(bytes, base || 0);
    if (!hdr) return items;
    base = base || 0;
    var seen = Object.create(null);

    function walk(offset, group, depth) {
      if (depth > 6 || !offset || seen[offset]) return;
      seen[offset] = 1;
      var off = base + offset;
      if (off + 2 > bytes.length) return;
      var count = hdr.view.getUint16(off, hdr.le);
      if (count > 2000 || off + 2 + count * 12 + 4 > bytes.length) return;
      for (var i = 0; i < count; i++) {
        var e = off + 2 + i * 12;
        var tag = hdr.view.getUint16(e, hdr.le);
        var type = hdr.view.getUint16(e + 2, hdr.le);
        var cnt = hdr.view.getUint32(e + 4, hdr.le);
        if (tag === 34665) {
          var ex = readNumbers(readInlineOrPointed(bytes, hdr, base, type, cnt, e + 8), hdr.le, type, cnt);
          if (ex.length) walk(ex[0], 'Exif', depth + 1);
          continue;
        }
        if (tag === 34853) {
          var gp = readNumbers(readInlineOrPointed(bytes, hdr, base, type, cnt, e + 8), hdr.le, type, cnt);
          if (gp.length) walk(gp[0], 'GPS', depth + 1);
          continue;
        }
        if (tag === 700) {
          var xmp = readInlineOrPointed(bytes, hdr, base, type, cnt, e + 8);
          if (xmp) items.push.apply(items, parseXmp(xmp, source || 'TIFF XMP'));
          continue;
        }
        if (tag === 347 && group !== 'GPS') {
          /* JPEGTables: a JPEG stream of its own. Report what rides in it. */
          var jt = readInlineOrPointed(bytes, hdr, base, type, cnt, e + 8);
          try {
            if (jt && jt[0] === 0xff && jt[1] === 0xd8) {
              scanJpeg(jt).forEach(function (found) { found.source = 'TIFF JPEGTables → ' + found.source; items.push(found); });
            }
          } catch (err) { /* not a readable JPEG stream, so nothing to list */ }
          continue;
        }
        if (STRUCTURAL_TAGS[tag] && group !== 'GPS') continue;
        if (tag === 34665 || tag === 34853 || tag === 330) continue;
        var name = tagLabel(tag, group);
        var data = readInlineOrPointed(bytes, hdr, base, type, cnt, e + 8);
        var display;
        if (tag === 37510 && data && data.length > 8) {
          display = asciiFrom(data.subarray(8));
        } else if (tag === 37500) {
          display = '(' + (data ? data.length : cnt) + ' bytes)';
        } else if (type === 2) {
          display = asciiFrom(data);
        } else if (type === 1 && tag === 0 && group === 'GPS') {
          display = data ? Array.prototype.join.call(data, '.') : '';
        } else if (type === 1 || type === 3 || type === 4 || type === 5 || type === 6 || type === 8 || type === 9 || type === 10) {
          var nums = readNumbers(data, hdr.le, type, cnt);
          display = formatNumbers(tag, group, nums);
        } else if (type === 7) {
          display = data && data.length <= 16 ? asciiFrom(data) : ('(' + (data ? data.length : 0) + ' bytes)');
          if (tag === 1 || tag === 3) display = asciiFrom(data);
        } else {
          display = data ? ('(' + data.length + ' bytes)') : '';
        }
        if (display) items.push(item(name, display, group, source || 'TIFF'));
      }
      var next = hdr.view.getUint32(off + 2 + count * 12, hdr.le);
      /* Follow the whole page chain, not just the first three directories.
         A multi-page TIFF can carry tags on any page. */
      var page = /^IFD(\d+)$/.exec(group);
      if (page && next && Number(page[1]) < 255) walk(next, 'IFD' + (Number(page[1]) + 1), depth);
    }

    walk(hdr.first, 'IFD0', 0);
    return items;
  }

  /* The smallest EXIF block there is: one directory with the orientation tag
     and nothing else. Written when the caller asks to keep the orientation. */
  function orientationTiff(value) {
    return Uint8Array.of(0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, value, 0, 0, 0, 0, 0, 0, 0);
  }
  /* The orientation value when the block is exactly that, and 0 otherwise.
     Only this exact block is passed over by the scan. */
  function orientationOnly(tiff) {
    if (!tiff || tiff.length !== 26) return 0;
    var want = orientationTiff(tiff[18]);
    for (var i = 0; i < 26; i++) if (tiff[i] !== want[i]) return 0;
    return tiff[18] >= 1 && tiff[18] <= 8 ? tiff[18] : 0;
  }
  function orientationItem(value, group, source) {
    return item('Orientation', 'Orientation flag only (value ' + value + '). Kept on request.', group, source, { structural: true });
  }
  var KEPT_ORIENTATION = 'Kept the orientation flag (value %) so the picture still displays the right way up. Nothing else from the EXIF block was kept.';

  function stripJpegBlob(blob) {
    try {
      if (blob && blob.length > 4 && blob[0] === 0xff && blob[1] === 0xd8) return stripJpeg(blob).bytes;
    } catch (e) { /* keep original blob */ }
    return blob;
  }

  function rebuildTiff(bytes) {
    var hdr = readTiffHeader(bytes, 0);
    if (!hdr) {
      var magic = bytes.length >= 4 ? u16be(bytes, 2) : 0;
      if (magic === 43 || (bytes[0] === 0x49 && bytes[2] === 0x2b) || (bytes[0] === 0x4d && bytes[3] === 0x2b)) {
        throw new Error('BigTIFF is not supported. The file was not modified.');
      }
      throw new Error('Not a baseline TIFF. The file was not modified.');
    }
    var pages = [];
    var seen = Object.create(null);
    var off = hdr.first;
    var MAX_PAGES = 4096;
    while (off && !seen[off]) {
      /* Refuse rather than quietly hand back a document with pages missing. */
      if (pages.length >= MAX_PAGES) throw new Error('TIFF has more than ' + MAX_PAGES + ' pages.');
      seen[off] = 1;
      /* A directory that runs past the end of the file used to end the walk in
         silence, and the pages after it were left out of the output. */
      if (off + 2 > bytes.length) throw new Error('TIFF directory for page ' + (pages.length + 1) + ' starts past the end of the file.');
      var count = hdr.view.getUint16(off, hdr.le);
      if (count > 4000 || off + 2 + count * 12 + 4 > bytes.length) throw new Error('TIFF directory for page ' + (pages.length + 1) + ' runs past the end of the file.');
      var entries = [];
      var compression = 1;
      for (var i = 0; i < count; i++) {
        var e = off + 2 + i * 12;
        var tag = hdr.view.getUint16(e, hdr.le);
        var type = hdr.view.getUint16(e + 2, hdr.le);
        var cnt = hdr.view.getUint32(e + 4, hdr.le);
        if (tag === 330 || tag === 50706) {
          /* SubIFDs hold the real picture in DNG and most camera raw files.
             A rebuild from the top-level directories would keep only the preview. */
          throw new Error('TIFF uses SubIFDs (DNG and camera raw files do). Rebuilding it would drop image data.');
        }
        if (tag === 519 || tag === 520 || tag === 521) {
          throw new Error('Old-style JPEG-in-TIFF (separate table offsets) is not supported.');
        }
        var data = readInlineOrPointed(bytes, hdr, 0, type, cnt, e + 8);
        var nums = readNumbers(data, hdr.le, type, cnt);
        if (tag === 259 && nums.length) compression = nums[0];
        entries.push({
          tag: tag, type: type, count: cnt, data: data, nums: nums,
          inline4: bytes.slice(e + 8, e + 12)
        });
      }
      var next = hdr.view.getUint32(off + 2 + count * 12, hdr.le);
      pages.push({ entries: entries, next: next, compression: compression });
      off = next;
    }
    if (!pages.length) throw new Error('TIFF has no image file directory.');

    function entry(page, tag) {
      for (var i = 0; i < page.entries.length; i++) if (page.entries[i].tag === tag) return page.entries[i];
      return null;
    }

    var prepared = [];
    for (var p = 0; p < pages.length; p++) {
      var page = pages[p];
      var strips = entry(page, 273) || entry(page, 324);
      var counts = entry(page, 279) || entry(page, 325);
      var jpegOff = entry(page, 513);
      var blobs = [];
      var isJpeg = page.compression === 6 || page.compression === 7;
      if (strips) {
        /* Offsets without matching byte counts used to become zero-length strips. */
        if (!strips.nums.length || !counts || counts.nums.length !== strips.nums.length || strips.nums.length !== strips.count) {
          throw new Error('TIFF strip or tile offsets and byte counts do not match on page ' + (p + 1) + '.');
        }
        for (var s = 0; s < strips.nums.length; s++) {
          var start = strips.nums[s];
          var len = counts.nums[s];
          if (start + len > bytes.length) throw new Error('TIFF strip extends past the end of the file.');
          var blob = bytes.slice(start, start + len);
          /* Only JPEG-compressed data is a JPEG. Raw pixels can start with FF D8 too. */
          if (isJpeg) blob = stripJpegBlob(blob);
          blobs.push(blob);
        }
      } else if (jpegOff && jpegOff.nums && jpegOff.nums.length) {
        var jlenE = entry(page, 514);
        var jstart = jpegOff.nums[0];
        var jlen = jlenE && jlenE.nums.length ? jlenE.nums[0] : 0;
        if (!jlen) throw new Error('TIFF JPEG data has no length on page ' + (p + 1) + '.');
        if (jstart + jlen > bytes.length) throw new Error('TIFF JPEG blob extends past the end of the file.');
        blobs.push(stripJpegBlob(bytes.slice(jstart, jstart + jlen)));
      }
      /* A page this code cannot carry over is a reason to stop, not a page to drop. */
      if (!blobs.length) throw new Error('TIFF page ' + (p + 1) + ' has no image data this tool can copy.');
      var kept = [];
      for (var k = 0; k < page.entries.length; k++) {
        var ent = page.entries[k];
        if (!KEEP_TIFF[ent.tag]) continue;
        if (ent.tag === 273 || ent.tag === 324 || ent.tag === 279 || ent.tag === 325 || ent.tag === 513 || ent.tag === 514) continue;
        if (!ent.data) continue;
        var keptData = ent.data;
        /* JPEGTables is a JPEG stream with tables only. It can still carry
           comment and application segments, so it goes through the JPEG stripper. */
        if (ent.tag === 347) keptData = stripJpegBlob(ent.data);
        kept.push({ tag: ent.tag, type: ent.type, count: keptData.length === ent.data.length ? ent.count : keptData.length, data: keptData });
      }
      var role = (strips && strips.tag === 324) ? 324 : (strips ? strips.tag : 513);
      if (role === 273 || role === 324) {
        kept.push({ tag: role, type: 4, count: blobs.length, data: null, kind: 'offsets' });
        kept.push({ tag: role === 273 ? 279 : 325, type: 4, count: blobs.length, data: null, kind: 'counts', blobs: blobs });
      } else {
        kept.push({ tag: 513, type: 4, count: 1, data: null, kind: 'jpegOff' });
        kept.push({ tag: 514, type: 4, count: 1, data: null, kind: 'jpegLen', blobs: blobs });
      }
      kept.sort(function (a, b) { return a.tag - b.tag; });
      prepared.push({ kept: kept, blobs: blobs });
    }
    if (!prepared.length) throw new Error('TIFF image data was not found, so the file was not modified.');

    var le = hdr.le;
    var cursor = 8;
    var layouts = [];
    for (var pi = 0; pi < prepared.length; pi++) {
      var prep = prepared[pi];
      var n = prep.kept.length;
      var ifdPos = cursor;
      cursor += 2 + n * 12 + 4;
      var extras = [];
      for (var ei = 0; ei < prep.kept.length; ei++) {
        var ke = prep.kept[ei];
        var sz = ke.data ? ke.data.length : 0;
        if (ke.kind === 'offsets' && ke.count > 1) sz = ke.count * 4;
        if (ke.kind === 'counts' && ke.count > 1) sz = ke.count * 4;
        if (sz > 4) {
          if (cursor & 1) cursor++;
          extras.push({ index: ei, pos: cursor, size: sz });
          cursor += sz;
        }
      }
      var blobPos = [];
      for (var bi = 0; bi < prep.blobs.length; bi++) {
        if (cursor & 1) cursor++;
        blobPos.push(cursor);
        cursor += prep.blobs[bi].length;
      }
      layouts.push({ ifdPos: ifdPos, extras: extras, blobPos: blobPos, prep: prep });
    }

    var out = new Uint8Array(cursor);
    var view = new DataView(out.buffer);
    out[0] = le ? 0x49 : 0x4d;
    out[1] = le ? 0x49 : 0x4d;
    view.setUint16(2, 42, le);
    view.setUint32(4, layouts[0].ifdPos, le);

    function writeNumbersAt(pos, type, count, nums) {
      var i;
      if (count === 1 && type === 4 && typeSize(4) * count <= 4) {
        view.setUint32(pos, nums[0], le);
        return;
      }
      if (count === 1 && type === 3) {
        view.setUint16(pos, nums[0], le);
        return;
      }
      for (i = 0; i < nums.length; i++) {
        if (type === 3) view.setUint16(pos + i * 2, nums[i], le);
        else view.setUint32(pos + i * 4, nums[i], le);
      }
    }

    for (var li = 0; li < layouts.length; li++) {
      var L = layouts[li];
      var kept = L.prep.kept;
      view.setUint16(L.ifdPos, kept.length, le);
      var next = li + 1 < layouts.length ? layouts[li + 1].ifdPos : 0;
      for (var ti = 0; ti < kept.length; ti++) {
        var ent2 = kept[ti];
        var ep = L.ifdPos + 2 + ti * 12;
        view.setUint16(ep, ent2.tag, le);
        view.setUint16(ep + 2, ent2.type, le);
        view.setUint32(ep + 4, ent2.count, le);
        var extra = null;
        for (var xi = 0; xi < L.extras.length; xi++) if (L.extras[xi].index === ti) extra = L.extras[xi];
        if (ent2.kind === 'offsets' || ent2.kind === 'jpegOff') {
          if (ent2.count === 1) view.setUint32(ep + 8, L.blobPos[0], le);
          else {
            view.setUint32(ep + 8, extra.pos, le);
            for (var oi = 0; oi < L.blobPos.length; oi++) view.setUint32(extra.pos + oi * 4, L.blobPos[oi], le);
          }
        } else if (ent2.kind === 'counts' || ent2.kind === 'jpegLen') {
          var lens = L.prep.blobs.map(function (b) { return b.length; });
          if (ent2.count === 1) view.setUint32(ep + 8, lens[0], le);
          else {
            view.setUint32(ep + 8, extra.pos, le);
            for (var ci = 0; ci < lens.length; ci++) view.setUint32(extra.pos + ci * 4, lens[ci], le);
          }
        } else if (ent2.data.length <= 4) {
          out.set(ent2.data, ep + 8);
        } else {
          view.setUint32(ep + 8, extra.pos, le);
          out.set(ent2.data, extra.pos);
        }
      }
      view.setUint32(L.ifdPos + 2 + kept.length * 12, next, le);
      for (var bbi = 0; bbi < L.prep.blobs.length; bbi++) out.set(L.prep.blobs[bbi], L.blobPos[bbi]);
    }
    return out;
  }

  /* ------------------------------------------------------------------ JPEG */

  function jpegMarkerName(marker, payload) {
    if (marker === 0xfe) return 'JPEG comment';
    if (marker === 0xe0) return 'JFIF APP0';
    if (marker === 0xe1) {
      if (ascii(payload, 0, 6) === 'Exif\x00\x00') return 'EXIF APP1';
      if (ascii(payload, 0, 29) === 'http://ns.adobe.com/xap/1.0/\x00') return 'XMP APP1';
      return 'APP1';
    }
    if (marker === 0xe2) {
      if (ascii(payload, 0, 12) === 'ICC_PROFILE\x00') return 'ICC APP2';
      if (ascii(payload, 0, 4) === 'MPF\x00') return 'MPF APP2';
      return 'APP2';
    }
    if (marker >= 0xe0 && marker <= 0xef) return 'APP' + (marker - 0xe0);
    return 'marker ' + marker.toString(16);
  }

  /* Segments that are part of the picture: frames, tables, restart interval,
     and the JPEG-LS pair. Any other marker is a place to put data that no
     decoder needs, so it is removed and reported like an APP segment. */
  function jpegIsPicture(marker) {
    return (marker >= 0xc0 && marker <= 0xcf) || (marker >= 0xda && marker <= 0xdf) || marker === 0xf7 || marker === 0xf8;
  }
  /* The Adobe color marker is 12 bytes. Anything after them is not color data. */
  var ADOBE_APP14 = 12;

  function dropJpegMarker(marker, payload) {
    if (marker === 0xee && ascii(payload, 0, 5) === 'Adobe') return null;
    if (marker === 0xfe) return 'Removed JPEG comment';
    if (marker >= 0xe0 && marker <= 0xef) return 'Removed ' + jpegMarkerName(marker, payload);
    if (!jpegIsPicture(marker)) return 'Removed unrecognized JPEG ' + jpegMarkerName(marker, payload);
    return null;
  }

  function scanJpeg(bytes) {
    var items = [];
    var end = walkJpeg(bytes, function (marker, payload) {
      if (marker === 0xfe) {
        items.push(item('Comment', asciiFrom(payload), 'JPEG', 'JPEG COM'));
      } else if (marker === 0xe1 && ascii(payload, 0, 6) === 'Exif\x00\x00' && orientationOnly(payload.subarray(6))) {
        items.push(orientationItem(orientationOnly(payload.subarray(6)), 'JPEG', 'JPEG APP1 EXIF'));
      } else if (marker === 0xe1 && ascii(payload, 0, 6) === 'Exif\x00\x00') {
        var exif = parseTiffMetadata(payload, 6, 'JPEG APP1 EXIF');
        if (exif.length) items.push.apply(items, exif);
        else items.push(item('EXIF', 'EXIF segment (' + payload.length + ' bytes)', 'JPEG', 'JPEG APP1 EXIF'));
      } else if (marker === 0xe1 && ascii(payload, 0, 29) === 'http://ns.adobe.com/xap/1.0/\x00') {
        var xmp = parseXmp(payload.subarray(29), 'JPEG APP1 XMP');
        if (xmp.length) items.push.apply(items, xmp);
        else items.push(item('XMP', 'XMP segment (' + payload.length + ' bytes)', 'JPEG', 'JPEG APP1 XMP'));
      } else if (marker === 0xed && ascii(payload, 0, 14) === 'Photoshop 3.0\x00') {
        var iptc = parseIptcFrom8bim(payload.subarray(14));
        if (iptc.length) items.push.apply(items, iptc);
        else items.push(item('Photoshop', 'Photoshop resource segment (' + payload.length + ' bytes)', 'JPEG', 'JPEG APP13'));
      } else if (marker === 0xe2 && ascii(payload, 0, 4) === 'MPF\x00') {
        items.push(item('MPF', 'Multi-Picture Format segment', 'JPEG', 'JPEG APP2'));
      } else if (marker === 0xe2 && ascii(payload, 0, 12) === 'ICC_PROFILE\x00') {
        items.push(item('ICC profile', 'Color profile segment', 'JPEG', 'JPEG APP2'));
      } else if (marker === 0xe0 && ascii(payload, 0, 5) === 'JFIF\x00') {
        /* Plain JFIF header: density only. Not listed. */
      } else if (marker === 0xee && ascii(payload, 0, 5) === 'Adobe') {
        /* Color transform marker. Kept by the stripper on purpose. */
        if (payload.length > ADOBE_APP14) items.push(item('Adobe APP14', (payload.length - ADOBE_APP14) + ' extra bytes after the color marker', 'JPEG', 'JPEG APP14'));
      } else if (marker >= 0xe0 && marker <= 0xef) {
        /* Everything else the stripper removes is listed too, so the report
           and the re-scan cover the same set: JFXX thumbnails, extended XMP,
           FlashPix, JUMBF / C2PA, maker segments. */
        items.push(item(jpegMarkerName(marker, payload), 'Application segment (' + payload.length + ' bytes)', 'JPEG', 'JPEG APP' + (marker - 0xe0)));
      } else if (!jpegIsPicture(marker)) {
        items.push(item('Unrecognized JPEG ' + jpegMarkerName(marker, payload), 'Segment (' + payload.length + ' bytes)', 'JPEG', 'JPEG segment'));
      }
      return true;
    });
    if (end < bytes.length) {
      items.push(item('Trailing data', (bytes.length - end) + ' bytes after the end-of-image marker', 'JPEG', 'JPEG trailer'));
    }
    return items;
  }

  function exifOrientation(payload) {
    try {
      var hdr = readTiffHeader(payload, 6);
      if (!hdr) return 0;
      var off = 6 + hdr.first;
      if (off + 2 > payload.length) return 0;
      var count = hdr.view.getUint16(off, hdr.le);
      for (var i = 0; i < count; i++) {
        var e = off + 2 + i * 12;
        if (e + 12 > payload.length) return 0;
        if (hdr.view.getUint16(e, hdr.le) === 274) return hdr.view.getUint16(e + 8, hdr.le);
      }
    } catch (err) { /* not readable, so nothing to say about it */ }
    return 0;
  }

  function parseIptcFrom8bim(data) {
    var items = [];
    var i = 0;
    var names = {
      5: 'ObjectName', 25: 'Keywords', 80: 'By-line', 85: 'By-lineTitle', 90: 'City',
      92: 'SubLocation', 95: 'Province', 101: 'Country', 105: 'Headline',
      116: 'Copyright', 120: 'Caption', 122: 'CaptionWriter'
    };
    while (i + 8 <= data.length) {
      if (ascii(data, i, 4) !== '8BIM') break;
      var id = u16be(data, i + 4);
      var nameLen = data[i + 6];
      var nameSize = nameLen + 1;
      if (nameSize % 2) nameSize++;
      var p = i + 6 + nameSize;
      if (p + 4 > data.length) break;
      var size = u32be(data, p);
      var body = data.subarray(p + 4, Math.min(data.length, p + 4 + size));
      if (id === 0x0404) {
        var q = 0;
        while (q + 5 <= body.length) {
          if (body[q] !== 0x1c) { q++; continue; }
          var rec = body[q + 1];
          var ds = body[q + 2];
          var len = u16be(body, q + 3);
          if (len & 0x8000) break;
          var text = latin1(body.subarray(q + 5, q + 5 + len)).replace(/\u0000/g, '').trim();
          if (rec === 2 && text) items.push(item(names[ds] || ('IPTC_' + ds), text, 'IPTC', 'JPEG APP13'));
          q += 5 + len;
        }
      }
      var padded = size + (size % 2);
      i = p + 4 + padded;
    }
    return items;
  }

  function walkJpeg(bytes, onSegment) {
    if (!(bytes[0] === 0xff && bytes[1] === 0xd8)) throw new Error('Not a JPEG.');
    var i = 2;
    var sawEoi = false;
    while (i < bytes.length) {
      if (bytes[i] !== 0xff) throw new Error('Lost JPEG marker sync.');
      i++;
      while (i < bytes.length && bytes[i] === 0xff) i++;
      if (i >= bytes.length) break;
      var marker = bytes[i++];
      if (marker === 0xd9 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        if (marker === 0xd9) { sawEoi = true; break; }
        continue;
      }
      if (i + 2 > bytes.length) throw new Error('Truncated JPEG segment.');
      var seglen = (bytes[i] << 8) | bytes[i + 1];
      if (seglen < 2 || i + seglen > bytes.length) throw new Error('Bad JPEG segment length.');
      var payload = bytes.subarray(i + 2, i + seglen);
      var cont = onSegment(marker, payload, i - 2, i + seglen);
      i += seglen;
      if (marker === 0xda) {
        while (i < bytes.length) {
          if (bytes[i] !== 0xff) { i++; continue; }
          var j = i + 1;
          while (j < bytes.length && bytes[j] === 0xff) j++;
          if (j >= bytes.length) { i = bytes.length; break; }
          var m = bytes[j];
          if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) { i = j + 1; continue; }
          break;
        }
        if (cont === false) break;
        continue;
      }
    }
    /* Where the picture ends. Anything after this offset is trailing data. */
    return sawEoi ? i : bytes.length;
  }

  function stripJpeg(bytes, keepOrientation) {
    if (!(bytes[0] === 0xff && bytes[1] === 0xd8)) throw new Error('Not a JPEG.');
    var parts = [bytes.subarray(0, 2)];
    var notes = [];
    var i = 2;
    var trailing = 0;
    var orientation = 0;
    while (i < bytes.length) {
      if (bytes[i] !== 0xff) throw new Error('Lost JPEG marker sync.');
      var markerStart = i;
      i++;
      while (i < bytes.length && bytes[i] === 0xff) i++;
      if (i >= bytes.length) break;
      var marker = bytes[i++];
      if (marker === 0xd9) {
        parts.push(bytes.subarray(markerStart, i));
        trailing = bytes.length - i;
        break;
      }
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        parts.push(bytes.subarray(markerStart, i));
        continue;
      }
      if (i + 2 > bytes.length) throw new Error('Truncated JPEG segment.');
      var seglen = (bytes[i] << 8) | bytes[i + 1];
      if (seglen < 2 || i + seglen > bytes.length) throw new Error('Bad JPEG segment length.');
      var segEnd = i + seglen;
      var payload = bytes.subarray(i + 2, segEnd);
      if (marker === 0xda) {
        parts.push(bytes.subarray(markerStart, segEnd));
        var ent = segEnd;
        i = segEnd;
        while (i < bytes.length) {
          if (bytes[i] !== 0xff) { i++; continue; }
          var j = i + 1;
          while (j < bytes.length && bytes[j] === 0xff) j++;
          if (j >= bytes.length) { i = bytes.length; break; }
          var m = bytes[j];
          if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) { i = j + 1; continue; }
          break;
        }
        parts.push(bytes.subarray(ent, i));
        continue;
      }
      var why = dropJpegMarker(marker, payload);
      if (why) notes.push(why);
      else if (marker === 0xee && payload.length > ADOBE_APP14) {
        parts.push(Uint8Array.of(0xff, 0xee, 0, ADOBE_APP14 + 2), payload.subarray(0, ADOBE_APP14));
        notes.push('Removed ' + (payload.length - ADOBE_APP14) + ' extra bytes from the Adobe color marker');
      } else parts.push(bytes.subarray(markerStart, segEnd));
      if (marker === 0xe1 && !orientation && ascii(payload, 0, 6) === 'Exif\x00\x00') orientation = exifOrientation(payload);
      i = segEnd;
    }
    if (!notes.length) notes.push('No JPEG metadata segments were present.');
    else if (notes.some(function (n) { return n.indexOf('ICC') >= 0; })) notes.push('The ICC profile was removed. Colors may shift.');
    if (orientation > 1 && orientation <= 8 && keepOrientation) {
      parts.splice(1, 0, Uint8Array.of(0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0), orientationTiff(orientation));
      notes.push(KEPT_ORIENTATION.replace('%', orientation));
    } else if (orientation > 1 && orientation <= 8) {
      notes.push('The EXIF orientation flag (value ' + orientation + ') went with the EXIF segment. The pixels were not rotated, so the picture may now display sideways or mirrored.');
    }
    if (trailing > 0) {
      notes.push('Removed ' + trailing + ' bytes that followed the end-of-image marker (for example a second embedded picture or a motion-photo video).');
    }
    return { bytes: concat(parts), notes: notes };
  }

  /* ------------------------------------------------------------------ PNG */

  /* acTL / fcTL / fdAT are the animation in an APNG. Without them the file
     silently becomes a still. mDCV / cLLI are HDR rendering parameters. */
  var PNG_KEEP = {
    IHDR: 1, PLTE: 1, IDAT: 1, IEND: 1, tRNS: 1, gAMA: 1, cHRM: 1, sRGB: 1, bKGD: 1, sBIT: 1, pHYs: 1, cICP: 1,
    acTL: 1, fcTL: 1, fdAT: 1, mDCV: 1, cLLI: 1
  };
  var PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  function walkPng(bytes, fn) {
    if (!startsWith(bytes, PNG_SIG)) throw new Error('Not a PNG.');
    var i = 8;
    var ended = false;
    while (i + 12 <= bytes.length) {
      var len = u32be(bytes, i);
      var type = ascii(bytes, i + 4, 4);
      if (i + 12 + len > bytes.length) throw new Error('Truncated PNG chunk.');
      var data = bytes.subarray(i + 8, i + 8 + len);
      var whole = bytes.subarray(i, i + 12 + len);
      fn(type, data, whole);
      i += 12 + len;
      if (type === 'IEND') { ended = true; break; }
    }
    /* Offset just past IEND. Bytes after it are not part of the picture. */
    return ended ? i : bytes.length;
  }

  async function scanPngFull(bytes) {
    var items = [];
    var jobs = [];
    var pngEnd = walkPng(bytes, function (type, data) {
      if (type === 'tEXt') {
        var z = indexOfBytes(data, [0]);
        var key = latin1(data.subarray(0, z < 0 ? data.length : z));
        var val = z < 0 ? '' : latin1(data.subarray(z + 1));
        if (/xmp|XML:com\.adobe/i.test(key)) items.push.apply(items, parseXmp(val, 'PNG tEXt'));
        else if (val.trim()) items.push(item(key || 'tEXt', val.trim(), 'PNG', 'PNG tEXt'));
      } else if (type === 'zTXt') {
        jobs.push({ type: type, data: data });
      } else if (type === 'iTXt') {
        jobs.push({ type: type, data: data });
      } else if (type === 'eXIf' && orientationOnly(data)) {
        items.push(orientationItem(orientationOnly(data), 'PNG', 'PNG eXIf'));
      } else if (type === 'eXIf') {
        items.push.apply(items, parseTiffMetadata(data, 0, 'PNG eXIf'));
      } else if (type === 'tIME' && data.length >= 7) {
        items.push(item('tIME', u16be(data, 0) + '-' + data[2] + '-' + data[3] + ' ' + data[4] + ':' + data[5] + ':' + data[6], 'PNG', 'PNG tIME'));
      } else if (!PNG_KEEP[type]) {
        items.push(item(type, 'Metadata chunk (' + data.length + ' bytes)', 'PNG', 'PNG chunk'));
      }
    });
    if (pngEnd < bytes.length) {
      items.push(item('Trailing data', (bytes.length - pngEnd) + ' bytes after the IEND chunk', 'PNG', 'PNG trailer'));
    }
    /* Text chunks are small. Anything that inflates past this is not a caption. */
    var TEXT_LIMIT = 16 * 1024 * 1024;
    for (var i = 0; i < jobs.length; i++) {
      var job = jobs[i];
      try {
        if (job.type === 'zTXt') {
          var z0 = indexOfBytes(job.data, [0]);
          if (z0 < 0) throw new Error('zTXt chunk has no keyword terminator.');
          var keyz = latin1(job.data.subarray(0, z0));
          var inflated = await inflate(job.data.subarray(z0 + 2), 'deflate', TEXT_LIMIT);
          var text = new TextDecoder().decode(inflated);
          if (/xmp/i.test(keyz)) items.push.apply(items, parseXmp(text, 'PNG zTXt'));
          else items.push(item(keyz || 'zTXt', text.trim(), 'PNG', 'PNG zTXt'));
        } else {
          var p = 0;
          var keyi = readCString(job.data, p); p = keyi.end;
          p += 2;
          var lang = readCString(job.data, p); p = lang.end;
          var trans = readCString(job.data, p); p = trans.end;
          var rest = job.data.subarray(p);
          var body = job.data[keyi.end] ? new TextDecoder().decode(await inflate(rest, 'deflate', TEXT_LIMIT)) : new TextDecoder().decode(rest);
          if (/xmp|XML/i.test(keyi.s)) items.push.apply(items, parseXmp(body, 'PNG iTXt'));
          else if (body.trim()) items.push(item(keyi.s || 'iTXt', body.trim(), 'PNG', 'PNG iTXt'));
        }
      } catch (e) {
        items.push(item(job.type, 'Unreadable text chunk', 'PNG', 'PNG ' + job.type));
      }
    }
    return items;
  }

  function readCString(data, p) {
    var s = '';
    while (p < data.length && data[p] !== 0) { s += String.fromCharCode(data[p]); p++; }
    return { s: s, end: p + 1 };
  }

  function stripPng(bytes, keepOrientation) {
    var parts = [bytes.subarray(0, 8)];
    var notes = [];
    var orientation = 0;
    var end = walkPng(bytes, function (type, data, whole) {
      if (PNG_KEEP[type]) parts.push(whole);
      else {
        notes.push('Removed PNG ' + type + ' chunk');
        /* eXIf holds a bare TIFF block. exifOrientation expects the six-byte
           JPEG prefix in front of it. */
        if (type === 'eXIf' && !orientation) orientation = exifOrientation(concat([new Uint8Array(6), data]));
      }
    });
    if (orientation > 1 && orientation <= 8 && keepOrientation && parts.length > 1) {
      var body = concat([Uint8Array.of(0x65, 0x58, 0x49, 0x66), orientationTiff(orientation)]);
      var chunk = new Uint8Array(12 + 26);
      setU32be(chunk, 0, 26);
      chunk.set(body, 4);
      setU32be(chunk, 34, crc32(body));
      /* Right after IHDR, which is always the first chunk kept. */
      parts.splice(2, 0, chunk);
      notes.push(KEPT_ORIENTATION.replace('%', orientation));
    } else if (orientation > 1 && orientation <= 8) {
      notes.push('The EXIF orientation flag (value ' + orientation + ') went with the EXIF chunk. The pixels were not rotated, so the picture may now display sideways or mirrored.');
    }
    if (!notes.length) notes.push('No PNG metadata chunks were present.');
    if (notes.some(function (n) { return n.indexOf('iCCP') >= 0; })) notes.push('The ICC profile was removed. Colors may shift.');
    if (end < bytes.length) notes.push('Removed ' + (bytes.length - end) + ' bytes that followed the IEND chunk.');
    return { bytes: concat(parts), notes: notes };
  }

  /* ------------------------------------------------------------------ WebP */

  /* The chunks the WebP container defines for picture data. Everything else goes. */
  var WEBP_KEEP = { 'VP8 ': 1, 'VP8L': 1, 'VP8X': 1, 'ALPH': 1, 'ANIM': 1, 'ANMF': 1 };

  /* An animation frame is a 16-byte header and then its own chunks. Only the
     picture chunks belong there. */
  var WEBP_FRAME_KEEP = { 'VP8 ': 1, 'VP8L': 1, 'ALPH': 1 };
  function webpFrame(data) {
    var parts = [data.subarray(0, 16)];
    var extra = [];
    var i = 16;
    while (i + 8 <= data.length) {
      var type = ascii(data, i, 4);
      var end = i + 8 + u32le(data, i + 4);
      if (end > data.length) throw new Error('Truncated WebP animation frame.');
      var padded = Math.min(data.length, end + ((end - i) & 1));
      if (WEBP_FRAME_KEEP[type]) parts.push(data.subarray(i, padded));
      else extra.push(type);
      i = padded;
    }
    if (i < data.length) extra.push('(trailing bytes)');
    return { bytes: concat(parts), extra: extra };
  }

  function webpChunkName(type) {
    return type.replace(/[^\x20-\x7e]/g, '?');
  }

  function walkWebp(bytes, fn, strict) {
    if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') throw new Error('Not a WebP.');
    var i = 12;
    var end = bytes.length;
    /* When rewriting, stop at the size the RIFF header declares. Bytes appended
       after the container are not chunks and are not copied. */
    var riff = u32le(bytes, 4);
    if (strict && riff >= 4 && 8 + riff < end) end = 8 + riff;
    while (i + 8 <= end) {
      var type = ascii(bytes, i, 4);
      var size = u32le(bytes, i + 4);
      if (i + 8 + size > end) {
        /* When rewriting, a chunk that runs past the end must not be dropped in silence:
           it may be the picture. */
        if (strict) throw new Error('Truncated WebP chunk.');
        break;
      }
      fn(type, bytes.subarray(i + 8, i + 8 + size));
      i += 8 + size + (size & 1);
    }
  }

  function scanWebp(bytes) {
    var items = [];
    walkWebp(bytes, function (type, data) {
      if (type === 'VP8X' && data.length > 10) items.push(item('VP8X', (data.length - 10) + ' extra bytes after the WebP header', 'WebP', 'WebP chunk'));
      else if (type === 'ANIM' && data.length > 6) items.push(item('ANIM', (data.length - 6) + ' extra bytes after the animation header', 'WebP', 'WebP chunk'));
      if (type === 'EXIF') {
        /* Some writers put the JPEG-style "Exif\0\0" prefix in front of the TIFF header. */
        var base = ascii(data, 0, 6) === 'Exif\x00\x00' ? 6 : 0;
        if (!base && orientationOnly(data)) { items.push(orientationItem(orientationOnly(data), 'WebP', 'WebP EXIF')); return; }
        var exif = parseTiffMetadata(data, base, 'WebP EXIF');
        if (exif.length) items.push.apply(items, exif);
        else items.push(item('EXIF', 'EXIF chunk (' + data.length + ' bytes)', 'WebP', 'WebP EXIF'));
      } else if (type === 'XMP ' || type === 'XMP\0') {
        var xmp = parseXmp(data, 'WebP XMP');
        if (xmp.length) items.push.apply(items, xmp);
        else items.push(item('XMP', 'XMP chunk (' + data.length + ' bytes)', 'WebP', 'WebP XMP'));
      } else if (type === 'ICCP') {
        items.push(item('ICC profile', 'Color profile chunk', 'WebP', 'WebP ICCP'));
      } else if (type === 'ANMF') {
        webpFrame(data).extra.forEach(function (t) {
          items.push(item(webpChunkName(t), 'Unrecognized chunk inside an animation frame', 'WebP', 'WebP frame'));
        });
      } else if (!WEBP_KEEP[type]) {
        items.push(item(webpChunkName(type), 'Unrecognized chunk (' + data.length + ' bytes)', 'WebP', 'WebP chunk'));
      }
    });
    return items;
  }

  /* Size and alpha of a WebP that has no VP8X header chunk, read from the
     picture chunk. A file needs a VP8X chunk before it can carry EXIF. */
  function webpCanvas(chunks) {
    for (var i = 0; i < chunks.length; i++) {
      var d = chunks[i].data;
      if (chunks[i].type === 'VP8 ' && d.length >= 10 && d[3] === 0x9d && d[4] === 0x01 && d[5] === 0x2a) {
        return { width: u16le(d, 6) & 0x3fff, height: u16le(d, 8) & 0x3fff, alpha: false };
      }
      if (chunks[i].type === 'VP8L' && d.length >= 5 && d[0] === 0x2f) {
        var bits = u32le(d, 1);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, alpha: !!((bits >>> 28) & 1) };
      }
    }
    return null;
  }

  function stripWebp(bytes, keepOrientation) {
    var chunks = [];
    var notes = [];
    var orientation = 0;
    walkWebp(bytes, function (type, data) {
      if (type === 'EXIF') {
        notes.push('Removed WebP EXIF chunk');
        if (!orientation) orientation = exifOrientation(ascii(data, 0, 6) === 'Exif\x00\x00' ? data : concat([new Uint8Array(6), data]));
        return;
      }
      if (type === 'XMP ' || type === 'XMP\0') { notes.push('Removed WebP XMP chunk'); return; }
      if (type === 'ICCP') { notes.push('Removed WebP ICC profile. Colors may shift.'); return; }
      if (!WEBP_KEEP[type]) { notes.push('Removed unrecognized WebP chunk ' + webpChunkName(type)); return; }
      var copy = data.slice();
      if (type === 'ANMF') {
        var frame = webpFrame(data);
        copy = frame.bytes;
        frame.extra.forEach(function (t) { notes.push('Removed ' + webpChunkName(t) + ' from a WebP animation frame'); });
      }
      if (type === 'VP8X' && copy.length) {
        copy[0] = copy[0] & ~0x2c;
        /* The header chunk is ten bytes. Anything after them is not header data. */
        if (copy.length > 10) { copy = copy.slice(0, 10); notes.push('Removed extra bytes from the WebP header chunk'); }
      }
      if (type === 'ANIM' && copy.length > 6) { copy = copy.slice(0, 6); notes.push('Removed extra bytes from the WebP animation chunk'); }
      chunks.push({ type: type, data: copy });
    }, true);
    if (!chunks.some(function (c) { return c.type === 'VP8 ' || c.type === 'VP8L' || c.type === 'ANMF'; })) {
      throw new Error('WebP has no image data chunk.');
    }
    var keptOrientation = false;
    if (orientation > 1 && orientation <= 8 && keepOrientation) {
      var header = null;
      for (var hx = 0; hx < chunks.length; hx++) if (chunks[hx].type === 'VP8X' && chunks[hx].data.length >= 10) header = chunks[hx];
      if (!header) {
        var canvas = webpCanvas(chunks);
        if (canvas && canvas.width && canvas.height) {
          var vx = new Uint8Array(10);
          vx[0] = canvas.alpha ? 0x10 : 0;
          vx[4] = (canvas.width - 1) & 255; vx[5] = ((canvas.width - 1) >> 8) & 255; vx[6] = ((canvas.width - 1) >> 16) & 255;
          vx[7] = (canvas.height - 1) & 255; vx[8] = ((canvas.height - 1) >> 8) & 255; vx[9] = ((canvas.height - 1) >> 16) & 255;
          header = { type: 'VP8X', data: vx };
          chunks.unshift(header);
        }
      }
      if (header) {
        header.data[0] |= 0x08;
        chunks.push({ type: 'EXIF', data: orientationTiff(orientation) });
        keptOrientation = true;
      }
    }
    var parts = [new Uint8Array(12)];
    for (var i = 0; i < chunks.length; i++) {
      var h = new Uint8Array(8);
      var t = chunks[i].type;
      h[0] = t.charCodeAt(0); h[1] = t.charCodeAt(1); h[2] = t.charCodeAt(2); h[3] = t.charCodeAt(3);
      setU32le(h, 4, chunks[i].data.length);
      parts.push(h, chunks[i].data);
      if (chunks[i].data.length & 1) parts.push(new Uint8Array(1));
    }
    var out = concat(parts);
    out[0] = 0x52; out[1] = 0x49; out[2] = 0x46; out[3] = 0x46;
    setU32le(out, 4, out.length - 8);
    out[8] = 0x57; out[9] = 0x45; out[10] = 0x42; out[11] = 0x50;
    if (keptOrientation) notes.push(KEPT_ORIENTATION.replace('%', orientation));
    else if (orientation > 1 && orientation <= 8) {
      notes.push('The EXIF orientation flag (value ' + orientation + ') went with the EXIF chunk. The pixels were not rotated, so the picture may now display sideways or mirrored.');
    }
    if (!notes.length) notes.push('No WebP metadata chunks were present.');
    return { bytes: out, notes: notes };
  }

  /* ------------------------------------------------------------------ GIF */

  /* Loop extensions hold one or two short numeric blocks, and a graphic
     control block is 4 bytes. More than that is data riding along. */
  function gifLoopBlocks(blocks) {
    return blocks.filter(function (b) { return (b.length === 3 && b[0] === 1) || (b.length === 5 && b[0] === 2); });
  }
  function gifIsLoop(app) { return app === 'NETSCAPE2.0' || app.indexOf('ANIMEXTS') === 0; }

  function scanGif(bytes) {
    var items = [];
    var end = walkGif(bytes, function (kind, data, app, ext, blocks) {
      if (kind === 'comment') items.push(item('Comment', asciiFrom(data) || '(empty comment)', 'GIF', 'GIF comment'));
      else if (kind === 'app' && ascii(app, 0, 11) === 'XMP DataXMP') {
        var xmp = parseXmp(data, 'GIF XMP');
        if (xmp.length) items.push.apply(items, xmp);
        else items.push(item('XMP', 'XMP extension (' + data.length + ' bytes)', 'GIF', 'GIF XMP'));
      }
      else if (kind === 'app' && !gifIsLoop(ascii(app, 0, 11))) {
        items.push(item('Application', asciiFrom(app.subarray(0, 11)) || 'Application extension', 'GIF', 'GIF application'));
      }
      else if (kind === 'app' && gifLoopBlocks(blocks.slice(1)).length !== blocks.length - 1) {
        items.push(item('Application', 'Extra data in the loop extension', 'GIF', 'GIF application'));
      }
      else if (kind === 'other' && (ext !== 0xf9 || data.length > 4)) {
        items.push(item('Unrecognized extension', asciiFrom(data) || '(empty extension)', 'GIF', 'GIF extension ' + ext.toString(16)));
      }
      /* A plain text extension is a 12-byte grid header and then the text. */
      else if (kind === 'text') items.push(item('Plain text', asciiFrom(data.subarray(Math.min(12, data.length))) || '(plain text block)', 'GIF', 'GIF plain text'));
    });
    if (end < bytes.length) {
      items.push(item('Trailing data', (bytes.length - end) + ' bytes after the GIF trailer', 'GIF', 'GIF trailer'));
    }
    return items;
  }

  function walkGif(bytes, fn) {
    if (!(ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) throw new Error('Not a GIF.');
    var packed = bytes[10];
    var gct = (packed & 0x80) ? (3 * (1 << ((packed & 7) + 1))) : 0;
    var i = 13 + gct;
    while (i < bytes.length) {
      var b = bytes[i];
      if (b === 0x3b) return i + 1;
      if (b === 0x2c) {
        var ip = bytes[i + 9];
        var lct = (ip & 0x80) ? (3 * (1 << ((ip & 7) + 1))) : 0;
        i = i + 10 + lct;
        i++;
        while (i < bytes.length) {
          var n = bytes[i++];
          if (!n) break;
          i += n;
        }
        continue;
      }
      if (b === 0x21) {
        var ext = bytes[i + 1];
        i += 2;
        var app = null;
        if (ext === 0xff && bytes[i] === 11) {
          app = bytes.subarray(i + 1, i + 12);
        }
        var payload = [];
        while (i < bytes.length) {
          var sz = bytes[i++];
          if (!sz) break;
          payload.push(bytes.subarray(i, i + sz));
          i += sz;
        }
        var joined = concat(payload.length ? payload : [new Uint8Array(0)]);
        if (ext === 0xfe) fn('comment', joined, null, ext, payload);
        else if (ext === 0xff) fn('app', joined, app || new Uint8Array(0), ext, payload);
        else if (ext === 0x01) fn('text', joined, null, ext, payload);
        else fn('other', joined, null, ext, payload);
        continue;
      }
      throw new Error('Unexpected GIF block.');
    }
    return bytes.length;
  }

  function stripGif(bytes) {
    if (!(ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) throw new Error('Not a GIF.');
    var packed = bytes[10];
    var gct = (packed & 0x80) ? (3 * (1 << ((packed & 7) + 1))) : 0;
    var headerEnd = 13 + gct;
    var parts = [bytes.subarray(0, headerEnd)];
    var notes = [];
    var i = headerEnd;
    var trailing = 0;
    while (i < bytes.length) {
      var b = bytes[i];
      if (b === 0x3b) { parts.push(bytes.subarray(i, i + 1)); trailing = bytes.length - (i + 1); break; }
      if (b === 0x2c) {
        var start = i;
        var ip = bytes[i + 9];
        var lct = (ip & 0x80) ? (3 * (1 << ((ip & 7) + 1))) : 0;
        i = i + 10 + lct;
        i++;
        while (i < bytes.length) {
          var n = bytes[i++];
          if (!n) break;
          i += n;
        }
        parts.push(bytes.subarray(start, i));
        continue;
      }
      if (b === 0x21) {
        var ext = bytes[i + 1];
        var startE = i;
        i += 2;
        var app = null;
        if (ext === 0xff && i < bytes.length && bytes[i] === 11) app = ascii(bytes, i + 1, 11);
        var blocks = [];
        while (i < bytes.length) {
          var sz = bytes[i++];
          if (!sz) break;
          blocks.push(bytes.subarray(i, i + sz));
          i += sz;
        }
        var drop = false;
        if (ext === 0xfe) { drop = true; notes.push('Removed GIF comment'); }
        else if (ext === 0xff && app && gifIsLoop(app)) {
          var loop = gifLoopBlocks(blocks.slice(1));
          if (loop.length !== blocks.length - 1) {
            drop = true;
            notes.push('Removed extra data from the GIF loop extension');
            parts.push(bytes.subarray(startE, startE + 14));
            for (var lb = 0; lb < loop.length; lb++) parts.push(Uint8Array.of(loop[lb].length), loop[lb]);
            parts.push(new Uint8Array(1));
          }
        }
        else if (ext === 0xff) { drop = true; notes.push('Removed GIF application extension' + (app ? ' (' + app.trim() + ')' : '')); }
        /* Plain text extensions carry a string that almost no viewer draws. */
        else if (ext === 0x01) { drop = true; notes.push('Removed GIF plain text extension'); }
        else if (ext === 0xf9) {
          if (blocks.length !== 1 || blocks[0].length !== 4) {
            drop = true;
            notes.push('Removed extra data from a GIF graphic control block');
            if (blocks.length && blocks[0].length >= 4) parts.push(Uint8Array.of(0x21, 0xf9, 4), blocks[0].subarray(0, 4), new Uint8Array(1));
          }
        }
        else { drop = true; notes.push('Removed unrecognized GIF extension ' + ext.toString(16)); }
        if (!drop) parts.push(bytes.subarray(startE, i));
        continue;
      }
      throw new Error('Unexpected GIF block.');
    }
    if (!notes.length) notes.push('No GIF comment or XMP extensions were present.');
    if (trailing > 0) notes.push('Removed ' + trailing + ' bytes that followed the GIF trailer.');
    return { bytes: concat(parts), notes: notes };
  }

  root.__exifExorcistParts = {
    concat: concat, ascii: ascii, latin1: latin1, fromLatin1: fromLatin1,
    u16be: u16be, u16le: u16le, u32be: u32be, u32le: u32le,
    setU32be: setU32be, setU32le: setU32le, setU64be: setU64be, u64be: u64be,
    indexOfBytes: indexOfBytes, lastIndexOfAscii: lastIndexOfAscii,
    inflate: inflate, crc32: crc32, item: item, dedupe: dedupe,
    sensitivity: sensitivity, parseXmp: parseXmp, parseTiffMetadata: parseTiffMetadata,
    mergeSafety: mergeSafety, safetyScan: safetyScan, findIso6709: findIso6709,
    stripJpeg: stripJpeg, scanJpeg: scanJpeg, rebuildTiff: rebuildTiff,
    scanPngFull: scanPngFull, stripPng: stripPng, scanWebp: scanWebp, stripWebp: stripWebp,
    scanGif: scanGif, stripGif: stripGif, VERSION: VERSION, startsWith: startsWith,
    bytesEq: bytesEq, fourcc: fourcc
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
