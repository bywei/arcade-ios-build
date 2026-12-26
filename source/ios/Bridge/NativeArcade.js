// iOS 端 window.NativeArcade 兼容层。
// 大厅脚本沿用 Android 的同步调用习惯；这里用 prompt 同步桥（WKUIDelegate 拦截）保持语义，
// 长任务仍由原生侧异步回调 window.Arcade.*，与 Android 一致。
(function () {
  if (!window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers.arcade) return;
  if (window.NativeArcade) return;

  var BOOL = {
    isTelevision: 1, pspAvailable: 1, pspStreamAvailable: 1, pspHasSave: 1,
    onlineResourceTaskActive: 1, markReleaseDownloadRead: 1, finishApp: 1,
    requestReleaseDownloadState: 1, setCheats: 0, writeStore: 1, writeBatch: 1,
    deleteGameSaves: 1, deleteGame: 1, setArcadeCheat: 1, setKeyboardCapture: 1,
    setHoldFastForwardEnabled: 1, setVideoMode: 1, setInputConfig: 1,
    configureScreenControls: 1, configureGameStorage: 1, clearGameResources: 1,
    gameLibraryHealthy: 1, checkForUpdates: 1, checkTestVersion: 1,
    refreshRemoteCatalog: 1, refreshRemoteCatalogIfChanged: 1, refreshVerifiedRemoteCatalog: 1,
    discardCustomCover: 1, coverUploadStop: 1, cancelResourceExport: 1,
    cancelResourcePackDownload: 1, cancelGamePackImport: 1
  };

  var NUMBER = { setBuddy: 1 };

  function raw(method, args) {
    try {
      var payload = JSON.stringify({ m: method, a: args || [] });
      var value = window.prompt('__arcade__' + payload, '');
      return value === null ? null : value;
    } catch (error) {
      console.error('[arcade] bridge failed', method, error);
      return null;
    }
  }

  function invoke(method, args) {
    var value = raw(method, args);
    if (BOOL[method]) return value === 'true' || value === '1';
    if (NUMBER[method]) return Number(value || 0);
    return value;
  }

  var methods = [
    'arcadeCheatList', 'arcadeCheatStatus', 'beginTextInput',
    'cancelGamePackImport', 'cancelResourceExport', 'cancelResourcePackDownload',
    'cheatLibraryStatus', 'checkForUpdates', 'checkGameInstallations', 'checkResources',
    'checkTestVersion', 'clearGameResources', 'configureGameStorage', 'configureScreenControls',
    'controllerSnapshot', 'copyDiagnostics', 'coverUploadStart', 'coverUploadStatus',
    'coverUploadStop', 'crashReport', 'customCoverIndex', 'deleteGame', 'deleteGameSaves',
    'deleteResourcePack', 'deviceInfo', 'discardCustomCover', 'downloadReleaseApk',
    'downloadResourcePack', 'endTextInput', 'exportBackup', 'exportImportedResources', 'fetchOnlineResourceIndex', 'finishApp', 'focusImportControls',
    'gameLibraryHealthy', 'gameStorageStatus', 'importOnlineResourcePack', 'importStorageStatus',
    'inputCapabilities', 'installReleaseApk', 'installRemoteGame', 'installRemotePlan',
    'isTelevision', 'keyboardButton', 'keyboardSnapshot', 'listStoreKeys', 'markReleaseDownloadRead',
    'nativeGameControls', 'onlineCoreSnapshot', 'onlineResourceTaskActive', 'openPayUrl', 'openPsp',
    'openPspBackup', 'openPspReceiver', 'pickCustomGames', 'prepareBackup', 'pspAvailable',
    'pspHasSave', 'pspStreamAvailable', 'queryCheatLibrary', 'readAsset',
    'readGameLibrary',
    'readRemoteCatalogChunk', 'readStore', 'refreshRemoteCatalog', 'refreshRemoteCatalogIfChanged',
    'refreshVerifiedRemoteCatalog', 'releaseDownloadState', 'requestDiagnostics',
    'requestReleaseDownloadState', 'resourceApiBase', 'scanAndImportGames',
    'scanCheats', 'scanGameStorage', 'setArcadeCheat', 'setBuddy', 'setCheats',
    'setHoldFastForwardEnabled', 'setInputConfig', 'setKeyboardCapture', 'setVideoMode',
    'syncArcadeCheats', 'syncCheatLibrary', 'writeBatch', 'writeStore'
  ];

  var api = {};
  methods.forEach(function (name) {
    api[name] = function () {
      return invoke(name, Array.prototype.slice.call(arguments));
    };
  });

  // 页面源是 arcade://app，对 https 的 XHR 会被 WKWebView 的 CORS 拦下（服务端只放行安卓源）。
  // 这里把 https 请求交给原生代发，其余请求仍走系统实现。
  var NativeXHR = window.XMLHttpRequest;
  var HTTP_SEQ = 0;
  var HTTP_PENDING = {};

  window.__arcadeHttpDone = function (result) {
    if (!result || typeof result.id !== 'number') return;
    var done = HTTP_PENDING[result.id];
    if (!done) return;
    delete HTTP_PENDING[result.id];
    done(result);
  };

  function nativeHttp(options, done) {
    var id = ++HTTP_SEQ;
    HTTP_PENDING[id] = done;
    var payload = JSON.stringify({
      m: 'httpRequest',
      a: [JSON.stringify({
        id: id,
        method: options.method,
        url: options.url,
        headers: options.headers || {},
        body: options.body || null,
        binary: !!options.binary,
        timeout: options.timeout || 20000
      })]
    });
    try {
      window.prompt('__arcade__' + payload, '');
    } catch (error) {
      delete HTTP_PENDING[id];
      done({ id: id, error: '请求通道不可用' });
      return;
    }
    setTimeout(function () {
      if (HTTP_PENDING[id]) {
        delete HTTP_PENDING[id];
        done({ id: id, error: '请求超时' });
      }
    }, Math.max(40000, (options.timeout || 20000) + 15000));
  }

  function BridgeXHR() {
    this.readyState = 0; this.status = 0; this.statusText = '';
    this.response = null; this.responseText = ''; this.responseType = '';
    this.timeout = 0; this.withCredentials = false;
    this.onload = null; this.onerror = null; this.ontimeout = null;
    this.onabort = null; this.onprogress = null; this.onreadystatechange = null;
    this.upload = { onprogress: null };
    this._headers = {}; this._method = 'GET'; this._url = ''; this._native = null;
  }

  BridgeXHR.prototype._fire = function () {
    if (typeof this.onreadystatechange === 'function') { try { this.onreadystatechange(); } catch (error) {} }
  };

  BridgeXHR.prototype.open = function (method, url, async) {
    this._method = method || 'GET';
    this._url = String(url || '');
    if (!/^https:\/\//i.test(this._url)) {
      this._native = new NativeXHR();
      this._native.open(this._method, this._url, async !== false);
      return;
    }
    this.readyState = 1;
    this._fire();
  };

  BridgeXHR.prototype.setRequestHeader = function (key, value) {
    if (this._native) { this._native.setRequestHeader(key, value); return; }
    this._headers[key] = String(value);
  };

  BridgeXHR.prototype.getAllResponseHeaders = function () {
    return this._native ? this._native.getAllResponseHeaders() : (this._responseHeaders || '');
  };

  BridgeXHR.prototype.getResponseHeader = function (key) {
    return this._native ? this._native.getResponseHeader(key) : '';
  };

  BridgeXHR.prototype.abort = function () {
    this._aborted = true;
    if (this._native) { this._native.abort(); return; }
    if (typeof this.onabort === 'function') this.onabort();
  };

  BridgeXHR.prototype.send = function (body) {
    var self = this;
    if (this._native) {
      var native = this._native;
      ['onload', 'onerror', 'ontimeout', 'onabort', 'onprogress', 'onreadystatechange'].forEach(function (name) {
        native[name] = function (event) {
          self.status = native.status;
          self.readyState = native.readyState;
          self.responseText = native.responseText;
          self.response = native.response;
          if (typeof self[name] === 'function') self[name](event);
        };
      });
      native.timeout = this.timeout || 0;
      if (this.responseType) native.responseType = this.responseType;
      native.upload.onprogress = function (event) {
        if (typeof self.upload.onprogress === 'function') self.upload.onprogress(event);
      };
      native.send(body);
      return;
    }
    var binary = this.responseType === 'arraybuffer';
    nativeHttp({
      method: this._method,
      url: this._url,
      headers: this._headers,
      body: typeof body === 'string' ? body : null,
      binary: binary,
      timeout: this.timeout || 20000
    }, function (result) {
      if (self._aborted) return;
      if (result.error) {
        self.readyState = 4;
        self._fire();
        if (typeof self.onerror === 'function') self.onerror();
        return;
      }
      self.status = result.status || 0;
      self.readyState = 4;
      if (binary && result.base64) {
        var raw = atob(result.base64);
        var buffer = new Uint8Array(raw.length);
        for (var index = 0; index < raw.length; index += 1) buffer[index] = raw.charCodeAt(index);
        self.response = buffer.buffer;
      } else {
        self.responseText = result.text || '';
        if (self.responseType === 'json') {
          try { self.response = JSON.parse(self.responseText); } catch (error) { self.response = null; }
        } else {
          self.response = self.responseText;
        }
      }
      if (typeof self.onprogress === 'function') {
        var size = (result.text || '').length;
        self.onprogress({ loaded: size, total: size, lengthComputable: true });
      }
      self._fire();
      if (typeof self.onload === 'function') self.onload();
    });
  };

  window.XMLHttpRequest = BridgeXHR;

  // 扩展目录封面在安卓侧走 appassets.androidplatform.net，iOS 换成原生媒体通道（命中缓存，未命中按需下载）。
  try {
    var descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    var assetPrefix = 'https://appassets.androidplatform.net/remote-covers/';
    if (descriptor && descriptor.set) {
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: function () { return descriptor.get.call(this); },
        set: function (value) {
          if (typeof value === 'string' && value.indexOf(assetPrefix) === 0) {
            value = 'arcade-media://remote-covers/' + value.slice(assetPrefix.length);
          }
          descriptor.set.call(this, value);
        }
      });
    }
  } catch (error) {}

  // 文件选择与扫描：原生侧异步回调，这里只触发。
  // 备份“浏览/选择”不走原生：iOS 没有可浏览的备份目录，交给页面的文件选择器（Files 应用）。
  api.pickCustomGames = function () { invoke('pickCustomGames', []); return true; };
  api.scanAndImportGames = function () { invoke('scanAndImportGames', []); return true; };

  // 事件通道：原生进度与结果统一从这里进入页面。
  window.__arcadeEvent = function (event) {
    if (!event) return;
    if (window.Arcade && typeof window.Arcade.arcadeCheatProgress === 'function' && event.type === 'cheat') {
      window.Arcade.arcadeCheatProgress(event);
      return;
    }
    if (window.Arcade && typeof window.Arcade.remoteGameProgress === 'function' && event.type === 'resource') {
      window.Arcade.remoteGameProgress(event.done, event.total, event.message);
      return;
    }
    if (window.Arcade && typeof window.Arcade.gameDirectoryResult === 'function' && event.type === 'directory') {
      window.Arcade.gameDirectoryResult(event.id, event.ok, event.json);
      return;
    }
    if (window.Arcade && typeof window.Arcade.gameLibraryResult === 'function' && event.type === 'library') {
      window.Arcade.gameLibraryResult(event.id, event.json, event.done);
    }
  };

  // Android 内嵌画布引擎的专用方法：iOS 走原生全屏页，这里给安全空实现，避免旧脚本抛错。
  var canvasOnly = [
    'nativeArcadeStart', 'nativeGameCancelLoad', 'nativeGameLoadState', 'nativeGameStartAsync',
    'nativeGbaStart', 'nativeMdStart', 'nativeNesBounds', 'nativeNesButton', 'nativeNesClose',
    'nativeNesGameSpeed', 'nativeNesImage', 'nativeNesPause', 'nativeNesRelease',
    'nativeNesRestore', 'nativeNesResume', 'nativeNesSnapshot', 'nativeNesStart',
    'nativeNesStartAsync', 'nativeNesStats', 'nativeNesVolume', 'nativeSfcStart'
  ];
  canvasOnly.forEach(function (name) { api[name] = function () { return false; }; });
  api.nativeNesAvailable = function () { return false; };
  api.nativeNesStats = function () { return '{}'; };
  api.nativeNesImage = function () { return ''; };

  // iOS 原生全屏启动入口：前端在“开始游戏”处调用。
  api.launchGame = function (hash) { return invoke('launchGame', [hash]); };
  api.stopGame = function () { return invoke('stopGame', []); };

  window.NativeArcade = api;
  window.ARCADE_IOS = { call: function (method, payload) { return raw(method, [payload]); } };
  window.ARCADE_NATIVE_FULLSCREEN = true;

  // 联机在 iOS 由原生全屏页负责：大厅的联机页拿不到逐帧组件，这里给出准确指引而不是含糊报错。
  try {
    var Engine = window.ArcadeEngine;
    if (Engine && Engine.prototype && !Engine.prototype.__iosNetplayHint) {
      Engine.prototype.netplayPrepare = function () {
        return Promise.reject(new Error('iOS 请先打开游戏，在暂停菜单里点「联机」创建或加入房间'));
      };
      Engine.prototype.__iosNetplayHint = true;
    }
  } catch (ignore) {}

  // 原生提示：复用页面里已有的 toast 样式，拿不到时退回轻量浮层。
  window.arcadeToast = function (message) {
    try {
      if (window.Arcade && window.Arcade.toast) { window.Arcade.toast(message); return; }
      var node = document.createElement('div');
      node.textContent = String(message || '');
      node.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);background:rgba(0,0,0,.78);color:#fff;padding:10px 16px;border-radius:999px;font:14px/1.4 -apple-system;z-index:99999;pointer-events:none';
      document.body.appendChild(node);
      setTimeout(function () { node.remove(); }, 2200);
    } catch (ignore) {}
  };
})();
