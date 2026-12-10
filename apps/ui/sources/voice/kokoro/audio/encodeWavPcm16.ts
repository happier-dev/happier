const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export function encodeWavPcm16(opts: { samples: Float32Array; sampleRate: number }): ArrayBuffer {
  const samples = opts.samples;
  const length = samples.length;
  const numChannels = 1;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = opts.sampleRate * blockAlign;
  const dataSize = length * bytesPerSample;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  // RIFF header
  u8[0] = 0x52; u8[1] = 0x49; u8[2] = 0x46; u8[3] = 0x46; // 'RIFF'
  view.setUint32(4, 36 + dataSize, true);
  u8[8] = 0x57; u8[9] = 0x41; u8[10] = 0x56; u8[11] = 0x45; // 'WAVE'

  // fmt chunk
  u8[12] = 0x66; u8[13] = 0x6d; u8[14] = 0x74; u8[15] = 0x20; // 'fmt '
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // audio format = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, opts.sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample

  // data chunk
  u8[36] = 0x64; u8[37] = 0x61; u8[38] = 0x74; u8[39] = 0x61; // 'data'
  view.setUint32(40, dataSize, true);

  // PCM16: map [-1, 1] -> [-32768, 32767] via Int16Array on little-endian hosts (44 is 2-byte aligned).
  if (IS_LITTLE_ENDIAN) {
    const pcm = new Int16Array(buffer, 44, length);
    for (let i = 0; i < length; i += 1) {
      const x = samples[i]!;
      pcm[i] = x <= -1 ? -32768 : x >= 1 ? 32767 : x < 0 ? Math.round(x * 32768) : Math.round(x * 32767);
    }
  } else {
    let cursor = 44;
    for (let i = 0; i < length; i += 1) {
      const x = samples[i]!;
      view.setInt16(
        cursor,
        x <= -1 ? -32768 : x >= 1 ? 32767 : x < 0 ? Math.round(x * 32768) : Math.round(x * 32767),
        true,
      );
      cursor += 2;
    }
  }

  return buffer;
}

