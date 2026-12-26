// The watch <-> phone protocol. Keep in step with src/c/comm.h.
'use strict';

exports.CMD = {
  // watch -> phone
  HELLO: 1, LIST: 2, CHAT: 3, SEND: 4, DETAIL: 5, ACTION: 6, SOURCE: 7,
  // phone -> watch
  READY: 20, SUMMARY: 21, CANNED: 22, ROWS: 23, INFO: 24, RESULT: 25, CHANGED: 26
};
exports.LIST = { CHANNELS: 1, DMS: 2, CONTACTS: 3, SOURCES: 4, SEARCH: 5, STATUS: 6 };
exports.STATE = { OK: 0, UNCONFIGURED: 1, ERROR: 2 };
exports.ROWS_FLAG = { FIRST: 1, LAST: 2, MORE: 4 };
exports.ROW_FLAG = { FAVORITE: 1, ONLINE: 2, SELECTED: 4 };
exports.MSG_FLAG = { MINE: 1, PENDING: 2, SENT: 4, CONFIRMED: 8, FAILED: 16 };
// What the actions menu of a detail screen offers.
exports.CAN = {
  REPLY: 1, REACT: 2, OPEN_SENDER: 4, CHAT: 8, TRACE: 16, POSITION: 32, NODEINFO: 64, TELEMETRY: 128
};
exports.ACTION = { TRACE: 1, POSITION: 2, NODEINFO: 3, TELEMETRY: 4 };
exports.REACTIONS = ['\uD83D\uDC4D', '\u2764\uFE0F', '\uD83D\uDE02', '\uD83D\uDC4E', '\u2753', '\uD83D\uDC4B'];

function utf8(str) {
  var out = [];
  str = String(str === null || str === undefined ? '' : str);
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c === 0) { continue; } // would end the C string early
    if (c >= 0xD800 && c < 0xDC00 && i + 1 < str.length) {
      var d = str.charCodeAt(i + 1);
      if (d >= 0xDC00 && d < 0xE000) {
        c = 0x10000 + ((c - 0xD800) << 10) + (d - 0xDC00);
        i++;
      }
    }
    if (c >= 0xD800 && c < 0xE000) { c = 0xFFFD; } // half of a pair
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
    } else if (c < 0x10000) {
      out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    } else {
      out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
  }
  return out;
}

// At most max bytes, never ending inside a character.
function clip(bytes, max) {
  if (bytes.length <= max) { return bytes; }
  var end = max;
  while (end > 0 && (bytes[end] & 0xC0) === 0x80) { end--; }
  return bytes.slice(0, end);
}

function clipText(str, max) {
  var bytes = utf8(str);
  if (bytes.length <= max) { return String(str); }
  str = String(str);
  while (str.length && utf8(str).length > max - 3) {
    var last = str.charCodeAt(str.length - 1);
    str = str.slice(0, last >= 0xDC00 && last < 0xE000 ? -2 : -1);
  }
  return str + '\u2026';
}

function cstr(str, max) {
  return clip(utf8(str), max).concat([0]);
}

function u32(n) {
  n = n >>> 0;
  return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
}

// The watch's fonts have no glyph for these joiners and would draw a box.
function drawable(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/\r\n?/g, '\n').replace(/[\uFE0E\uFE0F\u200B-\u200D]/g, '');
}

// List row: handle u32, time u32, badge u8, flags u8, title, subtitle.
exports.listRow = function(r) {
  return u32(r.handle).concat(u32(r.time || 0), [Math.min(r.badge || 0, 255), r.flags || 0],
    cstr(drawable(r.title), 40), cstr(drawable(r.subtitle), 60));
};

// Message row: handle u32, time u32, flags u8, sender, text, reactions.
exports.messageRow = function(r, maxText) {
  return u32(r.handle).concat(u32(r.time || 0), [r.flags || 0],
    cstr(drawable(r.sender), 32), cstr(clipText(drawable(r.text), maxText), maxText), cstr(drawable(r.reactions), 40));
};

exports.utf8 = utf8;
exports.clipText = clipText;
exports.drawable = drawable;
