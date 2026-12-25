/**
 * Nothing moves on arrival (DESIGN.md). Live 12-19: the OpenCode picker drew Built-in (Use CLI settings) above a
 * DeepSeek source; the Machine catalog answered a moment later and ten Built-in rows landed above DeepSeek, so a
 * press aimed at a DeepSeek model chose a Built-in one.
 */
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { createProviderModelProjectionGroupFixture } from '@/dev/testkit/harness/providerSettingsHarness';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

const { SessionModelPicker } = await import('./SessionModelPicker');
const { SelectionList } = await import('@/components/ui/selectionList');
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
  `model-picker-overlay-option:${sessionModelSelectionKey({ agentTargetKey: AGENT,
    providerConnectionId: connectionId === null ? null : ProviderConnectionIdSchema.parse(connectionId), modelId })}`;
const flash = optionId('deepseek-v4.1-flash', 'pc_deepseek');

function picker(
  nativeModels: readonly { value: string; label: string }[],
  providerGroups: readonly (typeof deepSeek)[] = [deepSeek],
) {
  return (
    <SessionModelPicker
      multiColumn
      agentTargetKey={AGENT}
      nativeModels={nativeModels}
      providerGroups={providerGroups}
      providerProjectionAuthoritative
      selected={null}
      onSelect={() => {}}
    />
  );
}
/** The list as drawn: each section's heading and its option keys, in order. */
function drawnLayout(screen: Awaited<ReturnType<typeof renderScreen>>) {
  return (
    screen.findByType(SelectionList).props.rootStep.sections as ReadonlyArray<{
      title?: string;
      options: ReadonlyArray<{ id: string }>;
    }>
  ).map((section) => ({
    title: section.title ?? '',
    options: section.options.map((option) => option.id),
  }));
}
const unavailableDeepSeek = createProviderModelProjectionGroupFixture({
  connectionId: 'pc_deepseek',
  providerName: 'DeepSeek',
  connectionName: 'DeepSeek',
  rows: [
    { ...deepSeekRow('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'), endpointHealth: 'unreachable' },
    { ...deepSeekRow('deepseek-v4-pro', 'DeepSeek V4 Pro'), endpointHealth: 'unreachable' },
  ],
});

