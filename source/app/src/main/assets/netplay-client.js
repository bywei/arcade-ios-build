(function (root) {
  'use strict';
  // Ordered async consumption: ACK follows completion on the actual game thread.
  function NetplayClient(options) {
    this.options = options || {};
    this.socket = null;
    this.state = 'IDLE';
    this.roomId = null;
    this.seat = 0;
    this.epoch = 0;
    this.nextFrame = 0;
    this.sequence = 0;
    this.pending = {};
    this.timer = null;
    this.generation = 0;
    this.inbound = Promise.resolve();
    this.queued = 0;
  }
  NetplayClient.prototype.notify = function (type, value) {
    if (this.options[type]) return this.options[type](value);
  };
  NetplayClient.prototype.connect = function (url, ticket, fingerprint, roomId, spectator) {
    if (!/^wss?:\/\//.test(url) || url.indexOf('?') >= 0 || url.indexOf('#') >= 0 ||
        !/^[A-Za-z0-9_-]{43}$/.test(ticket) || !/^[a-f0-9]{64}$/.test(fingerprint)) {
      throw new Error('INVALID_CONNECTION');
    }
    // Loopback development may use ws. Other hosts require TLS.
    if (!/^wss:\/\//.test(url) && !/^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/])/.test(url)) {
      throw new Error('TLS_REQUIRED');
    }
    this.close();
    var self = this, generation = ++this.generation;
    var Socket = this.options.WebSocket || root.WebSocket;
    var socket = new Socket(url + '?ticket=' + encodeURIComponent(ticket));
    var disconnectNotified=false;
    function disconnected(){if(generation!==self.generation||disconnectNotified)return;disconnectNotified=true;self.pending={};self.state='DISCONNECTED';self.notify('onDisconnect',{roomId:self.roomId});}
    this.socket = socket;
    this.state = 'CONNECTING'; this.pending = {}; this.seat = 0;
    this.inbound=Promise.resolve();this.queued=0;
    socket.onopen = function () {
      if (generation !== self.generation) return;
      self.send({type: roomId ? 'JOIN' : 'CREATE', roomId: roomId || '',
        role: spectator ? 'SPECTATOR' : 'PLAYER', fingerprint: fingerprint});
      self.timer = setInterval(function () {
        try { self.send({type: 'PING'}); }
        catch (failure) { clearInterval(self.timer); if(self.socket)self.socket.close(); self.notify('onError', {code: 'CONNECTION_LOST'}); }
      }, 15000);
    };
    socket.onmessage = function (event) {
      if (generation !== self.generation) return;
      try{var immediate=JSON.parse(event.data);if(immediate.v===1&&immediate.type==='VOICE'){self.notify('onVoice',immediate);return;}}catch(ignore){}
      if(++self.queued>512){self.close();self.notify('onError',{code:'RECEIVE_QUEUE_FULL'});return;}
      self.inbound=self.inbound.then(function(){if(generation===self.generation)return self.receive(JSON.parse(event.data));})
        .then(function(){self.queued--;}).catch(function(failure){if(generation!==self.generation)return;if(!self.socket){disconnected();return;}self.close();self.state='FAILED';self.notify('onError',{code:'CLIENT_SYNC_FAILED',message:failure.message});});
    };
    socket.onerror = function () {
      if (generation === self.generation) self.notify('onError', {code: 'CONNECTION_FAILED'});
    };
    socket.onclose = function () {
      if (generation !== self.generation) return;
      clearInterval(self.timer); self.timer = null; self.socket = null;
      self.notify('onTransportClose');
      self.inbound.then(disconnected);
    };
  };
  NetplayClient.prototype.send = function (message) {
    if (!this.socket || this.socket.readyState !== 1) throw new Error('NOT_CONNECTED');
    if (this.socket.bufferedAmount > 65536) { this.socket.close(); throw new Error('SEND_QUEUE_FULL'); }
    message.v = 1; this.socket.send(JSON.stringify(message));
  };
  NetplayClient.prototype.receive = function (message) {
    if (message.v !== 1) throw new Error('PROTOCOL_MISMATCH');
    if (message.type === 'JOINED') {
      if (message.seat !== 0 && message.seat !== 1 && message.seat !== 2) throw new Error('INVALID_SEAT');
      this.roomId = message.roomId; this.seat = message.seat; this.state = 'WAITING';
    } else if (message.type === 'START') {
      if (!integer(message.epoch) || message.epoch <= this.epoch || !integer(message.frame)) throw new Error('INVALID_START');
      this.epoch = message.epoch; this.nextFrame = message.frame; this.sequence = 0;
      this.pending = {}; this.state = 'SYNCING';
    } else if (message.type === 'RUNNING') {
      if (this.state !== 'SYNCING' || message.epoch !== this.epoch || message.frame !== this.nextFrame) throw new Error('INVALID_START');
      this.state = 'RUNNING';
    } else if (message.type === 'FRAME') {
      if (this.state !== 'RUNNING' || message.epoch !== this.epoch || message.frame !== this.nextFrame ||
          !message.masks || message.masks.length !== 2 || !mask(message.masks[0]) || !mask(message.masks[1])) {
        throw new Error('FRAME_OUT_OF_ORDER');
      }
      if (typeof this.options.onFrame !== 'function') throw new Error('FRAME_CONSUMER_REQUIRED');
      var self=this,generation=this.generation;
      return Promise.resolve(this.options.onFrame(message)).then(function(){
        if(generation!==self.generation)return;self.nextFrame++;
        if(self.seat>0&&self.socket&&self.socket.readyState===1)self.send({type:'ACK',epoch:self.epoch,frame:message.frame});
        return self.notify('onEvent',message);
      });
    } else if (message.type === 'INPUT_ACK') {
      if (message.epoch !== this.epoch || !integer(message.sequence) || !integer(message.frame) ||
          this.pending[message.sequence] !== message.frame) throw new Error('INVALID_INPUT_ACK');
      delete this.pending[message.sequence];
    } else if (message.type === 'PAUSED') {
      this.state = 'PAUSED'; this.pending = {};
    } else if(message.type==='INPUT_SKIPPED'){
      delete this.pending[message.sequence];
    } else if (message.type === 'ENDED') {
      this.close(); this.state = 'ENDED';
    }
    return this.notify(message.type === 'ERROR' ? 'onError' : 'onEvent', message);
  };
  function integer(value) { return typeof value === 'number' && value >= 0 && value <= 9007199254740991 && Math.floor(value) === value; }
  function mask(value) { return integer(value) && value <= 65535; }
  NetplayClient.prototype.ready = function () {
    if (this.state !== 'WAITING' || this.seat === 0) throw new Error('NOT_A_WAITING_PLAYER');
    this.send({type: 'READY'});
  };
  NetplayClient.prototype.start = function () {
    if (this.state !== 'WAITING' || this.seat !== 1) throw new Error('HOST_ONLY');
    this.send({type: 'START'});
  };
  NetplayClient.prototype.synced = function (snapshotId) {
    if (this.state !== 'SYNCING') throw new Error('NOT_SYNCING');
    this.send({type: 'SYNCED', epoch: this.epoch, frame: this.nextFrame,snapshotId:snapshotId});
  };
  NetplayClient.prototype.input = function (frame, value) {
    if (this.state !== 'RUNNING' || this.seat === 0 || !integer(frame) || frame < this.nextFrame ||
        frame - this.nextFrame >= 120 || !mask(value) || Object.keys(this.pending).length >= 120) {
      throw new Error('INVALID_INPUT');
    }
    var sequence = ++this.sequence;
    this.pending[sequence] = frame;
    this.send({type: 'INPUT', epoch: this.epoch, frame: frame, sequence: sequence, mask: value});
    return sequence;
  };
  NetplayClient.prototype.close = function () {
    ++this.generation;
    clearInterval(this.timer); this.timer = null;
    if (this.socket) this.socket.close();
    this.socket = null; this.pending = {}; this.state = 'IDLE';
    this.epoch = 0;
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = NetplayClient;
  else root.NetplayClient = NetplayClient;
}(typeof window !== 'undefined' ? window : globalThis));
