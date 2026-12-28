import { describe, expect, it, vi } from 'vitest';
vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }));
import type { HappierAudioStreamNativeModule } from './HappierAudioStreamNative.types';
import { createVoiceFileRecording } from './voiceFileRecording';

function createModule(overrides: Partial<HappierAudioStreamNativeModule>): HappierAudioStreamNativeModule {
  return {
    start: vi.fn(), stop: vi.fn(), configureAudioSession: vi.fn(), restoreAudioSession: vi.fn(),
    addListener: vi.fn(() => ({ remove: () => {} })), ...overrides,
  } as unknown as HappierAudioStreamNativeModule;
}

describe('createVoiceFileRecording', () => {
  it('fails closed when the paired native module does not own file recording', () => {
    expect(createVoiceFileRecording(createModule({}))).toBeNull();
  });

  it('stops and mutes the exact native recording returned by start', async () => {
    const startFileRecording = vi.fn(async () => ({ recordingId: 'r1' }));
    const setFileRecordingMuted = vi.fn(async () => {});
    const stopFileRecording = vi.fn(async () => ({ uri: 'file:///tmp/r1.m4a' }));
    const recording = createVoiceFileRecording(createModule({ startFileRecording, setFileRecordingMuted, stopFileRecording }));
    if (!recording) throw new Error('recording unavailable');

    await recording.start();
    await recording.setMuted(true);
    await expect(recording.stop()).resolves.toBe('file:///tmp/r1.m4a');
    await expect(recording.stop()).resolves.toBeNull();

    expect(startFileRecording).toHaveBeenCalledWith({ format: 'm4a' });
    expect(setFileRecordingMuted).toHaveBeenCalledWith({ recordingId: 'r1', muted: true });
    expect(stopFileRecording).toHaveBeenCalledOnce();
  });

  it('keeps the native recording after a rejected stop so a retry can close it', async () => {
    const stopFileRecording = vi.fn()
      .mockRejectedValueOnce(new Error('file_recording_stop_failed'))
      .mockResolvedValueOnce({ uri: 'file:///tmp/r1.m4a' });
    const recording = createVoiceFileRecording(createModule({
      startFileRecording: vi.fn(async () => ({ recordingId: 'r1' })), setFileRecordingMuted: vi.fn(), stopFileRecording,
    }));
    if (!recording) throw new Error('recording unavailable');

    await recording.start();
    await expect(recording.stop()).rejects.toThrow('file_recording_stop_failed');
    await expect(recording.stop()).resolves.toBe('file:///tmp/r1.m4a');

    expect(stopFileRecording).toHaveBeenNthCalledWith(2, { recordingId: 'r1' });
  });

  it('releases the handle after a native stop acknowledges a retired recording without a file', async () => {
    const stopFileRecording = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ uri: 'file:///tmp/r2.m4a' });
    const recording = createVoiceFileRecording(createModule({
      startFileRecording: vi.fn().mockResolvedValueOnce({ recordingId: 'r1' }).mockResolvedValueOnce({ recordingId: 'r2' }),
      setFileRecordingMuted: vi.fn(), stopFileRecording,
    }));
    if (!recording) throw new Error('recording unavailable');

    await recording.start();
    await expect(recording.stop()).resolves.toBeNull();
    await recording.start();
    await expect(recording.stop()).resolves.toBe('file:///tmp/r2.m4a');
    expect(stopFileRecording.mock.calls).toEqual([[{ recordingId: 'r1' }], [{ recordingId: 'r2' }]]);
  });
});
