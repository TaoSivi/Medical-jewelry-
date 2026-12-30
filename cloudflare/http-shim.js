/* http.createServer stand-in: keeps the handler, run() calls it once and returns the (synchronous) response */
'use strict';
let handler = null;
module.exports = {
  createServer: function (fn) { handler = fn; return { listen: function () {} }; },
  run: function (method, url, headers, body) {
    const on = {}, out = { code: 200, headers: {}, body: '' };
    const req = { method: method, url: url, headers: headers, socket: {}, on: function (ev, fn) { on[ev] = fn; return req; }, destroy: function () {} };
    const res = { headersSent: false, writeHead: function (c, h) { out.code = c; out.headers = h || {}; res.headersSent = true; }, end: function (b) { out.body = b === undefined ? null : b; } };
    handler(req, res);
    if (body.length) on.data(body);
    on.end();
    return out;
  }
};
