/*!
 * Exif Exorcist v1.0 — audio containers and legacy Office files.
 * Copyright (C) 2026 connor-sec
 * License: AGPL-3.0-only
 *
 * FLAC, WAV, Ogg (Vorbis and Opus), and the OLE compound files that hold
 * .doc, .xls, and .ppt. Each format gets a scan and a strip that agree on
 * what they look at.
 */
(function (root) {
  'use strict';
  var P = root.__exifExorcistParts;
  var ascii = P.ascii, latin1 = P.latin1, fromLatin1 = P.fromLatin1, concat = P.concat;
  var u16le = P.u16le, u32le = P.u32le, setU32le = P.setU32le, item = P.item;

  function utf8(bytes) { return new TextDecoder('utf-8', { fatal: false }).decode(bytes); }
  function clean(text) { return String(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(); }
  function anyNonZero(bytes, start, end) {
    for (var i = start; i < end; i++) if (bytes[i] !== 0) return true;
    return false;
  }
  function id3v2Length(bytes, at) {
    if (at + 10 > bytes.length || ascii(bytes, at, 3) !== 'ID3') return 0;
    if ((bytes[at + 6] | bytes[at + 7] | bytes[at + 8] | bytes[at + 9]) & 0x80) return 0;
    var size = ((bytes[at + 6] & 127) << 21) | ((bytes[at + 7] & 127) << 14) | ((bytes[at + 8] & 127) << 7) | (bytes[at + 9] & 127);
    return 10 + size + ((bytes[at + 5] & 0x10) ? 10 : 0);
  }

  /* ------------------------------------------------------------------ Vorbis comments
     The tag block FLAC, Vorbis, and Opus share: an encoder name, then a list
     of NAME=value lines. */
  function vorbisComments(data, source) {
    var items = [];
    var p = 0;
    function take() {
      if (p + 4 > data.length) throw new Error('Tag block is cut short.');
      var n = u32le(data, p);
      p += 4;
      if (p + n > data.length) throw new Error('Tag block is cut short.');
      var s = data.subarray(p, p + n);
      p += n;
      return s;
    }
    var vendor = clean(utf8(take()));
    if (vendor) items.push(item('Encoder', vendor, 'Vorbis comment', source));
    if (p + 4 > data.length) throw new Error('Tag block is cut short.');
    var count = u32le(data, p);
    p += 4;
    for (var i = 0; i < count && items.length < 500; i++) {
      var line = take();
      var eq = line.indexOf(0x3d);
      var name = clean(latin1(line.subarray(0, eq < 0 ? line.length : eq))) || 'comment';
      if (/^METADATA_BLOCK_PICTURE$/i.test(name)) { items.push(item('Picture', 'Embedded picture', 'Vorbis comment', source)); continue; }
      var value = clean(utf8(line.subarray(eq < 0 ? line.length : eq + 1)));
      items.push(item(name, value || '(empty)', 'Vorbis comment', source));
    }
    return items;
  }

  /* ------------------------------------------------------------------ FLAC */

  function flacStart(bytes) {
    var at = 0;
    for (var guard = 0; guard < 8; guard++) {
      var tag = id3v2Length(bytes, at);
      if (!tag) break;
      at += tag;
    }
    return ascii(bytes, at, 4) === 'fLaC' ? at : -1;
  }

  function flacBlocks(bytes) {
    var start = flacStart(bytes);
    if (start < 0) throw new Error('Not a FLAC file.');
    var blocks = [];
    var p = start + 4;
    for (;;) {
      if (p + 4 > bytes.length) throw new Error('FLAC metadata runs past the end of the file.');
      var head = bytes[p];
      var len = (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3];
      if ((head & 127) === 127 || p + 4 + len > bytes.length) throw new Error('FLAC metadata block is damaged.');
      blocks.push({ type: head & 127, data: bytes.subarray(p + 4, p + 4 + len) });
      p += 4 + len;
      if (head & 0x80) break;
      if (blocks.length > 100000) throw new Error('FLAC has too many metadata blocks.');
    }
    var end = bytes.length;
    var id3v1 = end - p >= 128 && ascii(bytes, end - 128, 3) === 'TAG';
    if (id3v1) end -= 128;
    return { start: start, blocks: blocks, audioStart: p, audioEnd: end, id3v1: id3v1 };
  }

  function scanFlac(bytes) {
    var f = flacBlocks(bytes);
    var items = [];
    if (f.start > 0) items.push(item('ID3v2 tag', 'ID3 tag in front of the FLAC stream (' + f.start + ' bytes)', 'ID3', 'ID3v2'));
    if (f.id3v1) items.push(item('ID3v1 tag', 'ID3 tag after the audio', 'ID3', 'ID3v1'));
    for (var i = 0; i < f.blocks.length; i++) {
      var b = f.blocks[i];
      if (b.type === 4) {
        try { items.push.apply(items, vorbisComments(b.data, 'FLAC tags')); }
        catch (e) { items.push(item('Tags', 'Unreadable tag block (' + b.data.length + ' bytes)', 'FLAC', 'FLAC tags')); }
      } else if (b.type === 6) items.push(item('Picture', 'Embedded picture (' + b.data.length + ' bytes)', 'FLAC', 'FLAC picture'));
      else if (b.type === 2) items.push(item('Application block', clean(ascii(b.data, 0, 4)) || 'Application data', 'FLAC', 'FLAC application'));
      else if (b.type === 5) items.push(item('Cue sheet', clean(ascii(b.data, 0, 128).replace(/\u0000+$/, '')) || 'Cue sheet', 'FLAC', 'FLAC cue sheet'));
      else if (b.type === 1) { if (anyNonZero(b.data, 0, b.data.length)) items.push(item('Padding', 'Padding that is not empty (' + b.data.length + ' bytes)', 'FLAC', 'FLAC padding')); }
      else if (b.type !== 0 && b.type !== 3) items.push(item('Unknown block', 'Metadata block type ' + b.type, 'FLAC', 'FLAC block'));
    }
    return items;
  }

  function stripFlac(bytes) {
    var f = flacBlocks(bytes);
    if (!f.blocks.length || f.blocks[0].type !== 0 || f.blocks[0].data.length !== 34) throw new Error('FLAC stream information block is missing.');
    var notes = [];
    var kept = [];
    var names = { 1: 'padding', 2: 'application block', 4: 'tags', 5: 'cue sheet', 6: 'picture' };
    for (var i = 0; i < f.blocks.length; i++) {
      var b = f.blocks[i];
      /* Stream information is needed to decode. The seek table only holds positions. */
      if (b.type === 0 || b.type === 3) kept.push(b);
      else if (b.type !== 1 || anyNonZero(b.data, 0, b.data.length)) notes.push('Removed FLAC ' + (names[b.type] || 'metadata block type ' + b.type));
    }
    if (f.start > 0) notes.push('Removed the ID3 tag in front of the FLAC stream.');
    if (f.id3v1) notes.push('Removed the ID3 tag after the audio.');
    var parts = [fromLatin1('fLaC')];
    for (var k = 0; k < kept.length; k++) {
      var len = kept[k].data.length;
      parts.push(Uint8Array.of(kept[k].type | (k === kept.length - 1 ? 0x80 : 0), (len >> 16) & 255, (len >> 8) & 255, len & 255), kept[k].data);
    }
    parts.push(bytes.subarray(f.audioStart, f.audioEnd));
    if (!notes.length) notes.push('No FLAC tags were present.');
    return { bytes: concat(parts), notes: notes };
  }

  /* ------------------------------------------------------------------ WAV */

  /* What a player needs: the format, the samples, and the few chunks that
     describe the samples (sample count, cue points, loop points, peak). */
  var WAV_KEEP = { 'fmt ': 1, 'data': 1, 'fact': 1, 'cue ': 1, 'smpl': 1, 'PEAK': 1 };
  var WAV_INFO = {
    IART: 'Artist', INAM: 'Title', IPRD: 'Album', ICMT: 'Comment', ICRD: 'Date', ISFT: 'Software',
    ICOP: 'Copyright', IENG: 'Engineer', IGNR: 'Genre', ISBJ: 'Subject', ITCH: 'Technician', IKEY: 'Keywords', ISRC: 'Source'
  };

  function walkWav(bytes, fn) {
    if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') throw new Error('Not a WAV file.');
    var end = Math.min(bytes.length, 8 + u32le(bytes, 4));
    if (end < 12) throw new Error('WAV header is damaged.');
    var i = 12;
    while (i + 8 <= end) {
      var type = ascii(bytes, i, 4);
      var size = u32le(bytes, i + 4);
      if (i + 8 + size > end) throw new Error('Truncated WAV chunk.');
      fn(type, bytes.subarray(i + 8, i + 8 + size));
      i += 8 + size + (size & 1);
    }
    return Math.min(end + (end & 1), bytes.length);
  }

  function wavText(data, from, len) {
    return clean(latin1(data.subarray(from, Math.min(data.length, from + len))).replace(/\u0000[\s\S]*$/, ''));
  }

  function scanWav(bytes) {
    var items = [];
    var end = walkWav(bytes, function (type, data) {
      var name = type.replace(/[^\x20-\x7e]/g, '?');
      if (WAV_KEEP[type]) return;
      if (type === 'LIST' && ascii(data, 0, 4) === 'INFO') {
        var p = 4;
        var found = 0;
        while (p + 8 <= data.length) {
          var id = ascii(data, p, 4);
          var n = u32le(data, p + 4);
          var text = wavText(data, p + 8, n);
          if (text) { items.push(item(WAV_INFO[id] || id.replace(/[^\x20-\x7e]/g, '?'), text, 'RIFF INFO', 'WAV INFO')); found++; }
          p += 8 + n + (n & 1);
        }
        if (!found) items.push(item('INFO list', 'Tag list (' + data.length + ' bytes)', 'RIFF', 'WAV INFO'));
      } else if (type === 'bext') {
        var fields = [['Description', 0, 256], ['Originator', 256, 32], ['OriginatorReference', 288, 32], ['OriginationDate', 320, 10], ['OriginationTime', 330, 8]];
        var any = 0;
        for (var f = 0; f < fields.length; f++) {
          var v = wavText(data, fields[f][1], fields[f][2]);
          if (v) { items.push(item(fields[f][0], v, 'Broadcast WAV', 'WAV bext')); any++; }
        }
        if (!any) items.push(item('bext', 'Broadcast extension chunk (' + data.length + ' bytes)', 'RIFF', 'WAV bext'));
      } else if (type === 'iXML' || type === '_PMX' || type === 'axml') {
        var x = P.parseXmp(data, 'WAV ' + name);
        if (x.length) items.push.apply(items, x);
        else items.push(item(name, 'XML metadata chunk (' + data.length + ' bytes)', 'RIFF', 'WAV ' + name));
      } else if (type === 'id3 ' || type === 'ID3 ') {
        items.push(item('ID3 tag', 'ID3 tag chunk (' + data.length + ' bytes)', 'ID3', 'WAV ID3'));
      } else if ((type === 'JUNK' || type === 'PAD ' || type === 'FLLR') && !anyNonZero(data, 0, data.length)) {
        /* Empty filler. Dropped by the stripper, and nothing to report. */
      } else {
        items.push(item(name, 'Chunk a player does not need (' + data.length + ' bytes)', 'RIFF', 'WAV chunk'));
      }
    });
    if (end < bytes.length) items.push(item('Trailing data', (bytes.length - end) + ' bytes after the end of the WAV data', 'RIFF', 'WAV trailer'));
    return items;
  }

  function stripWav(bytes) {
    var chunks = [];
    var notes = [];
    var end = walkWav(bytes, function (type, data) {
      if (WAV_KEEP[type]) chunks.push({ type: type, data: data });
      else notes.push('Removed WAV ' + type.replace(/[^\x20-\x7e]/g, '?').trim() + ' chunk');
    });
    if (!chunks.some(function (c) { return c.type === 'fmt '; }) || !chunks.some(function (c) { return c.type === 'data'; })) {
      throw new Error('WAV has no format or no sample data.');
    }
    var parts = [new Uint8Array(12)];
    for (var i = 0; i < chunks.length; i++) {
      var head = new Uint8Array(8);
      head.set(fromLatin1(chunks[i].type), 0);
      setU32le(head, 4, chunks[i].data.length);
      parts.push(head, chunks[i].data);
      if (chunks[i].data.length & 1) parts.push(new Uint8Array(1));
    }
    var out = concat(parts);
    out.set(fromLatin1('RIFF'), 0);
    setU32le(out, 4, out.length - 8);
    out.set(fromLatin1('WAVE'), 8);
    if (end < bytes.length) notes.push('Removed ' + (bytes.length - end) + ' bytes that followed the WAV data.');
    if (!notes.length) notes.push('No WAV tag chunks were present.');
    return { bytes: out, notes: notes };
  }

  /* ------------------------------------------------------------------ Ogg (Vorbis, Opus)
     An Ogg file is a run of pages. Each stream in it starts with header
     packets: an identification packet, then a tag packet, then (Vorbis only)
     the decoder setup. The tag packet is swapped for an empty one and the
     header pages are laid out again. Every page of the stream is then
     renumbered and given a new checksum. */

  var OGG_CRC = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n << 24;
      for (var k = 0; k < 8; k++) c = (c & 0x80000000) ? ((c << 1) ^ 0x04c11db7) : (c << 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function oggCrc(page) {
    var c = 0;
    for (var i = 0; i < page.length; i++) c = ((c << 8) ^ OGG_CRC[((c >>> 24) ^ page[i]) & 255]) >>> 0;
    return c >>> 0;
  }

  function oggPages(bytes) {
    var pages = [];
    var i = 0;
    while (i < bytes.length) {
      if (ascii(bytes, i, 4) !== 'OggS') {
        if (!pages.length) throw new Error('Not an Ogg file.');
        break;
      }
      if (i + 27 > bytes.length) throw new Error('Truncated Ogg page.');
      var nseg = bytes[i + 26];
      if (i + 27 + nseg > bytes.length) throw new Error('Truncated Ogg page.');
      var body = 0;
      for (var s = 0; s < nseg; s++) body += bytes[i + 27 + s];
      var end = i + 27 + nseg + body;
      if (end > bytes.length) throw new Error('Truncated Ogg page.');
      pages.push({ start: i, end: end, flags: bytes[i + 5], serial: u32le(bytes, i + 14), nseg: nseg, bodyStart: i + 27 + nseg });
      i = end;
    }
    return { pages: pages, trailing: bytes.length - i };
  }

  /* The header packets of every stream, and which pages they sit on. */
  function oggStreams(bytes) {
    var parsed = oggPages(bytes);
    var streams = {};
    var order = [];
    for (var n = 0; n < parsed.pages.length; n++) {
      var pg = parsed.pages[n];
      var st = streams[pg.serial];
      if (!st) {
        st = streams[pg.serial] = { serial: pg.serial, codec: '', need: 0, packets: [], part: [], headerPages: [], done: false };
        order.push(st);
      }
      if (st.done) continue;
      st.headerPages.push(n);
      var at = pg.bodyStart;
      for (var s = 0; s < pg.nseg; s++) {
        var len = bytes[pg.start + 27 + s];
        st.part.push(bytes.subarray(at, at + len));
        at += len;
        if (len === 255) continue;
        var packet = concat(st.part);
        st.part = [];
        if (!st.packets.length) {
          if (packet.length >= 7 && packet[0] === 1 && ascii(packet, 1, 6) === 'vorbis') { st.codec = 'vorbis'; st.need = 3; }
          else if (ascii(packet, 0, 8) === 'OpusHead') { st.codec = 'opus'; st.need = 2; }
          else throw new Error('This Ogg file holds a stream that is not Vorbis or Opus audio.');
        }
        st.packets.push(packet);
        if (st.packets.length === st.need) {
          st.done = true;
          /* Audio that starts on the last header page cannot be told apart
             here without decoding it. The format does not allow it either. */
          if (s !== pg.nseg - 1) throw new Error('Ogg audio shares a page with the stream headers.');
          break;
        }
      }
    }
    for (var o = 0; o < order.length; o++) if (!order[o].done) throw new Error('Ogg stream headers are incomplete.');
    return { pages: parsed.pages, trailing: parsed.trailing, streams: order, bySerial: streams };
  }

  function oggTagBody(st) {
    var tag = st.packets[1];
    if (st.codec === 'vorbis') {
      if (tag.length < 7 || tag[0] !== 3 || ascii(tag, 1, 6) !== 'vorbis') throw new Error('Vorbis tag packet is missing.');
      return tag.subarray(7);
    }
    if (ascii(tag, 0, 8) !== 'OpusTags') throw new Error('Opus tag packet is missing.');
    return tag.subarray(8);
  }

  function scanOgg(bytes) {
    var o = oggStreams(bytes);
    var items = [];
    for (var i = 0; i < o.streams.length; i++) {
      var source = o.streams[i].codec === 'opus' ? 'Opus tags' : 'Vorbis tags';
      try { items.push.apply(items, vorbisComments(oggTagBody(o.streams[i]), source)); }
      catch (e) { items.push(item('Tags', 'Unreadable tag packet', 'Ogg', source)); }
    }
    if (o.trailing) items.push(item('Trailing data', o.trailing + ' bytes after the last Ogg page', 'Ogg', 'Ogg trailer'));
    return items;
  }

  function oggPage(flags, granule, serial, seq, segs, body) {
    var page = new Uint8Array(27 + segs.length + body.length);
    page.set(fromLatin1('OggS'), 0);
    page[5] = flags;
    page.set(granule, 6);
    setU32le(page, 14, serial);
    setU32le(page, 18, seq);
    page[26] = segs.length;
    page.set(segs, 27);
    page.set(body, 27 + segs.length);
    setU32le(page, 22, oggCrc(page));
    return page;
  }

  /* Pages for a list of whole packets. A packet longer than a page carries on
     to the next one, which is then flagged as a continuation. */
  function oggLayPackets(packets, serial, seq, firstFlags) {
    var pages = [];
    var segs = [];
    var parts = [];
    var cont = false;
    var ends = false;
    var ZERO = new Uint8Array(8);
    var NONE = new Uint8Array(8).fill(255);
    function flush() {
      pages.push(oggPage((pages.length ? 0 : firstFlags) | (cont ? 1 : 0), ends ? ZERO : NONE, serial, seq++, Uint8Array.from(segs), concat(parts)));
      segs = []; parts = []; ends = false;
    }
    for (var p = 0; p < packets.length; p++) {
      var pk = packets[p];
      var at = 0;
      var started = false;
      for (;;) {
        var len = Math.min(255, pk.length - at);
        if (segs.length === 255) { flush(); cont = started; }
        segs.push(len);
        parts.push(pk.subarray(at, at + len));
        at += len;
        started = true;
        if (len < 255) { ends = true; break; }
      }
    }
    if (segs.length) flush();
    return { pages: pages, seq: seq };
  }

  function stripOgg(bytes) {
    var o = oggStreams(bytes);
    var notes = [];
    var out = [];
    var state = {};
    for (var i = 0; i < o.streams.length; i++) {
      var st = o.streams[i];
      var body = oggTagBody(st);
      var had = false;
      try { had = vorbisComments(body, '').length > 0; } catch (e) { had = true; }
      var empty = st.codec === 'vorbis'
        ? concat([Uint8Array.of(3), fromLatin1('vorbis'), new Uint8Array(8), Uint8Array.of(1)])
        : concat([fromLatin1('OpusTags'), new Uint8Array(8)]);
      var first = oggLayPackets([st.packets[0]], st.serial, 0, 2);
      var rest = oggLayPackets([empty].concat(st.packets.slice(2)), st.serial, first.seq, 0);
      state[st.serial] = { first: first.pages, rest: rest.pages, seq: rest.seq, header: {}, emitted: 0 };
      for (var h = 0; h < st.headerPages.length; h++) state[st.serial].header[st.headerPages[h]] = 1;
      if (had) notes.push('Removed the ' + (st.codec === 'opus' ? 'Opus' : 'Vorbis') + ' tags and the encoder name.');
    }
    for (var n = 0; n < o.pages.length; n++) {
      var pg = o.pages[n];
      var s = state[pg.serial];
      if (s.header[n]) {
        /* The identification page keeps its place. The other header pages
           are written where the second one was. */
        if (s.emitted === 0) out.push.apply(out, s.first);
        else if (s.emitted === 1) out.push.apply(out, s.rest);
        s.emitted++;
        continue;
      }
      if (s.emitted === 1) { out.push.apply(out, s.rest); s.emitted++; }
      var copy = bytes.slice(pg.start, pg.end);
      setU32le(copy, 18, s.seq++);
      setU32le(copy, 22, 0);
      setU32le(copy, 22, oggCrc(copy));
      out.push(copy);
    }
    for (var k in state) if (state[k].emitted === 1) out.push.apply(out, state[k].rest);
    if (o.trailing) notes.push('Removed ' + o.trailing + ' bytes that followed the last Ogg page.');
    if (!notes.length) notes.push('No Ogg tags were present.');
    return { bytes: concat(out), notes: notes, codec: o.streams.length ? o.streams[0].codec : '' };
  }

  /* ------------------------------------------------------------------ legacy Office (.doc, .xls, .ppt)
     These are OLE compound files: a small file system of named streams. The
     document properties live in two streams of their own, and those are
     overwritten in place with an empty property set of the same size, so no
     sector moves. Excel and PowerPoint also store the last user's name in a
     fixed record, which is blanked. Names inside a Word document's own stream
     are not touched, which is why these files are best effort. */

  var CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  var CFB_END = 0xfffffffe;

  function cfbOpen(bytes) {
    if (!P.startsWith(bytes, CFB_MAGIC) || bytes.length < 512) throw new Error('Not an OLE compound file.');
    var shift = u16le(bytes, 30);
    var miniShift = u16le(bytes, 32);
    if ((shift !== 9 && shift !== 12) || miniShift !== 6) throw new Error('OLE compound file has an unusual sector size.');
    var size = 1 << shift;
    var sectors = Math.floor(bytes.length / size);
    function at(sector) {
      var off = (sector + 1) * size;
      if (sector >= 0xfffffffa || off + size > bytes.length) throw new Error('OLE compound file points past its end.');
      return off;
    }
    /* The list of sectors that hold the allocation table. */
    var fatSectors = [];
    for (var d = 0; d < 109 && fatSectors.length < u32le(bytes, 44); d++) {
      var fs = u32le(bytes, 76 + d * 4);
      if (fs < 0xfffffffa) fatSectors.push(fs);
    }
    var difat = u32le(bytes, 68);
    for (var guard = 0; difat < 0xfffffffa && guard <= sectors; guard++) {
      var dp = at(difat);
      for (var e = 0; e < size / 4 - 1; e++) {
        var v = u32le(bytes, dp + e * 4);
        if (v < 0xfffffffa) fatSectors.push(v);
      }
      difat = u32le(bytes, dp + size - 4);
    }
    var perSector = size / 4;
    function next(sector) {
      var idx = Math.floor(sector / perSector);
      if (idx >= fatSectors.length) throw new Error('OLE allocation table is incomplete.');
      return u32le(bytes, at(fatSectors[idx]) + (sector % perSector) * 4);
    }
    function chain(start) {
      var out = [];
      var s = start;
      while (s < 0xfffffffa) {
        if (out.length > sectors) throw new Error('OLE sector chain loops.');
        out.push(s);
        s = next(s);
      }
      return out;
    }
    var dirChain = chain(u32le(bytes, 48));
    var entries = [];
    for (var c = 0; c < dirChain.length; c++) {
      var base = at(dirChain[c]);
      for (var o = 0; o + 128 <= size; o += 128) {
        var p = base + o;
        var nameLen = u16le(bytes, p + 64);
        var type = bytes[p + 66];
        if (!type || nameLen < 2 || nameLen > 64) continue;
        var name = '';
        for (var ch = 0; ch + 2 < nameLen; ch += 2) name += String.fromCharCode(u16le(bytes, p + ch));
        entries.push({ name: name, type: type, start: u32le(bytes, p + 116), size: u32le(bytes, p + 120) });
      }
    }
    var rootEntry = null;
    for (var r = 0; r < entries.length; r++) if (entries[r].type === 5) { rootEntry = entries[r]; break; }
    var cutoff = u32le(bytes, 56) || 4096;
    var miniFat = chain(u32le(bytes, 60));
    var miniHome = rootEntry ? chain(rootEntry.start) : [];
    function miniNext(m) {
      var idx = Math.floor(m / perSector);
      if (idx >= miniFat.length) throw new Error('OLE mini allocation table is incomplete.');
      return u32le(bytes, at(miniFat[idx]) + (m % perSector) * 4);
    }
    /* The file ranges a stream's bytes occupy, in order. */
    function ranges(entry) {
      var out = [];
      var left = entry.size;
      if (entry.size < cutoff) {
        var m = entry.start;
        var seen = 0;
        while (m < 0xfffffffa && left > 0) {
          if (seen++ > sectors * 64) throw new Error('OLE mini sector chain loops.');
          var home = Math.floor(m * 64 / size);
          if (home >= miniHome.length) throw new Error('OLE mini stream is incomplete.');
          var off = at(miniHome[home]) + (m * 64) % size;
          var take = Math.min(64, left);
          out.push([off, off + take]);
          left -= take;
          m = miniNext(m);
        }
      } else {
        var list = chain(entry.start);
        for (var i = 0; i < list.length && left > 0; i++) {
          var take2 = Math.min(size, left);
          out.push([at(list[i]), at(list[i]) + take2]);
          left -= take2;
        }
      }
      if (left > 0) throw new Error('OLE stream ' + clean(entry.name) + ' is cut short.');
      return out;
    }
    return { entries: entries, ranges: ranges };
  }

  function cfbRead(bytes, rangeList) {
    var parts = [];
    for (var i = 0; i < rangeList.length; i++) parts.push(bytes.subarray(rangeList[i][0], rangeList[i][1]));
    return concat(parts);
  }
  function cfbWrite(out, rangeList, data) {
    var p = 0;
    for (var i = 0; i < rangeList.length; i++) {
      var len = rangeList[i][1] - rangeList[i][0];
      out.set(data.subarray(p, p + len), rangeList[i][0]);
      p += len;
    }
  }

  function cfbKind(bytes) {
    try {
      var names = {};
      cfbOpen(bytes).entries.forEach(function (e) { names[e.name] = 1; });
      if (names.WordDocument) return 'doc';
      if (names.Workbook || names.Book) return 'xls';
      if (names['PowerPoint Document']) return 'ppt';
    } catch (e) { /* not a file this tool reads */ }
    return '';
  }

  var OLE_SUMMARY = {
    2: 'Title', 3: 'Subject', 4: 'Author', 5: 'Keywords', 6: 'Comments', 7: 'Template', 8: 'LastSavedBy',
    9: 'RevisionNumber', 10: 'TotalEditTime', 11: 'LastPrinted', 12: 'CreateDate', 13: 'ModifyDate', 18: 'Software'
  };
  var OLE_DOC_SUMMARY = { 2: 'Category', 14: 'Manager', 15: 'Company', 26: 'ContentType', 27: 'ContentStatus', 28: 'Language' };

  function olePropertyItems(data, docSummary, source) {
    var items = [];
    if (data.length < 48 || u16le(data, 0) !== 0xfffe) return items;
    var sets = u32le(data, 24);
    for (var s = 0; s < sets && s < 2; s++) {
      var so = u32le(data, 44 + s * 20);
      if (so + 8 > data.length) break;
      var count = u32le(data, so + 4);
      if (s === 1) { if (count > 2) items.push(item('Custom properties', (count - 2) + ' custom document propert' + (count - 2 === 1 ? 'y' : 'ies'), 'OLE', source)); continue; }
      var codepage = 1252;
      var props = [];
      for (var n = 0; n < count && n < 200; n++) {
        if (so + 8 + n * 8 + 8 > data.length) break;
        props.push([u32le(data, so + 8 + n * 8), so + u32le(data, so + 12 + n * 8)]);
      }
      props.forEach(function (pr) { if (pr[0] === 1 && pr[1] + 8 <= data.length) codepage = u16le(data, pr[1] + 4); });
      for (var q = 0; q < props.length; q++) {
        var id = props[q][0];
        var po = props[q][1];
        var label = (docSummary ? OLE_DOC_SUMMARY : OLE_SUMMARY)[id];
        if (!label || po + 8 > data.length) continue;
        var type = u32le(data, po) & 0xffff;
        var value = '';
        if (type === 30 || type === 31) {
          var n2 = u32le(data, po + 4);
          var raw = data.subarray(po + 8, Math.min(data.length, po + 8 + (type === 31 ? n2 * 2 : n2)));
          value = type === 31 ? new TextDecoder('utf-16le').decode(raw) : (codepage === 65001 ? utf8(raw) : latin1(raw));
          value = clean(value.replace(/\u0000[\s\S]*$/, ''));
        } else if (type === 64 && po + 12 <= data.length) {
          var ticks = u32le(data, po + 8) * 4294967296 + u32le(data, po + 4);
          if (ticks > 0) {
            if (id === 10) value = Math.round(ticks / 600000000) + ' minutes';
            else { var ms = ticks / 10000 - 11644473600000; value = isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : ''; }
          }
        } else if (type === 3 && po + 8 <= data.length) value = id === 9 ? String(u32le(data, po + 4)) : '';
        if (value) items.push(item(label, value, 'OLE', source));
      }
    }
    return items;
  }

  /* A property set with no properties but the code page, written over the
     start of the stream. The rest of the stream is zeros. */
  function oleEmptyProperties(old, docSummary) {
    var out = new Uint8Array(old.length);
    if (old.length < 72) return out;
    var fmtid = docSummary
      ? [0x02, 0xd5, 0xcd, 0xd5, 0x9c, 0x2e, 0x1b, 0x10, 0x93, 0x97, 0x08, 0x00, 0x2b, 0x2c, 0xf9, 0xae]
      : [0xe0, 0x85, 0x9f, 0xf2, 0xf9, 0x4f, 0x68, 0x10, 0xab, 0x91, 0x08, 0x00, 0x2b, 0x27, 0xb3, 0xd9];
    out[0] = 0xfe; out[1] = 0xff;
    if (u16le(old, 0) === 0xfffe) out.set(old.subarray(4, 8), 4);
    setU32le(out, 24, 1);
    out.set(fmtid, 28);
    setU32le(out, 44, 48);
    setU32le(out, 48, 24);
    setU32le(out, 52, 1);
    setU32le(out, 56, 1);
    setU32le(out, 60, 16);
    setU32le(out, 64, 2);
    setU32le(out, 68, 1252);
    return out;
  }

  /* Excel: the WRITEACCESS record holds the name of the last user. It is one
     of the first records in the workbook stream. Returns the range of the
     name's characters inside the stream, or null. */
  function xlsUserName(data) {
    var p = 0;
    for (var n = 0; n < 400 && p + 4 <= data.length; n++) {
      var id = u16le(data, p);
      var len = u16le(data, p + 2);
      if (p + 4 + len > data.length) break;
      if (id === 0x002f) return null; /* encrypted workbook */
      if (id === 0x005c && len >= 3) {
        var cch = u16le(data, p + 4);
        var wide = data[p + 6] & 1;
        if (3 + cch * (wide ? 2 : 1) > len) return null;
        return { start: p + 7, end: p + 7 + cch * (wide ? 2 : 1), wide: !!wide };
      }
      if (id === 0x000a) break;
      p += 4 + len;
    }
    return null;
  }
  /* PowerPoint: the "Current User" stream names the last user twice, once in
     8-bit characters and once in 16-bit ones. */
  function pptUserName(data) {
    if (data.length < 28 || u16le(data, 2) !== 0x0ff6 || u32le(data, 8) !== 0x14) return null;
    var len = u16le(data, 20);
    if (!len || 28 + len > data.length) return null;
    var wideAt = 28 + len + 4;
    return { start: 28, end: 28 + len, wideStart: wideAt, wideEnd: Math.min(data.length, wideAt + len * 2) };
  }
  function nameText(data, r) {
    if (!r) return '';
    var raw = data.subarray(r.start, r.end);
    return clean(r.wide ? new TextDecoder('utf-16le').decode(raw) : latin1(raw));
  }

  /* Word keeps three things in its own streams that the property sets do not
     cover: the document dates, the names of comment authors, and the list of
     people who last saved the file with the path they saved it to. Where
     each one sits is read from the file header (the FIB). Everything found
     is blanked in place, at the size it had. Returns what was found, as
     ranges in the header stream (main) and the table stream (table). */
  function wordInternals(main, table) {
    var found = { dates: [], mainDates: [], names: [], savedBy: [], comments: [] };
    if (main.length < 34 || u16le(main, 0) !== 0xa5ec) return found;
    var pos = 32;
    pos += 2 + u16le(main, pos) * 2;
    if (pos + 2 > main.length) return found;
    pos += 2 + u16le(main, pos) * 4;
    if (pos + 2 > main.length) return found;
    var pairs = u16le(main, pos);
    pos += 2;
    if (pos + pairs * 8 > main.length) return found;
    function pair(index) {
      if (index >= pairs) return null;
      var fc = u32le(main, pos + index * 8);
      var lcb = u32le(main, pos + index * 8 + 4);
      return lcb && fc + lcb <= table.length ? [fc, fc + lcb] : null;
    }
    /* The time of the last save, stored in the header itself. */
    if (pairs > 87 && anyNonZero(main, pos + 87 * 8, pos + 88 * 8)) found.mainDates.push([pos + 87 * 8, pos + 88 * 8]);
    var dop = pair(31);
    /* Created, revised, and last printed, then the revision count. */
    if (dop && dop[1] - dop[0] >= 34 && anyNonZero(table, dop[0] + 20, dop[0] + 34)) found.dates.push([dop[0] + 20, dop[0] + 34]);
    function strings(range, skip, into, label) {
      if (!range) return;
      var q = range[0] + skip;
      while (q + 2 <= range[1]) {
        var cch = u16le(table, q);
        q += 2;
        if (q + cch * 2 > range[1]) break;
        var text = clean(new TextDecoder('utf-16le').decode(table.subarray(q, q + cch * 2)));
        if (text) { found.names.push([q, q + cch * 2]); into.push(text); }
        q += cch * 2;
      }
    }
    strings(pair(36), 0, found.comments);
    var saved = pair(71);
    if (saved && saved[1] - saved[0] >= 6 && u16le(table, saved[0]) === 0xffff) strings(saved, 6, found.savedBy);
    return found;
  }

  function wordStreams(bytes, cfb) {
    var main = null;
    var tables = {};
    for (var i = 0; i < cfb.entries.length; i++) {
      var e = cfb.entries[i];
      if (e.type !== 2 || !e.size) continue;
      if (e.name === 'WordDocument' && !main) main = e;
      if ((e.name === '0Table' || e.name === '1Table') && !tables[e.name]) tables[e.name] = e;
    }
    if (!main) return null;
    var mainRanges = cfb.ranges(main);
    var mainData = cfbRead(bytes, mainRanges).slice();
    if (mainData.length < 12) return null;
    var flags = u16le(mainData, 10);
    /* An encrypted document's table stream is not readable text. */
    if (flags & 0x0100) return null;
    var table = tables[(flags & 0x0200) ? '1Table' : '0Table'];
    if (!table) return null;
    var tableRanges = cfb.ranges(table);
    return { mainRanges: mainRanges, main: mainData, tableRanges: tableRanges, table: cfbRead(bytes, tableRanges).slice() };
  }

  function isSummary(name) { return name === '\u0005SummaryInformation'; }
  function isDocSummary(name) { return name === '\u0005DocumentSummaryInformation'; }

  function scanOle(bytes) {
    var cfb = cfbOpen(bytes);
    var items = [];
    for (var i = 0; i < cfb.entries.length; i++) {
      var e = cfb.entries[i];
      if (e.type !== 2 || !e.size) continue;
      if (isSummary(e.name) || isDocSummary(e.name)) {
        var data = cfbRead(bytes, cfb.ranges(e));
        items.push.apply(items, olePropertyItems(data, isDocSummary(e.name), isSummary(e.name) ? 'Summary information' : 'Document summary information'));
      } else if (e.name === 'Workbook' || e.name === 'Book') {
        var user = nameText(cfbRead(bytes, cfb.ranges(e)), xlsUserName(cfbRead(bytes, cfb.ranges(e))));
        if (user) items.push(item('User name', user, 'OLE', 'Excel workbook'));
      } else if (e.name === 'Current User') {
        var who = nameText(cfbRead(bytes, cfb.ranges(e)), pptUserName(cfbRead(bytes, cfb.ranges(e))));
        if (who) items.push(item('User name', who, 'OLE', 'PowerPoint current user'));
      }
    }
    var word = wordStreams(bytes, cfb);
    if (word) {
      var inside = wordInternals(word.main, word.table);
      inside.comments.forEach(function (n) { items.push(item('Comment author', n, 'Word', 'Word document')); });
      inside.savedBy.forEach(function (n) { items.push(item('Last saved by', n, 'Word', 'Word document')); });
      if (inside.dates.length || inside.mainDates.length) items.push(item('Document dates', 'Created, saved, and printed times stored in the document', 'Word', 'Word document'));
    }
    return items;
  }

  function stripOle(bytes, kind) {
    var cfb = cfbOpen(bytes);
    var out = bytes.slice();
    var notes = [];
    for (var i = 0; i < cfb.entries.length; i++) {
      var e = cfb.entries[i];
      if (e.type !== 2 || !e.size) continue;
      var r, data;
      if (isSummary(e.name) || isDocSummary(e.name)) {
        r = cfb.ranges(e);
        cfbWrite(out, r, oleEmptyProperties(cfbRead(bytes, r), isDocSummary(e.name)));
        notes.push('Emptied the ' + (isSummary(e.name) ? 'summary information' : 'document summary information') + ' (title, author, company, dates).');
      } else if (e.name === 'Workbook' || e.name === 'Book') {
        r = cfb.ranges(e);
        data = cfbRead(bytes, r).slice();
        var xu = xlsUserName(data);
        if (xu && nameText(data, xu)) {
          for (var a = xu.start; a < xu.end; a += xu.wide ? 2 : 1) { data[a] = 0x20; if (xu.wide) data[a + 1] = 0; }
          cfbWrite(out, r, data);
          notes.push('Blanked the user name stored in the workbook.');
        }
      } else if (e.name === 'Current User') {
        r = cfb.ranges(e);
        data = cfbRead(bytes, r).slice();
        var pu = pptUserName(data);
        if (pu) {
          data.fill(0x20, pu.start, pu.end);
          for (var w = pu.wideStart; w + 1 < pu.wideEnd; w += 2) { data[w] = 0x20; data[w + 1] = 0; }
          cfbWrite(out, r, data);
          notes.push('Blanked the user name stored with the presentation.');
        }
      }
    }
    var word = wordStreams(bytes, cfb);
    if (word) {
      var inside = wordInternals(word.main, word.table);
      inside.dates.forEach(function (r) { word.table.fill(0, r[0], r[1]); });
      inside.mainDates.forEach(function (r) { word.main.fill(0, r[0], r[1]); });
      inside.names.forEach(function (r) { for (var c = r[0]; c + 1 < r[1]; c += 2) { word.table[c] = 0x20; word.table[c + 1] = 0; } });
      cfbWrite(out, word.tableRanges, word.table);
      cfbWrite(out, word.mainRanges, word.main);
      if (inside.dates.length || inside.mainDates.length) notes.push('Cleared the created, saved, and printed times stored in the document.');
      if (inside.comments.length) notes.push('Blanked ' + inside.comments.length + ' comment author name' + (inside.comments.length === 1 ? '' : 's') + '.');
      if (inside.savedBy.length) notes.push('Blanked the list of people who last saved the file, and the paths they saved it to.');
    }
    if (!notes.length) notes.push('No document property streams were found.');
    notes.push(kind === 'doc'
      ? 'Old Word files can also keep names with tracked changes, in the template path, and in embedded objects. This tool does not rewrite those. Save the file as .docx and strip that for a full clean.'
      : 'Old Office files can keep names in comments, revisions, and embedded objects. This tool does not rewrite those. Save the file in the newer format (' + (kind === 'xls' ? '.xlsx' : '.pptx') + ') and strip that for a full clean.');
    notes.push('Old Office formats are best effort. This result is not a certification.');
    return { bytes: out, notes: notes };
  }

  P.flacStart = flacStart; P.scanFlac = scanFlac; P.stripFlac = stripFlac;
  P.scanWav = scanWav; P.stripWav = stripWav;
  P.scanOgg = scanOgg; P.stripOgg = stripOgg;
  P.cfbKind = cfbKind; P.scanOle = scanOle; P.stripOle = stripOle;
})(typeof globalThis !== 'undefined' ? globalThis : this);
