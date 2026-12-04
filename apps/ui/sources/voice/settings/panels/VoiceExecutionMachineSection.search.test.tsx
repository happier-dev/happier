import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { DaemonVoiceInferenceExecutionChoice } from './daemonInference/DaemonVoiceInferenceExecutionChoice';

// "Runs on" lives beside "On a machine" (lab v12); a search for it still finds it while Auto or This device is chosen.
describe('Voice computer search reveal', () => {
  it('keeps the computer control hidden while Dictation runs on this device', async () => {
    const screen = await renderScreen(
      <DestinationInstanceHost tabId="voice-computer-ordinary" ref={{ kind: 'voiceDictation', params: {} }}
        pathname="/settings/voice/dictation" focused visible>
        <DaemonVoiceInferenceExecutionChoice execution="device" setExecution={() => {}} />
      </DestinationInstanceHost>,
    );
    expect(screen.findByTestId('settings.voice.executionMachine.field')).toBeNull();
    await screen.unmount();
  });

  it('reveals the declared computer control for device Dictation without requiring a machine', async () => {
    const screen = await renderScreen(
      <DestinationInstanceHost tabId="voice-computer-search" ref={{ kind: 'voiceDictation', params: {
        setting: 'voiceDictation.executionMachine',
      } }} pathname="/settings/voice/dictation" focused visible>
        <DaemonVoiceInferenceExecutionChoice execution="device" setExecution={() => {}} />
      </DestinationInstanceHost>,
    );
    expect(screen.findByTestId('settings.voice.executionMachine.field')).toBeTruthy();
    expect(screen.findByTestId('setting-reveal.voiceDictation.executionMachine')).toBeTruthy();
    await screen.unmount();
  });
});
