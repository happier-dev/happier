import { describe, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { decodePcm16LeBase64, encodePcm16LeBase64, encodePcm16LeBytesBase64 } from './Pcm16LeBase64';

describe('PCM16LE base64', () => {
  it('encodes byte views directly and agrees with signed PCM encoding', () => {
    const bytes = new Uint8Array([99, 0, 128, 255, 255, 0, 0, 255, 127, 99]).subarray(1, 9);
    const samples = new Int16Array([-32768, -1, 0, 32767]);
    expect(encodePcm16LeBytesBase64(bytes)).toBe(encodeBase64(bytes));
    expect(encodePcm16LeBytesBase64(bytes)).toBe(encodePcm16LeBase64(samples));
    expect(decodePcm16LeBase64(encodePcm16LeBytesBase64(bytes))).toEqual(samples);
  });
  it('preserves malformed and odd-length typed errors', () => {
    expect(() => decodePcm16LeBase64('!!!!')).toThrowError('invalid_pcm_base64');
    expect(() => decodePcm16LeBase64('AA==')).toThrowError('invalid_pcm16_length');
  });
});
