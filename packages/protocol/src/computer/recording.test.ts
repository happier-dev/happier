import { describe, expect, it } from 'vitest';

import { ComputerRecordingSessionV1Schema, ComputerRecordingStartInputV1Schema } from './recording.js';

const start = { machineId: 'machine', sourceId: 'source' };
const destination = { kind: 'capture' };
const mediaTarget = { sessionId: 'session', messageLocalId: 'message' };
const finalized = {
  ...start,
  v: 1,
  recordingId: 'recording',
  sourceIdentity: { kind: 'machine-person', personId: 'requester' },
  target: { kind: 'display', displayId: ':0' },
  captureKind: 'streamFrameCapture',
  startedAtMs: 1,
  stoppedAtMs: 2,
  status: 'finalized',
  outcomeReason: 'user_stopped',
  durationMs: 1,
  byteSize: 64,
  frameCount: 1,
  fps: 1,
  mimeType: 'video/mp4',
  retentionClass: 'preSend',
  redactionLevel: 'metadataOnly',
  policyState: 'allowed',
};

describe('Computer recording destination', () => {
  it('accepts an explicit capture and the existing Session target as mutually exclusive start destinations', () => {
    expect(ComputerRecordingStartInputV1Schema.parse({ ...start, mediaTarget })).toMatchObject({ mediaTarget });
    expect(ComputerRecordingStartInputV1Schema.safeParse(start).success).toBe(false);
    expect(ComputerRecordingStartInputV1Schema.safeParse({ ...start, destination, mediaTarget }).success).toBe(false);
    expect(ComputerRecordingStartInputV1Schema.safeParse({
      ...start, destination: { ...destination, sessionId: mediaTarget.sessionId },
    }).success).toBe(false);
    expect(ComputerRecordingStartInputV1Schema.parse({ ...start, destination })).toMatchObject({ destination });
  });

  it('requires Session media for finalized Session recordings and preserves a media-free finalized capture', () => {
    expect(ComputerRecordingSessionV1Schema.safeParse({ ...finalized, mediaTarget }).success).toBe(false);
    expect(ComputerRecordingSessionV1Schema.safeParse({
      ...finalized, destination, stoppedAtMs: 0,
    }).success).toBe(false);
    expect(ComputerRecordingSessionV1Schema.parse({ ...finalized, destination })).toMatchObject({ destination });
  });
});
