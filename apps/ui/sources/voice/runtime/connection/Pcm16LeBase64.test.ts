import { describe, expect, it, vi } from 'vitest';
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
  it('encodes and decodes 20ms PCM frames without per-sample DataView loops on little-endian hosts', () => {
    const backing = new Int16Array(490);
    for (let i = 0; i < backing.length; i += 1) backing[i] = ((i * 7919) % 65536) - 32768;
    const frame = backing.subarray(5, 485); // 480 samples = 20ms @ 24kHz, non-zero byteOffset

    const setInt16Spy = vi.spyOn(DataView.prototype, 'setInt16');
    const getInt16Spy = vi.spyOn(DataView.prototype, 'getInt16');
    try {
      const encoded = encodePcm16LeBase64(frame);
      const decoded = decodePcm16LeBase64(encoded);
      expect(decoded).toEqual(frame);
      // On little-endian CPUs (iOS/Android ARM64, x86_64), typed-array views avoid 480+480 DataView calls per 20ms frame.
      const isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
      if (isLittleEndian) {
        expect(setInt16Spy).not.toHaveBeenCalled();
        expect(getInt16Spy).not.toHaveBeenCalled();
      }
    } finally {
      setInt16Spy.mockRestore();
      getInt16Spy.mockRestore();
    }
  });
});
