/*!
 * Exif Exorcist v1.0 — containers, PDF, clean pack, and the public API.
 * Copyright (C) 2026 connor-sec
 * License: AGPL-3.0-only
 */
(function (root) {
  'use strict';
  var P = root.__exifExorcistParts;
  var ascii = P.ascii, latin1 = P.latin1, fromLatin1 = P.fromLatin1, concat = P.concat;
  var u16be = P.u16be, u16le = P.u16le, u32be = P.u32be, u32le = P.u32le;
  var setU32be = P.setU32be, setU32le = P.setU32le, u64be = P.u64be, setU64be = P.setU64be;
  var indexOfBytes = P.indexOfBytes, lastIndexOfAscii = P.lastIndexOfAscii;
  var inflate = P.inflate, crc32 = P.crc32, item = P.item, dedupe = P.dedupe;
  var parseXmp = P.parseXmp, parseTiffMetadata = P.parseTiffMetadata, mergeSafety = P.mergeSafety;
  var stripJpeg = P.stripJpeg, scanJpeg = P.scanJpeg, rebuildTiff = P.rebuildTiff;
  var scanPngFull = P.scanPngFull, stripPng = P.stripPng;
  var scanWebp = P.scanWebp, stripWebp = P.stripWebp;
  var scanGif = P.scanGif, stripGif = P.stripGif;
  var startsWith = P.startsWith;

  function readCString(data, p) {
    var s = '';
    while (p < data.length && data[p] !== 0) { s += String.fromCharCode(data[p]); p++; }
    return { s: s, end: p < data.length ? p + 1 : p };
  }

  function okResult(format, support, bytes, notes, blocksClear) {
    return { ok: true, format: format, support: support, bytes: bytes, notes: notes || [], blocksClear: !!blocksClear, changed: true };
  }
  function failResult(format, reason) {
    return { ok: false, format: format || 'unknown', support: 'unsupported', bytes: null, notes: [], blocksClear: true, changed: false, reason: reason };
  }

  /* ------------------------------------------------------------------ boxes */

  function parseBoxes(bytes, start, end) {
    var boxes = [];
    var p = start;
    while (p + 8 <= end) {
      var size = u32be(bytes, p);
      var type = ascii(bytes, p + 4, 4);
      var header = 8;
      if (size === 1) {
        if (p + 16 > end) break;
        size = u64be(bytes, p + 8);
        header = 16;
      } else if (size === 0) size = end - p;
      if (!isFinite(size) || size < header || p + size > end) break;
      boxes.push({ type: type, start: p, header: header, end: p + size, size: size });
      p += size;
    }
    return boxes;
  }

  function ftypInfo(bytes) {
    if (bytes.length < 16 || ascii(bytes, 4, 4) !== 'ftyp') return null;
    var size = u32be(bytes, 0);
    if (size < 16 || size > bytes.length) size = Math.min(bytes.length, Math.max(16, size));
    var brands = [ascii(bytes, 8, 4)];
    for (var i = 16; i + 4 <= size; i += 4) brands.push(ascii(bytes, i, 4));
    return { major: brands[0], brands: brands };
  }

  var HEIC_BRANDS = { heic: 1, heix: 1, hevc: 1, hevx: 1, heim: 1, heis: 1, hevm: 1, hevs: 1, mif1: 1, msf1: 1 };
  var AVIF_BRANDS = { avif: 1, avis: 1 };

  function brandHit(brands, set) {
    for (var i = 0; i < brands.length; i++) if (set[brands[i]]) return true;
    return false;
  }

  /* ------------------------------------------------------------------ HEIC */

  /* Where each item's data is. Positions are offsets into the file, so an
     entry can be cut out of the table byte for byte. */
  function parseIloc(bytes, box) {
    var ps = box.start + box.header;
    var out = { items: [], itemsStart: 0, version: 0, ok: false };
    if (ps + 8 > box.end) return out;
    var ver = bytes[ps];
    var siz = u16be(bytes, ps + 4);
    var noff = siz >> 12;
    var nlen = (siz >> 8) & 15;
    var nbas = (siz >> 4) & 15;
    var nind = siz & 15;
    var pos = ps + (ver < 2 ? 8 : 10);
    if (pos > box.end) return out;
    var num = ver < 2 ? u16be(bytes, ps + 6) : u32be(bytes, ps + 6);
    out.version = ver;
    out.itemsStart = pos;
    function getVar(n) {
      if (!n) return 0;
      var v = n === 8 ? u64be(bytes, pos) : (n === 2 ? u16be(bytes, pos) : u32be(bytes, pos));
      pos += n;
      return v;
    }
    function sizeOk(n) { return n === 0 || n === 2 || n === 4 || n === 8; }
    if (ver > 2 || !sizeOk(noff) || !sizeOk(nlen) || !sizeOk(nbas) || !sizeOk(nind)) return out;
    /* The counts come from the file. Stop at the end of the box instead of
       trusting a count that can claim four billion items. */
    for (var i = 0; i < num; i++) {
      var start = pos;
      var head = (ver < 2 ? 2 : 4) + ((ver === 1 || ver === 2) ? 2 : 0) + 2 + nbas + 2;
      if (pos + head > box.end) return out;
      var id = ver < 2 ? u16be(bytes, pos) : u32be(bytes, pos);
      pos += ver < 2 ? 2 : 4;
      var construction = 0;
      if (ver === 1 || ver === 2) { construction = u16be(bytes, pos) & 15; pos += 2; }
      var dataRef = u16be(bytes, pos); pos += 2;
      var base = getVar(nbas);
      var extNum = u16be(bytes, pos); pos += 2;
      var per = ((ver === 1 || ver === 2) ? nind : 0) + noff + nlen;
      if (pos + extNum * per > box.end) return out;
      var extents = [];
      for (var j = 0; j < extNum; j++) {
        if ((ver === 1 || ver === 2) && nind) getVar(nind);
        extents.push({ offset: getVar(noff), length: getVar(nlen) });
      }
      out.items.push({ id: id, construction: construction, dataRef: dataRef, base: base, extents: extents, start: start, end: pos });
    }
    out.ok = true;
    return out;
  }

  function parseInfe(bytes, box) {
    var ps = box.start + box.header;
    if (ps + 8 > box.end) return null;
    var ver = bytes[ps];
    var pos = ps + 4;
    var info = { id: 0, type: '', contentType: '', name: '', nameStart: 0, nameEnd: 0, start: box.start, end: box.end };
    if (ver === 0 || ver === 1) {
      info.id = u16be(bytes, pos);
      return info;
    }
    if (ver === 2) { info.id = u16be(bytes, pos); pos += 2; }
    else if (ver === 3) { info.id = u32be(bytes, pos); pos += 4; }
    else return null;
    pos += 2;
    if (pos + 4 > box.end) return null;
    info.type = ascii(bytes, pos, 4);
    pos += 4;
    info.nameStart = pos;
    while (pos < box.end && bytes[pos] !== 0) pos++;
    info.nameEnd = pos;
    info.name = latin1(bytes.subarray(info.nameStart, info.nameEnd));
    pos++;
    if (info.type === 'mime' && pos < box.end) {
      var cs = pos;
      while (pos < box.end && bytes[pos] !== 0) pos++;
      info.contentType = latin1(bytes.subarray(cs, pos));
    }
    return info;
  }

  /* Item types that are pictures or are built from pictures. */
  var HEIF_IMAGE_TYPES = { hvc1: 1, hev1: 1, av01: 1, avc1: 1, vvc1: 1, jpeg: 1, j2k1: 1, grid: 1, iden: 1, iovl: 1, tmap: 1, unci: 1, mski: 1 };
  /* Properties that are text about the picture: a description, tags, alt text. */
  var HEIF_TEXT_PROPS = { udes: 1, altt: 1 };
  /* Top-level boxes a still picture is made of. */
  var HEIF_TOP = { ftyp: 1, meta: 1, mdat: 1, free: 1, skip: 1 };

  function heifLayout(bytes) {
    var top = parseBoxes(bytes, 0, bytes.length);
    var lay = {
      top: top, meta: null, children: [], infos: [], byId: {}, iloc: null, idat: null,
      whole: top.length > 0 && top[top.length - 1].end === bytes.length, metaCount: 0, props: []
    };
    for (var i = 0; i < top.length; i++) if (top[i].type === 'meta') { lay.metaCount++; if (!lay.meta) lay.meta = top[i]; }
    if (!lay.meta || lay.meta.start + lay.meta.header + 4 > lay.meta.end) return lay;
    lay.children = parseBoxes(bytes, lay.meta.start + lay.meta.header + 4, lay.meta.end);
    for (var c = 0; c < lay.children.length; c++) {
      var box = lay.children[c];
      var ps = box.start + box.header;
      if (box.type === 'iloc' && !lay.iloc) lay.iloc = parseIloc(bytes, box);
      if (box.type === 'idat' && !lay.idat) lay.idat = box;
      if (box.type === 'iinf' && ps + 6 <= box.end) {
        var infes = parseBoxes(bytes, ps + (bytes[ps] === 0 ? 6 : 8), box.end);
        for (var k = 0; k < infes.length; k++) {
          if (infes[k].type !== 'infe') continue;
          var info = parseInfe(bytes, infes[k]);
          if (info) { lay.infos.push(info); lay.byId[info.id] = info; }
        }
      }
      if (box.type === 'iprp') {
        var kids = parseBoxes(bytes, ps, box.end);
        for (var p = 0; p < kids.length; p++) {
          if (kids[p].type === 'ipco') lay.props = lay.props.concat(parseBoxes(bytes, kids[p].start + kids[p].header, kids[p].end));
        }
      }
    }
    return lay;
  }

  function heifLocFor(lay, id) {
    if (!lay.iloc) return null;
    for (var i = 0; i < lay.iloc.items.length; i++) if (lay.iloc.items[i].id === id) return lay.iloc.items[i];
    return null;
  }

  function isHeifMetaItem(it) {
    var t = it.type;
    if (t === 'Exif' || t === 'xml ' || t === 'uri ') return true;
    if (t === 'mime') return !it.contentType || /xml|xmp|rdf/i.test(it.contentType);
    return false;
  }

  /* File ranges an item's data occupies, or null when they cannot be worked
     out (data in another file, or built from another item). */
  function heifRanges(bytes, lay, loc) {
    if (!loc || loc.dataRef || loc.construction > 1) return null;
    var origin = 0;
    var limit = bytes.length;
    if (loc.construction === 1) {
      if (!lay.idat) return null;
      origin = lay.idat.start + lay.idat.header;
      limit = lay.idat.end;
    }
    var out = [];
    for (var i = 0; i < loc.extents.length; i++) {
      var start = origin + (loc.base || 0) + loc.extents[i].offset;
      var end = start + loc.extents[i].length;
      if (!(start >= origin) || !(end >= start) || end > limit) return null;
      out.push([start, end]);
    }
    return out;
  }

  function heifRead(bytes, ranges) {
    var parts = [];
    for (var i = 0; i < ranges.length; i++) parts.push(bytes.subarray(ranges[i][0], ranges[i][1]));
    return concat(parts);
  }

  function anyNonZero(bytes, start, end) {
    for (var z = start; z < end; z++) if (bytes[z] !== 0) return true;
    return false;
  }

  function scanHeic(bytes) {
    var items = [];
    var lay = heifLayout(bytes);
    for (var i = 0; i < lay.infos.length; i++) {
      var it = lay.infos[i];
      if (it.name && it.type !== 'mime' && it.type !== 'uri ' && it.type !== 'Exif') {
        items.push(item('Item name', asciiText(it.name), 'HEIF', 'HEIC item ' + it.id));
      }
      if (!isHeifMetaItem(it)) {
        if (it.type && !HEIF_IMAGE_TYPES[it.type]) items.push(item('Item', 'Item of a type this tool does not know (' + asciiText(it.type) + ')', 'HEIF', 'HEIC item ' + it.id));
        continue;
      }
      var loc = heifLocFor(lay, it.id);
      var ranges = heifRanges(bytes, lay, loc);
      if (!ranges) {
        items.push(item(it.type.trim() || 'item', 'Metadata item whose data this tool cannot reach', 'HEIF', 'HEIC item'));
        continue;
      }
      var payload = heifRead(bytes, ranges);
      if (!payload.length || !anyNonZero(payload, 0, payload.length)) {
        items.push(item(it.type.trim() || 'item', 'Empty metadata item', 'HEIF', 'HEIC item', { structural: true }));
        continue;
      }
      if (it.type === 'Exif') {
        var parsed = [];
        if (payload.length > 8 && (ascii(payload, 4, 2) === 'II' || ascii(payload, 4, 2) === 'MM')) {
          parsed = parseTiffMetadata(payload, 4 + u32be(payload, 0), 'HEIC Exif');
        } else if (ascii(payload, 0, 6) === 'Exif\x00\x00') parsed = parseTiffMetadata(payload, 6, 'HEIC Exif');
        else if (payload.length > 10 && ascii(payload, 4, 6) === 'Exif\x00\x00') parsed = parseTiffMetadata(payload, 10, 'HEIC Exif');
        else parsed = parseTiffMetadata(payload, 0, 'HEIC Exif');
        if (parsed.length) items.push.apply(items, parsed);
        else items.push(item('Exif', 'Exif item (' + payload.length + ' bytes)', 'HEIF', 'HEIC Exif'));
      } else {
        var xmp = parseXmp(payload, 'HEIC XMP');
        if (xmp.length) items.push.apply(items, xmp);
        else items.push(item(it.type.trim(), 'Metadata item (' + payload.length + ' bytes)', 'HEIF', 'HEIC item'));
      }
    }
    for (var p = 0; p < lay.props.length; p++) {
      var prop = lay.props[p];
      if (!HEIF_TEXT_PROPS[prop.type]) continue;
      var text = asciiText(latin1(bytes.subarray(Math.min(prop.end, prop.start + prop.header + 4), prop.end)).replace(/\u0000+/g, ' '));
      items.push(item(prop.type === 'udes' ? 'Description' : 'Alt text', text || '(' + (prop.size - prop.header) + ' bytes)', 'HEIF', 'HEIC property'));
    }
    for (var b = 0; b < lay.top.length; b++) {
      var box = lay.top[b];
      var body = box.start + box.header;
      if (box.type === 'uuid' && isXmpUuid(bytes, box)) {
        if (anyNonZero(bytes, Math.min(box.end, body + 16), box.end)) items.push.apply(items, parseXmp(bytes.subarray(body + 16, box.end), 'HEIC XMP'));
      } else if (box.type === 'uuid') {
        items.push(item('uuid box', 'Application data (' + (box.end - body) + ' bytes)', 'HEIF', 'HEIC uuid'));
      } else if ((box.type === 'free' || box.type === 'skip') && anyNonZero(bytes, body, box.end)) {
        items.push(item('Free space', 'Unused space that is not empty (' + (box.end - body) + ' bytes)', 'HEIF', 'HEIC ' + box.type));
      }
    }
    if (lay.top.length && !lay.whole) items.push(item('Trailing data', (bytes.length - lay.top[lay.top.length - 1].end) + ' bytes after the last box', 'HEIF', 'HEIC trailer'));
    return items;
  }

  function asciiText(s) {
    return String(s).replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 200);
  }

  function boxWith(type, payloadParts) {
    var body = concat(payloadParts);
    var head = new Uint8Array(8);
    setU32be(head, 0, 8 + body.length);
    for (var i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i);
    return concat([head, body]);
  }

  /* The four tables that name items, written again without the given ids.
     Returns null when a table is in a shape this code does not rewrite. */
  function heifTablesWithout(bytes, lay, gone) {
    var parts = [];
    for (var c = 0; c < lay.children.length; c++) {
      var box = lay.children[c];
      var ps = box.start + box.header;
      var whole = bytes.subarray(box.start, box.end);
      if (box.type !== 'iinf' && box.type !== 'iloc' && box.type !== 'iref' && box.type !== 'ipma' && box.type !== 'iprp') { parts.push(whole); continue; }
      if (box.header !== 8) return null;
      if (box.type === 'iinf') {
        var v0 = bytes[ps] === 0;
        var infes = parseBoxes(bytes, ps + (v0 ? 6 : 8), box.end);
        if (!infes.length || infes[infes.length - 1].end !== box.end) return null;
        var kept = [];
        for (var k = 0; k < infes.length; k++) {
          var info = infes[k].type === 'infe' ? parseInfe(bytes, infes[k]) : null;
          if (info && gone[info.id]) continue;
          kept.push(bytes.subarray(infes[k].start, infes[k].end));
        }
        var ihead = bytes.slice(ps, ps + (v0 ? 6 : 8));
        if (v0) { ihead[4] = (kept.length >> 8) & 255; ihead[5] = kept.length & 255; }
        else setU32be(ihead, 4, kept.length);
        parts.push(boxWith('iinf', [ihead].concat(kept)));
      } else if (box.type === 'iloc') {
        var loc = lay.iloc;
        if (!loc || !loc.ok || (loc.items.length && loc.items[loc.items.length - 1].end !== box.end)) return null;
        var lkept = [];
        for (var l = 0; l < loc.items.length; l++) if (!gone[loc.items[l].id]) lkept.push(bytes.subarray(loc.items[l].start, loc.items[l].end));
        var lhead = bytes.slice(ps, loc.itemsStart);
        if (loc.version < 2) { lhead[6] = (lkept.length >> 8) & 255; lhead[7] = lkept.length & 255; }
        else setU32be(lhead, 6, lkept.length);
        parts.push(boxWith('iloc', [lhead].concat(lkept)));
      } else if (box.type === 'iref') {
        if (ps + 4 > box.end) return null;
        var idSize = bytes[ps] === 0 ? 2 : 4;
        var refs = parseBoxes(bytes, ps + 4, box.end);
        if (refs.length && refs[refs.length - 1].end !== box.end) return null;
        var rkept = [];
        for (var r = 0; r < refs.length; r++) {
          var rp = refs[r].start + refs[r].header;
          if (refs[r].header !== 8 || rp + idSize + 2 > refs[r].end) return null;
          var from = idSize === 2 ? u16be(bytes, rp) : u32be(bytes, rp);
          var count = u16be(bytes, rp + idSize);
          if (rp + idSize + 2 + count * idSize > refs[r].end) return null;
          if (gone[from]) continue;
          var tos = [];
          for (var t = 0; t < count; t++) {
            var at = rp + idSize + 2 + t * idSize;
            var to = idSize === 2 ? u16be(bytes, at) : u32be(bytes, at);
            if (!gone[to]) tos.push(bytes.subarray(at, at + idSize));
          }
          if (!tos.length) continue;
          if (tos.length === count) { rkept.push(bytes.subarray(refs[r].start, refs[r].end)); continue; }
          var rhead = bytes.slice(rp, rp + idSize + 2);
          rhead[idSize] = (tos.length >> 8) & 255; rhead[idSize + 1] = tos.length & 255;
          rkept.push(boxWith(refs[r].type, [rhead].concat(tos)));
        }
        if (rkept.length) parts.push(boxWith('iref', [bytes.subarray(ps, ps + 4)].concat(rkept)));
      } else if (box.type === 'iprp') {
        var kids = parseBoxes(bytes, ps, box.end);
        if (kids.length && kids[kids.length - 1].end !== box.end) return null;
        var pparts = [];
        for (var q = 0; q < kids.length; q++) {
          var kid = kids[q];
          if (kid.type !== 'ipma') { pparts.push(bytes.subarray(kid.start, kid.end)); continue; }
          var kp = kid.start + kid.header;
          if (kid.header !== 8 || kp + 8 > kid.end) return null;
          var wideId = bytes[kp] >= 1;
          var wideIx = bytes[kp + 3] & 1;
          var n = u32be(bytes, kp + 4);
          var pos = kp + 8;
          var akept = [];
          for (var a = 0; a < n; a++) {
            if (pos + (wideId ? 4 : 2) + 1 > kid.end) return null;
            var aid = wideId ? u32be(bytes, pos) : u16be(bytes, pos);
            var alen = (wideId ? 4 : 2) + 1 + bytes[pos + (wideId ? 4 : 2)] * (wideIx ? 2 : 1);
            if (pos + alen > kid.end) return null;
            if (!gone[aid]) akept.push(bytes.subarray(pos, pos + alen));
            pos += alen;
          }
          var ahead = bytes.slice(kp, kp + 8);
          setU32be(ahead, 4, akept.length);
          pparts.push(boxWith('ipma', [ahead].concat(akept)));
        }
        parts.push(boxWith('iprp', pparts));
      } else parts.push(whole);
    }
    return concat(parts);
  }

  /* HEIC and AVIF stills. The metadata items are taken out of the item
     tables, so no reader lists them, and the bytes they pointed at are
     overwritten with zeros. The meta box keeps its size (the space the
     entries took becomes a free box), so no stored offset has to move. */
  function stripHeic(bytes, format) {
    var notes = [];
    var out = bytes.slice();
    var lay = heifLayout(bytes);
    var blocked = false;
    var sequence = false;
    if (!lay.meta) {
      notes.push('No item table (meta box) was found, so nothing was removed.');
      return okResult(format, 'best-effort', out, notes, true);
    }
    if (lay.metaCount > 1 || !lay.whole) { blocked = true; notes.push('The file has a second meta box or data after its last box. That part was not checked.'); }
    var gone = {};
    var removed = 0;
    for (var i = 0; i < lay.infos.length; i++) {
      var it = lay.infos[i];
      if (!isHeifMetaItem(it)) {
        if (it.type && !HEIF_IMAGE_TYPES[it.type]) { blocked = true; notes.push('Left item ' + it.id + ' in place. Its type (' + asciiText(it.type) + ') is not one this tool knows.'); }
        else if (it.name && it.nameEnd > it.nameStart) { out.fill(0, it.nameStart, it.nameEnd); notes.push('Cleared the name of item ' + it.id + '.'); }
        continue;
      }
      var loc = heifLocFor(lay, it.id);
      var ranges = loc ? heifRanges(bytes, lay, loc) : [];
      if (!ranges) {
        blocked = true;
        notes.push('Left metadata item ' + it.id + ' in place. Its data is stored in a way this tool does not rewrite.');
        continue;
      }
      for (var e = 0; e < ranges.length; e++) out.fill(0, ranges[e][0], ranges[e][1]);
      gone[it.id] = 1;
      removed++;
    }
    if (removed) {
      var tables = heifTablesWithout(out, lay, gone);
      var bodyStart = lay.meta.start + lay.meta.header + 4;
      var room = lay.meta.end - bodyStart;
      var spare = tables ? room - tables.length : -1;
      if (tables && (spare === 0 || spare >= 8)) {
        out.set(tables, bodyStart);
        if (spare) {
          out.fill(0, bodyStart + tables.length, lay.meta.end);
          setU32be(out, bodyStart + tables.length, spare);
          out.set([0x66, 0x72, 0x65, 0x65], bodyStart + tables.length + 4);
        }
        notes.push('Removed ' + removed + ' metadata item' + (removed === 1 ? '' : 's') + ' (EXIF, XMP) from the item tables and overwrote the data with zeros. The picture data was not rewritten.');
      } else {
        blocked = true;
        notes.push('Overwrote ' + removed + ' metadata item' + (removed === 1 ? '' : 's') + ' with zeros. The item tables are in a shape this tool does not rewrite, so the empty items are still listed.');
      }
    } else notes.push('No EXIF or XMP items were found.');
    for (var p = 0; p < lay.props.length; p++) {
      var prop = lay.props[p];
      if (!HEIF_TEXT_PROPS[prop.type]) continue;
      out.set([0x66, 0x72, 0x65, 0x65], prop.start + 4);
      out.fill(0, prop.start + prop.header, prop.end);
      notes.push('Removed a ' + (prop.type === 'udes' ? 'description' : 'alt text') + ' property.');
    }
    for (var b = 0; b < lay.top.length; b++) {
      var box = lay.top[b];
      var body = box.start + box.header;
      if (box.type === 'uuid' && isXmpUuid(bytes, box)) {
        if (body + 16 < box.end) out.fill(0, body + 16, box.end);
        notes.push('Overwrote an XMP uuid box with zeros.');
      } else if (box.type === 'free' || box.type === 'skip') {
        if (anyNonZero(out, body, box.end)) { out.fill(0, body, box.end); notes.push('Cleared unused space that was not empty.'); }
      } else if (box.type === 'moov' || box.type === 'moof') {
        sequence = true;
      } else if (!HEIF_TOP[box.type]) {
        blocked = true;
        notes.push('Left a ' + asciiText(box.type) + ' box in place. It was not checked.');
      }
    }
    if (sequence) {
      notes.push('This file is an image sequence (it has a movie box). Sequences are best effort, and this result is not a certification.');
      return okResult(format, 'best-effort', out, notes, true);
    }
    notes.push('The color profile, if there is one, is kept so colors do not shift.');
    return okResult(format, 'full', out, notes, blocked);
  }

  /* ------------------------------------------------------------------ MP4 / MOV / M4A */

  var MP4_CONTAINERS = { moov: 1, trak: 1, mdia: 1, minf: 1, stbl: 1, edts: 1, dinf: 1, mvex: 1, moof: 1, traf: 1, udta: 1 };
  var XMP_UUID = [0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac];
  var QT_NAMES = {
    '\xa9nam': 'Title', '\xa9ART': 'Artist', '\xa9cmt': 'Comment', '\xa9too': 'Encoder',
    '\xa9xyz': 'GPSCoordinates', '\xa9mak': 'Make', '\xa9mod': 'Model', '\xa9day': 'Date',
    '\xa9alb': 'Album', '\xa9gen': 'Genre', '\xa9wrt': 'Composer', 'aART': 'AlbumArtist',
    'slno': 'SerialNumber', '\xa9des': 'Description', '\xa9cpy': 'Copyright'
  };

  function isXmpUuid(bytes, box) {
    var p = box.start + box.header;
    if (p + 16 > box.end) return false;
    for (var i = 0; i < 16; i++) if (bytes[p + i] !== XMP_UUID[i]) return false;
    return true;
  }

  /* ISO files write meta as a FullBox (4 bytes of version and flags before the
     children). QuickTime files often write it as a plain atom with the children
     right after the header. A FullBox starts with 00 00 00 00, which is never a
     valid child size, so the first word tells the two apart. */
  function metaChildStart(bytes, box) {
    var body = box.start + box.header;
    if (body + 8 <= box.end) {
      var first = u32be(bytes, body);
      if (first >= 8 && body + first <= box.end) return body;
    }
    return Math.min(box.end, body + 4);
  }

  function metaIsMetadata(bytes, box) {
    var children = parseBoxes(bytes, metaChildStart(bytes, box), box.end);
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (c.type === 'ilst' || c.type === 'keys') return true;
      if (c.type === 'hdlr' && c.end >= c.start + c.header + 12) {
        var handler = ascii(bytes, c.start + c.header + 8, 4);
        if (handler === 'mdta' || handler === 'mdir' || handler === 'appl') return true;
      }
    }
    return false;
  }

  function qtPayloadText(payload) {
    if (!payload || !payload.length) return '';
    var start = 0;
    if (payload.length > 4 && payload[0] === 0) start = 4;
    var s = latin1(payload.subarray(start)).replace(/\u0000/g, '').trim();
    if (!s) return '';
    var ok = true;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 32 || c > 126) { ok = false; break; }
    }
    return ok ? s : '';
  }

  function scanQt(bytes) {
    var items = [];
    function walk(start, end) {
      var boxes = parseBoxes(bytes, start, end);
      for (var i = 0; i < boxes.length; i++) {
        var b = boxes[i];
        if (QT_NAMES[b.type]) {
          var payload = bytes.subarray(b.start + b.header, b.end);
          var kids = parseBoxes(payload, 0, payload.length);
          var text = '';
          for (var k = 0; k < kids.length; k++) {
            if (kids[k].type === 'data') text = qtPayloadText(payload.subarray(kids[k].start + kids[k].header, kids[k].end));
          }
          if (!text) text = qtPayloadText(payload);
          if (text) items.push(item(QT_NAMES[b.type], text, 'QuickTime', 'MP4 atom'));
        }
        if (b.type === 'uuid' && isXmpUuid(bytes, b)) {
          items.push.apply(items, parseXmp(bytes.subarray(b.start + b.header + 16, b.end), 'MP4 XMP'));
        }
        if (b.type === 'XMP_' || b.type === 'xml ') {
          items.push.apply(items, parseXmp(bytes.subarray(b.start + b.header, b.end), 'MP4 XMP'));
        }
        if (MP4_CONTAINERS[b.type] || b.type === 'ilst') walk(b.start + b.header, b.end);
        else if (b.type === 'meta') {
          var cs = metaChildStart(bytes, b);
          items.push.apply(items, scanQtKeys(bytes, cs, b.end));
          walk(cs, b.end);
        }
      }
    }
    walk(0, bytes.length);
    var tracks = qtTracks(bytes);
    for (var t = 0; t < tracks.length; t++) {
      var tr = tracks[t];
      var what = 'Track ' + tr.id + ' (' + asciiText(tr.handler) + (tr.sample ? ', ' + asciiText(tr.sample) : '') + ')';
      if (tr.timedMeta) items.push(item('Timed metadata track', what + '. Sensor data recorded over time. On cameras, phones, and drones this is where GPS and motion are written.', 'QuickTime', 'MP4 track'));
      else if (tr.text) items.push(item('Text track', what + '. Subtitles or captions. Some drones and dash cameras write GPS here. It is left in place. Remove the track in a video editor if it should not be shared.', 'QuickTime', 'MP4 track'));
    }
    return items;
  }

  /* Key-based QuickTime metadata (meta > keys + ilst). This is where phones
     write make, model, software, creation date, and the ISO 6709 location. */
  function scanQtKeys(bytes, start, end) {
    var items = [];
    var children = parseBoxes(bytes, start, end);
    var keys = null;
    var ilst = null;
    for (var i = 0; i < children.length; i++) {
      if (children[i].type === 'keys') keys = children[i];
      if (children[i].type === 'ilst') ilst = children[i];
    }
    if (!keys || !ilst) return items;
    var names = [];
    var q = keys.start + keys.header + 8;
    while (q + 8 <= keys.end && names.length < 1000) {
      var ksize = u32be(bytes, q);
      if (ksize < 8 || q + ksize > keys.end) break;
      names.push(latin1(bytes.subarray(q + 8, q + ksize)));
      q += ksize;
    }
    var entries = parseBoxes(bytes, ilst.start + ilst.header, ilst.end);
    for (var e = 0; e < entries.length; e++) {
      var name = names[u32be(bytes, entries[e].start + 4) - 1];
      if (!name) continue;
      var kids = parseBoxes(bytes, entries[e].start + entries[e].header, entries[e].end);
      for (var k = 0; k < kids.length; k++) {
        if (kids[k].type !== 'data') continue;
        var raw = bytes.subarray(Math.min(kids[k].end, kids[k].start + kids[k].header + 8), kids[k].end);
        var text = new TextDecoder('utf-8', { fatal: false }).decode(raw).replace(/[\u0000-\u001f]/g, ' ').trim();
        if (!text || /�/.test(text)) text = '(' + raw.length + ' bytes)';
        items.push(item(name.replace(/^com\.apple\.quicktime\./, ''), text, 'QuickTime', 'MP4 keys'));
      }
    }
    return items;
  }

  /* ---- tracks ----
     A camera, phone, or drone can record GPS, motion, and other sensor data
     as a track of its own, sample by sample, next to the picture and sound. */
  var TIMED_META_HANDLERS = { meta: 1, camm: 1 };
  var TIMED_META_SAMPLES = { gpmd: 1, mebx: 1, camm: 1, rtmd: 1, fdsc: 1, mett: 1, metx: 1, urim: 1 };
  var TEXT_HANDLERS = { text: 1, sbtl: 1, subt: 1, clcp: 1 };

  function findBox(bytes, start, end, path) {
    var boxes = parseBoxes(bytes, start, end);
    for (var i = 0; i < boxes.length; i++) {
      if (boxes[i].type !== path[0]) continue;
      if (path.length === 1) return boxes[i];
      return findBox(bytes, boxes[i].start + boxes[i].header, boxes[i].end, path.slice(1));
    }
    return null;
  }

  function qtTracks(bytes) {
    var out = [];
    var top = parseBoxes(bytes, 0, bytes.length);
    for (var t = 0; t < top.length; t++) {
      if (top[t].type !== 'moov') continue;
      var kids = parseBoxes(bytes, top[t].start + top[t].header, top[t].end);
      for (var k = 0; k < kids.length; k++) {
        if (kids[k].type !== 'trak') continue;
        var trak = kids[k];
        var from = trak.start + trak.header;
        var info = { box: trak, id: 0, handler: '', sample: '', stbl: null };
        var tkhd = findBox(bytes, from, trak.end, ['tkhd']);
        if (tkhd) {
          var tp = tkhd.start + tkhd.header;
          var idAt = tp + 4 + (bytes[tp] === 1 ? 16 : 8);
          if (idAt + 4 <= tkhd.end) info.id = u32be(bytes, idAt);
        }
        var hdlr = findBox(bytes, from, trak.end, ['mdia', 'hdlr']);
        if (hdlr && hdlr.start + hdlr.header + 12 <= hdlr.end) info.handler = ascii(bytes, hdlr.start + hdlr.header + 8, 4);
        info.stbl = findBox(bytes, from, trak.end, ['mdia', 'minf', 'stbl']);
        if (info.stbl) {
          var stsd = findBox(bytes, info.stbl.start + info.stbl.header, info.stbl.end, ['stsd']);
          if (stsd && stsd.start + stsd.header + 16 <= stsd.end) info.sample = ascii(bytes, stsd.start + stsd.header + 12, 4);
        }
        info.timedMeta = !!(TIMED_META_HANDLERS[info.handler] || TIMED_META_SAMPLES[info.sample]);
        info.text = !info.timedMeta && !!TEXT_HANDLERS[info.handler];
        out.push(info);
      }
    }
    return out;
  }

  /* The file ranges a track's samples occupy, worked out from its chunk
     offsets, samples per chunk, and sample sizes. Null when a table is
     missing or does not add up. */
  function trackSampleRanges(bytes, stbl) {
    if (!stbl) return null;
    var from = stbl.start + stbl.header;
    var stco = findBox(bytes, from, stbl.end, ['stco']);
    var co64 = stco ? null : findBox(bytes, from, stbl.end, ['co64']);
    var stsc = findBox(bytes, from, stbl.end, ['stsc']);
    var stsz = findBox(bytes, from, stbl.end, ['stsz']);
    var chunks = stco || co64;
    if (!chunks || !stsc || !stsz) return null;
    var cp = chunks.start + chunks.header;
    var width = co64 ? 8 : 4;
    if (cp + 8 > chunks.end) return null;
    var chunkCount = Math.min(u32be(bytes, cp + 4), Math.floor((chunks.end - (cp + 8)) / width));
    var sp = stsc.start + stsc.header;
    if (sp + 8 > stsc.end) return null;
    var runs = Math.min(u32be(bytes, sp + 4), Math.floor((stsc.end - (sp + 8)) / 12));
    var zp = stsz.start + stsz.header;
    if (zp + 12 > stsz.end) return null;
    var uniform = u32be(bytes, zp + 4);
    var sampleCount = u32be(bytes, zp + 8);
    if (!uniform) sampleCount = Math.min(sampleCount, Math.floor((stsz.end - (zp + 12)) / 4));
    if (chunkCount > 5000000 || sampleCount > 50000000) return null;
    var ranges = [];
    var run = 0;
    var sample = 0;
    for (var c = 1; c <= chunkCount; c++) {
      while (run + 1 < runs && u32be(bytes, sp + 8 + (run + 1) * 12) <= c) run++;
      if (!runs || u32be(bytes, sp + 8 + run * 12) > c) return null;
      var per = u32be(bytes, sp + 8 + run * 12 + 4);
      var size = 0;
      for (var n = 0; n < per && sample < sampleCount; n++, sample++) size += uniform || u32be(bytes, zp + 12 + sample * 4);
      var at = cp + 8 + (c - 1) * width;
      var offset = co64 ? u64be(bytes, at) : u32be(bytes, at);
      if (size) ranges.push([offset, offset + size]);
    }
    return ranges;
  }

  function zeroTimes(copy) {
    var header = u32be(copy, 0) === 1 ? 16 : 8;
    if (copy.length < header + 12) return;
    var version = copy[header];
    var n = version === 1 ? 16 : 8;
    if (header + 4 + n > copy.length) return;
    for (var i = 0; i < n; i++) copy[header + 4 + i] = 0;
  }

  /* Boxes that hold file offsets this code does not rewrite: movie fragments,
     segment and fragment indexes, sample auxiliary offsets (encrypted media),
     and item locations. When any is present, nothing may move. */
  var OFFSET_SENSITIVE = { moof: 1, sidx: 1, ssix: 1, mfra: 1, saio: 1, iloc: 1 };

  function hasOffsetSensitiveBox(bytes, start, end, depth) {
    if (depth > 12) return false;
    var boxes = parseBoxes(bytes, start, end);
    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      if (OFFSET_SENSITIVE[b.type]) return true;
      if (b.type === 'udta') continue;
      if (MP4_CONTAINERS[b.type] && hasOffsetSensitiveBox(bytes, b.start + b.header, b.end, depth + 1)) return true;
      if (b.type === 'meta' && hasOffsetSensitiveBox(bytes, metaChildStart(bytes, b), b.end, depth + 1)) return true;
    }
    return false;
  }

  function freeBox(size, header) {
    var f = new Uint8Array(size);
    if (header === 16) {
      setU32be(f, 0, 1);
      setU64be(f, 8, size);
    } else {
      setU32be(f, 0, size);
    }
    f[4] = 0x66; f[5] = 0x72; f[6] = 0x65; f[7] = 0x65;
    return f;
  }

  function stripIsoBmff(bytes, format) {
    var dropped = [];
    var removed = 0;
    /* Offset-sensitive files are scrubbed in place: each metadata box becomes a
       free box of the same size, so every stored offset stays true. */
    var inPlace = hasOffsetSensitiveBox(bytes, 0, bytes.length, 0);
    /* Timed metadata tracks go, and so does what they recorded: the track's
       samples are overwritten with zeros where they sit, so nothing moves. */
    var tracks = qtTracks(bytes);
    var dropTrak = {};
    var dropIds = {};
    var trackNotes = [];
    var mdats = parseBoxes(bytes, 0, bytes.length).filter(function (b) { return b.type === 'mdat'; });
    function insideMdat(range) {
      for (var m = 0; m < mdats.length; m++) if (range[0] >= mdats[m].start + mdats[m].header && range[1] <= mdats[m].end) return true;
      return false;
    }
    var copied = false;
    for (var tk = 0; tk < tracks.length; tk++) {
      if (!tracks[tk].timedMeta) continue;
      dropTrak[tracks[tk].box.start] = 1;
      if (tracks[tk].id) dropIds[tracks[tk].id] = 1;
      var ranges = inPlace ? null : trackSampleRanges(bytes, tracks[tk].stbl);
      var label = 'timed metadata track ' + tracks[tk].id + ' (' + asciiText(tracks[tk].handler) + (tracks[tk].sample ? ', ' + asciiText(tracks[tk].sample) : '') + ')';
      if (ranges && ranges.every(insideMdat)) {
        if (!copied) { bytes = bytes.slice(); copied = true; }
        for (var rz = 0; rz < ranges.length; rz++) bytes.fill(0, ranges[rz][0], ranges[rz][1]);
        trackNotes.push('Removed ' + label + ' and overwrote its ' + ranges.length + ' block' + (ranges.length === 1 ? '' : 's') + ' of recorded data with zeros.');
      } else {
        trackNotes.push('Removed ' + label + ' from the track list. Its recorded data could not be located, so it is still in the file where no player reads it. Re-encode the video to be rid of it.');
      }
    }
    /* A reference from a track that stays to one that goes would point at nothing. */
    var dropRef = {};
    for (var tr = 0; tr < tracks.length; tr++) {
      if (dropTrak[tracks[tr].box.start]) continue;
      var tref = findBox(bytes, tracks[tr].box.start + tracks[tr].box.header, tracks[tr].box.end, ['tref']);
      if (!tref) continue;
      var refs = parseBoxes(bytes, tref.start + tref.header, tref.end);
      for (var rf = 0; rf < refs.length; rf++) {
        for (var q = refs[rf].start + refs[rf].header; q + 4 <= refs[rf].end; q += 4) if (dropIds[u32be(bytes, q)]) dropRef[refs[rf].start] = 1;
      }
    }
    function shouldDrop(box) {
      if (dropTrak[box.start] && box.type === 'trak') return true;
      if (dropRef[box.start]) return true;
      if (box.type === 'udta' || box.type === 'XMP_' || box.type === 'xml ') return true;
      if (box.type === 'uuid' && (isXmpUuid(bytes, box) || indexOfBytes(bytes.subarray(box.start, box.end), fromLatin1('<?xpacket')) >= 0)) return true;
      if (box.type === 'meta' && metaIsMetadata(bytes, box)) return true;
      return false;
    }
    function rebuildRange(start, end) {
      var boxes = parseBoxes(bytes, start, end);
      if (!boxes.length) return bytes.subarray(start, end);
      var parts = [];
      var cursor = start;
      for (var i = 0; i < boxes.length; i++) {
        var b = boxes[i];
        if (b.start > cursor) parts.push(bytes.subarray(cursor, b.start));
        if (shouldDrop(b)) {
          removed++;
          if (inPlace) parts.push(freeBox(b.end - b.start, b.header));
          else dropped.push([b.start, b.end]);
        } else if (MP4_CONTAINERS[b.type] || b.type === 'meta' || b.type === 'tref') {
          var childStart = b.type === 'meta' ? metaChildStart(bytes, b) : b.start + b.header;
          var inner = rebuildRange(childStart, b.end);
          /* Keep the header the size it was (8 bytes, or 16 with a 64-bit size).
             Shortening it would move everything after it without the offset map knowing. */
          var headRest = bytes.subarray(b.start + b.header, childStart);
          var size = b.header + headRest.length + inner.length;
          var hdr = new Uint8Array(b.header);
          if (b.header === 16) {
            setU32be(hdr, 0, 1);
            setU64be(hdr, 8, size);
          } else {
            if (size > 0xffffffff) throw new Error('A container box is too large to rewrite.');
            setU32be(hdr, 0, size);
          }
          hdr.set(bytes.subarray(b.start + 4, b.start + 8), 4);
          parts.push(hdr, headRest, inner);
        } else if (b.type === 'mvhd' || b.type === 'tkhd' || b.type === 'mdhd') {
          var copy = bytes.slice(b.start, b.end);
          zeroTimes(copy);
          parts.push(copy);
        } else {
          parts.push(bytes.subarray(b.start, b.end));
        }
        cursor = b.end;
      }
      if (cursor < end) parts.push(bytes.subarray(cursor, end));
      return concat(parts);
    }
    var out = rebuildRange(0, bytes.length);
    dropped.sort(function (a, b) { return a[0] - b[0]; });
    function mapOffset(off) {
      var shift = 0;
      for (var i = 0; i < dropped.length; i++) {
        if (dropped[i][1] <= off) shift += dropped[i][1] - dropped[i][0];
        else break;
      }
      return off - shift;
    }
    function fix(start, end) {
      var boxes = parseBoxes(out, start, end);
      for (var i = 0; i < boxes.length; i++) {
        var b = boxes[i];
        if (b.type === 'stco' || b.type === 'co64') {
          var p = b.start + b.header;
          if (p + 8 > b.end) continue;
          var wide = b.type === 'co64';
          /* The entry count is file data. Never walk past the end of the box. */
          var count = Math.min(u32be(out, p + 4), Math.floor((b.end - (p + 8)) / (wide ? 8 : 4)));
          for (var n = 0; n < count; n++) {
            var at = p + 8 + n * (wide ? 8 : 4);
            var old = wide ? u64be(out, at) : u32be(out, at);
            var neu = mapOffset(old);
            if (wide) setU64be(out, at, neu);
            else setU32be(out, at, neu);
          }
        } else if (MP4_CONTAINERS[b.type]) fix(b.start + b.header, b.end);
        else if (b.type === 'meta') fix(metaChildStart(out, b), b.end);
      }
    }
    if (dropped.length) fix(0, out.length);
    var notes = [];
    if (removed && inPlace) notes.push('Overwrote ' + removed + ' metadata box(es) (user data, iTunes meta, and/or XMP uuid) with free space of the same size. This file stores offsets this tool does not rewrite (fragments, indexes, or encryption data), so nothing was moved.');
    else if (removed) notes.push('Removed ' + removed + ' metadata box(es) (user data, iTunes meta, and/or XMP uuid) and rewrote chunk offsets.');
    else notes.push('No udta, iTunes meta, or XMP uuid boxes were present.');
    notes.push.apply(notes, trackNotes);
    for (var tx = 0; tx < tracks.length; tx++) if (tracks[tx].text) notes.push('Left text track ' + tracks[tx].id + ' in place. Subtitles are part of the video, but some drones and dash cameras write GPS there.');
    notes.push('Creation and modification times in mvhd, tkhd, and mdhd were set to zero.');
    notes.push('MP4, MOV, and M4A handling is best effort. This result is not a certification.');
    return okResult(format, 'best-effort', out, notes, true);
  }

  /* ------------------------------------------------------------------ MP3 */

  function syncsafe(b, o) {
    return ((b[o] & 127) << 21) | ((b[o + 1] & 127) << 14) | ((b[o + 2] & 127) << 7) | (b[o + 3] & 127);
  }

  function decodeId3Raw(data) {
    if (!data.length) return '';
    var enc = data[0];
    var rest = data.subarray(1);
    try {
      if (enc === 0) return latin1(rest);
      if (enc === 3) return new TextDecoder('utf-8').decode(rest);
      if (enc === 2) return new TextDecoder('utf-16be').decode(rest);
      if (enc === 1) return new TextDecoder('utf-16').decode(rest);
    } catch (e) { /* fall through */ }
    return latin1(rest);
  }

  function decodeId3Text(data) {
    if (!data.length) return '';
    var enc = data[0];
    var rest = data.subarray(1);
    try {
      if (enc === 0) return latin1(rest).replace(/\u0000/g, '').trim();
      if (enc === 3) return new TextDecoder('utf-8').decode(rest).replace(/\u0000/g, '').trim();
      if (enc === 2) return new TextDecoder('utf-16be').decode(rest).replace(/\u0000/g, '').trim();
      if (enc === 1) return new TextDecoder('utf-16').decode(rest).replace(/\u0000/g, '').trim();
    } catch (e) { /* fall through */ }
    return latin1(rest).replace(/\u0000/g, '').trim();
  }

  function scanId3(bytes) {
    var items = [];
    if (ascii(bytes, 0, 3) !== 'ID3') return items;
    var ver = bytes[3];
    var flags = bytes[5];
    var size = syncsafe(bytes, 6);
    var pos = 10;
    var end = Math.min(bytes.length, 10 + size);
    if (flags & 0x40) {
      if (ver === 4) pos += syncsafe(bytes, pos) ;
      else if (pos + 4 <= end) pos += 4 + u32be(bytes, pos);
    }
    if (ver === 3) {
      /* extended header size includes itself on some writers; already handled loosely */
    }
    while (pos + (ver === 2 ? 6 : 10) <= end) {
      var id, fsize, frameStart;
      if (ver === 2) {
        if (pos + 6 > end) break;
        id = ascii(bytes, pos, 3);
        if (id === '\x00\x00\x00') break;
        fsize = (bytes[pos + 3] << 16) | (bytes[pos + 4] << 8) | bytes[pos + 5];
        frameStart = pos + 6;
      } else {
        id = ascii(bytes, pos, 4);
        if (id === '\x00\x00\x00\x00' || id === '') break;
        fsize = ver === 4 ? syncsafe(bytes, pos + 4) : u32be(bytes, pos + 4);
        frameStart = pos + 10;
      }
      if (!fsize || frameStart + fsize > end) break;
      var data = bytes.subarray(frameStart, frameStart + fsize);
      if (id === 'TXX' || id === 'TXXX') {
        var bits = decodeId3Raw(data).split('\u0000').map(function (s) { return s.trim(); }).filter(Boolean);
        if (bits.length) items.push(item(bits[0], bits[1] || bits[0], 'ID3', 'ID3v2'));
      } else if (id.charAt(0) === 'T') {
        var text = decodeId3Text(data);
        if (text) items.push(item(id, text, 'ID3', 'ID3v2'));
      } else if (id === 'COMM' || id === 'COM') {
        var text3 = decodeId3Text(data.subarray(data.length > 3 ? 3 : 0));
        if (text3) items.push(item('Comment', text3, 'ID3', 'ID3v2'));
      } else if (id === 'APIC' || id === 'PIC' || id === 'PRIV' || id === 'GEOB') {
        items.push(item(id, 'Binary frame (' + fsize + ' bytes)', 'ID3', 'ID3v2'));
      }
      pos = frameStart + fsize;
    }
    if (bytes.length >= 128 && ascii(bytes, bytes.length - 128, 3) === 'TAG') {
      var base = bytes.length - 128;
      var title = latin1(bytes.subarray(base + 3, base + 33)).replace(/\u0000/g, '').trim();
      var artist = latin1(bytes.subarray(base + 33, base + 63)).replace(/\u0000/g, '').trim();
      var album = latin1(bytes.subarray(base + 63, base + 93)).replace(/\u0000/g, '').trim();
      var year = latin1(bytes.subarray(base + 93, base + 97)).replace(/\u0000/g, '').trim();
      var comment = latin1(bytes.subarray(base + 97, base + 125)).replace(/\u0000/g, '').trim();
      if (title) items.push(item('Title', title, 'ID3', 'ID3v1'));
      if (artist) items.push(item('Artist', artist, 'ID3', 'ID3v1'));
      if (album) items.push(item('Album', album, 'ID3', 'ID3v1'));
      if (year) items.push(item('Year', year, 'ID3', 'ID3v1'));
      if (comment) items.push(item('Comment', comment, 'ID3', 'ID3v1'));
    }
    return items;
  }

  /* Tags the ID3 reader does not parse still have to show up in the scan.
     Otherwise a tag the stripper failed to remove would pass the re-scan. */
  function scanMp3(bytes) {
    var items = scanId3(bytes);
    if (indexOfBytes(bytes, fromLatin1('APETAGEX')) >= 0) items.push(item('APE tag', 'APE tag present', 'APE', 'APE tag'));
    if (indexOfBytes(bytes, fromLatin1('LYRICSBEGIN')) >= 0) items.push(item('Lyrics3 tag', 'Lyrics3 tag present', 'Lyrics3', 'Lyrics3 tag'));
    if (id3v2Size(bytes, 0, bytes.length) && !items.some(function (i) { return i.source === 'ID3v2'; })) items.push(item('ID3v2 tag', 'ID3v2 tag present', 'ID3', 'ID3v2'));
    if (id3v2FooterSize(bytes, 0, bytes.length)) items.push(item('ID3v2 tag', 'ID3v2 tag at the end of the file', 'ID3', 'ID3v2 footer'));
    if (bytes.length >= 227 + 128 && ascii(bytes, bytes.length - 128 - 227, 4) === 'TAG+') items.push(item('Extended ID3v1 tag', 'Extended ID3v1 tag present', 'ID3', 'ID3v1'));
    return items;
  }

  function id3v2Size(bytes, at, end) {
    if (at + 10 > end || ascii(bytes, at, 3) !== 'ID3') return 0;
    if (bytes[at + 3] === 0xff || bytes[at + 4] === 0xff) return 0;
    if ((bytes[at + 6] | bytes[at + 7] | bytes[at + 8] | bytes[at + 9]) & 0x80) return 0;
    return 10 + syncsafe(bytes, at + 6) + ((bytes[at + 5] & 0x10) ? 10 : 0);
  }

  /* ID3v2.4 may also sit at the end of the file. It is found by its footer. */
  function id3v2FooterSize(bytes, start, end) {
    if (end - start < 20 || ascii(bytes, end - 10, 3) !== '3DI') return 0;
    var size = syncsafe(bytes, end - 4) + 20;
    return size <= end - start && ascii(bytes, end - size, 3) === 'ID3' ? size : 0;
  }

  function stripMp3(bytes) {
    var start = 0;
    var end = bytes.length;
    var notes = [];
    /* Files that were tagged twice carry more than one ID3v2 tag in a row. */
    for (var guard = 0; guard < 16; guard++) {
      var tagLen = id3v2Size(bytes, start, end);
      if (!tagLen) break;
      if (start + tagLen > end) throw new Error('ID3 tag extends past the end of the file.');
      start += tagLen;
      notes.push('Removed ID3v2 tag (' + tagLen + ' bytes).');
    }
    /* The tags at the end can come in any order, so look again after each one. */
    for (var pass = 0; pass < 16; pass++) {
      var endWas = end;
      if (end - start >= 128 && ascii(bytes, end - 128, 3) === 'TAG') {
        end -= 128;
        notes.push('Removed ID3v1 tag.');
        if (end - start >= 227 && ascii(bytes, end - 227, 4) === 'TAG+') {
          end -= 227;
          notes.push('Removed extended ID3v1 tag.');
        }
      }
      if (end - start >= 15 && ascii(bytes, end - 9, 9) === 'LYRICS200') {
        var lyr = parseInt(ascii(bytes, end - 15, 6), 10);
        if (lyr > 0 && lyr + 15 < end - start && ascii(bytes, end - 15 - lyr, 11) === 'LYRICSBEGIN') {
          end -= lyr + 15;
          notes.push('Removed Lyrics3 tag.');
        }
      }
      if (end - start >= 32 && ascii(bytes, end - 32, 8) === 'APETAGEX') {
        var tagSize = u32le(bytes, end - 32 + 12);
        var flags = u32le(bytes, end - 32 + 20);
        var hasHeader = flags & 0x80000000;
        var remove = tagSize + (hasHeader ? 32 : 0);
        if (remove > 0 && remove < end - start) {
          end -= remove;
          notes.push('Removed APEv2 tag.');
        }
      }
      var footLen = id3v2FooterSize(bytes, start, end);
      if (footLen && footLen < end - start) {
        end -= footLen;
        notes.push('Removed ID3v2 tag from the end of the file (' + footLen + ' bytes).');
      }
      if (end === endWas) break;
    }
    if (!notes.length) notes.push('No ID3 or APE tag was present.');
    var out = bytes.slice(start, end);
    if (!out.length) throw new Error('Stripping the tags left no audio frames. The file was not modified.');
    /* An ID3 tag can sit in front of FLAC, AAC, or anything else. Taking the
       tag off such a file and calling the rest clean left that format's own
       tags (artist, title) in place under a "No metadata detected" result. */
    if (!hasMpegAudio(out)) throw new Error('What follows the ID3 tag is not MPEG audio (it may be FLAC, AAC, or another format with its own tags). The file was not modified.');
    return okResult('mp3', 'full', out, notes, false);
  }

  var MPEG_KBPS_V1 = {
    1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
  };
  var MPEG_KBPS_V2 = {
    1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
  };
  var MPEG_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

  /* Length in bytes of the MPEG audio frame at this offset, or 0 when the
     four bytes there are not a frame header. */
  function mpegFrameLength(b, o) {
    if (o < 0 || o + 4 > b.length || b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) return 0;
    var ver = (b[o + 1] >> 3) & 3;
    var layerBits = (b[o + 1] >> 1) & 3;
    var br = (b[o + 2] >> 4) & 15;
    var sr = (b[o + 2] >> 2) & 3;
    var pad = (b[o + 2] >> 1) & 1;
    if (ver === 1 || layerBits === 0 || br === 0 || br === 15 || sr === 3) return 0;
    var layer = 4 - layerBits;
    var kbps = (ver === 3 ? MPEG_KBPS_V1 : MPEG_KBPS_V2)[layer][br];
    var rate = MPEG_RATES[ver][sr];
    if (layer === 1) return (Math.floor(12000 * kbps / rate) + pad) * 4;
    return Math.floor((layer === 3 && ver !== 3 ? 72000 : 144000) * kbps / rate) + pad;
  }

  /* True when a run of frames starts near the front: three in a row, or
     frames up to the end of a file too short to hold three. One matching
     header is not enough, since any compressed data has byte pairs that look
     like one. Junk before the first frame is common, so a window is searched. */
  function hasMpegAudio(bytes) {
    var limit = Math.min(bytes.length - 4, 128 * 1024);
    for (var i = 0; i <= limit; i++) {
      if (bytes[i] !== 0xff) continue;
      var at = i;
      var frames = 0;
      while (frames < 3) {
        var len = mpegFrameLength(bytes, at);
        if (!len) break;
        frames++;
        at += len;
        if (at + 4 > bytes.length) return true;
      }
      if (frames >= 3) return true;
    }
    return false;
  }

  function looksLikeMp3(bytes) {
    if (ascii(bytes, 0, 3) === 'ID3') return true;
    if (bytes.length < 4 || bytes[0] !== 0xff || (bytes[1] & 0xe0) !== 0xe0) return false;
    var ver = (bytes[1] >> 3) & 3;
    var layer = (bytes[1] >> 1) & 3;
    var br = (bytes[2] >> 4) & 15;
    var sr = (bytes[2] >> 2) & 3;
    if (ver === 1 || layer === 0 || br === 0 || br === 15 || sr === 3) return false;
    return true;
  }

  /* ------------------------------------------------------------------ ZIP / Office / ODF */

  var MAX_ZIP_TOTAL = 1024 * 1024 * 1024;

  async function readZip(bytes) {
    var eocd = -1;
    var min = Math.max(0, bytes.length - 65557);
    for (var i = bytes.length - 22; i >= min; i--) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('ZIP end-of-central-directory was not found.');
    var entries = u16le(bytes, eocd + 10);
    var cdOff = u32le(bytes, eocd + 16);
    if (u16le(bytes, eocd + 4) !== 0 || u16le(bytes, eocd + 6) !== 0 || entries === 0xffff || cdOff === 0xffffffff ||
        (eocd >= 20 && ascii(bytes, eocd - 20, 4) === 'PK\x06\x07')) {
      throw new Error('ZIP64 and multi-part archives are not supported.');
    }
    var out = [];
    var p = cdOff;
    var budget = MAX_ZIP_TOTAL;
    for (var n = 0; n < entries; n++) {
      if (p + 46 > bytes.length || ascii(bytes, p, 4) !== 'PK\x01\x02') throw new Error('Bad ZIP central directory.');
      var flags = u16le(bytes, p + 8);
      var method = u16le(bytes, p + 10);
      var wantCrc = u32le(bytes, p + 16);
      var compSize = u32le(bytes, p + 20);
      var fullSize = u32le(bytes, p + 24);
      var nameLen = u16le(bytes, p + 28);
      var extraLen = u16le(bytes, p + 30);
      var commentLen = u16le(bytes, p + 32);
      var localOff = u32le(bytes, p + 42);
      var name = new TextDecoder('utf-8').decode(bytes.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      /* An encrypted entry would otherwise be copied as if it were plain data
         and written back without its encryption flag. */
      if (flags & 1) throw new Error('This ZIP has encrypted entries.');
      if (compSize === 0xffffffff || fullSize === 0xffffffff || localOff === 0xffffffff) throw new Error('ZIP64 and multi-part archives are not supported.');
      if (localOff + 30 > bytes.length || ascii(bytes, localOff, 4) !== 'PK\x03\x04') throw new Error('Bad ZIP local header for ' + name);
      var lname = u16le(bytes, localOff + 26);
      var lextra = u16le(bytes, localOff + 28);
      var dataStart = localOff + 30 + lname + lextra;
      if (dataStart + compSize > bytes.length) throw new Error('ZIP entry ' + name + ' runs past the end of the file.');
      /* Total expanded size is capped so a small archive cannot exhaust memory. */
      if (fullSize > budget) throw new Error('This ZIP expands past the ' + Math.round(MAX_ZIP_TOTAL / 1048576) + ' MB safety limit.');
      var comp = bytes.subarray(dataStart, dataStart + compSize);
      var data;
      if (method === 0) data = comp.slice();
      else if (method === 8) data = await inflate(comp, 'deflate-raw', Math.max(1, fullSize));
      else throw new Error('Unsupported ZIP compression method ' + method + ' in ' + name);
      /* The declared size and checksum must match what was read. If they do not,
         the archive is damaged or built to confuse, and rewriting it is a guess. */
      if (data.length !== fullSize) throw new Error('ZIP entry ' + name + ' does not match its declared size.');
      if (crc32(data) !== wantCrc) throw new Error('ZIP entry ' + name + ' failed its checksum.');
      budget -= data.length;
      out.push({ name: name, data: data });
    }
    return out;
  }

  function writeZip(entries) {
    var parts = [];
    var central = [];
    var offset = 0;
    var enc = new TextEncoder();
    /* No ZIP64 here, so the classic limits are hard limits. Past them the
       header fields wrap and the archive is silently corrupt. */
    if (entries.length > 0xfffe) throw new Error('Too many files for one ZIP.');
    /* 1980-01-01 00:00. A zero date is not a valid DOS date, and the real
       time would be one more thing the output says about when it was made. */
    var DOS_DATE = 0x0021;
    for (var i = 0; i < entries.length; i++) {
      var nameBytes = enc.encode(entries[i].name);
      var data = entries[i].data;
      /* An entry may bring its own deflate stream (see deflateEntries). */
      var body = entries[i].deflated || data;
      var method = entries[i].deflated ? 8 : 0;
      var crc = crc32(data);
      /* Bit 11 says the name is UTF-8. Without it, readers decode non-ASCII
         names as CP437 and show the wrong characters. */
      var gp = 0;
      for (var nb = 0; nb < nameBytes.length; nb++) if (nameBytes[nb] > 127) { gp = 0x0800; break; }
      if (nameBytes.length > 0xffff) throw new Error('A file name is too long for a ZIP.');
      if (data.length > 0xfffffffe || offset + 30 + nameBytes.length + body.length > 0xfffffffe) throw new Error('The files are too large for one ZIP (4 GB limit).');
      var local = new Uint8Array(30 + nameBytes.length);
      var dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, gp, true);
      dv.setUint16(8, method, true);
      dv.setUint16(12, DOS_DATE, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, body.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, nameBytes.length, true);
      local.set(nameBytes, 30);
      parts.push(local, body);
      var c = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(c.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, gp, true);
      cv.setUint16(10, method, true);
      cv.setUint16(14, DOS_DATE, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, body.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      c.set(nameBytes, 46);
      central.push(c);
      offset += local.length + body.length;
    }
    var cdSize = 0;
    for (var k = 0; k < central.length; k++) cdSize += central[k].length;
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    return concat(parts.concat(central, [eocd]));
  }

  /* Office and OpenDocument parts are XML and compress to a fraction of their
     size. Written stored, a stripped document came out several times larger
     than the file that went in. The mimetype entry of an OpenDocument file has
     to stay stored. Without CompressionStream the entries are left as they are. */
  async function deflateEntries(entries) {
    if (typeof CompressionStream !== 'function') return entries;
    var out = [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var packed = null;
      if (e.name !== 'mimetype' && e.data.length > 64) {
        try {
          var reader = new Blob([e.data]).stream().pipeThrough(new CompressionStream('deflate-raw')).getReader();
          var parts = [];
          for (;;) {
            var step = await reader.read();
            if (step.done) break;
            parts.push(step.value);
          }
          packed = concat(parts);
        } catch (err) { return entries; }
      }
      out.push(packed && packed.length < e.data.length ? { name: e.name, data: e.data, deflated: packed } : e);
    }
    return out;
  }

  var EMPTY_ODF_META = fromLatin1(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.2"><office:meta/></office:document-meta>\n'
  );

  /* Names and account identifiers that Office writes outside docProps:
     comment and revision authors, initials, sign-in ids, the comment author
     lists of PowerPoint and Excel, and the local folder path Excel records
     (which usually contains the Windows user name). Values are blanked, not
     removed, so every index and reference in the document still resolves. */
  /* Rules marked attr change attributes, so they run on tags only. Run on the
     whole part, they also rewrote the document's own words: a sentence such as
     userName="admin" in a report lost its value. */
  var OFFICE_SCRUB = [
    { attr: true, re: /\b((?:[A-Za-z0-9]+:)?(?:author|initials|userId|userName|lastModifiedBy|refreshedBy))=(?:"[^"]*"|'[^']*')/g, to: '$1=""' },
    /* Revision and comment timestamps, and the revision save ids Word uses to
       tell editing sessions apart. All are optional attributes. */
    { attr: true, file: /^word\//i, re: /\s+w(?:16du)?:date(?:Utc)?=(?:"[^"]*"|'[^']*')/g, to: '' },
    { attr: true, file: /^word\//i, re: /\s+w:rsid[A-Za-z]*=(?:"[^"]*"|'[^']*')/g, to: '' },
    { file: /^word\/settings\.xml$/i, re: /<w:rsids\b[^>]*>[\s\S]*?<\/w:rsids>/g, to: '' },
    /* A fixed id Word and Excel give a document when it is first saved. Every
       copy carries it, so it links a stripped copy to the original. */
    { file: /^word\/settings\.xml$/i, re: /<w1[45]:docId\b[^>]*?(?:\/>|>\s*<\/w1[45]:docId>)/g, to: '' },
    { file: /^xl\/workbook\.xml$/i, re: /<xr:revisionPtr\b[^>]*?(?:\/>|>\s*<\/xr:revisionPtr>)/g, to: '' },
    /* The attached template and the mail merge source are stored as paths on
       the author's machine. */
    { file: /^word\/settings\.xml$/i, re: /<w:attachedTemplate\b[^>]*?(?:\/>|>\s*<\/w:attachedTemplate>)/g, to: '' },
    { file: /^word\/settings\.xml$/i, re: /<w:mailMerge\b[^>]*>[\s\S]*?<\/w:mailMerge>/g, to: '' },
    { file: /\.rels$/i, re: /<Relationship\b[^>]*\/(?:attachedTemplate|mailMergeSource|mailMergeHeaderSource|thumbnail|changesInfo|revisionInfo)"[^>]*?(?:\/>|>\s*<\/Relationship>)/g, to: '' },
    { attr: true, file: /(?:commentAuthors|(?:^|\/)authors)\.xml$/i, re: /\b(name)=(?:"[^"]*"|'[^']*')/g, to: '$1=""' },
    { attr: true, file: /revisions\/userNames\.xml$/i, re: /\b(name)=(?:"[^"]*"|'[^']*')/g, to: '$1=""' },
    { attr: true, file: /persons\/[^\/]*\.xml$/i, re: /\b(displayName)=(?:"[^"]*"|'[^']*')/g, to: '$1=""' },
    { file: /comments?\d*\.xml$/i, re: /(<(?:[A-Za-z0-9]+:)?author(?:\s[^<>]*)?>)[^<]*(<\/(?:[A-Za-z0-9]+:)?author>)/g, to: '$1$2' },
    { re: /<mc:AlternateContent\b[^>]*>\s*<mc:Choice\b[^>]*>\s*<x15ac:absPath\b[^>]*\/>\s*<\/mc:Choice>\s*<\/mc:AlternateContent>/g, to: '' },
    { re: /(<x15ac:absPath\b[^>]*\burl=)(?:"[^"]*"|'[^']*')/g, to: '$1""' }
  ];
  /* An element tag, with quoted attribute values read as a unit. Comments,
     declarations, and closing tags are not matched. */
  var XML_TAG = /<(?![!?\/])(?:[^<>"']|"[^"]*"|'[^']*')*>/g;
  /* PowerPoint keeps a change log with each editor's name, account id, and
     save times in these parts. Nothing in the deck refers to them. */
  function isChangeHistoryPart(name) {
    return /^ppt\/(?:changesInfos\/|revisionInfo\.xml$)/i.test(name);
  }
  /* ---- clean-up the caller can ask for ----
     These change what the document says or shows, so none of them runs
     unless it is asked for. */

  var TAG_REST = '(?:[^<>"\']|"[^"]*"|\'[^\']*\')*>';

  /* The element that starts at this tag: through its closing tag, or just
     the tag when it closes itself. Elements of these kinds do not nest. */
  function elementEnd(text, at, tagEnd, name) {
    if (text.charAt(tagEnd - 2) === '/') return tagEnd;
    var close = text.indexOf('</' + name + '>', tagEnd);
    return close < 0 ? -1 : close + name.length + 3;
  }

  /* The table row around a position, with rows of nested tables counted. */
  function enclosingRow(text, at) {
    var start = at;
    for (;;) {
      start = text.lastIndexOf('<w:tr', start - 1);
      if (start < 0) return null;
      var c = text.charAt(start + 5);
      if (c === '>' || c === ' ') break;
    }
    var re = /<w:tr(?=[\s>])|<\/w:tr>/g;
    re.lastIndex = start + 1;
    var depth = 1;
    var m;
    while ((m = re.exec(text))) {
      depth += m[0].charAt(1) === '/' ? -1 : 1;
      if (!depth) return [start, m.index + m[0].length];
    }
    return null;
  }

  /* Accept every tracked change in a Word part: inserted text stays, deleted
     text goes, moved text stays where it was moved to, and formatting
     changes keep the new formatting. */
  function acceptWordChanges(text) {
    var m;
    /* A deleted table row is marked inside the row's own properties. */
    var rowMark = /<w:trPr>(?:(?!<\/w:trPr>)[\s\S])*?<w:del(?=[\s\/>])/g;
    while ((m = rowMark.exec(text))) {
      var row = enclosingRow(text, m.index);
      if (!row) break;
      text = text.slice(0, row[0]) + text.slice(row[1]);
      rowMark.lastIndex = row[0];
    }
    var out = '';
    var from = 0;
    var tag = new RegExp('<(\\/?)w:(del|ins|moveFrom|moveTo|rPrChange|pPrChange|sectPrChange|tblPrChange|tblGridChange|tcPrChange|trPrChange|tblPrExChange|numberingChange)(?=[\\s>\\/])' + TAG_REST, 'g');
    while ((m = tag.exec(text))) {
      var end = m.index + m[0].length;
      var name = m[2];
      if (!m[1] && name !== 'ins' && name !== 'moveTo') {
        /* Deleted text, the place text was moved from, and the record of the
           old formatting: the whole element goes. */
        end = elementEnd(text, m.index, end, 'w:' + name);
        if (end < 0) break;
      }
      out += text.slice(from, m.index);
      from = end;
      tag.lastIndex = end;
    }
    out += text.slice(from);
    return out.replace(/<w:(?:moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd|customXml(?:Ins|Del|MoveFrom|MoveTo)Range(?:Start|End)|cellIns)\b[^>]*\/>/g, '');
  }

  function removeWordCommentMarks(text) {
    return text
      .replace(/<w:r(?=[\s>])[^>]*>\s*(?:<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>\s*)?<w:commentReference\b[^>]*\/>\s*<\/w:r>/g, '')
      .replace(/<w:(?:commentRangeStart|commentRangeEnd|commentReference)\b[^>]*\/>/g, '');
  }

  /* Parts that hold nothing but comments, their authors, or the change log. */
  function isCommentPart(name) {
    return /^word\/(?:comments|commentsExtended|commentsIds|commentsExtensible|people)\.xml$/i.test(name) ||
      /^ppt\/(?:comments\/.+|commentAuthors\.xml|authors\.xml)$/i.test(name) ||
      /^xl\/(?:comments\d*\.xml|threadedComments\/.+|persons\/.+)$/i.test(name);
  }
  function isChangeLogPart(name) { return /^xl\/revisions\//i.test(name); }
  function isCustomXmlPart(name) { return /^customXml\//i.test(name); }

  /* Parts are also found by what the package says they are, since a writer
     is free to name them as it likes: every part a relationship of one of
     these kinds points at. */
  var COMMENT_RELS = /\/(?:comments|commentsExtended|commentsIds|commentsExtensible|people|commentAuthors|authors|threadedComment|person)$/;
  var CUSTOM_XML_RELS = /\/(?:customXml|customXmlProps)$/;
  var CHANGE_LOG_RELS = /\/(?:revisionHeaders|revisionLog|usernames)$/;
  function partsByRelType(entries, typeRe) {
    var found = {};
    var dec = new TextDecoder('utf-8', { fatal: false });
    for (var r = 0; r < entries.length; r++) {
      if (!/\.rels$/i.test(entries[r].name)) continue;
      var source = entries[r].name === '_rels/.rels' ? '' : relsSource(entries[r].name);
      if (source == null) continue;
      var tagRe = /<Relationship\b[^>]*>/g;
      var text = dec.decode(entries[r].data);
      var tm;
      while ((tm = tagRe.exec(text))) {
        var type = /\bType="([^"]+)"/.exec(tm[0]);
        var target = /\bTarget="([^"]+)"/.exec(tm[0]);
        if (!type || !target || /TargetMode="External"/.test(tm[0]) || !typeRe.test(type[1])) continue;
        found[resolvePart(source, target[1])] = 1;
      }
    }
    return found;
  }

  /* Excel draws each note as a shape in a VML part. A part that holds only
     note shapes goes with the notes. One that also holds form controls stays. */
  function planNoteShapes(entries, plan) {
    var byName = {};
    for (var i = 0; i < entries.length; i++) byName[entries[i].name] = entries[i];
    var dec = new TextDecoder('utf-8', { fatal: false });
    for (var r = 0; r < entries.length; r++) {
      var relsName = entries[r].name;
      if (!/^xl\/worksheets\/_rels\/[^\/]+\.rels$/i.test(relsName)) continue;
      var source = relsSource(relsName);
      if (!source || !byName[source]) continue;
      var tagRe = /<Relationship\b[^>]*>/g;
      var relText = dec.decode(entries[r].data);
      var tm;
      while ((tm = tagRe.exec(relText))) {
        if (!/Type="[^"]*\/vmlDrawing"/.test(tm[0])) continue;
        var idm = /\bId="([^"]+)"/.exec(tm[0]);
        var tgm = /\bTarget="([^"]+)"/.exec(tm[0]);
        if (!idm || !tgm) continue;
        var part = resolvePart(source, tgm[1]);
        if (!byName[part]) continue;
        var vml = dec.decode(byName[part].data);
        var kinds = vml.match(/ObjectType="[^"]*"/g) || [];
        if (!kinds.length || kinds.some(function (k) { return k !== 'ObjectType="Note"'; })) continue;
        var text = plan.text[source] != null ? plan.text[source] : dec.decode(byName[source].data);
        plan.text[source] = text.replace(new RegExp('<legacyDrawing\\b[^>]*\\b[A-Za-z0-9]+:id="' + escapeRe(idm[1]) + '"[^>]*?(?:\\/>|>\\s*<\\/legacyDrawing>)', 'g'), '');
        plan.dropped[part] = 1;
      }
    }
  }

  /* The same idea for OpenDocument: change-tracking and annotation authors
     live in content.xml and styles.xml, not in meta.xml. */
  var ODF_EPOCH = '1970-01-01T00:00:00';
  var ODF_SCRUB = [
    { re: /(<dc:creator>)[^<]*(<\/dc:creator>)/g, to: '$1$2' },
    { re: /(<meta:creator-initials>)[^<]*(<\/meta:creator-initials>)/g, to: '$1$2' },
    /* change-info needs a dc:date to stay valid, so the time is reset, not removed. */
    { re: /(<dc:date>)[^<]*(<\/dc:date>)/g, to: function (_, a, b) { return a + ODF_EPOCH + b; } }
  ];
  /* settings.xml records the printer, its driver blob, and the data source
     the document was last connected to. */
  var ODF_SETTINGS_NAMES = 'PrinterName|PrinterSetup|PrintFaxName|CurrentDatabaseDataSource|CurrentDatabaseCommand';
  var ODF_SETTINGS_SCRUB = new RegExp('(<config:config-item\\b[^>]*config:name="(?:' + ODF_SETTINGS_NAMES + ')"[^>]*>)[^<]+(<\\/config:config-item>)', 'g');

  /* A path on the machine that wrote the file. It usually holds the account
     name. Matched in the scan only: where the path sits decides whether it
     can be taken out without breaking the document. */
  var LOCAL_PATH = /file:\/\/[^"'<>\s]+|(?:^|[^A-Za-z0-9])[A-Za-z]:\\[^"'<>|?*\r\n]{2,}|\\\\[A-Za-z0-9._$-]+\\[^"'<>|?*\r\n]+|\/(?:Users|home)\/[^\/"'<>\s]+\/[^"'<>\s]*/g;

  function relsSource(relsName) {
    var m = /^(.*?)_rels\/([^\/]+)\.rels$/i.exec(relsName);
    return m ? m[1] + m[2] : null;
  }
  function resolvePart(source, target) {
    if (target.charAt(0) === '/') return target.slice(1);
    var base = source.split('/');
    base.pop();
    var parts = target.split('/');
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === '..') base.pop();
      else if (parts[i] !== '.' && parts[i] !== '') base.push(parts[i]);
    }
    return base.join('/');
  }
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /* Printer settings parts name the printer and often the print server. A
     part is dropped only when every reference to it could be taken out of
     the sheet or section that points at it. Otherwise it stays and the scan
     reports it. */
  function planPrinterRemoval(entries) {
    var byName = {};
    for (var i = 0; i < entries.length; i++) byName[entries[i].name] = entries[i];
    var plan = { parts: {}, relIds: {}, text: {} };
    var blocked = {};
    var dec = new TextDecoder('utf-8', { fatal: false });
    for (var r = 0; r < entries.length; r++) {
      var relsName = entries[r].name;
      if (!/\.rels$/i.test(relsName)) continue;
      var source = relsSource(relsName);
      if (!source || !byName[source]) continue;
      var relText = dec.decode(entries[r].data);
      var tagRe = /<Relationship\b[^>]*>/g;
      var tm;
      while ((tm = tagRe.exec(relText))) {
        var tag = tm[0];
        if (!/Type="[^"]*\/printerSettings"/.test(tag)) continue;
        var idm = /\bId="([^"]+)"/.exec(tag);
        var tgm = /\bTarget="([^"]+)"/.exec(tag);
        if (!idm || !tgm) continue;
        var part = resolvePart(source, tgm[1]);
        var text = plan.text[source] != null ? plan.text[source] : dec.decode(byName[source].data);
        var id = escapeRe(idm[1]);
        var next = text
          .replace(new RegExp('<w:printerSettings\\b[^>]*\\b[A-Za-z0-9]+:id="' + id + '"[^>]*?(?:\\/>|>\\s*<\\/w:printerSettings>)', 'g'), '')
          .replace(new RegExp('(<(?:[A-Za-z0-9]+:)?pageSetup\\b[^>]*?)\\s+[A-Za-z0-9]+:id="' + id + '"', 'g'), '$1');
        if (new RegExp('\\b[A-Za-z0-9]+:id="' + id + '"').test(next)) { blocked[part] = 1; continue; }
        plan.text[source] = next;
        plan.parts[part] = 1;
        if (!plan.relIds[relsName]) plan.relIds[relsName] = {};
        plan.relIds[relsName][idm[1]] = 1;
      }
    }
    for (var b in blocked) delete plan.parts[b];
    return plan;
  }

  /* What the scrub rules above target, as report rows. The scan and the
     scrub have to agree, or the re-scan cannot vouch for the scrub. */
  function addLocalPaths(text, add) {
    var seen = {};
    var m;
    LOCAL_PATH.lastIndex = 0;
    var count = 0;
    while ((m = LOCAL_PATH.exec(text)) && count < 10) {
      var path = m[0].replace(/^[^A-Za-z\\\/]/, '');
      if (seen[path]) continue;
      seen[path] = 1;
      count++;
      add('Local path', path);
    }
  }

  function officeIdentityItems(name, text, label, odf) {
    var items = [];
    var m;
    function add(tag, value) {
      value = String(value || '').trim();
      if (value.length > 200) value = value.slice(0, 200) + '…';
      if (value && items.length < 40) items.push(item(tag, value, label, name));
    }
    if (odf) {
      if (/(?:^|\/)(?:content|styles)\.xml$/i.test(name)) {
        var oc = /<(?:dc:(creator)|meta:(creator-initials))>([^<]+)</g;
        while ((m = oc.exec(text))) add(m[1] || m[2], m[3]);
        var od = /<dc:date>([^<]+)</g;
        var odCount = 0;
        while ((m = od.exec(text)) && odCount < 5) {
          if (m[1].trim() === ODF_EPOCH) continue;
          odCount++;
          add('date', m[1]);
        }
        if (/<text:tracked-changes\b[^>]*>\s*<text:changed-region\b/.test(text)) add('Tracked changes', 'Tracked changes are still in the document, including any deleted text. Accept or reject them in the editor.');
        addLocalPaths(text, add);
      }
      if (/(?:^|\/)settings\.xml$/i.test(name)) {
        var os = new RegExp('<config:config-item\\b[^>]*config:name="(' + ODF_SETTINGS_NAMES + ')"[^>]*>([^<]+)<', 'g');
        while ((m = os.exec(text))) add(m[1], m[2]);
        addLocalPaths(text, add);
      }
      return items;
    }
    /* Attributes are read from tags only, the same text the scrub rules
       change. The document's own words are not attributes. */
    var tags = (text.match(XML_TAG) || []).join('\n');
    var attr = /\b(?:[A-Za-z0-9]+:)?(author|initials|userId|userName|lastModifiedBy|refreshedBy)=(?:"([^"]+)"|'([^']+)')/g;
    while ((m = attr.exec(tags))) add(m[1], m[2] != null ? m[2] : m[3]);
    if (/^word\//i.test(name)) {
      var wd = /\sw(?:16du)?:date(?:Utc)?=(?:"([^"]+)"|'([^']+)')/g;
      var dates = 0;
      while ((m = wd.exec(tags)) && dates++ < 5) add('revision date', m[1] != null ? m[1] : m[2]);
      if (/\sw:rsid[A-Za-z]*=|<w:rsids\b/.test(tags)) add('rsid', 'Revision save identifiers');
      if (/<w1[45]:docId\b/.test(tags)) add('Document id', 'A fixed identifier that links copies of this document');
      if (/<w:attachedTemplate\b/.test(text)) add('attachedTemplate', 'Attached template reference');
      if (/<w:mailMerge\b/.test(text)) add('mailMerge', 'Mail merge data source settings');
      if (/<w:(?:ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge)\b/.test(text)) add('Tracked changes', 'Tracked insertions or deletions are still in the document, including any deleted text. Accept or reject them in Word.');
    }
    if (/^xl\/workbook\.xml$/i.test(name) && /<xr:revisionPtr\b/.test(tags)) add('Document id', 'A fixed identifier that links copies of this workbook');
    if (/(?:^|\/)connections\.xml$/i.test(name)) {
      var cn = /\b(connection|sourceFile|odcFile|url)=(?:"([^"]+)"|'([^']+)')/g;
      while ((m = cn.exec(tags))) add('Data connection', m[2] != null ? m[2] : m[3]);
    }
    addLocalPaths(text, add);
    if (/(?:commentAuthors|(?:^|\/)authors|revisions\/userNames)\.xml$/i.test(name) || isChangeHistoryPart(name)) {
      var nm = /\bname=(?:"([^"]+)"|'([^']+)')/g;
      while ((m = nm.exec(tags))) add('author', m[1] != null ? m[1] : m[2]);
    }
    if (isChangeHistoryPart(name)) add('Change history', 'Editing history with editor names, account ids, and save times');
    if (/persons\/[^\/]*\.xml$/i.test(name)) {
      var dn = /\bdisplayName=(?:"([^"]+)"|'([^']+)')/g;
      while ((m = dn.exec(tags))) add('author', m[1] != null ? m[1] : m[2]);
    }
    if (/comments?\d*\.xml$/i.test(name)) {
      var au = /<(?:[A-Za-z0-9]+:)?author(?:\s[^<>]*)?>([^<]+)</g;
      while ((m = au.exec(text))) add('author', m[1]);
    }
    var ap = /<x15ac:absPath\b[^>]*\burl=(?:"([^"]+)"|'([^']+)')/g;
    while ((m = ap.exec(tags))) add('absPath', m[1] != null ? m[1] : m[2]);
    return items;
  }

  function scrubOdfXml(data) {
    var text = new TextDecoder('utf-8', { fatal: false }).decode(data);
    var next = text;
    for (var r = 0; r < ODF_SCRUB.length; r++) next = next.replace(ODF_SCRUB[r].re, ODF_SCRUB[r].to);
    if (next === text) return null;
    return new TextEncoder().encode(next);
  }

  function scrubOfficeXml(name, data, plan) {
    var orig = new TextDecoder('utf-8', { fatal: false }).decode(data);
    var text = plan && plan.text[name] != null ? plan.text[name] : orig;
    var notes = [];
    if (text !== orig) notes.push('Removed a reference to a removed part in ' + name);
    if (plan && name === '[Content_Types].xml') {
      for (var gone in plan.dropped) {
        text = text.replace(new RegExp('<Override\\b[^>]*PartName="/' + escapeRe(gone) + '"[^>]*?(?:\\/>|>\\s*<\\/Override>)', 'g'), '');
      }
    }
    if (plan && /\.rels$/i.test(name)) {
      /* A relationship left pointing at a removed part makes Office report
         the file as damaged, so every one that does is taken out. */
      var relSource = name === '_rels/.rels' ? '' : relsSource(name);
      if (relSource != null) {
        text = text.replace(/<Relationship\b[^>]*?(?:\/>|>\s*<\/Relationship>)/g, function (rel) {
          if (/TargetMode="External"/.test(rel)) return rel;
          var target = /\bTarget="([^"]+)"/.exec(rel);
          return target && plan.dropped[resolvePart(relSource, target[1])] ? '' : rel;
        });
      }
    }
    if (plan && plan.relIds[name]) {
      for (var rid in plan.relIds[name]) {
        text = text.replace(new RegExp('<Relationship\\b[^>]*\\bId="' + escapeRe(rid) + '"[^>]*?(?:\\/>|>\\s*<\\/Relationship>)', 'g'), '');
      }
    }
    /* Only the three property parts are removed, so only their entries go.
       Both spellings of an empty element are matched: a relationship left
       pointing at a deleted part makes Office report the file as damaged. */
    if (name === '[Content_Types].xml') {
      text = text.replace(/<Override\b[^>]*PartName="\/docProps\/(?:core|app|custom)\.xml"[^>]*?(?:\/>|>\s*<\/Override>)/gi, '');
    }
    if (/\.rels$/i.test(name)) {
      text = text.replace(/<Relationship\b[^>]*(?:docProps\/(?:core|app|custom)\.xml|core-properties|extended-properties|custom-properties|digital-signature\/origin)[^>]*?(?:\/>|>\s*<\/Relationship>)/gi, '');
    }
    if (/\.(xml|rels|vml)$/i.test(name)) {
      var next = text;
      var attrRules = [];
      for (var r = 0; r < OFFICE_SCRUB.length; r++) {
        if (OFFICE_SCRUB[r].file && !OFFICE_SCRUB[r].file.test(name)) continue;
        if (OFFICE_SCRUB[r].attr) attrRules.push(OFFICE_SCRUB[r]);
        else next = next.replace(OFFICE_SCRUB[r].re, OFFICE_SCRUB[r].to);
      }
      next = next.replace(XML_TAG, function (tag) {
        if (tag.indexOf('=') < 0) return tag;
        for (var a = 0; a < attrRules.length; a++) tag = tag.replace(attrRules[a].re, attrRules[a].to);
        return tag;
      });
      if (next !== text) notes.push('Cleared names, dates, and other identifying details in ' + name);
      text = next;
    }
    if (text === orig) return { changed: false, data: data, notes: notes };
    notes.unshift('Updated ' + name);
    return { changed: true, data: new TextEncoder().encode(text), notes: notes };
  }

  /* The main part's content type names the exact kind of document. The kind
     decides the output extension: Office refuses a .docx that is really a
     macro-enabled .docm. */
  var WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
  var EXCEL = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  var POWERPOINT = 'application/vnd.openxmlformats-officedocument.presentationml.';
  var OOXML_KINDS = [
    ['docx', WORD + 'document.main+xml', WORD + 'document'],
    ['dotx', WORD + 'template.main+xml', WORD + 'template'],
    ['docm', 'application/vnd.ms-word.document.macroenabled.main+xml', 'application/vnd.ms-word.document.macroEnabled.12'],
    ['dotm', 'application/vnd.ms-word.template.macroenabledtemplate.main+xml', 'application/vnd.ms-word.template.macroEnabled.12'],
    ['xlsx', EXCEL + 'sheet.main+xml', EXCEL + 'sheet'],
    ['xltx', EXCEL + 'template.main+xml', EXCEL + 'template'],
    ['xlsm', 'application/vnd.ms-excel.sheet.macroenabled.main+xml', 'application/vnd.ms-excel.sheet.macroEnabled.12'],
    ['xltm', 'application/vnd.ms-excel.template.macroenabled.main+xml', 'application/vnd.ms-excel.template.macroEnabled.12'],
    ['pptx', POWERPOINT + 'presentation.main+xml', POWERPOINT + 'presentation'],
    ['potx', POWERPOINT + 'template.main+xml', POWERPOINT + 'template'],
    ['ppsx', POWERPOINT + 'slideshow.main+xml', POWERPOINT + 'slideshow'],
    ['pptm', 'application/vnd.ms-powerpoint.presentation.macroenabled.main+xml', 'application/vnd.ms-powerpoint.presentation.macroEnabled.12'],
    ['potm', 'application/vnd.ms-powerpoint.template.macroenabled.main+xml', 'application/vnd.ms-powerpoint.template.macroEnabled.12'],
    ['ppsm', 'application/vnd.ms-powerpoint.slideshow.macroenabled.main+xml', 'application/vnd.ms-powerpoint.slideshow.macroEnabled.12']
  ];
  function isOoxml(format) {
    for (var i = 0; i < OOXML_KINDS.length; i++) if (OOXML_KINDS[i][0] === format) return true;
    return false;
  }
  function isOdf(format) { return format === 'odt' || format === 'ods' || format === 'odp'; }

  /* Document property parts. Office writes them to docProps/. Files made by
     .NET tools keep the same data in package/services/metadata/, so the
     package relationships are followed too. */
  function propertyParts(entries) {
    var found = {};
    for (var i = 0; i < entries.length; i++) {
      var name = entries[i].name;
      if (/^docprops\/(?:core|app|custom)\.xml$/i.test(name) || /\.psmdcp$/i.test(name)) found[name] = 1;
      if (!/^_rels\/\.rels$/i.test(name)) continue;
      var text = new TextDecoder('utf-8', { fatal: false }).decode(entries[i].data);
      var re = /<Relationship\b[^>]*>/g;
      var m;
      while ((m = re.exec(text))) {
        if (!/\bType=["'][^"']*\/(?:core|extended|custom)-properties["']/.test(m[0])) continue;
        var target = /\bTarget=["']([^"']+)["']/.exec(m[0]);
        if (target) found[resolvePart('', target[1])] = 1;
      }
    }
    return found;
  }

  /* A digital signature covers the original bytes, so it is broken by any
     rewrite. What is left of it is the signer's certificate. */
  function isSignaturePart(name, odf) {
    return odf ? /^META-INF\/[^\/]*signatures[^\/]*\.xml$/i.test(name) : /^_xmlsignatures\//i.test(name);
  }

  var OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  /* What an unsupported part inside a package is:
     'macros' and 'object' are OLE containers, which hold their own author and
     path fields, 'unknown' is a part this tool cannot look into, and '' is one
     with nothing to check (fonts, bitmaps, and parts handled elsewhere). */
  function opaquePart(name, data) {
    if (!data.length || /\.(?:xml|rels|vml|rdf|svg|bmp|odttf|fntdata|ttf|otf)$/i.test(name)) return '';
    if (/(?:^|\/)(?:mimetype|layout-cache)$/i.test(name) || /(?:^|\/)printersettings\//i.test(name)) return '';
    if (/(?:^|\/)vbaProject\.bin$/i.test(name)) return 'macros';
    if (startsWith(data, OLE_MAGIC)) return 'object';
    return 'unknown';
  }

  /* SVG pictures inside a package. The drawing stays. Editor data goes:
     metadata, editor attributes such as the file name and export path, and
     comments. A comment with a brace may be wrapping a style sheet. */
  function scrubSvg(text) {
    return text
      .replace(/<((?:[A-Za-z0-9]+:)?metadata)\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/\1\s*>)/g, '')
      .replace(/<(sodipodi:namedview)\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/\1\s*>)/g, '')
      .replace(/\s(?:sodipodi|inkscape):[A-Za-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*')/g, '')
      .replace(/<!--[\s\S]*?-->/g, function (c) { return c.indexOf('{') >= 0 ? c : ''; });
  }
  function svgItems(text, label, name) {
    var items = parseXmp(text, name).filter(function (i) { return !/^(?:href|space|lang)$/.test(i.tag); });
    if (scrubSvg(text) !== text && !items.length) items.push(item('SVG editor data', 'Metadata, editor attributes, or comments', label, name));
    else if (scrubSvg(text) === text) items = [];
    addLocalPaths(scrubSvg(text), function (tag, value) { items.push(item(tag, value, label, name)); });
    return items;
  }

  function classifyZip(entries) {
    var mime = null;
    var ct = null;
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].name === 'mimetype') mime = latin1(entries[i].data);
      if (entries[i].name === '[Content_Types].xml') ct = new TextDecoder('utf-8', { fatal: false }).decode(entries[i].data);
    }
    if (mime) {
      if (mime.indexOf('opendocument.text') >= 0) return fmt('odt', 'ODT', 'full', 'application/vnd.oasis.opendocument.text');
      if (mime.indexOf('opendocument.spreadsheet') >= 0) return fmt('ods', 'ODS', 'full', 'application/vnd.oasis.opendocument.spreadsheet');
      if (mime.indexOf('opendocument.presentation') >= 0) return fmt('odp', 'ODP', 'full', 'application/vnd.oasis.opendocument.presentation');
    }
    if (ct) {
      var types = ct.toLowerCase();
      for (var k = 0; k < OOXML_KINDS.length; k++) {
        if (types.indexOf(OOXML_KINDS[k][1]) >= 0) return fmt(OOXML_KINDS[k][0], OOXML_KINDS[k][0].toUpperCase(), 'full', OOXML_KINDS[k][2]);
      }
      if (types.indexOf('ms-excel.sheet.binary') >= 0) return fmt('xlsb', 'XLSB', 'unsupported', 'application/vnd.ms-excel.sheet.binary.macroEnabled.12');
      if (ct.indexOf('wordprocessingml') >= 0) return fmt('docx', 'DOCX', 'full', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      if (ct.indexOf('spreadsheetml') >= 0) return fmt('xlsx', 'XLSX', 'full', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      if (ct.indexOf('presentationml') >= 0) return fmt('pptx', 'PPTX', 'full', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    }
    return fmt('zip', 'ZIP', 'unsupported', 'application/zip');
  }

  async function scanOffice(bytes, depth) {
    depth = depth || 0;
    var entries = await readZip(bytes);
    var kind = classifyZip(entries);
    var odf = isOdf(kind.format);
    var props = odf ? {} : propertyParts(entries);
    var items = [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var lower = e.name.toLowerCase();
      if (props[e.name] || /docprops\/.*\.xml$/.test(lower) || (odf ? /(?:^|\/)meta\.xml$/.test(lower) : lower === 'meta.xml')) {
        var text = new TextDecoder('utf-8', { fatal: false }).decode(e.data);
        var re = /<(?:([A-Za-z0-9]+):)?([A-Za-z0-9]+)(?:\s[^<>]*)?>([^<]{1,500})<\/(?:\1:)?\2>/g;
        var m;
        while ((m = re.exec(text))) {
          var value = m[3].trim();
          if (!value) continue;
          items.push(item(m[2], value, kind.label, e.name));
        }
      }
      if (isSignaturePart(e.name, odf) && !/_rels\//.test(e.name) && e.data.length) {
        items.push(item('Digital signature', 'The signature holds the signer\'s certificate', kind.label, e.name));
      }
      if (/\.svg$/.test(lower)) items.push.apply(items, svgItems(new TextDecoder('utf-8', { fatal: false }).decode(e.data), kind.label, e.name));
      if (/\.(xml|rels|vml)$/i.test(e.name)) {
        var xml = new TextDecoder('utf-8', { fatal: false }).decode(e.data);
        items.push.apply(items, officeIdentityItems(e.name, xml, kind.label, odf));
      }
      if (odf && /^thumbnails\//.test(lower) && e.data.length) items.push(item('Thumbnail', 'Preview image of the first page', kind.label, e.name));
      if (!odf) {
        if (/^docprops\/thumbnail\.[a-z0-9]+$/.test(lower)) items.push(item('Thumbnail', 'Preview image of the first page', kind.label, e.name));
        if (/(?:^|\/)printersettings\/[^\/]+$/.test(lower)) items.push(item('Printer settings', 'Printer and driver settings (' + e.data.length + ' bytes)', kind.label, e.name));
        if (/^customxml\/item\d*\.xml$/.test(lower)) items.push(item('Custom XML part', 'Custom XML data (' + e.data.length + ' bytes). It can hold document-library properties. Remove it with the Document Inspector in Office if it is not needed.', kind.label, e.name));
      }
      /* Embedded parts are scanned with the full detector, so a workbook
         behind a chart or a document inside a document is opened too. Before,
         nested packages were skipped and could not hold back a clear result. */
      var nested = await detect(e.data);
      if (nested.support === 'full' || nested.support === 'best-effort') {
        if (depth >= MAX_NESTING) {
          items.push(item('Embedded file', 'Nested too deeply to scan', kind.label, e.name));
          continue;
        }
        var sub = await scan(e.data, depth + 1);
        for (var s = 0; s < sub.items.length; s++) {
          sub.items[s].source = e.name + ' → ' + sub.items[s].source;
          items.push(sub.items[s]);
        }
      } else {
        /* The byte-signature check reads each part as it is stored in the
           package once unpacked. Run on the package itself it sees only
           compressed data, and a marker left in a part went unnoticed. */
        var marks = P.safetyScan(e.data);
        for (var sm = 0; sm < marks.length; sm++) {
          marks[sm].source = e.name + ' → ' + marks[sm].source;
          items.push(marks[sm]);
        }
        var opaque = opaquePart(e.name, e.data);
        if (opaque === 'macros') items.push(item('Macros', 'Macro code can hold names and paths from the author\'s machine. It is left in place. Save the file without macros in Office if they are not needed.', kind.label, e.name));
        if (opaque === 'object') items.push(item('Embedded object', 'An embedded object keeps its own author and path fields. It is left in place. Remove it in Office, or paste it as a picture.', kind.label, e.name));
      }
    }
    return items;
  }

  async function stripOffice(bytes, kind, depth, opt) {
    opt = opt || stripOptions();
    var entries = await readZip(bytes);
    var notes = [];
    var kept = [];
    var odf = isOdf(kind.format);
    var props = odf ? {} : propertyParts(entries);
    var blocksClear = false;
    if (odf) {
      for (var m = 0; m < entries.length; m++) {
        /* An encrypted package lists every part as encrypted in its manifest.
           Swapping in a plain meta.xml would leave a file that cannot be opened. */
        if (entries[m].name === 'META-INF/manifest.xml' && indexOfBytes(entries[m].data, fromLatin1('encryption-data')) >= 0) {
          throw new Error('Password-protected OpenDocument files are not supported.');
        }
      }
    }
    var plan = null;
    var signed = false;
    var cleaned = { comments: false, changes: false, customXml: false };
    if (!odf) {
      plan = planPrinterRemoval(entries);
      plan.dropped = {};
      var byRel = {
        comments: opt.removeComments ? partsByRelType(entries, COMMENT_RELS) : {},
        changes: opt.acceptChanges ? partsByRelType(entries, CHANGE_LOG_RELS) : {},
        customXml: opt.removeCustomXml ? partsByRelType(entries, CUSTOM_XML_RELS) : {}
      };
      for (var pp in plan.parts) plan.dropped[pp] = 1;
      for (var t = 0; t < entries.length; t++) {
        if (props[entries[t].name] || /^docprops\/thumbnail\.[a-z0-9]+$/i.test(entries[t].name)) plan.dropped[entries[t].name] = 1;
        if (isSignaturePart(entries[t].name, false)) plan.dropped[entries[t].name] = 1;
        if (isChangeHistoryPart(entries[t].name)) plan.dropped[entries[t].name] = 1;
        if (opt.removeComments && (isCommentPart(entries[t].name) || byRel.comments[entries[t].name])) { plan.dropped[entries[t].name] = 1; cleaned.comments = true; }
        if (opt.acceptChanges && (isChangeLogPart(entries[t].name) || byRel.changes[entries[t].name])) { plan.dropped[entries[t].name] = 1; cleaned.changes = true; }
        if (opt.removeCustomXml && (isCustomXmlPart(entries[t].name) || byRel.customXml[entries[t].name])) { plan.dropped[entries[t].name] = 1; cleaned.customXml = true; }
      }
      /* The relationships of a removed part go with it. */
      for (var rr = 0; rr < entries.length; rr++) {
        var owner = relsSource(entries[rr].name);
        if (owner && plan.dropped[owner]) plan.dropped[entries[rr].name] = 1;
      }
      if (opt.removeComments) planNoteShapes(entries, plan);
    }
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var lower = e.name.toLowerCase();
      if ((plan && plan.dropped[e.name]) || (odf && isSignaturePart(e.name, true)) || (odf && /^Thumbnails\//i.test(e.name))) {
        if (isSignaturePart(e.name, odf)) signed = true;
        notes.push('Removed ' + e.name);
        continue;
      }
      var data = e.data;
      if (odf && e.name === 'META-INF/manifest.xml') {
        var manText = new TextDecoder('utf-8', { fatal: false }).decode(data);
        var manNext = manText.replace(/<manifest:file-entry\b[^>]*manifest:full-path="Thumbnails\/[^"]*"[^>]*?(?:\/>|>\s*<\/manifest:file-entry>)\s*/g, '');
        if (manNext !== manText) data = new TextEncoder().encode(manNext);
      }
      if (odf && (opt.acceptChanges || opt.removeComments) && /(?:^|\/)(?:content|styles)\.xml$/.test(lower)) {
        var odText = new TextDecoder('utf-8', { fatal: false }).decode(data);
        var odNext = odText;
        if (opt.acceptChanges) {
          odNext = odNext.replace(/<(text|table):tracked-changes\b[^>]*>[\s\S]*?<\/\1:tracked-changes>/g, '')
            .replace(/<text:change(?:-start|-end)?\b[^>]*\/>/g, '');
          if (odNext !== odText) cleaned.changes = true;
        }
        if (opt.removeComments) {
          var odBefore = odNext;
          odNext = odNext.replace(/<office:annotation\b[^>]*>[\s\S]*?<\/office:annotation>/g, '').replace(/<office:annotation-end\b[^>]*\/>/g, '');
          if (odNext !== odBefore) cleaned.comments = true;
        }
        if (odNext !== odText) data = new TextEncoder().encode(odNext);
      }
      if (!odf && /^word\/[^\/]+\.xml$/i.test(e.name) && (opt.acceptChanges || opt.removeComments)) {
        var wText = new TextDecoder('utf-8', { fatal: false }).decode(plan.text[e.name] != null ? new TextEncoder().encode(plan.text[e.name]) : data);
        var wNext = wText;
        if (opt.acceptChanges) { wNext = acceptWordChanges(wNext); if (wNext !== wText) cleaned.changes = true; }
        if (opt.removeComments) { var wMid = wNext; wNext = removeWordCommentMarks(wNext); if (wNext !== wMid) cleaned.comments = true; }
        if (wNext !== wText) plan.text[e.name] = wNext;
      }
      if (!odf && opt.removeComments && /^ppt\/slides\/[^\/]+\.xml$/i.test(e.name)) {
        var sText = new TextDecoder('utf-8', { fatal: false }).decode(data);
        var sNext = sText.replace(/<p:ext\b[^>]*>\s*<p188:commentRel\b[^>]*\/>\s*<\/p:ext>/g, '').replace(/<p:extLst>\s*<\/p:extLst>/g, '');
        if (sNext !== sText) plan.text[e.name] = sNext;
      }
      if (odf && /(?:^|\/)meta\.xml$/.test(lower)) {
        data = EMPTY_ODF_META;
        notes.push('Replaced ' + e.name + ' with an empty office:meta element.');
      } else if (odf && /(?:^|\/)(?:content|styles)\.xml$/.test(lower)) {
        var odfScrub = scrubOdfXml(data);
        if (odfScrub) {
          data = odfScrub;
          notes.push('Cleared change-tracking and comment author names and dates in ' + e.name);
        }
      } else if (odf && /(?:^|\/)settings\.xml$/.test(lower)) {
        var setText = new TextDecoder('utf-8', { fatal: false }).decode(data);
        var setNext = setText.replace(ODF_SETTINGS_SCRUB, '$1$2');
        if (setNext !== setText) {
          data = new TextEncoder().encode(setNext);
          notes.push('Cleared the printer and data source names in ' + e.name);
        }
      } else if (/\.svg$/.test(lower)) {
        var svgText = new TextDecoder('utf-8', { fatal: false }).decode(data);
        var svgNext = scrubSvg(svgText);
        if (svgNext !== svgText) {
          data = new TextEncoder().encode(svgNext);
          notes.push('Removed editor data from ' + e.name);
        }
        if (/data:image\/(?!svg)/i.test(svgNext)) {
          notes.push('Could not check the picture stored inside ' + e.name + '.');
          blocksClear = true;
        }
      } else if (!odf && /\.(xml|rels|vml)$/i.test(e.name)) {
        var scrub = scrubOfficeXml(e.name, data, plan);
        if (scrub.changed) {
          data = scrub.data;
          notes.push.apply(notes, scrub.notes);
        }
      }
      /* Embedded pictures, media, PDFs, and whole embedded documents go through
         the same strippers. A part that could not be stripped, or that only has
         best-effort support, keeps the package from being reported as clear. */
      var nested = await detect(data);
      if (nested.support === 'full' || nested.support === 'best-effort') {
        var stripped = await stripLossless(data, depth + 1, opt);
        if (stripped.ok) {
          data = stripped.bytes;
          notes.push('Stripped embedded ' + e.name + ' (' + nested.label + ')');
          if (stripped.support !== 'full' || stripped.blocksClear) blocksClear = true;
        } else {
          notes.push('Left embedded ' + e.name + ' (' + nested.label + ') as it was: ' + stripped.reason);
          blocksClear = true;
        }
      } else if (opaquePart(e.name, data)) {
        notes.push('Could not look inside ' + e.name + '. It was left as it was.');
        blocksClear = true;
      }
      kept.push({ name: e.name, data: data });
    }
    if (odf) {
      kept.sort(function (a, b) {
        if (a.name === 'mimetype') return -1;
        if (b.name === 'mimetype') return 1;
        return 0;
      });
    }
    if (signed) notes.push('Removed the digital signature. Rewriting the file breaks it, and it holds the signer\'s certificate.');
    if (cleaned.changes) notes.push('Accepted the tracked changes, on request: inserted text was kept and deleted text was removed.');
    if (cleaned.comments) notes.push('Removed the comments, on request.');
    if (cleaned.customXml) notes.push('Removed the custom XML parts, on request.');
    if (!notes.length) notes.push('No document properties were found.');
    return okResult(kind.format, 'full', writeZip(await deflateEntries(kept)), notes, blocksClear);
  }

  /* ------------------------------------------------------------------ PDF */

  function isWs(c) { return c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32; }
  function isDelim(c) {
    return isWs(c) || c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
  }
  function skipWs(bytes, i) {
    while (i < bytes.length) {
      if (bytes[i] === 37) { while (i < bytes.length && bytes[i] !== 10 && bytes[i] !== 13) i++; continue; }
      if (!isWs(bytes[i])) break;
      i++;
    }
    return i;
  }
  function matchKw(bytes, i, word) {
    for (var k = 0; k < word.length; k++) if (bytes[i + k] !== word.charCodeAt(k)) return false;
    return isDelim(bytes[i + word.length]) || i + word.length >= bytes.length;
  }
  function readPdfNumber(bytes, i) {
    var start = i;
    if (bytes[i] === 43 || bytes[i] === 45) i++;
    while (i < bytes.length && bytes[i] >= 48 && bytes[i] <= 57) i++;
    if (bytes[i] === 46) { i++; while (i < bytes.length && bytes[i] >= 48 && bytes[i] <= 57) i++; }
    var num = parseFloat(latin1(bytes.subarray(start, i)));
    return { num: num, end: i };
  }
  function readNameToken(bytes, i) {
    var start = i + 1;
    var j = start;
    while (j < bytes.length && !isDelim(bytes[j])) j++;
    var raw = latin1(bytes.subarray(start, j));
    var name = raw.replace(/#([0-9A-Fa-f]{2})/g, function (_, h) { return String.fromCharCode(parseInt(h, 16)); });
    return { name: name, raw: raw, end: j };
  }
  function parsePdfValue(bytes, i) {
    i = skipWs(bytes, i);
    var start = i;
    var c = bytes[i];
    if (c === 60) {
      if (bytes[i + 1] === 60) {
        i += 2;
        var entries = [];
        while (i < bytes.length) {
          i = skipWs(bytes, i);
          if (bytes[i] === 62 && bytes[i + 1] === 62) { i += 2; break; }
          if (bytes[i] !== 47) throw new Error('PDF dictionary key was not a name.');
          var name = readNameToken(bytes, i); i = name.end;
          var val = parsePdfValue(bytes, i); i = val.end;
          entries.push({ name: name.name, nameRaw: name.raw, value: val.value });
        }
        var dict = { type: 'dict', entries: entries, raw: bytes.subarray(start, i) };
        dict.get = function (n) {
          for (var k = 0; k < entries.length; k++) if (entries[k].name === n) return entries[k].value;
          return null;
        };
        return { value: dict, end: i };
      }
      i++;
      while (i < bytes.length && bytes[i] !== 62) i++;
      return { value: { type: 'hex', raw: bytes.subarray(start, i + 1) }, end: i + 1 };
    }
    if (c === 91) {
      i++;
      var items = [];
      while (i < bytes.length) {
        i = skipWs(bytes, i);
        if (bytes[i] === 93) { i++; break; }
        var v = parsePdfValue(bytes, i); i = v.end;
        items.push(v.value);
      }
      return { value: { type: 'array', items: items, raw: bytes.subarray(start, i) }, end: i };
    }
    if (c === 40) {
      i++;
      var depth = 1;
      while (i < bytes.length && depth) {
        if (bytes[i] === 92) { i += 2; continue; }
        if (bytes[i] === 40) depth++;
        else if (bytes[i] === 41) depth--;
        if (depth) i++;
        else i++;
      }
      return { value: { type: 'string', raw: bytes.subarray(start, i) }, end: i };
    }
    if (c === 47) {
      var nm = readNameToken(bytes, i);
      return { value: { type: 'name', name: nm.name, raw: bytes.subarray(start, nm.end) }, end: nm.end };
    }
    if (c === 43 || c === 45 || c === 46 || (c >= 48 && c <= 57)) {
      var num = readPdfNumber(bytes, i);
      var j = skipWs(bytes, num.end);
      if (bytes[j] === 43 || bytes[j] === 45 || (bytes[j] >= 48 && bytes[j] <= 57)) {
        var num2 = readPdfNumber(bytes, j);
        var k = skipWs(bytes, num2.end);
        if (bytes[k] === 82 && (k + 1 >= bytes.length || isDelim(bytes[k + 1]))) {
          return { value: { type: 'ref', id: num.num, gen: num2.num, raw: bytes.subarray(start, k + 1) }, end: k + 1 };
        }
      }
      return { value: { type: 'number', num: num.num, raw: bytes.subarray(start, num.end) }, end: num.end };
    }
    var ks = i;
    while (i < bytes.length && !isDelim(bytes[i])) i++;
    /* A stray delimiter (or the end of the data) yields no token. Returning an
       empty one made the array and dictionary loops spin forever on bad input. */
    if (i === ks) throw new Error('Unexpected character in PDF object at offset ' + ks + '.');
    return { value: { type: 'keyword', word: latin1(bytes.subarray(ks, i)), raw: bytes.subarray(ks, i) }, end: i };
  }

  function emitDict(dict, omit, replace) {
    var s = '<<';
    for (var i = 0; i < dict.entries.length; i++) {
      var e = dict.entries[i];
      if (omit && omit[e.name]) continue;
      s += ' /' + e.nameRaw + ' ';
      if (replace && replace[e.name] != null) s += replace[e.name];
      else s += latin1(e.value.raw);
    }
    s += ' >>';
    return s;
  }

  function undoPredictor(data, columns, predictor) {
    if (!predictor || predictor === 1) return data;
    var out, i, left;
    if (predictor === 2) {
      out = new Uint8Array(data.length);
      for (i = 0; i < data.length; i++) {
        left = (i % columns) ? out[i - 1] : 0;
        out[i] = (data[i] + left) & 255;
      }
      return out;
    }
    if (predictor >= 10 && predictor <= 15) {
      var rowIn = columns + 1;
      var rows = Math.floor(data.length / rowIn);
      out = new Uint8Array(rows * columns);
      var prev = new Uint8Array(columns);
      for (var r = 0; r < rows; r++) {
        var filter = data[r * rowIn];
        var src = r * rowIn + 1;
        var dst = r * columns;
        for (var c = 0; c < columns; c++) {
          var L = c ? out[dst + c - 1] : 0;
          var up = prev[c];
          var ul = c ? prev[c - 1] : 0;
          var v = data[src + c];
          if (filter === 1) v = (v + L) & 255;
          else if (filter === 2) v = (v + up) & 255;
          else if (filter === 3) v = (v + ((L + up) >> 1)) & 255;
          else if (filter === 4) {
            var p = L + up - ul;
            var pa = Math.abs(p - L), pb = Math.abs(p - up), pc = Math.abs(p - ul);
            var pr = (pa <= pb && pa <= pc) ? L : (pb <= pc ? up : ul);
            v = (v + pr) & 255;
          }
          out[dst + c] = v;
        }
        prev = out.subarray(dst, dst + columns);
      }
      return out;
    }
    throw new Error('Unsupported PDF predictor ' + predictor);
  }

  /* Checks that a stream of the stated length really ends in "endstream" and
     returns the offset after it. A wrong /Length is common in damaged files.
     Trusting it would copy a stream that is too short or too long. */
  function streamEnd(bytes, streamStart, length, id) {
    if (!(length >= 0) || length !== Math.floor(length) || streamStart + length > bytes.length) {
      throw new Error('PDF stream ' + id + ' has a length that does not fit the file.');
    }
    var i = streamStart + length;
    while (i < bytes.length && isWs(bytes[i])) i++;
    if (!matchKw(bytes, i, 'endstream')) throw new Error('PDF stream ' + id + ' does not end where its length says.');
    return skipWs(bytes, i + 9);
  }

  function readPdfObject(bytes, offset) {
    var i = skipWs(bytes, offset);
    var start = i;
    var id = readPdfNumber(bytes, i); i = skipWs(bytes, id.end);
    var gen = readPdfNumber(bytes, i); i = skipWs(bytes, gen.end);
    if (!matchKw(bytes, i, 'obj')) throw new Error('Expected obj at offset ' + offset);
    i += 3;
    var parsed = parsePdfValue(bytes, i);
    i = skipWs(bytes, parsed.end);
    var stream = null;
    var streamStart = 0;
    var lengthIndirect = false;
    var lengthDirect = null;
    if (matchKw(bytes, i, 'stream')) {
      i += 6;
      if (bytes[i] === 13) i++;
      if (bytes[i] === 10) i++;
      streamStart = i;
      var lenVal = parsed.value.type === 'dict' ? parsed.value.get('Length') : null;
      if (lenVal && lenVal.type === 'number') lengthDirect = lenVal.num;
      else if (lenVal && lenVal.type === 'ref') lengthIndirect = true;
      else throw new Error('Stream is missing a length.');
      if (lengthDirect != null) {
        i = streamEnd(bytes, streamStart, lengthDirect, id.num);
        stream = bytes.slice(streamStart, streamStart + lengthDirect);
      }
    }
    if (!lengthIndirect) {
      /* The object is copied out byte for byte, so its end has to be known.
         Guessing here used to produce a cut-off object in the output. */
      if (!matchKw(bytes, i, 'endobj')) throw new Error('PDF object ' + id.num + ' has no endobj where one is expected.');
      i += 6;
      return {
        id: id.num, gen: gen.num, start: start, end: i, value: parsed.value,
        stream: stream, raw: bytes.slice(start, i), lengthIndirect: false, streamStart: streamStart
      };
    }
    return {
      id: id.num, gen: gen.num, start: start, end: null, value: parsed.value,
      stream: null, raw: null, lengthIndirect: true, streamStart: streamStart
    };
  }

  function finishIndirect(bytes, obj, objects) {
    if (!obj.lengthIndirect) return;
    var lenVal = obj.value.get('Length');
    var nobj = objects.get(lenVal.id);
    if (!nobj || nobj.value.type !== 'number') throw new Error('Indirect stream length could not be resolved.');
    var length = nobj.value.num;
    var i = streamEnd(bytes, obj.streamStart, length, obj.id);
    obj.stream = bytes.slice(obj.streamStart, obj.streamStart + length);
    if (!matchKw(bytes, i, 'endobj')) throw new Error('PDF object ' + obj.id + ' has no endobj where one is expected.');
    i += 6;
    obj.end = i;
    obj.raw = bytes.slice(obj.start, i);
    obj.lengthIndirect = false;
  }

  async function decodeStream(obj) {
    var data = obj.stream;
    /* /Filter may be a name or an array holding one name. Both mean the same. */
    var filters = filtersOf(obj.value);
    if (filters.length > 1 || (filters.length === 1 && filters[0] !== 'FlateDecode' && filters[0] !== 'Fl')) {
      throw new Error('Unsupported PDF filter ' + filters.join(' + '));
    }
    if (filters.length === 1) data = await inflate(data, 'deflate');
    var parms = firstParms(obj.value);
    if (parms && parms.type === 'dict') {
      var predictor = parms.get('Predictor');
      var columns = parms.get('Columns');
      var pred = predictor && predictor.type === 'number' ? predictor.num : 1;
      var cols = columns && columns.type === 'number' ? columns.num : 1;
      if (pred && pred !== 1) data = undoPredictor(data, cols, pred);
    }
    return data;
  }

  function firstParms(dict) {
    var parms = dict && dict.get ? dict.get('DecodeParms') : null;
    if (parms && parms.type === 'array') parms = parms.items[0] || null;
    return parms;
  }

  function parseObjStm(data, dict) {
    var nv = dict.get('N');
    var fv = dict.get('First');
    if (!nv || nv.type !== 'number' || !fv || fv.type !== 'number') throw new Error('Object stream is missing /N or /First.');
    var N = nv.num;
    var First = fv.num;
    /* Each object needs at least a few bytes. A larger count is not real. */
    if (!(N >= 0) || N > data.length || !(First >= 0) || First > data.length) throw new Error('Object stream header does not fit its data.');
    var pos = 0;
    function readIntAt(p) {
      p = skipWs(data, p);
      var n = readPdfNumber(data, p);
      return n;
    }
    var pairs = [];
    for (var i = 0; i < N; i++) {
      var a = readIntAt(pos); pos = a.end;
      var b = readIntAt(pos); pos = b.end;
      pairs.push({ id: a.num, off: b.num });
    }
    var values = [];
    for (var j = 0; j < pairs.length; j++) {
      var at = First + pairs[j].off;
      var parsed = parsePdfValue(data, at);
      values.push({ id: pairs[j].id, value: parsed.value });
    }
    return values;
  }

  function parseClassicXref(bytes, pos) {
    var i = skipWs(bytes, pos + 4);
    var entries = [];
    while (i < bytes.length && !matchKw(bytes, i, 'trailer')) {
      var sectionAt = i;
      var start = readPdfNumber(bytes, i); i = skipWs(bytes, start.end);
      var count = readPdfNumber(bytes, i); i = count.end;
      /* Two numbers have to be here. Anything else used to leave the position
         where it was, and the loop never ended. */
      if (start.end === sectionAt || !(start.num >= 0) || !(count.num >= 0) || count.num * 20 > bytes.length - i + 20) {
        throw new Error('PDF cross-reference table is damaged.');
      }
      if (bytes[i] === 13) i++;
      if (bytes[i] === 10) i++;
      for (var n = 0; n < count.num; n++) {
        var slice = latin1(bytes.subarray(i, i + 20));
        entries.push({
          id: start.num + n,
          offset: parseInt(slice.slice(0, 10), 10),
          gen: parseInt(slice.slice(11, 16), 10),
          type: slice.charAt(17) === 'n' ? 1 : 0
        });
        i += 20;
      }
      i = skipWs(bytes, i);
    }
    if (!matchKw(bytes, i, 'trailer')) throw new Error('PDF trailer is missing.');
    i += 7;
    var dict = parsePdfValue(bytes, i);
    return { entries: entries, trailer: dict.value };
  }

  async function parseXrefStreamEntries(obj) {
    var dict = obj.value;
    var W = dict.get('W');
    if (!W || W.type !== 'array') throw new Error('XRef stream is missing /W.');
    var w = W.items.map(function (n) { return n.num; });
    if (w.length < 3 || !w.every(function (n) { return n >= 0 && n <= 8 && n === Math.floor(n); })) throw new Error('XRef stream has an unusable /W.');
    var rowSize = w[0] + w[1] + w[2];
    if (!rowSize) throw new Error('XRef stream has an unusable /W.');
    var data = obj.stream;
    var filters = filtersOf(dict);
    if (filters.length > 1 || (filters.length === 1 && filters[0] !== 'FlateDecode' && filters[0] !== 'Fl')) {
      throw new Error('Unsupported filter on the PDF cross-reference stream.');
    }
    if (filters.length === 1) data = await inflate(data, 'deflate');
    var parms = firstParms(dict);
    var predictor = 1;
    var columns = rowSize;
    if (parms && parms.type === 'dict') {
      if (parms.get('Predictor')) predictor = parms.get('Predictor').num;
      if (parms.get('Columns')) columns = parms.get('Columns').num;
    }
    if (predictor !== 1) data = undoPredictor(data, columns, predictor);
    var index = dict.get('Index');
    var sections = [];
    if (index && index.type === 'array') {
      for (var s = 0; s + 1 < index.items.length; s += 2) sections.push([index.items[s].num, index.items[s + 1].num]);
    } else {
      var sizeVal = dict.get('Size');
      if (!sizeVal || sizeVal.type !== 'number') throw new Error('XRef stream is missing /Size.');
      sections.push([0, sizeVal.num]);
    }
    /* The section counts are file data. The decoded table is the real limit. */
    var rowsLeft = Math.floor(data.length / rowSize);
    var entries = [];
    var p = 0;
    function field(width) {
      var v = 0;
      for (var i = 0; i < width; i++) v = v * 256 + data[p++];
      return width ? v : 0;
    }
    for (var si = 0; si < sections.length; si++) {
      var id = sections[si][0];
      for (var n = 0; n < sections[si][1]; n++, id++) {
        if (rowsLeft-- <= 0) break;
        var type = w[0] ? field(w[0]) : 1;
        var f2 = field(w[1]);
        var f3 = field(w[2]);
        if (type === 0) entries.push({ id: id, type: 0, gen: f3 });
        else if (type === 1) entries.push({ id: id, type: 1, offset: f2, gen: f3 });
        else if (type === 2) entries.push({ id: id, type: 2, objstm: f2, index: f3, gen: 0 });
      }
    }
    return entries;
  }

  async function loadPdf(bytes) {
    var sx = lastIndexOfAscii(bytes, 'startxref');
    if (sx < 0) throw new Error('PDF startxref was not found.');
    var pos = readPdfNumber(bytes, skipWs(bytes, sx + 9)).num;
    var map = new Map();
    var trailer = null;
    var visited = new Set();
    /* Every revision of the file adds one cross-reference section. All of them
       are needed: stopping early (the old limit was 20) left objects out of the
       rewrite and still reported success. */
    var MAX_SECTIONS = 4096;
    async function walk(at) {
      if (!(at >= 0) || at >= bytes.length) throw new Error('A PDF cross-reference offset points outside the file.');
      if (visited.has(at)) return;
      if (visited.size >= MAX_SECTIONS) throw new Error('PDF has too many cross-reference sections.');
      visited.add(at);
      var i = skipWs(bytes, at);
      if (matchKw(bytes, i, 'xref')) {
        var classic = parseClassicXref(bytes, i);
        if (!classic.trailer || classic.trailer.type !== 'dict') throw new Error('PDF trailer is not a dictionary.');
        if (!trailer) trailer = classic.trailer;
        for (var c = 0; c < classic.entries.length; c++) if (!map.has(classic.entries[c].id)) map.set(classic.entries[c].id, classic.entries[c]);
        /* Hybrid-reference files keep part of the table in a cross-reference
           stream named by /XRefStm. Objects listed only there were being lost. */
        var hybrid = classic.trailer.get('XRefStm');
        if (hybrid && hybrid.type === 'number') await walk(hybrid.num);
        var prev = classic.trailer.get('Prev');
        if (prev && prev.type === 'number') await walk(prev.num);
        return;
      }
      var obj = readPdfObject(bytes, i);
      if (obj.lengthIndirect) throw new Error('XRef stream length is indirect.');
      if (obj.value.type !== 'dict' || !obj.stream) throw new Error('PDF cross-reference section was not found where startxref points.');
      if (!trailer) trailer = obj.value;
      var ents = await parseXrefStreamEntries(obj);
      for (var e = 0; e < ents.length; e++) if (!map.has(ents[e].id)) map.set(ents[e].id, ents[e]);
      var prev2 = obj.value.get('Prev');
      if (prev2 && prev2.type === 'number') await walk(prev2.num);
      map.set(obj.id, { id: obj.id, type: 0, gen: obj.gen, xrefStream: true });
    }
    await walk(pos);
    if (!trailer) throw new Error('PDF trailer was not found.');
    if (trailer.get('Encrypt')) throw new Error('Encrypted PDFs are not modified.');
    var objects = new Map();
    map.forEach(function (entry) {
      if (entry.type === 1 && !entry.xrefStream) {
        var obj = readPdfObject(bytes, entry.offset);
        /* The object is written back under the number the table gives it, so
           the two have to agree. A stale table would otherwise renumber objects. */
        if (obj.id !== entry.id) throw new Error('PDF cross-reference table points object ' + entry.id + ' at object ' + obj.id + '.');
        obj.gen = entry.gen;
        objects.set(entry.id, obj);
      }
    });
    /* A stream length can itself live in an object stream. Resolve what can be
       resolved now and the rest after the object streams are unpacked. */
    objects.forEach(function (obj) {
      if (!obj.lengthIndirect) return;
      var ref = obj.value.get('Length');
      var target = objects.get(ref.id);
      if (target && !target.lengthIndirect) finishIndirect(bytes, obj, objects);
    });
    var groups = new Map();
    map.forEach(function (entry) {
      if (entry.type === 2) {
        if (!groups.has(entry.objstm)) groups.set(entry.objstm, []);
        groups.get(entry.objstm).push(entry);
      }
    });
    for (var pair of groups) {
      var stm = objects.get(pair[0]);
      if (!stm) throw new Error('Object stream ' + pair[0] + ' is missing.');
      if (stm.lengthIndirect || !stm.stream) throw new Error('Object stream ' + pair[0] + ' could not be read.');
      var data = await decodeStream(stm);
      var inner = parseObjStm(data, stm.value);
      var byIndex = {};
      for (var ii = 0; ii < inner.length; ii++) byIndex[ii] = inner[ii];
      var list = pair[1];
      for (var li = 0; li < list.length; li++) {
        var got = byIndex[list[li].index];
        if (!got) throw new Error('Object stream index missing.');
        if (got.id !== list[li].id) throw new Error('Object stream ' + pair[0] + ' does not hold object ' + list[li].id + ' at the listed position.');
        objects.set(list[li].id, { id: got.id, gen: 0, value: got.value, stream: null, raw: null, fromObjStm: true });
      }
    }
    objects.forEach(function (obj) { if (obj.lengthIndirect) finishIndirect(bytes, obj, objects); });
    return { trailer: trailer, objects: objects, map: map };
  }

  /* The header is written fresh: the version, then the usual line of four
     high bytes that marks the file as binary. Copying the first two lines as
     they were kept anything a writer had put there, such as a name in a
     comment, under a "No metadata detected" result. */
  function pdfHeader(bytes) {
    var at = indexOfBytes(bytes.subarray(0, Math.min(bytes.length, 1024)), fromLatin1('%PDF-'));
    var m = at < 0 ? null : /^%PDF-(\d\.\d)/.exec(ascii(bytes, at, 8));
    return concat([fromLatin1('%PDF-' + (m ? m[1] : '1.7') + '\n%'), Uint8Array.of(0xe2, 0xe3, 0xcf, 0xd3, 10)]);
  }
  /* Readable text in the header: anything after the version on the first
     line, and a comment line under it that is words, not the binary marker. */
  function pdfHeaderText(bytes) {
    var head = latin1(bytes.subarray(0, Math.min(bytes.length, 1024)));
    var at = head.indexOf('%PDF-');
    if (at < 0) return '';
    var lines = head.slice(at).split(/\r\n|\r|\n/);
    var found = [];
    var first = lines[0].replace(/^%PDF-\d\.\d/, '').trim();
    if (first) found.push(first);
    for (var i = 1; i < lines.length - 1 && lines[i].charAt(0) === '%'; i++) {
      var words = lines[i].slice(1).trim();
      if (/[A-Za-z0-9]{3,}/.test(words) && !/^%EOF/.test(lines[i])) found.push(words);
    }
    return found.join(' ').replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 200);
  }

  function filtersOf(dict) {
    if (!dict || dict.type !== 'dict') return [];
    var f = dict.get('Filter');
    if (!f) return [];
    if (f.type === 'name') return [f.name];
    if (f.type === 'array') return f.items.filter(function (x) { return x.type === 'name'; }).map(function (x) { return x.name; });
    return [];
  }

  /* Annotation types a reviewer creates. Widget is left out: on a form field
     /T is the field name, not a person. */
  var PDF_MARKUP = {
    Text: 1, FreeText: 1, Line: 1, Square: 1, Circle: 1, Polygon: 1, PolyLine: 1, Highlight: 1,
    Underline: 1, Squiggly: 1, StrikeOut: 1, Stamp: 1, Caret: 1, Ink: 1, FileAttachment: 1, Sound: 1, Redact: 1
  };
  function pdfIsMarkup(dict) {
    var st = dict.get('Subtype');
    return !!(st && st.type === 'name' && PDF_MARKUP[st.name] && dict.get('Rect'));
  }
  function pdfResolve(v, objects) {
    if (v && v.type === 'ref') { var o = objects.get(v.id); return o ? o.value : null; }
    return v;
  }
  /* A signature dictionary names the signer, the place, the reason, and the
     time, and carries the signer's certificate. */
  function pdfIsSignature(v) {
    if (!v || v.type !== 'dict') return false;
    var t = v.get('Type');
    if (t && t.type === 'name' && (t.name === 'Sig' || t.name === 'DocTimeStamp')) return true;
    return !!(v.get('ByteRange') && v.get('Contents'));
  }

  /* Every object that can still be reached from the given ones. omitted maps an
     object id to the dictionary keys that will not be written. */
  function pdfReachable(objects, from, omitted) {
    var seen = new Set();
    var stack = from.slice();
    function collect(v, omit) {
      if (!v) return;
      if (v.type === 'ref') stack.push(v.id);
      else if (v.type === 'array') for (var i = 0; i < v.items.length; i++) collect(v.items[i]);
      else if (v.type === 'dict') for (var e = 0; e < v.entries.length; e++) if (!omit || !omit[v.entries[e].name]) collect(v.entries[e].value);
    }
    while (stack.length) {
      var id = stack.pop();
      if (seen.has(id) || !objects.has(id)) continue;
      seen.add(id);
      collect(objects.get(id).value, omitted[id]);
    }
    return seen;
  }

  function ascii85(data) {
    var out = [];
    var group = [];
    for (var i = 0; i < data.length; i++) {
      var c = data[i];
      if (isWs(c)) continue;
      if (c === 126) break;
      if (c === 122 && !group.length) { out.push(0, 0, 0, 0); continue; }
      if (c < 33 || c > 117) throw new Error('Bad ASCII85 data.');
      group.push(c - 33);
      if (group.length === 5) { flush(4); group = []; }
    }
    if (group.length === 1) throw new Error('Bad ASCII85 data.');
    if (group.length) {
      var keep = group.length - 1;
      while (group.length < 5) group.push(84);
      flush(keep);
    }
    function flush(n) {
      var v = 0;
      for (var g = 0; g < 5; g++) v = v * 85 + group[g];
      for (var b = 0; b < n; b++) out.push(Math.floor(v / Math.pow(256, 3 - b)) & 255);
    }
    return Uint8Array.from(out);
  }
  function asciiHex(data) {
    var s = latin1(data).split('>')[0].replace(/\s+/g, '');
    if (/[^0-9A-Fa-f]/.test(s)) throw new Error('Bad hexadecimal data.');
    if (s.length % 2) s += '0';
    var out = new Uint8Array(s.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }

  var JP2_SIG = [0, 0, 0, 0x0c, 0x6a, 0x50, 0x20, 0x20];
  /* JPEG 2000 boxes that hold text and application data, not picture data. */
  var JP2_DROP = { 'xml ': 1, uuid: 1, uinf: 1 };
  function jp2Boxes(data) {
    if (!startsWith(data, JP2_SIG)) return [];
    var boxes = parseBoxes(data, 0, data.length);
    if (!boxes.length || boxes[boxes.length - 1].end !== data.length) throw new Error('Damaged JPEG 2000 file.');
    return boxes;
  }

  /* A picture stream whose last filter is a picture format. The filters in
     front of it only wrap the picture file, and are undone here. Returns null
     for any other stream. Throws when the wrapping cannot be undone. */
  async function pdfPicture(obj) {
    if (!obj.stream || !obj.value || obj.value.type !== 'dict') return null;
    var filters = filtersOf(obj.value);
    var last = filters[filters.length - 1];
    var jpeg = last === 'DCTDecode' || last === 'DCT';
    if (!jpeg && last !== 'JPXDecode') return null;
    var parms = obj.value.get('DecodeParms') || obj.value.get('DP');
    function parmsAt(i) {
      var p = parms && parms.type === 'array' ? parms.items[i] : (filters.length === 1 ? parms : null);
      return p && p.type !== 'keyword' ? p : null;
    }
    var data = obj.stream;
    for (var i = 0; i < filters.length - 1; i++) {
      var f = filters[i];
      if (f === 'FlateDecode' || f === 'Fl') {
        data = await inflate(data, 'deflate');
        var p = parmsAt(i);
        if (p && p.type !== 'dict') throw new Error('Unsupported filter parameters.');
        if (p && p.get('Predictor') && p.get('Predictor').num !== 1) {
          data = undoPredictor(data, p.get('Columns') ? p.get('Columns').num : 1, p.get('Predictor').num);
        }
      } else if (f === 'ASCII85Decode' || f === 'A85') data = ascii85(data);
      else if (f === 'ASCIIHexDecode' || f === 'AHx') data = asciiHex(data);
      else throw new Error('Unsupported filter in front of a picture.');
    }
    if (jpeg && !(data[0] === 0xff && data[1] === 0xd8)) throw new Error('Not a JPEG.');
    var own = parmsAt(filters.length - 1);
    return { jpeg: jpeg, data: data, filter: '/' + (jpeg ? 'DCTDecode' : 'JPXDecode'), parms: own ? latin1(own.raw) : null };
  }

  async function scanPdfPictures(loaded) {
    var items = [];
    for (var pair of loaded.objects) {
      if (items.length >= 60) break;
      var found = [];
      try {
        var pic = await pdfPicture(pair[1]);
        if (!pic) continue;
        if (pic.jpeg) found = scanJpeg(pic.data);
        else found = jp2Boxes(pic.data).filter(function (b) { return JP2_DROP[b.type]; }).map(function (b) {
          return item('JPEG 2000 ' + b.type.trim() + ' box', 'Metadata box (' + b.size + ' bytes)', 'PDF', 'JPEG 2000');
        });
      } catch (e) { continue; /* The stripper keeps such a file from being called clear. */ }
      for (var i = 0; i < found.length; i++) {
        found[i].source = 'PDF object ' + pair[0] + ' → ' + found[i].source;
        items.push(found[i]);
      }
    }
    return items;
  }

  /* Comments inside an object: a percent sign outside a string, up to the end
     of the line. limit keeps the walk out of stream data. Returns the comment
     texts and the bytes without them (null when there are none). */
  function pdfComments(raw, limit) {
    var found = [];
    var parts = [];
    var from = 0;
    var i = 0;
    while (i < limit) {
      var c = raw[i];
      if (c === 40) {
        var depth = 1;
        i++;
        while (i < limit && depth) {
          if (raw[i] === 92) { i += 2; continue; }
          if (raw[i] === 40) depth++;
          else if (raw[i] === 41) depth--;
          i++;
        }
        continue;
      }
      if (c === 60 && raw[i + 1] !== 60) {
        while (i < limit && raw[i] !== 62) i++;
        i++;
        continue;
      }
      if (c === 60) { i += 2; continue; }
      if (c === 37) {
        var j = i;
        while (j < limit && raw[j] !== 10 && raw[j] !== 13) j++;
        found.push(latin1(raw.subarray(i + 1, j)).replace(/[^\x20-\x7e]+/g, ' ').trim());
        parts.push(raw.subarray(from, i));
        from = j;
        i = j;
        continue;
      }
      i++;
    }
    if (!found.length) return { found: found, clean: null };
    parts.push(raw.subarray(from));
    return { found: found, clean: concat(parts) };
  }
  function pdfObjectComments(obj) {
    if (obj.raw) return pdfComments(obj.raw, obj.stream ? Math.max(0, Math.min(obj.raw.length, obj.streamStart - obj.start)) : obj.raw.length);
    if (obj.value && obj.value.raw) return pdfComments(obj.value.raw, obj.value.raw.length);
    return { found: [], clean: null };
  }
  function pdfCleanText(text) {
    var c = pdfComments(fromLatin1(text), text.length);
    return c.clean ? latin1(c.clean) : text;
  }

  function pdfOmitKeys(dict, objects) {
    var keys = {};
    var any = false;
    var out = { keys: keys, annot: false, priv: false, sig: false };
    function drop(name, flag) {
      if (dict.get(name)) { keys[name] = 1; any = true; if (flag) out[flag] = true; }
    }
    if (pdfIsMarkup(dict)) { drop('T', 'annot'); drop('M', 'annot'); drop('CreationDate', 'annot'); drop('NM', 'annot'); }
    var type = dict.get('Type');
    var typeName = type && type.type === 'name' ? type.name : '';
    if (dict.get('PieceInfo')) { drop('PieceInfo', 'priv'); drop('LastModified', 'priv'); }
    else if (typeName === 'Page' || typeName === 'Catalog') drop('LastModified', 'priv');
    if (pdfIsSignature(pdfResolve(dict.get('V'), objects))) drop('V', 'sig');
    /* Certification references and the store of signer certificates. */
    if (typeName === 'Catalog') { drop('Perms', 'sig'); drop('DSS', 'sig'); }
    if (typeName !== 'Metadata') {
      var meta = dict.get('Metadata');
      if (meta && meta.type === 'ref') drop('Metadata');
    }
    return any ? out : null;
  }
  function pdfValueText(v) {
    if (!v) return '';
    if (v.type === 'string') return pdfString(v.raw);
    if (v.type === 'hex') return pdfHex(v.raw);
    if (v.type === 'name') return v.name;
    return latin1(v.raw);
  }
  /* What pdfOmitKeys removes, plus file attachments, which are reported and
     left in place because they are part of the document. */
  function scanPdfObjects(loaded) {
    var items = [];
    var MAX = 60;
    var infoRef = loaded.trailer.get('Info');
    var noted = 0;
    loaded.objects.forEach(function (obj, id) {
      if (noted >= 10) return;
      var said = pdfObjectComments(obj).found.filter(Boolean);
      for (var c = 0; c < said.length && noted < 10; c++, noted++) items.push(item('Comment', said[c].slice(0, 200), 'PDF', 'PDF object ' + id));
    });
    loaded.objects.forEach(function (obj, id) {
      if (items.length >= MAX || !obj.value || obj.value.type !== 'dict') return;
      if (infoRef && infoRef.type === 'ref' && id === infoRef.id) return;
      var d = obj.value;
      var where = 'PDF object ' + id;
      if (pdfIsMarkup(d)) {
        ['T', 'M', 'CreationDate', 'NM'].forEach(function (k) {
          var text = pdfValueText(d.get(k)).trim();
          if (text) items.push(item(k === 'T' ? 'Annotation author' : k === 'NM' ? 'Annotation id' : 'Annotation date', text, 'PDF', where));
        });
      }
      var type = d.get('Type');
      var typeName = type && type.type === 'name' ? type.name : '';
      if (d.get('PieceInfo')) items.push(item('PieceInfo', 'Application private data', 'PDF', where));
      if (d.get('LastModified') && (d.get('PieceInfo') || typeName === 'Page' || typeName === 'Catalog')) {
        items.push(item('LastModified', pdfValueText(d.get('LastModified')).trim() || 'Last-modified time', 'PDF', where));
      }
      if (pdfIsSignature(d)) {
        items.push(item('Digital signature', 'The signature holds the signer\'s certificate', 'PDF', where));
        [['Name', 'Signer'], ['Location', 'Signing location'], ['Reason', 'Signing reason'], ['ContactInfo', 'Signer contact'], ['M', 'Signing date']].forEach(function (k) {
          var text = pdfValueText(d.get(k[0])).trim();
          if (text) items.push(item(k[1], text, 'PDF', where));
        });
      }
      if (typeName === 'Catalog' && (d.get('DSS') || d.get('Perms'))) items.push(item('Digital signature', 'Signature certificates or permissions', 'PDF', where));
      if (typeName === 'Filespec' || d.get('EF')) {
        var fname = pdfValueText(d.get('UF') || d.get('F')).trim();
        items.push(item('Attachment', (fname || 'Embedded file') + '. Attachments are left in place. Remove the attachment in a PDF editor if it should not be shared.', 'PDF', where));
      }
    });
    /* Objects the document no longer uses, usually an earlier version of
       something. A viewer does not show them, but they are still in the file. */
    var start = [];
    ['Root', 'Info'].forEach(function (k) { var r = loaded.trailer.get(k); if (r && r.type === 'ref') start.push(r.id); });
    var used = pdfReachable(loaded.objects, start, {});
    var unused = 0;
    loaded.objects.forEach(function (obj, id) {
      var d = obj.value;
      var t = d && d.type === 'dict' ? d.get('Type') : null;
      if (used.has(id) || !d || (t && t.type === 'name' && (t.name === 'ObjStm' || t.name === 'XRef'))) return;
      /* Web-optimized files carry a layout table and a hint stream. */
      if (d.type === 'dict' && (d.get('Linearized') || (obj.stream && d.get('S') && d.get('S').type === 'number'))) return;
      unused++;
      if (d.type !== 'dict' || t || items.length >= MAX) return;
      ['Author', 'Title', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate'].forEach(function (k) {
        var v = d.get(k);
        var text = v && (v.type === 'string' || v.type === 'hex') ? pdfValueText(v).trim() : '';
        if (text) items.push(item(k, text, 'PDF', 'unused PDF object ' + id));
      });
    });
    if (unused) items.push(item('Unused objects', unused + ' object' + (unused === 1 ? '' : 's') + ' the document no longer uses. They can hold earlier versions.', 'PDF', 'PDF'));
    return items;
  }

  async function stripPdf(bytes) {
    var loaded = await loadPdf(bytes);
    var trailer = loaded.trailer;
    var objects = loaded.objects;
    var rootRef = trailer.get('Root');
    if (!rootRef || rootRef.type !== 'ref') throw new Error('PDF /Root is missing.');
    var root = objects.get(rootRef.id);
    if (!root) throw new Error('PDF catalog is missing.');
    var infoRef = trailer.get('Info');
    var metaRef = root.value.type === 'dict' ? root.value.get('Metadata') : null;
    var notes = [];
    var skip = {};
    var replacement = {};
    var imageTrouble = 0;
    if (infoRef && infoRef.type === 'ref') {
      replacement[infoRef.id] = fromLatin1(infoRef.id + ' ' + (objects.get(infoRef.id) ? objects.get(infoRef.id).gen : 0) + ' obj\n<<>>\nendobj\n');
      notes.push('Cleared the document information dictionary.');
    }
    if (metaRef && metaRef.type === 'ref') {
      skip[metaRef.id] = 1;
      if (root.value.type === 'dict') notes.push('Removed the catalog Metadata reference and dropped the metadata stream.');
    }
    var annotCleared = 0;
    var privateCleared = 0;
    var signatures = 0;
    /* Keys that are not written for an object, so what they pointed at is not
       kept alive by them. */
    var omitted = {};
    if (infoRef && infoRef.type === 'ref' && objects.get(infoRef.id) && objects.get(infoRef.id).value.type === 'dict') {
      omitted[infoRef.id] = {};
      objects.get(infoRef.id).value.entries.forEach(function (e) { omitted[infoRef.id][e.name] = 1; });
    }
    for (var pair of objects) {
      var id = pair[0];
      var obj = pair[1];
      if (!obj.value || obj.value.type !== 'dict') continue;
      if (infoRef && infoRef.type === 'ref' && id === infoRef.id) continue;
      /* Reviewer names and times on comments and markup, application private
         data, signatures, and per-object Metadata references. The keys are
         optional, so the dictionary is written again without them. */
      var omit = pdfOmitKeys(obj.value, objects);
      if (omit) {
        var dictOut = pdfCleanText(emitDict(obj.value, omit.keys, obj.stream ? { Length: String(obj.stream.length) } : null));
        var objHead = obj.id + ' ' + (obj.gen || 0) + ' obj\n' + dictOut;
        replacement[id] = obj.stream
          ? concat([fromLatin1(objHead + '\nstream\n'), obj.stream, fromLatin1('\nendstream\nendobj\n')])
          : fromLatin1(objHead + '\nendobj\n');
        omitted[id] = Object.assign({}, omit.keys, obj.stream ? { Length: 1 } : null);
        if (omit.annot) annotCleared++;
        if (omit.priv) privateCleared++;
        if (omit.sig) signatures++;
      }
      var type = obj.value.get('Type');
      if (type && type.type === 'name' && (type.name === 'Metadata' || type.name === 'XRef' || type.name === 'ObjStm')) skip[id] = 1;
      if (!obj.stream) continue;
      var pic = null;
      var stripped = null;
      try {
        pic = await pdfPicture(obj);
        if (!pic) continue;
        if (pic.jpeg) stripped = stripJpeg(pic.data).bytes;
        else {
          var keepBoxes = jp2Boxes(pic.data).filter(function (b) { return !JP2_DROP[b.type]; });
          stripped = keepBoxes.length ? concat(keepBoxes.map(function (b) { return pic.data.subarray(b.start, b.end); })) : pic.data;
        }
      } catch (err) {
        /* One picture this code cannot follow should not stop the whole
           document. It is left as it was, and the result is not called clear. */
        imageTrouble++;
        continue;
      }
      if (stripped.length === pic.data.length) continue;
      /* The picture is written with its own filter only. */
      var keys = Object.assign({}, omit ? omit.keys : null, { Filter: 1, DecodeParms: 1, DP: 1 });
      var dictText = pdfCleanText(emitDict(obj.value, keys, { Length: String(stripped.length) })).replace(/ >>$/, ' /Filter ' + pic.filter + (pic.parms ? ' /DecodeParms ' + pic.parms : '') + ' >>');
      replacement[id] = concat([fromLatin1(obj.id + ' ' + (obj.gen || 0) + ' obj\n' + dictText + '\nstream\n'), stripped, fromLatin1('\nendstream\nendobj\n')]);
      omitted[id] = Object.assign({}, keys, { Length: 1 });
      if (pic.parms) delete omitted[id].DecodeParms;
      notes.push(pic.jpeg ? 'Stripped EXIF from an embedded JPEG (object ' + id + ').' : 'Removed metadata boxes from an embedded JPEG 2000 picture (object ' + id + ').');
    }
    /* Only what the document still uses is written. An object that an update
       replaced or dropped is an earlier version of the content. */
    var start = [rootRef.id];
    if (infoRef && infoRef.type === 'ref') start.push(infoRef.id);
    var used = pdfReachable(objects, start, omitted);
    var unused = 0;
    objects.forEach(function (obj, id) {
      if (used.has(id) || skip[id]) return;
      skip[id] = 1;
      unused++;
    });
    if (signatures) notes.push('Removed the digital signature. Rewriting the file breaks it, and it holds the signer\'s name and certificate. A printed "signed by" block on the page is page content and stays.');
    if (unused) notes.push('Left out ' + unused + ' object' + (unused === 1 ? '' : 's') + ' the document no longer uses.');
    if (annotCleared) notes.push('Cleared the author, date, and id on ' + annotCleared + ' comment or markup annotation' + (annotCleared === 1 ? '' : 's') + '.');
    if (privateCleared) notes.push('Removed application private data (PieceInfo) and last-modified times from ' + privateCleared + ' object' + (privateCleared === 1 ? '' : 's') + '.');
    if (!notes.length) notes.push('No document information dictionary or metadata stream was found. The file was still rewritten without incremental-update history.');
    var ids = Array.from(objects.keys()).filter(function (id) { return id > 0 && !skip[id]; }).sort(function (a, b) { return a - b; });
    var chunks = [pdfHeader(bytes)];
    if (pdfHeaderText(bytes)) notes.push('Removed text from the comment lines at the top of the file.');
    var offsets = {};
    var commentsCut = 0;
    /* Running total. Re-adding every chunk for every object was quadratic and
       stalled on documents with tens of thousands of objects. */
    var written = 0;
    for (var w0 = 0; w0 < chunks.length; w0++) written += chunks[w0].length;
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      var obj = objects.get(id);
      var body;
      var said = replacement[id] ? null : pdfObjectComments(obj);
      if (said && said.clean) commentsCut += said.found.length;
      if (replacement[id]) body = replacement[id];
      else if (obj.raw) body = concat([said.clean || obj.raw, fromLatin1('\n')]);
      else if (obj.value && obj.value.raw) body = fromLatin1(obj.id + ' ' + (obj.gen || 0) + ' obj\n' + latin1(said.clean || obj.value.raw) + '\nendobj\n');
      else throw new Error('Cannot serialize PDF object ' + id);
      offsets[id] = { off: written, gen: obj.gen || 0 };
      written += body.length;
      chunks.push(body);
    }
    var maxId = 0;
    objects.forEach(function (_, id) { if (id > maxId) maxId = id; });
    ids.forEach(function (id) { if (id > maxId) maxId = id; });
    var xrefAt = written;
    if (xrefAt > 9999999999) throw new Error('PDF is too large for a classic cross-reference table.');
    function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }
    var rows = ['xref\n0 ' + (maxId + 1) + '\n', pad(0, 10) + ' ' + pad(65535, 5) + ' f \n'];
    for (var idn = 1; idn <= maxId; idn++) {
      if (offsets[idn]) rows.push(pad(offsets[idn].off, 10) + ' ' + pad(offsets[idn].gen, 5) + ' n \n');
      else rows.push(pad(0, 10) + ' ' + pad(0, 5) + ' f \n');
    }
    var xref = rows.join('');
    var trailerText = 'trailer\n<< /Size ' + (maxId + 1) + ' /Root ' + latin1(rootRef.raw);
    if (infoRef && infoRef.type === 'ref' && !skip[infoRef.id]) trailerText += ' /Info ' + latin1(infoRef.raw);
    /* The trailer /ID is left out. Its first half is a permanent identifier
       given to the document when it was created, so it ties the stripped copy
       to the original. Only encrypted files need it, and those are refused. */
    if (trailer.get('ID')) notes.push('Left out the trailer /ID. It is a fixed identifier that links copies of the same document.');
    if (commentsCut) notes.push('Removed ' + commentsCut + ' comment' + (commentsCut === 1 ? '' : 's') + ' written inside objects.');
    trailerText += ' >>\nstartxref\n' + xrefAt + '\n%%EOF\n';
    chunks.push(fromLatin1(xref + trailerText));
    notes.push('Flattened the cross-reference table so earlier incremental copies of metadata are not kept.');
    if (imageTrouble) notes.push(imageTrouble + ' embedded picture(s) could not be parsed and were left as they were. Metadata inside them, if any, is still there.');
    return okResult('pdf', 'full', concat(chunks), notes, imageTrouble > 0);
  }

  /* ------------------------------------------------------------------ detect / scan / strip */

  function fmt(format, label, support, mime) {
    return { format: format, label: label, support: support, mime: mime };
  }

  function detectSync(bytes) {
    if (!bytes || !bytes.length) return fmt('unknown', 'Unknown', 'unsupported', '');
    if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return fmt('png', 'PNG', 'full', 'image/png');
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return fmt('jpeg', 'JPEG', 'full', 'image/jpeg');
    if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return fmt('gif', 'GIF', 'full', 'image/gif');
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return fmt('webp', 'WebP', 'full', 'image/webp');
    if ((ascii(bytes, 0, 2) === 'II' && bytes[2] === 42 && bytes[3] === 0) || (ascii(bytes, 0, 2) === 'MM' && bytes[2] === 0 && bytes[3] === 42)) return fmt('tiff', 'TIFF', 'full', 'image/tiff');
    if ((ascii(bytes, 0, 2) === 'II' && bytes[2] === 43) || (ascii(bytes, 0, 2) === 'MM' && bytes[3] === 43)) return fmt('bigtiff', 'BigTIFF', 'unsupported', 'image/tiff');
    if (ascii(bytes, 0, 5) === '%PDF-' || (bytes.length > 8 && ascii(bytes, 0, 1) === '%' && indexOfBytes(bytes.subarray(0, 1024), fromLatin1('%PDF-')) === 0)) return fmt('pdf', 'PDF', 'full', 'application/pdf');
    if (indexOfBytes(bytes.subarray(0, Math.min(bytes.length, 1024)), fromLatin1('%PDF-')) >= 0 && indexOfBytes(bytes.subarray(0, 16), fromLatin1('%PDF-')) >= 0) return fmt('pdf', 'PDF', 'full', 'application/pdf');
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) && (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)) return fmt('zip', 'ZIP', 'unsupported', 'application/zip');
    var info = ftypInfo(bytes);
    if (info) {
      if (brandHit(info.brands, AVIF_BRANDS) && !brandHit(info.brands, { heic: 1, heix: 1, hevc: 1, hevx: 1 })) return fmt('avif', 'AVIF', 'full', 'image/avif');
      if (brandHit(info.brands, HEIC_BRANDS)) return fmt('heic', 'HEIC', 'full', 'image/heic');
      if (info.brands.indexOf('M4A ') >= 0 || info.brands.indexOf('M4B ') >= 0) return fmt('m4a', 'M4A', 'best-effort', 'audio/mp4');
      if (info.major === 'qt  ' || info.brands.indexOf('qt  ') >= 0) return fmt('mov', 'MOV', 'best-effort', 'video/quicktime');
      return fmt('mp4', 'MP4', 'best-effort', 'video/mp4');
    }
    if (bytes.length > 12) {
      var t = ascii(bytes, 4, 4);
      if (t === 'moov' || t === 'mdat' || t === 'wide' || t === 'free' || t === 'skip' || t === 'pnot') return fmt('mov', 'MOV', 'best-effort', 'video/quicktime');
    }
    if (P.flacStart(bytes) >= 0) return fmt('flac', 'FLAC', 'full', 'audio/flac');
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return fmt('wav', 'WAV', 'full', 'audio/wav');
    if (ascii(bytes, 0, 4) === 'OggS') {
      var opus = bytes.length > 36 && ascii(bytes, 27 + bytes[26], 8) === 'OpusHead';
      return opus ? fmt('opus', 'Opus', 'full', 'audio/ogg') : fmt('ogg', 'Ogg', 'full', 'audio/ogg');
    }
    if (startsWith(bytes, OLE_MAGIC)) {
      var kind = P.cfbKind(bytes);
      if (kind === 'doc') return fmt('doc', 'DOC', 'best-effort', 'application/msword');
      if (kind === 'xls') return fmt('xls', 'XLS', 'best-effort', 'application/vnd.ms-excel');
      if (kind === 'ppt') return fmt('ppt', 'PPT', 'best-effort', 'application/vnd.ms-powerpoint');
      return fmt('ole', 'OLE file', 'unsupported', 'application/octet-stream');
    }
    if (looksLikeMp3(bytes)) return fmt('mp3', 'MP3', 'full', 'audio/mpeg');
    if (looksLikeSvg(bytes)) return fmt('svg', 'SVG', 'full', 'image/svg+xml');
    return fmt('unknown', 'Unknown', 'unsupported', '');
  }

  /* An SVG is text. It is recognized by an svg element near the top of a
     file that starts like XML. */
  function looksLikeSvg(bytes) {
    var head = latin1(bytes.subarray(0, Math.min(bytes.length, 4096))).replace(/^\xef\xbb\xbf/, '');
    if (head.indexOf('\u0000') >= 0 || !/^\s*</.test(head)) return false;
    return /<svg[\s>]/.test(head.replace(/<!--[\s\S]*?-->/g, ''));
  }
  function isLegacyOffice(format) { return format === 'doc' || format === 'xls' || format === 'ppt'; }
  function svgText(bytes) { return new TextDecoder('utf-8', { fatal: false }).decode(bytes); }

  function stripSvgFile(bytes) {
    var text = svgText(bytes);
    var next = scrubSvg(text);
    var notes = [];
    var blocked = false;
    if (next !== text) notes.push('Removed the metadata element, editor attributes, and comments.');
    else notes.push('No SVG metadata, editor attributes, or comments were present.');
    if (/data:image\/(?!svg)/i.test(next)) {
      blocked = true;
      notes.push('This SVG has a picture stored inside it as text. That picture was not checked.');
    }
    notes.push('Title and description elements are part of the drawing and are kept.');
    return okResult('svg', 'full', new TextEncoder().encode(next), notes, blocked);
  }

  async function detect(bytes) {
    var sync = detectSync(bytes);
    if (sync.format !== 'zip') return sync;
    try {
      var entries = await readZip(bytes);
      return classifyZip(entries);
    } catch (e) {
      /* Keep the reason. "Not an Office package" is the wrong thing to tell
         someone whose document is encrypted, damaged, or over the size limit. */
      var bad = fmt('zip', 'ZIP', 'unsupported', 'application/zip');
      bad.reason = e && e.message ? e.message : String(e);
      return bad;
    }
  }

  var MAX_NESTING = 4;

  async function scan(bytes, depth) {
    depth = depth || 0;
    var detected = await detect(bytes);
    var items = [];
    var notes = [];
    if (detected.reason) notes.push('This ZIP could not be read: ' + detected.reason);
    try {
      if (detected.format === 'jpeg') items = scanJpeg(bytes);
      else if (detected.format === 'png') items = await scanPngFull(bytes);
      else if (detected.format === 'webp') items = scanWebp(bytes);
      else if (detected.format === 'gif') items = scanGif(bytes);
      else if (detected.format === 'tiff') items = parseTiffMetadata(bytes, 0, 'TIFF');
      else if (detected.format === 'heic' || detected.format === 'avif') items = scanHeic(bytes);
      else if (detected.format === 'pdf') items = items.concat(await scanPdfLight(bytes));
      else if (detected.format === 'mp3') items = scanMp3(bytes);
      else if (detected.format === 'flac') items = P.scanFlac(bytes);
      else if (detected.format === 'wav') items = P.scanWav(bytes);
      else if (detected.format === 'ogg' || detected.format === 'opus') items = P.scanOgg(bytes);
      else if (isLegacyOffice(detected.format)) items = P.scanOle(bytes);
      else if (detected.format === 'svg') items = svgItems(svgText(bytes), 'SVG', 'SVG');
      else if (detected.format === 'mp4' || detected.format === 'mov' || detected.format === 'm4a') items = scanQt(bytes);
      else if (isOoxml(detected.format) || isOdf(detected.format)) items = await scanOffice(bytes, depth);
      else notes.push(detected.format === 'bigtiff' ? 'BigTIFF is recognized and left untouched.' : 'This file type is not supported.');
    } catch (e) {
      notes.push('Scan failed: ' + e.message);
      /* A scan that broke off has not looked at the whole file. Say so as a
         finding, so the re-scan cannot come back empty and read as "clear". */
      if (detected.support !== 'unsupported') {
        items.push(item('Scan incomplete', 'The scan stopped early (' + e.message + '). Metadata may be present that is not listed.', 'Scan', 'scanner'));
      }
    }
    items = mergeSafety(items, bytes);
    return { detected: detected, items: items, notes: notes };
  }

  async function scanPdfLight(bytes) {
    var items = [];
    var headerText = pdfHeaderText(bytes);
    if (headerText) items.push(item('Header comment', headerText, 'PDF', 'PDF header'));
    try {
      var loaded = await loadPdf(bytes);
      var infoRef = loaded.trailer.get('Info');
      if (infoRef && loaded.objects.get(infoRef.id)) {
        var info = loaded.objects.get(infoRef.id).value;
        if (info && info.type === 'dict') {
          for (var i = 0; i < info.entries.length; i++) {
            var e = info.entries[i];
            var value = e.value.type === 'string' ? pdfString(e.value.raw) : (e.value.type === 'hex' ? pdfHex(e.value.raw) : (e.value.type === 'name' ? e.value.name : latin1(e.value.raw)));
            if (value && value.trim()) items.push(item(e.name, value.trim(), 'PDF', 'PDF Info'));
          }
        }
      }
      var root = loaded.objects.get(loaded.trailer.get('Root').id);
      var meta = root && root.value.get && root.value.get('Metadata');
      if (meta && meta.type === 'ref' && loaded.objects.get(meta.id) && loaded.objects.get(meta.id).stream) {
        var stream = loaded.objects.get(meta.id).stream;
        var filters = filtersOf(loaded.objects.get(meta.id).value);
        var data = stream;
        if (filters.length === 1 && filters[0] === 'FlateDecode') data = await inflate(stream, 'deflate');
        items.push.apply(items, parseXmp(data, 'PDF XMP'));
      }
      items.push.apply(items, scanPdfObjects(loaded));
      items.push.apply(items, await scanPdfPictures(loaded));
    } catch (e) {
      items.push(item('PDF', 'Could not fully parse this PDF (' + e.message + ')', 'PDF', 'PDF'));
    }
    return items;
  }

  function pdfString(raw) {
    var s = latin1(raw);
    if (s.charAt(0) === '(' && s.charAt(s.length - 1) === ')') s = s.slice(1, -1);
    /* One pass, so an escaped backslash is not read twice. Octal escapes included. */
    s = s.replace(/\\([0-7]{1,3}|\r\n|[\s\S])/g, function (_, c) {
      if (c === 'n') return '\n';
      if (c === 'r') return '\r';
      if (c === 't') return '\t';
      if (c === 'b') return '\b';
      if (c === 'f') return '\f';
      if (c === '\n' || c === '\r' || c === '\r\n') return '';
      if (/^[0-7]+$/.test(c)) return String.fromCharCode(parseInt(c, 8) & 255);
      return c;
    });
    return pdfTextDecode(s);
  }
  function pdfHex(raw) {
    var s = latin1(raw).replace(/[<>\s]/g, '');
    if (s.length % 2) s += '0';
    var out = '';
    for (var i = 0; i + 1 < s.length; i += 2) out += String.fromCharCode(parseInt(s.substr(i, 2), 16));
    return pdfTextDecode(out);
  }
  /* PDF text strings are UTF-16BE or UTF-8 when they start with a byte-order
     mark. Shown raw, a UTF-16 title reads as noise. */
  function pdfTextDecode(s) {
    try {
      if (s.charCodeAt(0) === 0xfe && s.charCodeAt(1) === 0xff) return new TextDecoder('utf-16be').decode(fromLatin1(s.slice(2)));
      if (s.charCodeAt(0) === 0xef && s.charCodeAt(1) === 0xbb && s.charCodeAt(2) === 0xbf) return new TextDecoder('utf-8').decode(fromLatin1(s.slice(3)));
    } catch (e) { /* fall back to the raw bytes */ }
    return s;
  }

  /* What a caller may ask for. Everything is off unless it is asked for. */
  function stripOptions(options) {
    options = options || {};
    return {
      keepOrientation: !!options.keepOrientation,
      acceptChanges: !!options.acceptChanges,
      removeComments: !!options.removeComments,
      removeCustomXml: !!options.removeCustomXml
    };
  }

  async function stripLossless(bytes, depth, options) {
    /* stripLossless(bytes, options) is accepted as well. */
    if (depth && typeof depth === 'object') { options = depth; depth = 0; }
    depth = depth || 0;
    var opt = stripOptions(options);
    if (depth > MAX_NESTING) return failResult('unknown', 'Nested container is too deep.');
    var detected;
    try { detected = await detect(bytes); }
    catch (e) { return failResult('unknown', e.message); }
    if (detected.support === 'unsupported') {
      var why = detected.format === 'bigtiff' ? 'BigTIFF is not supported. The file was not modified.'
        : detected.format === 'zip' && detected.reason ? 'This ZIP could not be read (' + detected.reason + '). It was not modified.'
        : detected.format === 'zip' ? 'This ZIP is not an Office or ODF package. It was not modified.'
        : detected.format === 'ole' ? 'This is an OLE file, but not a Word, Excel, or PowerPoint document this tool reads. The file was not modified.'
        : detected.format === 'xlsb' ? 'XLSB workbooks are stored as binary records this tool does not read. Save it as XLSX first. The file was not modified.'
        : 'Unsupported file type. The file was not modified.';
      return failResult(detected.format, why);
    }
    try {
      if (detected.format === 'jpeg') {
        var j = stripJpeg(bytes, opt.keepOrientation);
        return okResult('jpeg', 'full', j.bytes, j.notes, false);
      }
      if (detected.format === 'png') {
        var p = stripPng(bytes, opt.keepOrientation);
        return okResult('png', 'full', p.bytes, p.notes, false);
      }
      if (detected.format === 'webp') {
        var w = stripWebp(bytes, opt.keepOrientation);
        return okResult('webp', 'full', w.bytes, w.notes, false);
      }
      if (detected.format === 'gif') {
        var g = stripGif(bytes);
        return okResult('gif', 'full', g.bytes, g.notes, false);
      }
      if (detected.format === 'tiff') {
        var t = rebuildTiff(bytes);
        return okResult('tiff', 'full', t, ['Rebuilt the TIFF with image tags only. Descriptive tags, EXIF, GPS, XMP, and IPTC were left out. ICC profiles are removed, so colors may shift.'], false);
      }
      if (detected.format === 'heic' || detected.format === 'avif') return stripHeic(bytes, detected.format);
      if (detected.format === 'pdf') return await stripPdf(bytes);
      if (detected.format === 'mp3') return stripMp3(bytes);
      if (detected.format === 'flac') { var fl = P.stripFlac(bytes); return okResult('flac', 'full', fl.bytes, fl.notes, false); }
      if (detected.format === 'wav') { var wv = P.stripWav(bytes); return okResult('wav', 'full', wv.bytes, wv.notes, false); }
      if (detected.format === 'ogg' || detected.format === 'opus') { var og = P.stripOgg(bytes); return okResult(detected.format, 'full', og.bytes, og.notes, false); }
      if (isLegacyOffice(detected.format)) { var ol = P.stripOle(bytes, detected.format); return okResult(detected.format, 'best-effort', ol.bytes, ol.notes, true); }
      if (detected.format === 'svg') return stripSvgFile(bytes);
      if (detected.format === 'mp4' || detected.format === 'mov' || detected.format === 'm4a') return stripIsoBmff(bytes, detected.format);
      if (isOoxml(detected.format) || isOdf(detected.format)) {
        return await stripOffice(bytes, detected, depth, opt);
      }
    } catch (e) {
      /* Some messages already end with this sentence. Say it once. */
      var msg = String(e && e.message ? e.message : e).replace(/\s*(?:The file|It) was not modified\.\s*$/, '');
      if (!/[.!?]$/.test(msg)) msg += '.';
      return failResult(detected.format, msg + ' The file was not modified.');
    }
    return failResult(detected.format, 'No stripper is available. The file was not modified.');
  }

  function judge(stripped, after) {
    if (!stripped || !stripped.ok) {
      return { level: 'failed', title: 'Not stripped', detail: (stripped && stripped.reason) || 'The file was not modified.' };
    }
    var left = (after && after.items ? after.items : []).filter(function (it) { return !it.structural; });
    if (left.length) {
      return {
        level: 'residual',
        title: 'Metadata remains',
        detail: 'Re-scan still found ' + left.length + ' metadata item' + (left.length === 1 ? '' : 's') + '. This file is not clean.'
      };
    }
    if (stripped.support !== 'full' || stripped.blocksClear) {
      return {
        level: 'unverified',
        title: 'Not certified',
        detail: stripped.support === 'full'
          ? 'Re-scan found no known metadata, but part of this file could not be checked. The notes say which part. Check it with another tool before you rely on it.'
          : 'Re-scan found no known metadata. This format is best effort, so the file is not certified clean. Check it with another tool before you rely on it.'
      };
    }
    return {
      level: 'clear',
      title: 'No metadata detected',
      detail: 'Re-scan found no metadata. Lossless stripping for this format removes the containers this tool knows how to read.'
    };
  }

  var EXTENSIONS = {
    jpeg: '.jpg', png: '.png', webp: '.webp', gif: '.gif', tiff: '.tif', heic: '.heic', avif: '.avif',
    pdf: '.pdf', docx: '.docx', docm: '.docm', dotx: '.dotx', dotm: '.dotm',
    xlsx: '.xlsx', xlsm: '.xlsm', xltx: '.xltx', xltm: '.xltm',
    pptx: '.pptx', pptm: '.pptm', potx: '.potx', potm: '.potm', ppsx: '.ppsx', ppsm: '.ppsm', odt: '.odt', ods: '.ods', odp: '.odp',
    mp3: '.mp3', mp4: '.mp4', mov: '.mov', m4a: '.m4a',
    flac: '.flac', wav: '.wav', ogg: '.ogg', opus: '.opus', svg: '.svg', doc: '.doc', xls: '.xls', ppt: '.ppt'
  };

  function extensionFor(format) { return EXTENSIONS[format] || '.bin'; }

  /* ------------------------------------------------------------------ clean pack
     A clean pack is a zip of stripped outputs plus a manifest. The manifest
     records field names and categories. It never records the values that were
     in those fields, and it records original filenames or original-file hashes
     only when the caller opts in. Folder paths are not kept. */

  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  var SHA256_H0 = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];

  function rotr32(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }

  function hexOf(bytes) {
    var hex = '';
    for (var i = 0; i < bytes.length; i++) hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return hex;
  }

  function asBytes(bytes) {
    if (bytes instanceof Uint8Array) return bytes;
    if (!bytes || typeof bytes.length !== 'number') return new Uint8Array(0);
    return new Uint8Array(bytes);
  }

  /* Used when crypto.subtle is missing. A file:// page is not a secure context
     in every browser, and subtle is absent there. The digest is still SHA-256. */
  function sha256Js(bytes) {
    bytes = asBytes(bytes);
    var bitLen = bytes.length * 8;
    var zeroPad = (56 - ((bytes.length + 1) % 64) + 64) % 64;
    var buf = new Uint8Array(bytes.length + 1 + zeroPad + 8);
    buf.set(bytes, 0);
    buf[bytes.length] = 0x80;
    var view = new DataView(buf.buffer);
    view.setUint32(buf.length - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(buf.length - 4, bitLen >>> 0, false);
    var H = SHA256_H0.slice();
    var w = new Uint32Array(64);
    for (var off = 0; off < buf.length; off += 64) {
      var i;
      for (i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (i = 16; i < 64; i++) {
        var s0 = (rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
        var s1 = (rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
        var ch = ((e & f) ^ ((~e) & g)) >>> 0;
        var t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        var S0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var out = new Uint8Array(32);
    var ov = new DataView(out.buffer);
    for (var hi = 0; hi < 8; hi++) ov.setUint32(hi * 4, H[hi], false);
    return hexOf(out);
  }

  async function sha256Hex(bytes, forceJs) {
    bytes = asBytes(bytes);
    if (!forceJs && root.crypto && root.crypto.subtle && typeof root.crypto.subtle.digest === 'function') {
      try {
        var digest = await root.crypto.subtle.digest('SHA-256', bytes);
        return hexOf(new Uint8Array(digest));
      } catch (err) { /* fall through to the built-in hash */ }
    }
    return sha256Js(bytes);
  }

  function oneLine(text, max) {
    var s = String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (max && s.length > max) s = s.slice(0, max).trim();
    return s;
  }

  function fileBaseName(name) {
    var s = String(name == null ? '' : name).replace(/\\/g, '/');
    var slash = s.lastIndexOf('/');
    if (slash >= 0) s = s.slice(slash + 1);
    s = s.replace(/[\u0000-\u001f\u007f]/g, '');
    if (s.length > 180) s = s.slice(0, 180);
    return s;
  }

  /* The prefix becomes part of a downloaded filename. Only a short ASCII token
     is kept, so a pasted path cannot land in the zip as a directory. */
  function sanitizePrefix(prefix) {
    var s = oneLine(prefix, 200).replace(/\\/g, '/');
    var parts = s.split('/');
    s = parts[parts.length - 1];
    s = s.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').replace(/-+/g, '-');
    if (s.length > 40) s = s.slice(0, 40).replace(/-+$/g, '');
    if (!s) return 'photo';
    return s;
  }

  function outputFilename(original, format) {
    var base = fileBaseName(original).replace(/\.[^.]+$/, '').replace(/[\\/]/g, '');
    if (!base || base === '.' || base === '..') base = 'file';
    if (base.length > 120) base = base.slice(0, 120);
    return base + '-stripped' + extensionFor(format);
  }

  function neutralFilename(prefix, seq, count, format) {
    var width = Math.max(3, String(Math.max(1, count)).length);
    var n = String(seq);
    while (n.length < width) n = '0' + n;
    return sanitizePrefix(prefix) + '-' + n + extensionFor(format);
  }

  var MANIFEST_NAMES = { 'manifest.json': 1, 'manifest.csv': 1, 'manifest.txt': 1 };

  function uniqueZipName(name, used) {
    name = fileBaseName(name);
    if (!name || name === '.' || name === '..') name = 'file.bin';
    if (MANIFEST_NAMES[name.toLowerCase()]) name = name.replace(/(\.[^.]+)$/, '-file$1');
    /* Names are compared without case. Report.jpg and report.jpg are one file
       on Windows and macOS, and the second would replace the first on unzip. */
    if (!used[name.toLowerCase()]) { used[name.toLowerCase()] = 1; return name; }
    var dot = name.lastIndexOf('.');
    var ext = dot > 0 ? name.slice(dot) : '';
    var stem = dot > 0 ? name.slice(0, dot) : name;
    var n = 2;
    var candidate = stem + '-' + n + ext;
    while (used[candidate.toLowerCase()] || MANIFEST_NAMES[candidate.toLowerCase()]) {
      n++;
      candidate = stem + '-' + n + ext;
    }
    used[candidate.toLowerCase()] = 1;
    return candidate;
  }

  var CATEGORY_ORDER = [
    'GPS', 'Camera make/model', 'Camera serial', 'Timestamps', 'Software',
    'XMP', 'IPTC', 'Thumbnails', 'Color profile', 'Author and identity',
    'Comments and descriptions', 'Other metadata'
  ];

  function categoriesFor(it) {
    var tag = String(it.tag || '');
    var group = String(it.group || '');
    var source = String(it.source || '');
    var blob = (tag + ' ' + group + ' ' + source).toLowerCase();
    var tagLow = tag.toLowerCase();
    var cats = [];
    function add(name) { if (cats.indexOf(name) < 0) cats.push(name); }
    if (it.sensitive === 'gps' || group === 'GPS' || group === 'Location' || /gps|latitude|longitude|iso6709/.test(tagLow)) add('GPS');
    if (it.sensitive === 'serial' || /serial|uniqueid|imageunique/.test(tagLow)) add('Camera serial');
    if (/^(make|model|lensmake|lensmodel|lensspecification|uniquecameramodel|cameramodelname)$/i.test(tag)) add('Camera make/model');
    if (/date|time|timestamp|subsec|offsettime/.test(tagLow) || tagLow === 'year') add('Timestamps');
    if (/^(software|creatortool|processingsoftware|encoder|history)$/i.test(tag) || tagLow.indexOf('software') >= 0) add('Software');
    if (group === 'XMP' || /\bxmp\b/.test(blob) || tagLow === 'xmp') add('XMP');
    if (group === 'IPTC' || /\biptc\b/.test(blob) || tagLow.indexOf('iptc') === 0) add('IPTC');
    if (/thumb|preview|\bmpf\b|jpeginterchange/.test(blob)) add('Thumbnails');
    if (/icc\b|color profile/.test(blob)) add('Color profile');
    if (/^(artist|author|creator|copyright|owner|by-line|byline|credit|userid|username|initials|abspath|hostcomputer|rights)$/i.test(tag)) add('Author and identity');
    if (/^(comment|usercomment|description|imagedescription|title|subject|keywords|keyword|caption|captionwriter|headline|objectname|xpcomment)$/i.test(tag)) add('Comments and descriptions');
    if (!cats.length) add('Other metadata');
    cats.sort(function (x, y) { return CATEGORY_ORDER.indexOf(x) - CATEGORY_ORDER.indexOf(y); });
    return cats;
  }

  function fieldPhrase(it, verb) {
    var tag = oneLine(it.tag, 80) || 'field';
    var where = oneLine(it.source || '', 80);
    return tag + ' ' + verb + (where ? ' (' + where + ')' : '');
  }

  function fieldKey(it) {
    return oneLine(it.tag, 80) + '\0' + oneLine(it.group || '', 80) + '\0' + oneLine(it.source || '', 80);
  }

  /* before/after are matched on tag, group, and source. The value is never read. */
  function removalSummary(beforeItems, afterItems) {
    var before = [];
    var after = [];
    var seenB = Object.create(null);
    var seenA = Object.create(null);
    function take(list, dest, seen) {
      if (!list) return;
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (!it || it.structural) continue;
        var key = fieldKey(it);
        if (seen[key]) continue;
        seen[key] = 1;
        dest.push(it);
      }
    }
    take(beforeItems, before, seenB);
    take(afterItems, after, seenA);
    var removed = [];
    var remaining = [];
    var catRemoved = Object.create(null);
    var catRemaining = Object.create(null);
    for (var b = 0; b < before.length; b++) {
      if (seenA[fieldKey(before[b])]) continue;
      removed.push(fieldPhrase(before[b], 'removed'));
      var cb = categoriesFor(before[b]);
      for (var c = 0; c < cb.length; c++) catRemoved[cb[c]] = 1;
    }
    for (var a = 0; a < after.length; a++) {
      remaining.push(fieldPhrase(after[a], 'still present'));
      var ca = categoriesFor(after[a]);
      for (var k = 0; k < ca.length; k++) catRemaining[ca[k]] = 1;
    }
    function ordered(map) {
      var out = [];
      for (var i = 0; i < CATEGORY_ORDER.length; i++) if (map[CATEGORY_ORDER[i]]) out.push(CATEGORY_ORDER[i]);
      return out;
    }
    return {
      categoriesRemoved: ordered(catRemoved),
      categoriesRemaining: ordered(catRemaining),
      fieldsRemoved: removed,
      fieldsRemaining: remaining
    };
  }

  function packOptions(options) {
    options = options || {};
    var when = options.generatedAt;
    if (typeof when !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(when)) {
      when = new Date().toISOString();
    }
    return {
      neutralNames: !!options.neutralNames,
      prefix: sanitizePrefix(options.prefix),
      includeOriginalNames: !!options.includeOriginalNames,
      includeOriginalHashes: !!options.includeOriginalHashes,
      generatedAt: when,
      forceJsHash: !!options.forceJsHash
    };
  }

  function verdictLevel(level) {
    if (level === 'clear' || level === 'residual' || level === 'unverified' || level === 'failed') return level;
    return 'failed';
  }

  function csvSafe(value) {
    var s = value == null ? '' : String(value);
    /* A field name is attacker-controlled (a PNG text key, for example).
       A cell that starts with = + - or @ would be a formula in a spreadsheet. */
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return s;
  }

  function csvCell(value) {
    return '"' + csvSafe(value).replace(/"/g, '""') + '"';
  }

  function csvList(list) {
    var out = [];
    for (var i = 0; i < (list ? list.length : 0); i++) out.push(csvSafe(list[i]));
    return out.join('; ');
  }

  function manifestCsv(manifest) {
    var header = ['index', 'included', 'output_filename', 'sha256', 'format', 'format_id', 'support', 'method', 'verdict', 'categories_removed', 'categories_remaining', 'fields_removed', 'fields_remaining'];
    if (manifest.originalFilenamesIncluded) header.push('original_filename');
    if (manifest.originalHashesIncluded) header.push('original_sha256');
    var lines = [header.map(csvCell).join(',')];
    for (var i = 0; i < manifest.files.length; i++) {
      var row = manifest.files[i];
      var cells = [
        row.index,
        row.included ? 'yes' : 'no',
        row.outputFilename || '',
        row.sha256 || '',
        row.format || '',
        row.formatId || '',
        row.support || '',
        row.method || '',
        row.verdict || '',
        csvList(row.categoriesRemoved),
        csvList(row.categoriesRemaining),
        csvList(row.fieldsRemoved),
        csvList(row.fieldsRemaining)
      ];
      if (manifest.originalFilenamesIncluded) cells.push(row.originalFilename || '');
      if (manifest.originalHashesIncluded) cells.push(row.originalSha256 || '');
      lines.push(cells.map(csvCell).join(','));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function pushFieldLines(lines, list) {
    if (!list || !list.length) { lines.push('   - none'); return; }
    for (var i = 0; i < list.length; i++) lines.push('   - ' + list[i]);
  }

  function manifestText(manifest) {
    var lines = [];
    lines.push('Exif Exorcist clean pack');
    lines.push('');
    lines.push('This file is a manifest of stripped outputs for a report appendix.');
    lines.push('It lists metadata field names and categories. It does not list the values that were removed.');
    lines.push('Original filenames are included only when the line below says yes. Folder paths are never included.');
    lines.push('A hash of the original file is included only when the line below says yes.');
    lines.push('"No metadata detected" means a second scan of a fully supported format found nothing this tool knows how to read.');
    lines.push('Best-effort formats are not certified. A file that was not modified is listed and is not one of the outputs.');
    lines.push('');
    lines.push('Tool: Exif Exorcist ' + manifest.version);
    lines.push('Generated: ' + manifest.generatedAt);
    lines.push('Neutral filenames: ' + (manifest.neutralFilenames ? 'yes' : 'no'));
    if (manifest.neutralFilenames) lines.push('Filename prefix: ' + manifest.filenamePrefix);
    lines.push('Original filenames included: ' + (manifest.originalFilenamesIncluded ? 'yes' : 'no'));
    lines.push('Original file hashes included: ' + (manifest.originalHashesIncluded ? 'yes' : 'no'));
    lines.push('Outputs in this pack: ' + manifest.includedCount);
    lines.push('Inputs not included: ' + (manifest.fileCount - manifest.includedCount));
    lines.push('');
    for (var i = 0; i < manifest.files.length; i++) {
      var row = manifest.files[i];
      lines.push(row.index + '. ' + (row.included ? row.outputFilename : '(not included)'));
      lines.push('   Included: ' + (row.included ? 'yes' : 'no'));
      lines.push('   SHA-256: ' + (row.sha256 || 'none'));
      lines.push('   Format: ' + (row.format || 'Unknown'));
      lines.push('   Support: ' + (row.support || 'unsupported'));
      lines.push('   Method: ' + (row.method === 'canvas' ? 'canvas re-encode' : 'lossless'));
      lines.push('   Result: ' + row.verdictTitle + '. ' + row.verdictDetail);
      if (manifest.originalFilenamesIncluded) lines.push('   Original filename: ' + (row.originalFilename || 'none'));
      if (manifest.originalHashesIncluded) lines.push('   Original SHA-256: ' + (row.originalSha256 || 'none'));
      lines.push('   Categories removed: ' + (row.categoriesRemoved.length ? row.categoriesRemoved.join('; ') : 'none'));
      lines.push('   Categories still present: ' + (row.categoriesRemaining.length ? row.categoriesRemaining.join('; ') : 'none'));
      lines.push('   Fields removed:');
      pushFieldLines(lines, row.fieldsRemoved);
      lines.push('   Fields still present:');
      pushFieldLines(lines, row.fieldsRemaining);
      lines.push('');
    }
    return lines.join('\n') + '\n';
  }

  async function cleanPack(records, options) {
    var opt = packOptions(options);
    records = records || [];
    var includedTotal = 0;
    for (var n = 0; n < records.length; n++) {
      var rec = records[n];
      if (rec && rec.ok && rec.outputBytes && typeof rec.outputBytes.length === 'number') includedTotal++;
    }
    var used = Object.create(null);
    var seq = 0;
    var rows = [];
    var outputs = [];
    for (var i = 0; i < records.length; i++) {
      var record = records[i] || {};
      var bytes = record.ok && record.outputBytes && typeof record.outputBytes.length === 'number' ? asBytes(record.outputBytes) : null;
      var included = !!bytes;
      var name = '';
      if (included) {
        seq++;
        var raw = opt.neutralNames
          ? neutralFilename(opt.prefix, seq, includedTotal, record.format)
          : outputFilename(record.originalName, record.format);
        name = uniqueZipName(raw, used);
      }
      var summary = removalSummary(record.beforeItems, record.afterItems);
      var verdict = record.verdict || {};
      var hash = included ? await sha256Hex(bytes, opt.forceJsHash) : null;
      var formatId = oneLine(record.format, 40) || 'unknown';
      var row = {
        index: i + 1,
        included: included,
        outputFilename: included ? name : null,
        sha256: hash,
        format: oneLine(record.label, 80) || formatId,
        formatId: formatId,
        support: oneLine(record.support, 40) || 'unsupported',
        method: record.method === 'canvas' ? 'canvas' : 'lossless',
        verdict: verdictLevel(verdict.level),
        verdictTitle: oneLine(verdict.title, 80) || 'Not stripped',
        verdictDetail: oneLine(verdict.detail, 400) || 'The file was not modified.',
        categoriesRemoved: summary.categoriesRemoved,
        categoriesRemaining: summary.categoriesRemaining,
        fieldsRemoved: summary.fieldsRemoved,
        fieldsRemaining: summary.fieldsRemaining
      };
      if (opt.includeOriginalNames) row.originalFilename = fileBaseName(record.originalName) || 'untitled';
      if (opt.includeOriginalHashes) {
        row.originalSha256 = record.originalBytes && typeof record.originalBytes.length === 'number'
          ? await sha256Hex(record.originalBytes, opt.forceJsHash)
          : null;
      }
      rows.push(row);
      if (included) outputs.push({ name: name, data: bytes });
    }
    var manifest = {
      tool: 'Exif Exorcist',
      version: P.VERSION,
      generatedAt: opt.generatedAt,
      note: 'Field names and categories only. Metadata values are not included. Original filenames and original-file hashes are included only when the flags below say so. Folder paths are not included.',
      neutralFilenames: opt.neutralNames,
      filenamePrefix: opt.neutralNames ? opt.prefix : null,
      originalFilenamesIncluded: opt.includeOriginalNames,
      originalHashesIncluded: opt.includeOriginalHashes,
      fileCount: rows.length,
      includedCount: outputs.length,
      files: rows
    };
    var json = JSON.stringify(manifest, null, 2) + '\n';
    var csv = manifestCsv(manifest);
    var text = manifestText(manifest);
    var enc = new TextEncoder();
    var zip = writeZip(outputs.concat([
      { name: 'manifest.json', data: enc.encode(json) },
      { name: 'manifest.csv', data: enc.encode(csv) },
      { name: 'manifest.txt', data: enc.encode(text) }
    ]));
    return { manifest: manifest, files: outputs, json: json, csv: csv, text: text, zip: zip };
  }

  /* ------------------------------------------------------------------ scan report
     The opposite of the clean pack manifest: what was found, values and all,
     for someone who is examining files, not cleaning them. Nothing is
     stripped. Filenames are the file's own name, never a folder path. */

  function gpsOf(items) {
    var lat = null, lon = null, latRef = '', lonRef = '';
    var m;
    for (var i = 0; i < items.length; i++) {
      var tag = String(items[i].tag || '');
      var value = String(items[i].value || '');
      if (/^GPSLatitudeRef$/i.test(tag)) latRef = value.trim().charAt(0).toUpperCase();
      else if (/^GPSLongitudeRef$/i.test(tag)) lonRef = value.trim().charAt(0).toUpperCase();
      else if (/^GPSLatitude$/i.test(tag) && lat == null && (m = /\(([-\d.]+) deg\)/.exec(value))) lat = parseFloat(m[1]);
      else if (/^GPSLongitude$/i.test(tag) && lon == null && (m = /\(([-\d.]+) deg\)/.exec(value))) lon = parseFloat(m[1]);
    }
    if (lat != null && lon != null) {
      if (latRef === 'S') lat = -Math.abs(lat);
      if (lonRef === 'W') lon = -Math.abs(lon);
      return { latitude: lat, longitude: lon };
    }
    for (var k = 0; k < items.length; k++) {
      if (items[k].sensitive !== 'gps') continue;
      m = /([+-]\d{1,2}\.\d+)([+-]\d{1,3}\.\d+)/.exec(String(items[k].value || ''));
      if (m) return { latitude: parseFloat(m[1]), longitude: parseFloat(m[2]) };
    }
    return null;
  }

  async function scanReport(files, options) {
    options = options || {};
    var when = options.generatedAt;
    if (typeof when !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(when)) when = new Date().toISOString();
    var rows = [];
    var header = ['index', 'filename', 'sha256', 'size_bytes', 'format', 'support', 'field', 'value', 'group', 'where', 'flag'];
    var lines = [header.map(csvCell).join(',')];
    files = files || [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i] || {};
      var bytes = f.bytes && typeof f.bytes.length === 'number' ? asBytes(f.bytes) : null;
      var found = f.scan || (bytes ? await scan(bytes) : { detected: {}, items: [] });
      var detected = found.detected || {};
      var items = (found.items || []).filter(function (it) { return it && !it.structural; });
      var row = {
        index: i + 1,
        filename: fileBaseName(f.name) || 'untitled',
        sha256: bytes ? await sha256Hex(bytes, !!options.forceJsHash) : null,
        sizeBytes: bytes ? bytes.length : null,
        format: oneLine(detected.label, 80) || 'Unknown',
        support: oneLine(detected.support, 40) || 'unsupported',
        gps: gpsOf(items),
        itemCount: items.length,
        items: items.map(function (it) {
          return { field: String(it.tag), value: String(it.value).slice(0, 2000), group: it.group || '', where: it.source || '', flag: it.sensitive || '' };
        })
      };
      rows.push(row);
      if (!row.items.length) lines.push([row.index, row.filename, row.sha256 || '', row.sizeBytes == null ? '' : row.sizeBytes, row.format, row.support, '', '', '', '', ''].map(csvCell).join(','));
      for (var n = 0; n < row.items.length; n++) {
        var it = row.items[n];
        lines.push([row.index, row.filename, row.sha256 || '', row.sizeBytes == null ? '' : row.sizeBytes, row.format, row.support, it.field, oneLine(it.value, 2000), it.group, it.where, it.flag].map(csvCell).join(','));
      }
    }
    var report = {
      tool: 'Exif Exorcist',
      version: P.VERSION,
      generatedAt: when,
      note: 'Scan report. It lists the metadata values that were read from each file, so treat it like the files themselves. Nothing was stripped. Folder paths are not included.',
      fileCount: rows.length,
      files: rows
    };
    var json = JSON.stringify(report, null, 2) + '\n';
    var csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
    var enc = new TextEncoder();
    var zip = writeZip([{ name: 'scan-report.json', data: enc.encode(json) }, { name: 'scan-report.csv', data: enc.encode(csv) }]);
    return { report: report, json: json, csv: csv, zip: zip };
  }

  async function processBatch(inputs, options) {
    var opt = options || {};
    var list = inputs || [];
    var records = [];
    for (var i = 0; i < list.length; i++) {
      var input = list[i] || {};
      var name = input.name || 'untitled';
      var bytes = input.bytes;
      if (!bytes || typeof bytes.length !== 'number') {
        var missing = failResult('unknown', 'No file bytes were provided. The file was not modified.');
        records.push({
          originalName: name,
          originalBytes: null,
          outputBytes: null,
          format: 'unknown',
          label: 'Unknown',
          support: 'unsupported',
          verdict: judge(missing, null),
          beforeItems: [],
          afterItems: [],
          ok: false,
          method: 'lossless'
        });
        continue;
      }
      var before, stripped, after;
      try {
        before = await scan(bytes);
        stripped = await stripLossless(bytes, 0, opt);
        after = stripped.ok ? await scan(stripped.bytes) : before;
      } catch (err) {
        var why = err && err.message ? err.message : String(err);
        stripped = failResult(before && before.detected ? before.detected.format : 'unknown', why + ' The file was not modified.');
        if (!before) before = { detected: { format: 'unknown', label: 'Unknown', support: 'unsupported' }, items: [] };
        after = before;
      }
      var detected = before.detected || {};
      records.push({
        originalName: name,
        originalBytes: opt.includeOriginalHashes ? bytes : null,
        outputBytes: stripped.ok ? stripped.bytes : null,
        format: stripped.ok ? stripped.format : detected.format,
        label: detected.label || '',
        support: stripped.ok ? stripped.support : detected.support,
        verdict: judge(stripped, after),
        beforeItems: before.items || [],
        afterItems: (after && after.items) || [],
        ok: !!stripped.ok,
        method: 'lossless'
      });
    }
    return cleanPack(records, options);
  }

  delete root.__exifExorcistParts;
  root.ExifExorcist = {
    version: P.VERSION,
    detect: detect,
    detectSync: detectSync,
    scan: scan,
    stripLossless: stripLossless,
    judge: judge,
    writeZip: writeZip,
    extensionFor: extensionFor,
    sensitivity: P.sensitivity,
    sha256Hex: sha256Hex,
    sanitizePrefix: sanitizePrefix,
    outputFilename: outputFilename,
    uniqueZipName: uniqueZipName,
    scanReport: scanReport,
    cleanPack: cleanPack,
    processBatch: processBatch
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
