import { appendFileSync } from 'node:fs';
import { Server } from 'node:http';

const { path, homeRoute, privateRowsReadRoute, bodyFrameHeader, signatureHeader } = JSON.parse(
  process.env.HAPPIER_E2E_SESSION_DEFAULTS_REQUEST_CENSUS,
);
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  if (event === 'request') {
    const [request, response] = args;
    const route = request.url?.split('?')[0];
    if (route === homeRoute || route === privateRowsReadRoute) {
      const chunks = [];
      const push = request.push;
      // A passive copy of these two synthetic request bodies preserves the real parser's stream and backpressure.
      request.push = function (chunk, encoding) {
        if (chunk !== null) chunks.push(Buffer.from(chunk, encoding));
        return push.call(this, chunk, encoding);
      };
      response.once('finish', () => {
        if (chunks.length === 0) return;
        let payload;
        try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return; }
        const body = request.headers[bodyFrameHeader] ? payload?.body : payload;
        const kind = route === homeRoute && body?.projection === 'session_defaults' ? 'home'
          : route === privateRowsReadRoute && body?.key?.kind === 'project-session-defaults' ? 'privateRows' : undefined;
        if (!kind) return;
        // Fastify's canonical preValidation restores framed proof headers before authenticating.
        const signed = Boolean(request.headers[signatureHeader]);
        appendFileSync(path, `${JSON.stringify({ kind, signed, statusCode: response.statusCode })}\n`);
      });
    }
  }
  return emit.call(this, event, ...args);
};
