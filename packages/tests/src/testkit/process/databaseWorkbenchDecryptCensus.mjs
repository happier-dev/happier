import crypto, { webcrypto } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';

const require = createRequire(new URL('../../../../protocol/package.json', import.meta.url));
const nacl = require('tweetnacl');

/** Counts primitive invocations at the real crypto boundary without observing arguments. */
export function startDatabaseWorkbenchDecryptCensus(onDecrypt) {
  const restorations = [];
  let depth = 0;
  function count(owner, key, selected = () => true) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    const original = owner[key];
    Object.defineProperty(owner, key, {
      configurable: true,
      writable: true,
      value: function (...args) {
        const outer = depth++ === 0;
        try {
          if (outer && selected(args[0])) onDecrypt();
          return Reflect.apply(original, this, args);
        } finally {
          depth--;
        }
      },
    });
    restorations.push(() => {
      if (descriptor) Object.defineProperty(owner, key, descriptor);
      else delete owner[key];
    });
  }
  count(crypto, 'createDecipheriv', algorithm => /aes-.*-gcm/i.test(algorithm));
  count(webcrypto.subtle, 'decrypt');
  count(nacl.box, 'open');
  count(nacl.secretbox, 'open');
  syncBuiltinESMExports();
  return () => {
    restorations.reverse().forEach(restore => restore());
    syncBuiltinESMExports();
  };
}

const censusPath = process.env.HAPPIER_E2E_DBW_DECRYPT_CENSUS_PATH;
if (censusPath) startDatabaseWorkbenchDecryptCensus(() => appendFileSync(censusPath, '\n'));