/** A source that refuses its key (live: "Saved Secret unavailable"): its one row folds into "Unavailable (1)". */
const refusedDeepSeek = createProviderModelProjectionGroupFixture({
  connectionId: 'pc_deepseek',
  providerName: 'DeepSeek',
  connectionName: 'DeepSeek',
  authorization: { authorized: false, error: createProviderErrorV1('provider_endpoint_unreachable') },
  rows: [deepSeekRow('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash')],
});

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

  it('adds no heading above a lone Built-in group when a Provider source arrives', async () => {
    const screen = await renderScreen(picker(machineCatalog, []));
    try {
      const before = drawnLayout(screen);
      expect(before).toHaveLength(1);
      await screen.update(picker(machineCatalog));
      const after = drawnLayout(screen);
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after.slice(before.length).flatMap((section) => section.options).join(' ')).toContain('deepseek-v4.1-flash');
    } finally {
      await screen.unmount();
    }
  });

  it('adds late Built-in models to their own group, above the folded Unavailable line that closes the list', async () => {
    const screen = await renderScreen(picker(cliSettings, [refusedDeepSeek]));
    try {
      const before = drawnLayout(screen);
      // The folded line names itself with the owner's word, whatever the locale.
      expect(before.at(-1)!.title.startsWith((await import('@/text')).t('common.unavailable'))).toBe(true);
      await screen.update(picker(machineCatalog, [refusedDeepSeek]));
      const after = drawnLayout(screen);
      // One Built-in group, its drawn row first; no second heading, and the folded line still ends the list.
      expect(after.map((section) => section.title)).toEqual(before.map((section) => section.title));
      expect(after[0]!.options.slice(0, before[0]!.options.length)).toEqual(before[0]!.options);
      expect(after[0]!.options.length).toBe(before[0]!.options.length + 10);
      expect(drawnOptions(screen)).toContain(optionId('opencode/model-9'));
    } finally {
      await screen.unmount();
    }
  });

  it('keeps drawn rows in place when a late unavailable source becomes selectable', async () => {
    const screen = await renderScreen(picker(machineCatalog, [unavailableDeepSeek]));
    try {
      const before = drawnLayout(screen);
      await screen.update(picker(machineCatalog));
      const after = drawnLayout(screen);
      // Every drawn selectable row and heading stays where it was; the disclosure gives way to the rows.
      const selectable = before.filter((section) => !section.title.startsWith('common.unavailable'));
      expect(after.slice(0, selectable.length)).toEqual(selectable);
      expect(drawnOptions(screen)).toContain(flash);
    } finally {
      await screen.unmount();
    }
  });

  it('says nothing is unavailable while the Machine catalog is still loading, then lists the current model by its name', async () => {
    const selected = { agentTargetKey: AGENT, providerConnectionId: null, modelId: 'gpt-6-luna' };
    const loadingPicker = (nativeModels: readonly { value: string; label: string }[], loading: boolean) => (
      <SessionModelPicker
        multiColumn
        agentTargetKey={AGENT}
        nativeModels={nativeModels}
        providerGroups={[]}
        providerProjectionAuthoritative
        selected={selected}
        probe={loading ? { phase: 'loading' } : { phase: 'idle' }}
        onSelect={() => {}}
      />
    );
    const { t } = await import('@/text');
    const screen = await renderScreen(loadingPicker(cliSettings, true));
    try {
      // Live 12-21: "Unavailable (1)" held the raw id while Codex's catalog loaded.
      expect(drawnLayout(screen).some((section) => section.title.startsWith(t('common.unavailable')))).toBe(false);
      expect(drawnOptions(screen)).not.toContain(optionId('gpt-6-luna'));
      await screen.update(loadingPicker([...cliSettings, { value: 'gpt-6-luna', label: 'GPT-6-Luna' }], false));
      expect(drawnOptions(screen)).toContain(optionId('gpt-6-luna'));
      expect(drawnLayout(screen).some((section) => section.title.startsWith(t('common.unavailable')))).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("keeps the Agent's own models drawn while a chosen source makes its catalog answer again", async () => {
    // Live 12-25: pressing a source's first model emptied Built-in for a second; the list jumped to its top and
    // Built-in came back below the source.
    const browsing = (
      nativeModels: readonly { value: string; label: string }[],
      namesPending: boolean,
      machineId = 'machine-a',
    ) => (
      <SessionModelPicker
        multiColumn
        agentTargetKey={AGENT}
        nativeModels={nativeModels}
        providerGroups={[deepSeek]}
        providerProjectionAuthoritative
        selected={null}
        sourceBrowse={{ machineId, serverId: null }}
        probe={{ phase: 'idle', namesPending }}
        onSelect={() => {}}
      />
    );
    const screen = await renderScreen(browsing(machineCatalog, false));
    try {
      const before = drawnLayout(screen);
      await screen.update(browsing(cliSettings, true));
      expect(drawnLayout(screen)).toEqual(before);
      await screen.update(browsing(machineCatalog, false));
      expect(drawnLayout(screen)).toEqual(before);
      // Another Machine's models are not this one's, and an answer without models is an answer.
      await screen.update(browsing(cliSettings, true, 'machine-b'));
      expect(drawnOptions(screen)).not.toContain(optionId('opencode/model-9'));
      await screen.update(browsing(machineCatalog, false));
      await screen.update(browsing(cliSettings, false));
      expect(drawnOptions(screen)).not.toContain(optionId('opencode/model-9'));
    } finally {
      await screen.unmount();
    }
  });
});
