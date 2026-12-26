// Turns MeshMonitor rows into the text the watch shows.
'use strict';

var ROLES = ['Client', 'Client Mute', 'Router', 'Router Client', 'Repeater', 'Tracker', 'Sensor', 'TAK',
  'Client Hidden', 'Lost and Found', 'TAK Tracker', 'Router Late', 'Client Base'];
var MESHCORE_TYPES = { 1: 'Companion', 2: 'Repeater', 3: 'Room Server', 4: 'Sensor' };
var UNKNOWN_HOP = 4294967295;
var UNKNOWN_SNR = -128; // quarter-dB sentinel: the hop did not report one

function isNumber(n) { return typeof n === 'number' && isFinite(n); }

function ago(seconds, nowMs) {
  if (!seconds) { return 'never'; }
  var s = Math.max(0, Math.round(nowMs / 1000 - seconds));
  if (s < 60) { return 'just now'; }
  if (s < 3600) { return Math.floor(s / 60) + 'm ago'; }
  if (s < 86400) { return Math.floor(s / 3600) + 'h ago'; }
  return Math.floor(s / 86400) + 'd ago';
}

function duration(s) {
  if (s < 3600) { return Math.floor(s / 60) + 'm'; }
  if (s < 86400) { return Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm'; }
  return Math.floor(s / 86400) + 'd ' + Math.floor(s % 86400 / 3600) + 'h';
}

function hops(n) {
  if (!isNumber(n) || n < 0) { return ''; }
  return n === 0 ? 'Direct' : n + (n === 1 ? ' hop' : ' hops');
}

function battery(node) {
  if (isNumber(node.batteryLevel) && node.batteryLevel > 0) {
    return node.batteryLevel > 100 ? 'Powered' : node.batteryLevel + '%';
  }
  return isNumber(node.voltage) && node.voltage > 0 ? node.voltage.toFixed(2) + 'V' : '';
}

function hasPosition(n) {
  return n && isNumber(n.latitude) && isNumber(n.longitude) && (n.latitude !== 0 || n.longitude !== 0);
}

function distance(a, b) {
  if (!hasPosition(a) || !hasPosition(b)) { return ''; }
  var rad = Math.PI / 180;
  var la1 = a.latitude * rad, la2 = b.latitude * rad, dLon = (b.longitude - a.longitude) * rad;
  var h = Math.pow(Math.sin((la2 - la1) / 2), 2) +
    Math.cos(la1) * Math.cos(la2) * Math.pow(Math.sin(dLon / 2), 2);
  var km = 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
  var bearing = Math.atan2(Math.sin(dLon) * Math.cos(la2),
    Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLon)) / rad;
  var way = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((bearing + 360) % 360 / 45) % 8];
  return (km < 1 ? Math.round(km * 1000) + ' m ' : km.toFixed(km < 10 ? 1 : 0) + ' km ') + way;
}

function contactSubtitle(node) {
  // A MeshCore short name is only the start of the long one.
  return [hops(node.hopsAway), battery(node), node.protocol !== 'meshcore' && node.shortName].filter(Boolean).join(' \u00B7 ');
}

function nodeBody(node, self, nowMs) {
  var role = node.protocol === 'meshcore' ? MESHCORE_TYPES[node.advType] : ROLES[node.role];
  var id = String(node.nodeId || '');
  var lines = [
    'Heard ' + ago(node.lastHeard, nowMs),
    hops(node.hopsAway),
    distance(self, node),
    battery(node) && 'Battery ' + battery(node),
    isNumber(node.snr) && 'SNR ' + node.snr + ' dB',
    isNumber(node.rssi) && node.rssi !== 0 && 'RSSI ' + node.rssi + ' dBm',
    role && 'Role ' + role,
    isNumber(node.channelUtilization) && 'Ch. use ' + node.channelUtilization.toFixed(1) + '%',
    isNumber(node.uptimeSeconds) && 'Up ' + duration(node.uptimeSeconds),
    node.nodeStatus && '"' + node.nodeStatus + '"',
    node.isFavorite && 'Favorite',
    id.length > 20 ? id.slice(0, 15) + '\u2026' : id
  ];
  return lines.filter(Boolean).join('\n');
}

function parseList(v) {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
  return Array.isArray(v) ? v : null;
}

function snrText(list, i) {
  if (!list || !isNumber(list[i]) || list[i] === UNKNOWN_SNR) { return ''; }
  return ' (' + (list[i] / 4).toFixed(1) + ')';
}

// One leg, one node per line, each with the SNR it heard the previous one at.
function leg(from, route, to, snrs) {
  return [from].concat(route, [to]).map(function(name, i) {
    return i === 0 ? name : '> ' + name + snrText(snrs, i - 1);
  }).join('\n');
}

function traceBody(trace, nameOf) {
  function hopName(num) {
    return num === UNKNOWN_HOP ? 'Unknown' : nameOf(num);
  }
  var out = parseList(trace.route) || [];
  var back = parseList(trace.routeBack);
  var from = hopName(trace.fromNodeNum), to = hopName(trace.toNodeNum);
  var text = 'Out, ' + (hops(out.length) || '').toLowerCase() + ', SNR dB\n' +
    leg(from, out.map(hopName), to, parseList(trace.snrTowards));
  var backSnr = parseList(trace.snrBack);
  // An empty return leg with no SNR means that it was not recorded, not that it was direct.
  if (back && (back.length || (backSnr && backSnr.length))) {
    text += '\n\nBack, ' + hops(back.length).toLowerCase() + '\n' + leg(to, back.map(hopName), from, backSnr);
  }
  return text;
}

exports.ago = ago;
exports.hops = hops;
exports.battery = battery;
exports.distance = distance;
exports.contactSubtitle = contactSubtitle;
exports.nodeBody = nodeBody;
exports.traceBody = traceBody;
exports.isNumber = isNumber;
