import { encodeBase64, decodeBase64 } from '@/encryption/base64';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

const BASE64_CHAR_VALID = (() => {
  const table = new Uint8Array(123);
  for (let c = 65; c <= 90; c += 1) table[c] = 1; // A-Z
  for (let c = 97; c <= 122; c += 1) table[c] = 1; // a-z
  for (let c = 48; c <= 57; c += 1) table[c] = 1; // 0-9
  table[43] = 1; // +
  table[47] = 1; // /
  return table;
})();

function isValidStandardBase64(value: string): boolean {
  const len = value.length;
  if (len === 0 || (len & 3) !== 0) return false;
  let end = len;
  if (value.charCodeAt(end - 1) === 61) {
    end -= 1;
    if (value.charCodeAt(end - 1) === 61) end -= 1;
  }
  for (let i = 0; i < end; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 122 || BASE64_CHAR_VALID[code] !== 1) return false;
  }
  return true;
}

export function encodePcm16LeBytesBase64(bytes: Uint8Array): string {
  return encodeBase64(bytes);
}

export function encodePcm16LeBase64(samples: Int16Array): string {
  if (samples.length === 0) return '';
  if (IS_LITTLE_ENDIAN) {
    return encodePcm16LeBytesBase64(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
  }
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) view.setInt16(index * 2, samples[index]!, true);
  return encodePcm16LeBytesBase64(bytes);
}

export function decodePcm16LeBase64(value: string): Int16Array {
  const len = value.length;
  const firstCode = len > 0 ? value.charCodeAt(0) : 0;
  const lastCode = len > 0 ? value.charCodeAt(len - 1) : 0;
  const normalized = firstCode > 32 && firstCode < 127 && lastCode > 32 && lastCode < 127
    ? value
    : value.trim();
  if (!isValidStandardBase64(normalized)) {
    throw Object.assign(new Error('invalid_pcm_base64'), { code: 'invalid_pcm_base64' });
  }
  const bytes = decodeBase64(normalized);
  if (bytes.byteLength % 2 !== 0) throw Object.assign(new Error('invalid_pcm16_length'), { code: 'invalid_pcm16_length' });
  if (IS_LITTLE_ENDIAN && (bytes.byteOffset & 1) === 0) {
    return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Int16Array(bytes.byteLength / 2);
  for (let index = 0; index < samples.length; index += 1) samples[index] = view.getInt16(index * 2, true);
  return samples;
}
