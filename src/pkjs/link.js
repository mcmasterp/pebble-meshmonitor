// Sends messages to the watch one at a time, retrying what Bluetooth drops.
'use strict';

function Link(send) {
  this.sendFn = send; // function(dict, ok, failed)
  this.queue = [];
  this.busy = false;
}

Link.prototype.push = function(dict) {
  this.queue.push({ dict: dict, tries: 0 });
  this.pump();
};

Link.prototype.pump = function() {
  var self = this;
  if (this.busy || !this.queue.length) { return; }
  this.busy = true;
  var item = this.queue[0];
  this.sendFn(item.dict, function() {
    self.queue.shift();
    self.busy = false;
    self.pump();
  }, function() {
    item.tries++;
    if (item.tries >= 4) { self.queue.shift(); }
    setTimeout(function() {
      self.busy = false;
      self.pump();
    }, 250 * item.tries);
  });
};

module.exports = Link;
