import { createRequire } from 'node:module';

// Renewal and usage reads use fixed vendor URLs. Nothing but loopback may leave the
// test: a renewal goes to the stand-in's token path, every other call to a path of its own.
const standIn = process.env.HAPPIER_E2E_FAKE_CODEX_VENDOR_URL;
if (!standIn) throw new Error('HAPPIER_E2E_FAKE_CODEX_VENDOR_URL is required');
/** @param {URL} url */
const standInUrl = (url) => !/^https?:$/u.test(url.protocol) || url.hostname === '127.0.0.1' || url.hostname === 'localhost' ? null
  : new URL(url.pathname === '/oauth/token' ? url.pathname : `/vendor/${url.hostname}${url.pathname}`, standIn);

const fetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const target = standInUrl(new URL(input instanceof Request ? input.url : String(input)));
  return target ? fetch(new Request(target, new Request(input, init))) : fetch(input, init);
};

// The daemon's plugin HTTP service brings its own client instead of the global fetch.
const { Agent } = createRequire(new URL('../../../../apps/cli/package.json', import.meta.url))('undici/index.js');
const dispatch = Agent.prototype.dispatch;
Agent.prototype.dispatch = function dispatchToStandIn(options, handler) {
  const target = options?.origin ? standInUrl(new URL(options.path ?? '/', options.origin)) : null;
  return dispatch.call(this, target ? { ...options, origin: target.origin, path: target.pathname } : options, handler);
};
