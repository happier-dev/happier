import { containsProviderRegisteredSensitiveValue } from '@happier-dev/protocol/providers/sensitive-value-redaction';
import type { HttpResponse } from './contracts.js';

export const PROVIDER_REDACTION_REPLACEMENT = '[REDACTED]';

export type ProviderRedactionLease = Readonly<{
  /** Current custody, including an active lease with no selected secrets. */
  isActive: () => boolean;
  redact: (value: string) => string;
  /** Host-private egress check over the same registered values as redaction. */
  containsSensitiveValue: (value: string) => boolean;
  values: () => readonly string[];
  add: (values: readonly string[]) => void;
  snapshotRedactor: () => (value: string) => string;
  /** Host-private decisions over original input bytes, before replacement changes length. */
  createStreamingSanitizer: (onSpan?: (byteLength: number, redacted: boolean) => void) => ProviderStreamingSanitizer;
  close: () => void;
}>;

export type ProviderStreamingSanitizer = Readonly<{
  push: (chunk: string | Uint8Array) => string;
  flush: () => string;
  /** HTTP bodies keep their exact bytes; text diagnostics use push/flush. */
  pushBytes: (chunk: Uint8Array) => Uint8Array;
  flushBytes: () => Uint8Array;
}>;

const utf8Encoder = new TextEncoder();
const utf8DecoderIgnoreBom = new TextDecoder('utf-8', { ignoreBOM: true });
const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });
const EMPTY_BYTES = new Uint8Array(0);

/** Preserve binary bytes unless a registered value is actually present. */
export function redactPluginHttpResponse(response: HttpResponse, redact: (value: string) => string): HttpResponse {
  const text = utf8DecoderIgnoreBom.decode(response.body);
  const sanitized = redact(text);
  if (sanitized !== text) utf8FatalDecoder.decode(response.body);
  return { ...response, finalUrl: redact(response.finalUrl),
    headers: Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [redact(name), redact(value)])),
    body: sanitized === text ? response.body : utf8Encoder.encode(sanitized) };
}

function bytesToLatin1(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  }
  let value = '';
  for (let i = 0; i < bytes.byteLength; i += 1) value += String.fromCharCode(bytes[i]!);
  return value;
}

function latin1ToBytes(value: string): Uint8Array {
  const length = value.length;
  if (length === 0) return EMPTY_BYTES;
  if (typeof Buffer !== 'undefined' && length >= 4096) {
    const buffer = Buffer.from(value, 'latin1');
    if (buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength) {
      return new Uint8Array(buffer.buffer, 0, buffer.byteLength);
    }
    return new Uint8Array(buffer);
  }
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = value.charCodeAt(i);
  return out;
}

function buildProviderRedactor(values: readonly string[]): (value: string) => string {
  const ordered = [...new Set(values)].sort((left, right) => right.length - left.length);
  return (value: string) => {
    let result = value;
    for (const secret of ordered) result = result.split(secret).join(PROVIDER_REDACTION_REPLACEMENT);
    return result;
  };
}

