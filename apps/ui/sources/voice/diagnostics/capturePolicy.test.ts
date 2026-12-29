import { beforeEach, describe, expect, it, vi } from 'vitest';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { storage } from '@/sync/domains/state/storage';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { setVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';

import {
  resetVoiceDiagnosticsSessionPolicyForTests,
  resolveVoiceDiagnosticsCaptureContext,
  resolveVoiceDiagnosticsCaptureContextFromSettings,
  setVoiceDiagnosticsSessionCaptureAllowed,
} from './capturePolicy';

const enabledSettings = {
  voice: voiceSettingsParse({
    diagnostics: {
      v: 1,
      enabled: true,
      consentVersion: 1,
      captureSttInput: true,
      captureTtsOutput: false,
    },
  }),
};

describe('voice diagnostics capture policy', () => {
  beforeEach(resetVoiceDiagnosticsSessionPolicyForTests);

  it('requires global consent, the matching direction, and a non-opted-out session', () => {
    for (const diagnostics of [
      { ...enabledSettings.voice.diagnostics, enabled: false },
      { ...enabledSettings.voice.diagnostics, consentVersion: null },
      { enabled: true, captureSttInput: true },
    ]) {
      expect(resolveVoiceDiagnosticsCaptureContextFromSettings({
        settings: { voice: { ...enabledSettings.voice, diagnostics } },
        sessionId: 'session-1',
        direction: 'stt_input',
        durationMs: 100,
      })).toBeUndefined();
    }
    expect(resolveVoiceDiagnosticsCaptureContextFromSettings({
      settings: enabledSettings,
      sessionId: 'session-1',
      direction: 'stt_input',
      durationMs: 100,
    })).toMatchObject({
      sessionId: 'session-1',
      captureAllowed: true,
      durationMs: 100,
      authorizationId: expect.any(String),
    });
    expect(resolveVoiceDiagnosticsCaptureContextFromSettings({
      settings: enabledSettings,
      sessionId: 'session-1',
      direction: 'tts_output',
      durationMs: null,
    })).toBeUndefined();

    setVoiceDiagnosticsSessionCaptureAllowed('session-1', false);
    expect(resolveVoiceDiagnosticsCaptureContextFromSettings({
      settings: enabledSettings,
      sessionId: 'session-1',
      direction: 'stt_input',
      durationMs: 100,
    })).toBeUndefined();
  });

  it('keeps the opt-out when continuing the same conversation and allows a fresh one', () => {
    const snapshot = { adapterId: 'local_conversation', sessionId: 'control', status: 'connected',
      mode: 'listening', canStop: true } as const;
    const start = (sessionId: string) => setVoiceSessionSnapshot(snapshot, {
      adapterId: snapshot.adapterId, controlSessionId: snapshot.sessionId,
      conversationSessionId: sessionId, conversationSessionAddress: { serverId: 'home', sessionId },
      targetSessionAddress: { serverId: 'home', sessionId: 'same-target' }, transcriptMode: 'native_session', updatedAt: 1,
    });
    const end = () => setVoiceSessionSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
    const capture = () => resolveVoiceDiagnosticsCaptureContextFromSettings({
      settings: enabledSettings, sessionId: snapshot.sessionId, direction: 'stt_input', durationMs: null,
    });
    try {
      start('conversation-a');
      const first = capture()!;
      expect(first.captureAllowed).toBe(true);
      setVoiceDiagnosticsSessionCaptureAllowed(first.sessionId, false);
      end();
      start('conversation-a');
      expect(capture()).toBeUndefined();
      end();
      start('conversation-b');
      expect(capture()).toMatchObject({ captureAllowed: true });
      expect(capture()!.authorizationId).not.toBe(first.authorizationId);
    } finally {
      end();
    }
  });

  it('never writes session opt-outs into account or sync state', () => {
    const previousState = storage.getState();
    storage.setState({ settings: { ...previousState.settings, voice: enabledSettings.voice } });
    const sessionId = '../sensitive/session';
    const capture = (id: string) => resolveVoiceDiagnosticsCaptureContext({
      machineId: 'machine-1', sessionId: id, direction: 'stt_input', durationMs: null,
    });
    expect(capture(sessionId)).toMatchObject({ sessionId, captureAllowed: true });
    const beforeOptOut = storage.getState();
    const persistence = getPersistenceStorage();
    // Observe the genuine device-storage adapter; do not replace Settings or Sync owners.
    const set = vi.spyOn(persistence, 'set');
    const remove = vi.spyOn(persistence, 'delete');
    const clear = vi.spyOn(persistence, 'clearAll');
    const published = vi.fn();
    const unsubscribe = storage.subscribe(published);
    try {
      setVoiceDiagnosticsSessionCaptureAllowed(sessionId, false);
      expect(capture(sessionId)).toBeUndefined();
      expect(capture('still-authorized')).toMatchObject({ sessionId: 'still-authorized', captureAllowed: true });
      expect(storage.getState()).toBe(beforeOptOut);
      expect(storage.getState().settings.voice.diagnostics.enabled).toBe(true);
      expect(published).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(clear).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      set.mockRestore();
      remove.mockRestore();
      clear.mockRestore();
      storage.setState(previousState);
    }
  });
});
