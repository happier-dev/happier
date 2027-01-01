import './fake-codex-vendor-api.mjs';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

const vendor = new URL(process.env.HAPPIER_E2E_FAKE_CODEX_VENDOR_URL);
if (vendor.hostname !== '127.0.0.1') throw new Error('Expected a loopback vendor fixture');

const lookup = dns.lookup;
dns.lookup = (hostname, options) => hostname === 'api.openai.com'
  ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : lookup(hostname, options);

// The broker uses pinned HTTPS rather than fetch for the inference request.
const request = https.request;
https.request = (options, callback) => {
  if (options.hostname === 'api.openai.com') {
    return http.request({ hostname: vendor.hostname, port: vendor.port,
      path: '/vendor/api.openai.com' + options.path, method: options.method,
      headers: options.headers, signal: options.signal, agent: false }, callback);
  }
  if (options.hostname === '127.0.0.1' || options.hostname === 'localhost') return request(options, callback);
  throw new Error('Unexpected HTTPS request from broker fixture');
};
syncBuiltinESMExports();
