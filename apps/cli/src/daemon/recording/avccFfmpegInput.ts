import type { Writable } from 'node:stream';

import { demuxMachineLiveStreamAvccPayload } from '@happier-dev/protocol/machines/peer/mediation/stream/codecsV1';

import type { BrowserRecordingStreamFrameEncoderFrame } from './stream';

// FFmpeg's FLV demuxer accepts AVC decoder configuration and length-prefixed access units with
// timestamps. Wrap the incoming bytes as video tags so FFmpeg can copy them straight into MP4.
const VIDEO_FLV_HEADER = Buffer.from([0x46, 0x4c, 0x56, 1, 1, 0, 0, 0, 9, 0, 0, 0, 0]);

function avcVideoTag(payload: Uint8Array, packetType: 0 | 1, keyframe: boolean, timestampMs: number): Buffer {
  const size = 5 + payload.byteLength;
  const tag = Buffer.alloc(11 + size + 4);
  tag[0] = 9; // FLV video tag
  tag.writeUIntBE(size, 1, 3);
  tag.writeUIntBE(timestampMs % 0x1000000, 4, 3);
  tag.writeUInt8(Math.floor(timestampMs / 0x1000000), 7);
  tag[11] = keyframe ? 0x17 : 0x27; // key/inter frame with the AVC codec
  tag[12] = packetType; // configuration or access unit, no composition offset
  tag.set(payload, 16);
  tag.writeUInt32BE(11 + size, 11 + size);
  return tag;
}

export function createAvccFfmpegInput(stdin: Writable) {
  let description: Uint8Array | undefined;
  let awaitingKeyframe = true;
  let lastSequence: number | undefined;
  let firstTimestamp: number | undefined;
  let lastTimestamp = -1;

  function appendFrame(frame: BrowserRecordingStreamFrameEncoderFrame): false | void {
    if (lastSequence !== undefined && frame.sequence !== lastSequence + 1) awaitingKeyframe = true;
    lastSequence = frame.sequence;

    const { chunks, reasonCode } = demuxMachineLiveStreamAvccPayload(frame.payload);
    if (reasonCode) {
      awaitingKeyframe = true;
      return false;
    }
    let written = false;
    for (const chunk of chunks) {
      if (chunk.type === 'seed') continue;
      if (chunk.type === 'description') {
        description = chunk.payload;
        awaitingKeyframe = true;
        continue;
      }
      if (stdin.writableNeedDrain) {
        awaitingKeyframe = true;
        continue;
      }
      if (awaitingKeyframe && (chunk.type !== 'keyframe' || !description)) continue;

      const first = firstTimestamp === undefined;
      firstTimestamp ??= frame.timestampMs;
      const timestamp = Math.max(lastTimestamp + 1, frame.timestampMs - firstTimestamp);
      const picture = avcVideoTag(chunk.payload, 1, chunk.type === 'keyframe', timestamp);
      if (awaitingKeyframe && description) {
        const configuration = avcVideoTag(description, 0, true, timestamp);
        // Keep the configuration and its picture together across pipe backpressure.
        stdin.write(Buffer.concat(first ? [VIDEO_FLV_HEADER, configuration, picture] : [configuration, picture]));
      } else {
        stdin.write(picture);
      }
      awaitingKeyframe = false;
      lastTimestamp = timestamp;
      written = true;
    }
    if (!written) return false;
  }

  return {
    appendFrame,
    playbackClock: () => firstTimestamp === undefined ? undefined : { originMs: firstTimestamp, lastOffsetMs: lastTimestamp },
  };
}
