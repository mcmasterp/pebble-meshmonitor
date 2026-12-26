'use strict';

var App = require('./app');
var Link = require('./link');
var config = require('./config');
var CMD = require('./proto').CMD;

var store = {
  get: function(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  },
  set: function(key, value) { localStorage.setItem(key, JSON.stringify(value)); }
};

var link = new Link(function(dict, ok, failed) { Pebble.sendAppMessage(dict, ok, failed); });
var app = new App({ link: link, store: store, settings: config.clean(store.get('settings')) });

Pebble.addEventListener('ready', function() {
  link.push({ Cmd: CMD.READY }); // the watch holds its requests until this
});

Pebble.addEventListener('appmessage', function(e) { app.receive(e.payload); });

Pebble.addEventListener('showConfiguration', function() {
  Pebble.openURL(config.pageUrl(app.settings));
});

Pebble.addEventListener('webviewclosed', function(e) {
  var answer = config.parseAnswer(e && e.response);
  if (!answer) { return; }
  var settings = config.merge(app.settings, answer);
  store.set('settings', settings);
  app.configure(settings);
  app.canned();
  app.start();
});
