/*
 * 设备证明注入层：给所有发往 /prod-api 的请求自动附加一次性 ECDSA 签名。
 * 私钥保存在 Android Keystore，本文件只拿到签名结果，不接触密钥。
 * 服务端开启强制模式后，缺少这组请求头的客户端会被 401 拒绝。
 */
(function () {
    'use strict';
    if (window.__arcadeDeviceProof) return;
    window.__arcadeDeviceProof = true;

    function isApi(url) {
        if (!url) return false;
        var text = String(url);
        return text.indexOf('/prod-api/') >= 0;
    }

    function signatureHeaders(method, url) {
        try {
            if (!window.NativeArcade || !window.NativeArcade.deviceProofSign) return null;
            var raw = window.NativeArcade.deviceProofSign(String(method || 'GET'), String(url));
            if (!raw || raw === '{}' || raw === 'null') return null;
            var value = JSON.parse(raw);
            return value && Object.keys(value).length ? value : null;
        } catch (ignore) {
            return null;
        }
    }

    function apply(target, method, url) {
        var extra = signatureHeaders(method, url);
        if (!extra) return;
        Object.keys(extra).forEach(function (key) {
            try { target.setRequestHeader(key, extra[key]); } catch (ignore) { }
        });
    }

    var open = XMLHttpRequest.prototype.open;
    var send = XMLHttpRequest.prototype.send;

    function watch(xhr, body) {
        if (xhr.__arcadeProofWatch) return;
        xhr.__arcadeProofWatch = true;
        xhr.addEventListener('load', function () {
            try {
                if (xhr.status !== 401 || xhr.__arcadeProofRetried) return;
                if (xhr.responseType && xhr.responseType !== 'text' && xhr.responseType !== '') return;
                var value = JSON.parse(xhr.responseText || '{}');
                if (!value || value.errorCode !== 'DEVICE_UNREGISTERED') return;
                xhr.__arcadeProofRetried = true;
                if (window.NativeArcade && window.NativeArcade.deviceProofEnsure) window.NativeArcade.deviceProofEnsure();
                setTimeout(function () { try { xhr.send(body); } catch (ignore) { } }, 900);
            } catch (ignore) { }
        });
    }

    XMLHttpRequest.prototype.open = function (method, url) {
        try { this.__arcadeProof = { method: method, url: url }; } catch (ignore) { }
        return open.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
        try {
            var meta = this.__arcadeProof;
            if (meta && isApi(meta.url)) {
                apply(this, meta.method, meta.url);
                watch(this, body);
            }
        } catch (ignore) { }
        return send.apply(this, arguments);
    };

    if (typeof window.fetch === 'function') {
        var original = window.fetch;
        window.fetch = function (input, init) {
            var url = typeof input === 'string' ? input : (input && input.url);
            var method = (init && init.method) || (input && input.method) || 'GET';
            try {
                if (isApi(url)) {
                    var extra = signatureHeaders(method, url);
                    if (extra) {
                        init = init || {};
                        var merged = new Headers(init.headers || (input && input.headers) || {});
                        Object.keys(extra).forEach(function (key) { merged.set(key, extra[key]); });
                        init.headers = merged;
                    }
                }
            } catch (ignore) { }
            var sending = original.call(this, input, init);
            if (!isApi(url) || typeof input !== 'string') return sending;
            return sending.then(function (response) {
                if (response.status !== 401) return response;
                return response.clone().json().then(function (value) {
                    if (!value || value.errorCode !== 'DEVICE_UNREGISTERED') return response;
                    ensure();
                    return new Promise(function (resolve) {
                        setTimeout(function () {
                            var retryInit = init ? Object.assign({}, init) : {};
                            try {
                                var extra = signatureHeaders(method, url);
                                if (extra) {
                                    var merged = new Headers(retryInit.headers || {});
                                    Object.keys(extra).forEach(function (key) { merged.set(key, extra[key]); });
                                    retryInit.headers = merged;
                                }
                            } catch (ignore) { }
                            resolve(original.call(window, input, retryInit));
                        }, 900);
                    });
                }).catch(function () { return response; });
            });
        };
    }

    function ensure() {
        try {
            if (window.NativeArcade && window.NativeArcade.deviceProofEnsure) window.NativeArcade.deviceProofEnsure();
        } catch (ignore) { }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ensure);
    else ensure();
})();