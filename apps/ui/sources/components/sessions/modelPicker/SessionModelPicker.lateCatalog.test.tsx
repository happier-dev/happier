/**
 * Nothing moves on arrival (DESIGN.md). Live 12-19: the OpenCode picker drew Built-in (Use CLI settings) above a
 * DeepSeek source; the Machine catalog answered a moment later and ten Built-in rows landed above DeepSeek, so a
 * press aimed at a DeepSeek model chose a Built-in one.
 */
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { createProviderModelProjectionGroupFixture } from '@/dev/testkit/harness/providerSettingsHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

const { SessionModelPicker } = await import('./SessionModelPicker');
const { sessionModelSelectionKey } = await import('./sessionModelSelectionKey');

const AGENT = 'agent:happier.agent.opencode/opencode';
const deepSeekRow = (modelId: string, name: string) => ({
  ref: { agentTargetKey: AGENT, providerConnectionId: 'pc_deepseek', modelId },
  descriptor: { id: modelId, name },
  sources: { manual: false, static: true, probe: false },
  confidence: 'verified_static',
  compatibility: {
    result: {
      status: 'verified',
      selectedProtocol: 'openai-chat-completions',
      evidence: {
        sourceUrls: ['https://example.test'],
        verifiedAt: '2026-12-01',
      },
    },
    compatibilityFingerprint: `compatibility:v1:${modelId}`,
    confirmed: true,
  },
  endpointHealth: 'available',
  catalog: { stale: false },
  loadState: 'unknown',
  visibility: 'visible',
});
const deepSeek = createProviderModelProjectionGroupFixture({
  connectionId: 'pc_deepseek',
  providerName: 'DeepSeek',
  connectionName: 'DeepSeek',
  rows: [
    deepSeekRow('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'),
    deepSeekRow('deepseek-v4-pro', 'DeepSeek V4 Pro'),
  ],
});
const cliSettings = [{ value: 'default', label: 'Use CLI settings' }];
const machineCatalog = [
  ...cliSettings,
  ...Array.from({ length: 10 }, (_, index) => ({
    value: `opencode/model-${index}`,
    label: `Built-in model ${index}`,
  })),
];
const optionId = (modelId: string, connectionId: string | null = null) =>
  `model-picker-overlay-option:${sessionModelSelectionKey({ agentTargetKey: AGENT, providerConnectionId: connectionId, modelId })}`;
const flash = optionId('deepseek-v4.1-flash', 'pc_deepseek');

function picker(nativeModels: readonly { value: string; label: string }[]) {
  return (
    <SessionModelPicker
      multiColumn
      agentTargetKey={AGENT}
      nativeModels={nativeModels}
      providerGroups={[deepSeek]}
      providerProjectionAuthoritative
      selected={null}
      onSelect={() => {}}
    />
  );
}
function drawnOptions(screen: Awaited<ReturnType<typeof renderScreen>>) {
  return collectRenderedTestIds(screen.tree.toJSON()).filter((id) =>
    id.startsWith('model-picker-overlay-option:['),
  );
}

describe('SessionModelPicker when the Machine catalog answers after the list is drawn', () => {
  it('keeps every drawn row in place and puts the late Built-in models after them', async () => {
    const screen = await renderScreen(picker(cliSettings));
    try {
      const before = drawnOptions(screen);
      expect(before).toContain(flash);
      await screen.update(picker(machineCatalog));
      const after = drawnOptions(screen);
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after).toContain(optionId('opencode/model-0'));
    } finally {
      await screen.unmount();
    }
  });

  it('keeps the Built-in models first when the catalog was there when the list opened', async () => {
    const screen = await renderScreen(picker(machineCatalog));
    try {
      const drawn = drawnOptions(screen);
      expect(drawn.indexOf(optionId('opencode/model-9'))).toBeLessThan(
        drawn.indexOf(flash),
      );
    } finally {
      await screen.unmount();
    }
  });
});
