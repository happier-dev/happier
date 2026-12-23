// @ts-check

import { Transform, PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

/**
 * Create a separate filter for each child stdout/stderr stream. Feed all
 * diagnostics through it before writing them to any console or status file.
 * @param {Iterable<string>} secretValues
 */
export function createReleaseOutputRedactor(secretValues) {
  const secrets = new Set();
  for (const value of secretValues) {
    secrets.add(value);
    // A logger may prefix each PEM line separately. Hide the payload even when the block no longer matches.
    if (!value.startsWith('-----BEGIN') || !value.includes('\n')) continue;
    for (const line of value.split(/\r?\n/u)) {
      if (!line.startsWith('-----')) secrets.add(line);
    }
  }
  const values = [...secrets].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!values.length) return new PassThrough();

  const pattern = new RegExp(values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  const decoder = new StringDecoder('utf8');
  let pending = '';

  /** @param {string} incoming @param {boolean} final */
  function redact(incoming, final) {
    pending += incoming;
    // Keep an incomplete match for the next chunk.
    let safeEnd = final ? pending.length : Math.max(0, pending.length - values[0].length + 1);
    // Keep a full Unicode code point when the safe boundary cuts a surrogate pair.
    if (safeEnd > 0 && /[\uDC00-\uDFFF]/u.test(pending[safeEnd] ?? '')) safeEnd -= 1;
    let offset = 0;
    let output = '';
    for (const match of pending.matchAll(pattern)) {
      if (match.index >= safeEnd) break;
      output += pending.slice(offset, match.index) + '[REDACTED]';
      offset = match.index + match[0].length;
    }
    const consumed = Math.max(offset, safeEnd);
    output += pending.slice(offset, consumed);
    pending = pending.slice(consumed);
    return output;
  }

  return new Transform({
    transform(chunk, _encoding, callback) {
      callback(null, redact(decoder.write(chunk), false));
    },
    flush(callback) {
      callback(null, redact(decoder.end(), true));
    },
  });
}
