import { encodeBase64, decodeBase64 } from '@/encryption/base64';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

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
  const normalized = value.trim();
  if (!normalized || normalized.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(normalized)) {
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