function buildProviderStreamingSanitizer(
  readValues: () => readonly string[],
  onSpan?: (byteLength: number, redacted: boolean) => void,
): ProviderStreamingSanitizer {
  const knownValues = new Set<string>();
  const decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });
  let lastValuesRef: readonly string[] | null = null;
  let cachedOrdered: readonly string[] = [];
  let pending = '';
  let flushed = false;

  const readOrderedValues = (): readonly string[] => {
    const current = readValues();
    if (current === lastValuesRef) return cachedOrdered;
    lastValuesRef = current;
    const beforeSize = knownValues.size;
    // A reversible one-code-unit-per-byte representation lets the existing
    // split-value matcher operate without decoding arbitrary response bytes.
    for (let i = 0; i < current.length; i += 1) {
      knownValues.add(bytesToLatin1(utf8Encoder.encode(current[i]!)));
    }
    if (knownValues.size !== beforeSize) {
      cachedOrdered = [...knownValues].sort((left, right) => right.length - left.length);
    }
    return cachedOrdered;
  };

  const emitSafePrefix = (final = false): string => {
    const ordered = readOrderedValues();
    const pendingLength = pending.length;
    if (pendingLength === 0) return '';
    if (ordered.length === 0) {
      onSpan?.(pendingLength, false);
      const output = pending;
      pending = '';
      return output;
    }

    const maxSecretLen = ordered[0]!.length;
    const safeLimit = final ? pendingLength : Math.max(0, pendingLength - (maxSecretLen - 1));
    let cursor = 0;
    let output = '';
    let safeStart = 0;

    // Fast path: jump directly between native SIMD `indexOf` hits across the bulk
    // prefix where no partial trailing secret prefix can possibly occur.
    while (cursor < safeLimit) {
      let bestIndex = -1;
      let bestMatch = '';
      for (let i = 0; i < ordered.length; i += 1) {
        const value = ordered[i]!;
        const idx = pending.indexOf(value, cursor);
        if (idx !== -1 && idx < safeLimit && (bestIndex === -1 || idx < bestIndex)) {
          bestIndex = idx;
          bestMatch = value;
          if (idx === cursor) break;
        }
      }
      if (bestIndex === -1) {
        cursor = safeLimit;
        break;
      }
      if (bestIndex > safeStart) {
        output += pending.slice(safeStart, bestIndex);
        onSpan?.(bestIndex - safeStart, false);
      }
      onSpan?.(bestMatch.length, true);
      output += PROVIDER_REDACTION_REPLACEMENT;
      cursor = bestIndex + bestMatch.length;
      safeStart = cursor;
    }

    // Exact tail scan over at most `maxSecretLen - 1` trailing bytes for split-chunk secrets.
    while (cursor < pendingLength) {
      const remaining = pendingLength - cursor;
      const firstCode = pending.charCodeAt(cursor);
      if (!final) {
        let hasPendingPrefix = false;
        let tail: string | undefined;
        for (let i = 0; i < ordered.length; i += 1) {
          const value = ordered[i]!;
          if (value.length > remaining && value.charCodeAt(0) === firstCode) {
            tail ??= pending.slice(cursor);
            if (value.startsWith(tail)) {
              hasPendingPrefix = true;
              break;
            }
          }
        }
        if (hasPendingPrefix) break;
      }
      let match: string | undefined;
      for (let i = 0; i < ordered.length; i += 1) {
        const value = ordered[i]!;
        if (value.length <= remaining && value.charCodeAt(0) === firstCode && pending.startsWith(value, cursor)) {
          match = value;
          break;
        }
      }
      if (match !== undefined) {
        if (cursor > safeStart) {
          output += pending.slice(safeStart, cursor);
          onSpan?.(cursor - safeStart, false);
        }
        onSpan?.(match.length, true);
        output += PROVIDER_REDACTION_REPLACEMENT;
        cursor += match.length;
        safeStart = cursor;
      } else {
        cursor += 1;
      }
    }

    if (cursor > safeStart) {
      output += safeStart === 0 && cursor === pendingLength ? pending : pending.slice(safeStart, cursor);
      onSpan?.(cursor - safeStart, false);
    }
    pending = cursor === pendingLength ? '' : pending.slice(cursor);
    return output;
  };

  const pushBytes = (chunk: Uint8Array): Uint8Array => {
    if (flushed) throw new Error('Provider streaming sanitizer is already flushed');
    pending += bytesToLatin1(chunk);
    return latin1ToBytes(emitSafePrefix());
  };
  const flushBytes = (): Uint8Array => {
    if (flushed) return EMPTY_BYTES;
    flushed = true;
    const output = emitSafePrefix(true);
    pending = '';
    return latin1ToBytes(output);
  };
  return Object.freeze({
    pushBytes,
    flushBytes,
    push(chunk) {
      return decoder.decode(pushBytes(typeof chunk === 'string' ? utf8Encoder.encode(chunk) : chunk), { stream: true });
    },
    flush() {
      return decoder.decode(flushBytes());
    },
  });
}

export function createProviderRedactionLease(input: Readonly<{
  values: readonly string[];
  onClose?: () => void;
}>): ProviderRedactionLease {
  if (input.values.some((value) => value.length === 0)) {
    throw new TypeError('Provider redaction values cannot be empty');
  }
  let active = [...new Set(input.values)].sort((left, right) => right.length - left.length);
  let activeRedactor = buildProviderRedactor(active);
  let closed = false;
  return Object.freeze({
    isActive: () => !closed,
    redact: (value: string) => activeRedactor(value),
    containsSensitiveValue: (value: string) =>
      containsProviderRegisteredSensitiveValue(value, active),
    values: () => Object.freeze([...active]),
    add: (values: readonly string[]) => {
      if (closed) throw new Error('Provider redaction lease is closed');
      if (values.some((value) => value.length === 0)) {
        throw new TypeError('Provider redaction values cannot be empty');
      }
      active = [...new Set([...active, ...values])].sort((left, right) => right.length - left.length);
      activeRedactor = buildProviderRedactor(active);
    },
    snapshotRedactor: () => buildProviderRedactor(active),
    createStreamingSanitizer: onSpan => buildProviderStreamingSanitizer(() => active, onSpan),
    close: () => {
      if (closed) return;
      closed = true;
      active = [];
      activeRedactor = (value) => value;
      input.onClose?.();
    },
  });
}
