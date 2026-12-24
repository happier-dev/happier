import dns from 'node:dns/promises';
import http from 'node:http';

// The fixture site answers under a public name; only its DNS answer and socket are replaced.
const host = process.env.HAPPIER_E2E_PUBLIC_SITE_HOST;
if (host) {
  const lookup = dns.lookup;
  dns.lookup = (hostname, options) => hostname === host
    ? Promise.resolve(options?.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 })
    : lookup(hostname, options);
  const request = http.request;
  http.request = (options, ...rest) => request(options?.hostname === host ? { ...options,
    lookup: (_hostname, lookupOptions, callback) => lookupOptions.all
      ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4),
  } : options, ...rest);
}
