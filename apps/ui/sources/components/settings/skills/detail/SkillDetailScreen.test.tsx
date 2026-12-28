import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act, createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import type { CodeEditorProps, TextEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPromptRegistrySkillFixture } from '@/dev/testkit/harness/promptMachineTransferBoundary';
import {
  PromptBundleArtifactHeaderV1Schema,
  PromptBundleBodyV1Schema,
} from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { PromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { t } from '@/text';

// The person's answer to Remove's confirmation is the boundary (the shared modal presenter).
const modalSpies = vi.hoisted(() => ({
  confirm: vi.fn(async () => false),
  alert: vi.fn(),
}));
const skillEditorBoundary = vi.hoisted(() => ({ flush: vi.fn(async () => undefined) }));
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), dispatch: vi.fn() }));
const removal = vi.hoisted(() => ({ enabled: false, callback: null as null | ((event: { data: { action: unknown } }) => void) }));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
  (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({
    usePreventRemove: (enabled, callback) => { removal.enabled = enabled; removal.callback = callback; },
  }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: navigation, navigation }).module);
const clipboardPlatform = vi.hoisted(() => ({ os: 'web' }));
const clipboard = vi.hoisted(() => ({ setStringAsync: vi.fn(async (_text: string) => true) }));
vi.mock('expo-clipboard', () => clipboard);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
  Platform: { get OS() { return clipboardPlatform.os; } },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The native/browser editor engine is external; its real Markdown field and skill save owners remain mounted.
vi.mock('@/components/ui/code/editor/CodeEditor', async () => {
  const React = await import('react');
  return { CodeEditor: React.forwardRef<TextEditorHandle, CodeEditorProps>((props, ref) => {
    React.useImperativeHandle(ref, () => ({ getValue: () => props.value, flushPendingChange: skillEditorBoundary.flush }), [props.value]);
    return React.createElement('SkillEditorBoundary', { testID: 'skill.test.editor', value: props.value, onChangeText: props.onChange, readOnly: props.readOnly });
  }) };
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ spies: modalSpies }).module;
});

// The browser download / share sheet is the platform boundary of Export.
const fileSaves = vi.hoisted(() => ({ saveFileBytes: vi.fn(async (_input: { bytes: Uint8Array; fileName: string; mimeType: string }) => 'saved' as const) }));
vi.mock('@/sync/runtime/files/saveFileBytes', () => fileSaves);

const machineRpc = vi.hoisted(() => vi.fn<(request: Readonly<{ method: string; payload: Record<string, unknown> }>) => Promise<unknown>>());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));

installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storage');
const { resetPromptLibraryCatalogEngineForTests } =
  await import('@/sync/engine/settings/promptLibraryCatalogEngine');
const { resetPromptLibraryCatalogSnapshotsForTests } =
  await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
const { useSkillDetail } = await import('./useSkillDetail');
const { useReachRules } = await import('@/sync/domains/capabilities/reach/useReachRules');
const { useSkillsLibrary } = await import('@/sync/domains/skills/useSkillsLibrary');
const { getPromptLibraryCatalogValue } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { SkillInstructionsSection, useSkillTextAutosave } = await import('./SkillInstructionsSection');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { skillTextFile, readSkillText } = await import('./skillFileContent');
const { groupSkillsByFolder } = await import('../skillsCollectionModel');
const { useSkillsUpdates } = await import('../updates/useSkillsUpdates');
const { retrySkillRules } = await import('../add/skillInstall');
const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
const { useDraftReachRules } = await import('@/components/capabilities/where/WhereItsOnControl');
const { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } = await import('@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1');

afterEach(() => {
  clipboardPlatform.os = 'web';
  standardCleanup();
  resetPromptLibraryCatalogEngineForTests();
  resetPromptLibraryCatalogSnapshotsForTests();
  vi.useRealTimers();
  retirePresentationNotice();
});

const SKILL_MD =
  '---\nname: release-notes\ndescription: Draft release notes from merged pull requests.\n---\n\n# Release notes\n';

it('honors native clipboard policy for the skill source link', async () => {
  clipboardPlatform.os = 'ios';
  const { normalizeActionsSettingsV1, setActionApprovalOverride } = await import('@happier-dev/protocol/actions/actionSettings');
  let policy: 'off' | 'allowed' = 'off';
  const url = 'https://github.com/fixture/skills';
  const fixture = createPromptRegistrySkillFixture({ sourceId: 'clipboard', itemId: 'review', title: 'release-notes',
    files: [{ path: 'SKILL.md', content: SKILL_MD }] });
  if (fixture.item.payload.kind !== 'skill') throw new Error('Expected skill fixture');
  const home = await seededHome('https://skill-clipboard.test', async path => path === '/v2/account/settings'
    ? Response.json({ version: 1, content: { t: 'plain', v: { actionsSettingsV1:
      normalizeActionsSettingsV1({ ...setActionApprovalOverride({ settings: normalizeActionsSettingsV1({}),
        actionId: 'clipboard.write', surface: 'ui', approvalRequired: false }),
        actions: { 'clipboard.write': { disabledSurfaces: policy === 'off' ? ['ui'] : [] } } }),
    } } }) : null, { header: { skillLock: {
      provenance: { kind: 'link', url, ref: fixture.item.payload.skill.ref }, updatePolicy: 'manual',
    } } });
  await home.hydrateAccountSettings();
  const { SkillDetailScreen } = await import('./SkillDetailScreen');
  const { CapabilityDetailHeader } = await import('@/components/capabilities/detail/CapabilityDetailHeader');
  const screen = await renderScreen(<SkillDetailScreen skillId="release-notes" />);
  try {
    await vi.waitFor(() => expect(screen.findByType(CapabilityDetailHeader).props.menuItems
      .some((item: { id: string }) => item.id === 'copyLink')).toBe(true));
    clipboard.setStringAsync.mockClear();
    const copyLink = () => screen.findByType(CapabilityDetailHeader).props.menuItems
      .find((item: { id: string }) => item.id === 'copyLink').onSelect();
    await act(async () => { await copyLink(); });
    expect(clipboard.setStringAsync).not.toHaveBeenCalled();
    policy = 'allowed';
    await home.hydrateAccountSettings();
    await act(async () => { await copyLink(); });
    expect(clipboard.setStringAsync).toHaveBeenCalledWith(url);
  } finally { await screen.unmount(); await home.dispose(); }
});

it('shares a saved skill from its own page', async () => {
  const home = await seededHome('https://skill-share.test');
  const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
  await setServerProfileIdentityForUrl('https://skill-share.test', 'srv_skill_share');
  const { SkillDetailScreen } = await import('./SkillDetailScreen');
  const { CapabilityDetailHeader } = await import('@/components/capabilities/detail/CapabilityDetailHeader');
  const { Modal } = await import('@/modal');
  const show = vi.spyOn(Modal, 'show').mockReturnValue('share');
  const screen = await renderScreen(<SkillDetailScreen skillId="release-notes" />);
  const share = () => screen.findByType(CapabilityDetailHeader).props.menuItems.find((item: { id: string }) => item.id === 'share');
  try {
    await vi.waitFor(() => expect(share()).toBeDefined());
    await act(async () => { await share().onSelect(); });
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
      artifactId: 'release-notes', kind: 'prompt_bundle.v2',
      linkPath: '/settings/skills/release-notes?serverId=srv_skill_share' }) }));
  } finally { show.mockRestore(); await screen.unmount(); await home.dispose(); }
});

it('the existing new route guards an edited Write draft and keeps its text when departure is cancelled', async () => {
  const home = await seededHome('https://skill-new-exit.test');
  const { SkillDetailScreen } = await import('./SkillDetailScreen');
  const screen = await renderScreen(<SkillDetailScreen skillId={null} />);
  const text = `${SKILL_MD}\nNew instructions.`;
  await vi.waitFor(() => expect(screen.findByTestId('skill.draft.header')).not.toBeNull());
  await act(async () => screen.findByType(SkillInstructionsSection).props.draft.onChange(text));
  expect(removal.enabled).toBe(true);
  await act(async () => removal.callback!({ data: { action: { type: 'GO_BACK' } } }));
  expect(modalSpies.alert).toHaveBeenCalled();
  await act(async () => modalSpies.alert.mock.calls.at(-1)![2].find((button: { style?: string }) => button.style === 'cancel').onPress());
  expect(screen.findByType(SkillInstructionsSection).props.draft.text).toBe(text);
  expect(home.boundary.list()).toHaveLength(1);
  await home.dispose();
});

it.each(['confirmed', 'unconfirmed'] as const)('handles the %s editor snapshot on the new skill route', async snapshot => {
  const home = await seededHome(`https://skill-add-${snapshot}.test`);
  const { SkillDetailScreen } = await import('./SkillDetailScreen');
  const { CodeEditor } = await import('@/components/ui/code/editor/CodeEditor');
  const screen = await renderScreen(<SkillDetailScreen skillId={null} />);
  const latestText = `${SKILL_MD}\nMention breaking changes.`;
  try {
    await vi.waitFor(() => expect(screen.findByTestId('skill.draft.header')).not.toBeNull());
    const publishEdit = screen.findByType(CodeEditor).props.onChange;
    await act(async () => publishEdit(SKILL_MD));
    if (snapshot === 'confirmed') skillEditorBoundary.flush.mockImplementationOnce(async () => { publishEdit(latestText); });
    else skillEditorBoundary.flush.mockRejectedValueOnce(new Error('editor_document_snapshot_unconfirmed'));

    await screen.pressByTestIdAsync('skill.draft.add');

    if (snapshot === 'unconfirmed') {
      await vi.waitFor(() => expect(screen.findByTestId('skill.draft.partial')).not.toBeNull());
      expect(home.boundary.list()).toHaveLength(1);
      expect(screen.findByType(CodeEditor).props.readOnly).toBe(false);
      return;
    }
    await vi.waitFor(() => expect(home.boundary.list()).toHaveLength(2));
    const added = home.boundary.list().find(row => row.id !== 'release-notes');
    const body = PromptBundleBodyV1Schema.parse(JSON.parse(home.boundary.readPlainBody(added!.id)!));
    const entry = body.entries.find(entry => entry.path === 'SKILL.md');
    expect(entry?.contentBase64).toBe(encodeBase64(new TextEncoder().encode(latestText)));
  } finally {
    skillEditorBoundary.flush.mockReset();
    await screen.unmount();
    await home.dispose();
  }
});

it('locks the explicit Write document while its create is pending so an acknowledgement cannot discard newer typing', async () => {
  const started = createDeferred<void>(), release = createDeferred<void>();
  const home = await seededHome('https://skill-write-pending.test', async (path, init) => {
    if (path === '/v1/artifacts' && init?.method === 'POST') { started.resolve(); await release.promise; }
    return null;
  });
  const { SkillDetailScreen } = await import('./SkillDetailScreen');
  const { CodeEditor } = await import('@/components/ui/code/editor/CodeEditor');
  const screen = await renderScreen(<SkillDetailScreen skillId={null} />);
  try {
    await vi.waitFor(() => expect(screen.findByTestId('skill.draft.header')).not.toBeNull());
    await act(async () => screen.findByType(SkillInstructionsSection).props.draft.onChange(SKILL_MD));
    await act(async () => { screen.pressByTestId('skill.draft.add'); });
    await started.promise;
    expect(screen.findByType(CodeEditor).props.readOnly).toBe(true);
    await act(async () => screen.findByType(SkillInstructionsSection).props.draft.onChange(`${SKILL_MD}\nNew text.`));
    expect(screen.findByType(SkillInstructionsSection).props.draft.text).toBe(SKILL_MD);
  } finally {
    await act(async () => release.resolve());
    await screen.unmount();
    await home.dispose();
  }
});

async function seededHome(
  origin: string,
  handleRequest?: (path: string, init?: RequestInit) => Promise<Response | null>,
  options: Readonly<{ records?: readonly PromptLibraryRecordV1[]; header?: Record<string, unknown>; text?: string;
    files?: readonly ReturnType<typeof skillTextFile>[];
    handleExternalRequest?: (url: string) => Promise<Response | null> }> = {},
) {
  const catalog = createPromptLibraryCatalogBoundary({ records: options.records });
  const home = await createPlainArtifactHomeFixture(origin, {
    serverFeatures: createRootLayoutFeaturesResponse(),
    handleExternalRequest: options.handleExternalRequest,
    handleRequest: async (path, init) => {
      const intercepted = await handleRequest?.(path, init);
      if (intercepted) return intercepted;
      if (path === '/v2/account/settings/history')
        return Response.json({ snapshots: [] });
      return catalog.handle(path, init);
    },
  });
  const header = PromptBundleArtifactHeaderV1Schema.parse({
    v: 1,
    kind: 'prompt_bundle.v2',
    title: 'release-notes',
    bundleSchemaId: 'skills.skill_md_v1',
    ...options.header,
  });
  const body = PromptBundleBodyV1Schema.parse({
    v: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
    entries: [
      {
        path: 'SKILL.md',
        contentKind: 'utf8',
        contentBase64: encodeBase64(new TextEncoder().encode(options.text ?? SKILL_MD)),
      },
      ...options.files ?? [],
    ],
  });
  const seeded = await home.boundary.handle('/v1/artifacts', {
    method: 'POST',
    body: JSON.stringify({
      id: 'release-notes',
      header: encodePlainArtifactStoredContent(header),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    }),
  });
  expect(seeded?.status).toBe(200);
  // Rows were seeded at the Home boundary; the global Artifact inventory has not synced.
  storage.setState({ isDataReady: true, artifactsLoaded: false });
  return { ...home, catalog };
}

it('reopens Details with Remove for a managed copy after installation and after an external edit', async () => {
  const home = await seededHome('https://managed-skill-details.test');
  const scope = { serverId: home.home.id, accountId: 'artifact-account' };
  const machine = createMachineFixture({ id: 'my-machine', active: true, activeAt: Date.now() });
  storage.getState().applyMachines([machine], true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  storage.getState().markMachineListSettled(scope.serverId);
  const { SkillDetailScreen } = await import('./SkillDetailScreen');
  const path = '/home/me/.agents/skills/release-notes';

  try {
    const { prepareWarmCacheEncryptionKey } = await import('@/sync/domains/state/warmCacheEncryptionKey');
    const { loadFoundWarmCacheEntry } = await import('@/sync/domains/state/warmCachePersistence');
    await prepareWarmCacheEncryptionKey();
    for (const variant of ['fresh', 'edited'] as const) {
      machineRpc.mockReset().mockImplementation(async ({ method }) => {
        if (method === 'skills.machine.uninstall') {
          return { ok: false, errorCode: 'externally_modified', error: 'externally_modified' };
        }
        if (method !== 'skills.found.list') throw new Error(`Unexpected Machine RPC ${method}`);
        return { scannedAt: Date.now(), roots: [], items: [{
          name: 'release-notes', description: null, path, digest: variant, agents: ['codex'], scope: 'user',
          inLibrary: null, masksLibrary: false, happierInstalled: variant !== 'edited',
          managedSkillId: 'release-notes', pluginOwned: null,
        }] };
      });
      modalSpies.confirm.mockReset().mockResolvedValue(false);
      if (variant === 'edited') modalSpies.confirm.mockResolvedValueOnce(true);
      const screen = await renderScreen(<SkillDetailScreen skillId="release-notes" />);
      try {
        await vi.waitFor(() => expect(screen.findByTestId('skill.detail.details:header')).not.toBeNull());
        await screen.pressByTestIdAsync('skill.detail.details:header');
        await vi.waitFor(() => expect(machineRpc).toHaveBeenCalledWith(
          expect.objectContaining({ method: 'skills.found.list', payload: { machineId: machine.id } }),
        ));
        await vi.waitFor(() => {
          const entry = loadFoundWarmCacheEntry(scope.serverId, scope.accountId, 'skill', machine.id);
          expect(entry?.kind === 'skill' ? entry.result.items[0]?.digest : undefined).toBe(variant);
          expect(screen.findByTestId(`skill.detail.details:receipt:${machine.id}`)).not.toBeNull();
          expect(screen.findByTestId(`skill.detail.details:toggle:${machine.id}`)?.props.accessibilityState?.disabled).toBe(false);
        });
        await screen.pressByTestIdAsync(`skill.detail.details:toggle:${machine.id}`);
        await vi.waitFor(() => expect(modalSpies.confirm).toHaveBeenCalledTimes(variant === 'edited' ? 2 : 1));
        const uninstallCalls = machineRpc.mock.calls.filter(([request]) => request.method === 'skills.machine.uninstall');
        expect(uninstallCalls.map(([request]) => request.payload)).toEqual(variant === 'edited'
          ? [{ machineId: machine.id, skillId: 'release-notes' }]
          : []);
      } finally {
        await screen.unmount();
      }
    }
  } finally {
    machineRpc.mockReset();
    modalSpies.confirm.mockReset().mockResolvedValue(false);
    await home.dispose();
  }
});

describe('SkillDetailScreen instructions autosave', () => {
  it('preserves a file read refusal as a typed error', async () => {
    const home = await seededHome('https://skill-file-refusal.test');
    const detail = await renderHook(() => useSkillDetail('release-notes'));
    try {
      await vi.waitFor(() => expect(detail.getCurrent().status).toBe('ready'));
      await expect(detail.getCurrent().readLatest('missing.md')).rejects.toMatchObject({ code: 'not_found' });
    } finally {
      await detail.unmount(); await home.dispose();
    }
  });

  it('deletes a newly written Skill on the first attempt after changing its reach', async () => {
    const home = await seededHome('https://skill-first-delete.test');
    const author = await renderHook(() => useMountedActionExecution(home.home.id));
    let detail: Awaited<ReturnType<typeof renderHook<ReturnType<typeof useSkillDetail>>>> | undefined;
    try {
      await vi.waitFor(() => expect(author.getCurrent().ready).toBe(true));
      const result = await author.getCurrent().execute('skills.create', {
        name: 'release-notes', files: [skillTextFile('SKILL.md', SKILL_MD)],
      });
      const created = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.create'].parse(result.ok ? result.result : null);
      detail = await renderHook(() => useSkillDetail(created.skillId));
      await vi.waitFor(() => expect(detail!.getCurrent().status).toBe('ready'));
      const reach = await renderHook(() => useReachRules('skill', created.skillId));
      try {
        await vi.waitFor(() => expect(reach.getCurrent().status).toBe('ready'));
        for (const rules of [
          [{ target: { t: 'allMachines' as const }, enabled: true }],
          [{ target: { t: 'allMachines' as const }, enabled: false }],
          [{ target: { t: 'allMachines' as const }, enabled: false },
            { target: { t: 'machine' as const, machineId: 'b71f24d9-1ae1-40c8-b61e-932184189daf' }, enabled: true }],
        ]) {
          await act(async () => {
            expect(await reach.getCurrent().change({ kind: 'replace', rules })).toEqual({ ok: true });
          });
        }
      } finally { await reach.unmount(); }
      modalSpies.confirm.mockResolvedValue(true);
      await act(async () => {
        expect(await detail!.getCurrent().remove()).toBe(true);
      });
      expect(home.boundary.read(created.skillId)).toBeNull();
    } finally {
      modalSpies.confirm.mockReset().mockResolvedValue(false);
      await detail?.unmount(); await author.unmount(); await home.dispose();
    }
  });
  it('deletes with its acknowledged save revision before React commits the save', async () => {
    const home = await seededHome('https://skill-save-delete.test');
    const detail = await renderHook(() => useSkillDetail('release-notes'));
    try {
      await vi.waitFor(() => expect(detail.getCurrent().status).toBe('ready'));
      modalSpies.confirm.mockResolvedValue(true);
      await act(async () => {
        expect(await detail.getCurrent().update({ files: [{ kind: 'upsert', file: skillTextFile('SKILL.md', `${SKILL_MD}Saved.\n`) }] })).toMatchObject({ ok: true });
        expect(await detail.getCurrent().remove()).toBe(true);
      });
      expect(home.boundary.read('release-notes')).toBeNull();
    } finally {
      modalSpies.confirm.mockReset().mockResolvedValue(false);
      await detail.unmount(); await home.dispose();
    }
  });
  it('asks the person to review the current Skill after a stale delete', async () => {
    const home = await seededHome('https://skill-delete-refusal.test', async (path, init) =>
      init?.method === 'DELETE' && path.startsWith('/v1/artifacts/release-notes/')
        ? Response.json({ error: 'version_mismatch' }, { status: 409 }) : null);
    const { SkillDetailScreen } = await import('./SkillDetailScreen');
    const screen = await renderScreen(<SkillDetailScreen skillId="release-notes" />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('skill.detail.remove')).not.toBeNull());
      modalSpies.alert.mockClear();
      modalSpies.confirm.mockResolvedValue(true);
      await screen.pressByTestIdAsync('skill.detail.remove');
      await vi.waitFor(() => expect(modalSpies.alert).toHaveBeenCalledWith(t('common.error'), t('approvals.conflictFailure')));
      expect(home.boundary.read('release-notes')).not.toBeNull();
    } finally {
      modalSpies.confirm.mockReset().mockResolvedValue(false);
      await screen.unmount(); await home.dispose();
    }
  });
  it.each(['done', 'preview'] as const)('keeps the skill editor and draft when %s cannot confirm its snapshot', async target => {
    const home = await seededHome(`https://skill-unconfirmed-${target}.test`);
    function Instructions() {
      const detail = useSkillDetail('release-notes');
      // The section receives an already loaded body in the real detail page. Keep that input
      // explicit here: this test exercises the native flush, not asynchronous library discovery.
      return <ItemList><SkillInstructionsSection skillId="release-notes" skillMd={SKILL_MD} readOnly={false}
        onSave={text => detail.update({ files: [{ kind: 'upsert', file: skillTextFile('SKILL.md', text) }] })}
        onDirtyChange={detail.setHold} readTheirs={async () => {
          const latest = await detail.readLatest();
          return latest ? { text: latest.skillMd, read: latest, adopt: () => detail.adopt(latest) } : null;
        }} testID="instructions" /></ItemList>;
    }
    const screen = await renderScreen(<Instructions />);
    try {
      expect(screen.findByTestId('instructions:edit')).not.toBeNull();
      await screen.pressByTestIdAsync('instructions:edit');
      expect(screen.findByTestId('instructions:editor')).not.toBeNull();
      modalSpies.alert.mockClear();
      skillEditorBoundary.flush.mockRejectedValueOnce(new Error('snapshot_unconfirmed'));
      if (target === 'done') await screen.pressByTestIdAsync('instructions:done');
      else {
        const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
        await act(async () => { screen.findByType(SegmentedTabBar).props.onSelectTab('preview'); });
      }
      await vi.waitFor(() => {
        if (target === 'done') expect(screen.findByTestId('instructions:retry')).not.toBeNull();
        else expect(modalSpies.alert).toHaveBeenCalled();
      });
      expect(screen.findByTestId('instructions:editor')).not.toBeNull();
      expect(screen.findAllByTestId('instructions:preview')).toHaveLength(0);
    } finally { await screen.unmount(); await home.dispose(); }
  });

  it('keeps the draft Off choice through the mounted create Action, stored rules and library projection', async () => {
    const home = await seededHome('https://skill-draft-off.test');
    const draft = await renderHook(() => ({ reach: useDraftReachRules('skill'), action: useMountedActionExecution(home.home.id) }));
    try {
      await vi.waitFor(() => expect(draft.getCurrent().action.ready).toBe(true));
      await act(async () => {
        await draft.getCurrent().reach.onChange({ kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: false }] });
      });
      expect(draft.getCurrent().reach.rules.map(rule => rule.enabled)).toEqual([false]);
      const created = await draft.getCurrent().action.execute('skills.create', {
        name: 'release-notes', files: [skillTextFile('SKILL.md', SKILL_MD)], where: draft.getCurrent().reach.where,
      });
      expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
      const receipt = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.create'].parse(created.ok ? created.result : null);
      expect(receipt.incomplete).toBeUndefined();
      const record = home.catalog.read('skill-rules');
      if (record.key !== 'skill-rules') throw new Error('Expected skill rules');
      expect(record.value.rules.filter(rule => rule.skillId === receipt.skillId)).toMatchObject([{ enabled: false }]);
      const listed = await draft.getCurrent().action.execute('skills.list', {});
      const library = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.list'].parse(listed.ok ? listed.result : null);
      expect(library.items.find(item => item.skillId === receipt.skillId)?.rules).toMatchObject([{ enabled: false }]);
    } finally { await draft.unmount(); await home.dispose(); }
  });

  it('sends a corrected autosave once and saves the newest text typed while it is pending', async () => {
    vi.useFakeTimers();
    const refused = `${SKILL_MD}A`;
    const corrected = `${SKILL_MD}AB`;
    const newest = `${SKILL_MD}ABCD`;
    const acknowledgeCorrection = createDeferred<void>();
    const onSave = vi.fn(async (text: string) => {
      if (text === refused) return { ok: false as const, code: 'save_failed' };
      if (text === corrected) await acknowledgeCorrection.promise;
      return { ok: true as const, revision: text === corrected ? 'r2' : 'r3' };
    });
    const hook = await renderHook(() => useSkillTextAutosave({ saved: SKILL_MD, onSave }));
    const pauseAfterTyping = (text: string, elapsed: number) => act(async () => {
      hook.getCurrent().setText(text);
      await vi.advanceTimersByTimeAsync(elapsed);
    });
    try {
      await pauseAfterTyping(refused, 3200);
      expect(onSave.mock.calls).toEqual([[refused]]);
      await pauseAfterTyping(corrected, 800);
      await pauseAfterTyping(`${corrected}C`, 800);
      await pauseAfterTyping(newest, 800);
      expect(onSave.mock.calls).toEqual([[refused], [corrected]]);
      await act(async () => {
        acknowledgeCorrection.resolve();
        await vi.advanceTimersByTimeAsync(3200);
      });
      expect(onSave.mock.calls).toEqual([[refused], [corrected], [newest]]);
      expect(hook.getCurrent().saveState.kind).toBe('saved');
    } finally {
      acknowledgeCorrection.resolve();
      await hook.unmount();
    }
  });

  it('saves once per pause with the newest text, and a revision conflict keeps the text and stops saving', async () => {
    vi.useFakeTimers();
    const saves: string[] = [];
    let answer: { ok: true; revision: string } | { ok: false; code: string } = {
      ok: true,
      revision: 'r2',
    };
    const onSave = vi.fn(async (text: string) => {
      saves.push(text);
      return answer;
    });
    const hook = await renderHook(() =>
      useSkillTextAutosave({ saved: SKILL_MD, onSave }),
    );
    try {
      await act(async () => {
        hook.getCurrent().setText(`${SKILL_MD}a`);
        hook.getCurrent().setText(`${SKILL_MD}ab`);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(saves).toEqual([]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(saves).toEqual([`${SKILL_MD}ab`]);
      expect(hook.getCurrent().saveState.kind).toBe('saved');

      answer = { ok: false, code: 'revision_conflict' };
      await act(async () => {
        hook.getCurrent().setText(`${SKILL_MD}abc`);
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(hook.getCurrent().saveState.kind).toBe('conflict');
      expect(hook.getCurrent().text).toBe(`${SKILL_MD}abc`);
      await act(async () => {
        hook.getCurrent().setText(`${SKILL_MD}abcd`);
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(saves).toEqual([`${SKILL_MD}ab`, `${SKILL_MD}abc`]);
      expect(hook.getCurrent().text).toBe(`${SKILL_MD}abcd`);
    } finally {
      await hook.unmount();
    }
  });
});

describe('SkillDetailScreen over the real skills Actions', () => {
  const instructions = 'skill.detail.instructions';
  const fileRow = (path: string) => `skill.detail.files:file:${path}`;
  const fileEditor = (path: string) => `skill.detail.files:editor:${path}`;
  const firstFile = 'checklist.md';
  const secondFile = 'examples.md';
  const files = [skillTextFile(firstFile, 'Checklist.'), skillTextFile(secondFile, 'Examples.')];
  const isSkillWrite = (path: string, init?: RequestInit) =>
    path === '/v1/artifacts/release-notes' && init?.method === 'POST';
  const readStoredText = (home: Awaited<ReturnType<typeof seededHome>>, path: string) => {
    const body = PromptBundleBodyV1Schema.parse(JSON.parse(home.boundary.readPlainBody('release-notes')!));
    return readSkillText(body.entries.find(entry => entry.path === path)!.contentBase64);
  };
  async function renderSavedSkill() {
    const { SkillDetailScreen } = await import('./SkillDetailScreen');
    const screen = await renderScreen(<SkillDetailScreen skillId="release-notes" />);
    await vi.waitFor(() => expect(screen.findByTestId(`${instructions}:edit`)).not.toBeNull());
    return screen;
  }

  it.each(['instructions', 'file'] as const)('keeps refused %s open and editable and lets Retry save', async target => {
    let refused = false;
    const home = await seededHome(`https://skill-retry-${target}.test`, async (path, init) =>
      refused && isSkillWrite(path, init)
        ? Response.json({ error: 'operation_failed' }, { status: 403 }) : null, { files });
    const screen = await renderSavedSkill();
    const isFile = target === 'file';
    const id = isFile ? fileEditor(firstFile) : instructions;
    const editor = () => screen.findHostByTestId('skill.test.editor')!;
    const original = isFile ? 'Checklist.' : SKILL_MD;
    const action = isFile ? fileRow(firstFile) : `${id}:done`;
    try {
      await screen.pressByTestIdAsync(isFile ? fileRow(firstFile) : `${id}:edit`);
      await vi.waitFor(() => expect(editor()?.props.value).toBe(original));
      refused = true;
      await act(async () => editor().props.onChangeText(`${original}A`));
      await screen.pressByTestIdAsync(action);
      await vi.waitFor(() => expect(screen.findByTestId(`${id}:retry`)).not.toBeNull());
      expect(editor().props.value).toBe(`${original}A`);
      expect(editor().props.readOnly).toBe(false);
      const newest = `${original}AB`;
      await act(async () => editor().props.onChangeText(newest));
      refused = false;
      await screen.pressByTestIdAsync(`${id}:retry`);
      await vi.waitFor(() => expect(readStoredText(home, isFile ? firstFile : 'SKILL.md')).toBe(newest));
    } finally { await screen.unmount(); await home.dispose(); }
  });

  it.each([
    ['instructions', 'keepMine', false],
    ['file', 'keepMine', false],
    ['instructions', 'keepMine', true],
    ['file', 'takeTheirs', true],
  ] as const)('resolves the %s conflict with %s and a newer revision present: %s', async (target, choice, newer) => {
    const home = await seededHome(`https://skill-close-conflict-${target}-${choice}-${newer}.test`, undefined, { files });
    const screen = await renderSavedSkill();
    const isFile = target === 'file';
    const path = isFile ? firstFile : 'SKILL.md';
    const id = isFile ? fileEditor(path) : instructions;
    const mine = `${isFile ? 'Checklist.' : SKILL_MD} Mine.`;
    const theirs = `${isFile ? 'Checklist.' : SKILL_MD} Theirs.`;
    const otherDevice = await renderHook(() => useSkillDetail('release-notes'));
    try {
      await screen.pressByTestIdAsync(isFile ? fileRow(path) : `${id}:edit`);
      const editor = () => screen.findHostByTestId('skill.test.editor')!;
      await vi.waitFor(() => expect(editor()).not.toBeNull());
      await vi.waitFor(() => expect(otherDevice.getCurrent().status).toBe('ready'));
      await act(async () => editor().props.onChangeText(mine));
      await act(async () => {
        expect(await otherDevice.getCurrent().update({ files: [{ kind: 'upsert', file: skillTextFile(path, theirs) }] }))
          .toMatchObject({ ok: true });
      });
      await screen.pressByTestIdAsync(isFile ? fileRow(path) : `${id}:done`);
      await vi.waitFor(() => expect(screen.findByTestId(`${id}:reviewBoth`)).not.toBeNull());
      expect(editor().props.value).toBe(mine);
      await screen.pressByTestIdAsync(`${id}:reviewBoth`);
      const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
      await vi.waitFor(() => expect(screen.findByType(DiffViewer).props).toMatchObject({ oldText: theirs, newText: mine }));
      if (newer) {
        const unseen = `${theirs} Saved again.`;
        await act(async () => {
          expect(await otherDevice.getCurrent().update({ files: [{ kind: 'upsert', file: skillTextFile(path, unseen) }] }))
            .toMatchObject({ ok: true });
        });
        expect(screen.findByType(DiffViewer).props.oldText).toBe(theirs);
        await screen.pressByTestIdAsync(`${id}:${choice}`);
        await vi.waitFor(() => expect(screen.findByTestId(`${id}:conflict`)).not.toBeNull());
        expect(readStoredText(home, path)).toBe(unseen);
        expect(editor().props.value).toBe(mine);
        await screen.pressByTestIdAsync(`${id}:reviewBoth`);
        await vi.waitFor(() => expect(screen.findByType(DiffViewer).props).toMatchObject({ oldText: unseen, newText: mine }));
        await screen.pressByTestIdAsync(`${id}:${choice}`);
        const resolved = choice === 'keepMine' ? mine : unseen;
        await vi.waitFor(() => expect(screen.findByTestId(`${id}:conflict`)).toBeNull());
        expect(readStoredText(home, path)).toBe(resolved);
        expect(editor().props.value).toBe(resolved);
      } else {
        await screen.pressByTestIdAsync(`${id}:${choice}`);
        await vi.waitFor(() => expect(readStoredText(home, path)).toBe(mine));
      }
    } finally { await otherDevice.unmount(); await screen.unmount(); await home.dispose(); }
  });

  it('offers to open an existing folded script instead of replacing its bytes or mode on Add', async () => {
    const path = 'scripts/run.sh';
    const script = skillTextFile(path, '#!/bin/sh\necho ready\n', 0o755);
    const folded = Array.from({ length: 40 }, (_, index) => skillTextFile(`notes/${index}.md`, 'Notes'));
    const home = await seededHome('https://skill-add-existing.test', undefined, { files: [...folded, script] });
    const screen = await renderSavedSkill();
    const { Modal } = await import('@/modal');
    const readScript = () => PromptBundleBodyV1Schema.parse(JSON.parse(home.boundary.readPlainBody('release-notes')!))
      .entries.find(entry => entry.path === path);
    try {
      expect(screen.findByTestId('skill.detail.files:more')).not.toBeNull();
      expect(screen.findByTestId(fileRow(path))).toBeNull();
      const offer = createDeferred<boolean>();
      modalSpies.confirm.mockReturnValueOnce(offer.promise);
      vi.mocked(Modal.prompt).mockResolvedValueOnce(`  ${path}  `);
      await screen.pressByTestIdAsync('skill.detail.files:add');
      expect(readScript()).toEqual(script);
      await vi.waitFor(() => expect(modalSpies.confirm).toHaveBeenCalledWith(
        expect.stringContaining('exists'), expect.stringContaining(path), expect.objectContaining({ confirmText: t('common.open') }),
      ));
      await act(async () => offer.resolve(true));
      const editor = () => screen.findHostByTestId('skill.test.editor')!;
      await vi.waitFor(() => expect(editor()?.props.value).toBe(readSkillText(script.contentBase64)));
      const edited = '#!/bin/sh\necho edited\n';
      await act(async () => editor().props.onChangeText(edited));
      await screen.pressByTestIdAsync(fileRow(path));
      await vi.waitFor(() => expect(readScript()).toEqual(skillTextFile(path, edited, 0o755)));
    } finally { await screen.unmount(); await home.dispose(); }
  });

  it.each(['collapse', 'switch', 'add', 'remove'] as const)('settles the active file before %s changes the disclosure', async action => {
    const home = await seededHome(`https://skill-file-${action}.test`, undefined, { files });
    const screen = await renderSavedSkill();
    const { Modal } = await import('@/modal');
    const editor = () => screen.findHostByTestId('skill.test.editor')!;
    const newest = 'Checklist. Z';
    const next = action === 'switch' ? secondFile : 'new.md';
    try {
      await screen.pressByTestIdAsync(fileRow(firstFile));
      await vi.waitFor(() => expect(editor()?.props.value).toBe('Checklist.'));
      if (action === 'collapse') {
        // The native editor still holds the last typed text when the row is tapped.
        skillEditorBoundary.flush.mockImplementationOnce(async () => editor().props.onChangeText(newest));
      } else {
        await act(async () => editor().props.onChangeText(newest));
      }
      switch (action) {
        case 'collapse':
          await screen.pressByTestIdAsync(fileRow(firstFile));
          await vi.waitFor(() => expect(editor()).toBeNull());
          break;
        case 'switch':
          await screen.pressByTestIdAsync(fileRow(secondFile));
          await vi.waitFor(() => expect(editor()?.props.value).toBe('Examples.'));
          break;
        case 'add':
          vi.mocked(Modal.prompt).mockResolvedValueOnce(next);
          await screen.pressByTestIdAsync('skill.detail.files:add');
          await vi.waitFor(() => expect(screen.findByTestId(fileEditor(next))).not.toBeNull());
          break;
        case 'remove': {
          modalSpies.confirm.mockResolvedValueOnce(true);
          const { ItemRowActions } = await import('@/components/ui/lists/ItemRowActions');
          const actions = screen.findAllByType(ItemRowActions).find(row => row.props.title === secondFile);
          await act(async () => actions!.props.actions[0].onPress());
          await vi.waitFor(() => expect(screen.findByTestId(fileRow(secondFile))).toBeNull());
          break;
        }
      }
      expect(readStoredText(home, firstFile)).toBe(newest);
      if (action !== 'remove') {
        expect(readStoredText(home, secondFile)).toBe('Examples.');
        await screen.pressByTestIdAsync(fileRow(firstFile));
        await vi.waitFor(() => expect(editor()?.props.value).toBe(newest));
      }
    } finally {
      skillEditorBoundary.flush.mockReset();
      await screen.unmount(); await home.dispose();
    }
  });

  it.each(['Skill', 'file'] as const)('removes the %s although its text could not be saved', async target => {
    // Collapsing tries to save once, removing once more; the removal of the file is the third write.
    let refusals = target === 'file' ? 2 : Infinity;
    const home = await seededHome(`https://skill-refused-remove-${target.toLowerCase()}.test`, async (path, init) => {
      if (!isSkillWrite(path, init) || refusals === 0) return null;
      refusals -= 1;
      return Response.json({ error: 'operation_failed' }, { status: 403 });
    }, { files });
    const screen = await renderSavedSkill();
    try {
      expect(removal.enabled).toBe(false);
      await screen.pressByTestIdAsync(fileRow(firstFile));
      const editor = () => screen.findHostByTestId('skill.test.editor');
      await vi.waitFor(() => expect(editor()).not.toBeNull());
      expect(removal.enabled).toBe(true);
      await act(async () => editor()!.props.onChangeText('Not stored.'));
      await screen.pressByTestIdAsync(fileRow(firstFile));
      await vi.waitFor(() => expect(screen.findByTestId(`${fileEditor(firstFile)}:retry`)).not.toBeNull());
      modalSpies.confirm.mockResolvedValue(true);
      if (target === 'Skill') {
        await screen.pressByTestIdAsync('skill.detail.remove');
        await vi.waitFor(() => expect(home.boundary.read('release-notes')).toBeNull());
      } else {
        const { ItemRowActions } = await import('@/components/ui/lists/ItemRowActions');
        const actions = screen.findAllByType(ItemRowActions).find(row => row.props.title === firstFile);
        await act(async () => actions!.props.actions[0].onPress());
        await vi.waitFor(() => expect(screen.findByTestId(fileRow(firstFile))).toBeNull());
      }
    } finally {
      modalSpies.confirm.mockReset().mockResolvedValue(false);
      await screen.unmount(); await home.dispose();
    }
  });

  it('keeps what is typed in the open file while an added file is being stored', async () => {
    const held = createDeferred<void>();
    let writes = 0;
    const home = await seededHome('https://skill-add-held.test', async (path, init) => {
      if (isSkillWrite(path, init) && (writes += 1) === 1) await held.promise;
      return null;
    }, { files });
    const screen = await renderSavedSkill();
    const { Modal } = await import('@/modal');
    const editor = () => screen.findHostByTestId('skill.test.editor')!;
    const state = `${fileEditor(firstFile)}:saveState`;
    try {
      await screen.pressByTestIdAsync(fileRow(firstFile));
      await vi.waitFor(() => expect(editor()?.props.value).toBe('Checklist.'));
      const text = () => screen.getTextContent(screen.findByTestId(state)!);
      expect(text()).toContain(t('capabilities.skillDetail.instructions.saved'));
      vi.mocked(Modal.prompt).mockResolvedValueOnce('new.md');
      await act(async () => { screen.pressByTestId('skill.detail.files:add'); });
      await vi.waitFor(() => expect(writes).toBe(1));
      await act(async () => editor().props.onChangeText('Checklist. Typed meanwhile.'));
      expect(text()).not.toContain(t('capabilities.skillDetail.instructions.saved'));
      await act(async () => held.resolve());
      await vi.waitFor(() => expect(screen.findByTestId(fileEditor('new.md'))).not.toBeNull());
      expect(readStoredText(home, firstFile)).toBe('Checklist. Typed meanwhile.');
    } finally { held.resolve(); await screen.unmount(); await home.dispose(); }
  });

  it('leaves after another device removed the file that was being edited', async () => {
    const home = await seededHome('https://skill-file-gone.test', undefined, { files });
    const screen = await renderSavedSkill();
    const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
    const otherDevice = await renderHook(() => useSkillDetail('release-notes'));
    const editor = (value: string) => screen.findAllByTestId('skill.test.editor').find(node => node.props.value === value);
    const leave = vi.fn();
    try {
      await screen.pressByTestIdAsync(`${instructions}:edit`);
      await screen.pressByTestIdAsync(fileRow(firstFile));
      await vi.waitFor(() => expect(editor('Checklist.')).toBeDefined());
      await vi.waitFor(() => expect(otherDevice.getCurrent().status).toBe('ready'));
      await act(async () => {
        editor(SKILL_MD)!.props.onChangeText(`${SKILL_MD} Mine.`);
        editor('Checklist.')!.props.onChangeText('Checklist. Mine.');
      });
      await act(async () => {
        expect(await otherDevice.getCurrent().update({ files: [{ kind: 'remove', path: firstFile }] })).toMatchObject({ ok: true });
      });
      await screen.pressByTestIdAsync(`${instructions}:done`);
      await vi.waitFor(() => expect(screen.findByTestId(`${instructions}:reviewBoth`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${instructions}:reviewBoth`);
      await vi.waitFor(() => expect(screen.findByTestId(`${instructions}:takeTheirs`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${instructions}:takeTheirs`);
      await vi.waitFor(() => expect(screen.findByTestId(fileRow(firstFile))).toBeNull());
      await act(async () => { void runGuardedNavigation(leave); });
      await vi.waitFor(() => expect(leave).toHaveBeenCalledOnce());
    } finally { await otherDevice.unmount(); await screen.unmount(); await home.dispose(); }
  });

  it('stores the last instructions once after repeated Done during a slow save with a dirty file', async () => {
    const first = createDeferred<void>();
    const revisions: unknown[] = [];
    const home = await seededHome('https://skill-two-editors.test', async (path, init) => {
      if (isSkillWrite(path, init) && typeof init?.body === 'string') {
        revisions.push(JSON.parse(init.body).expectedBodyVersion);
        if (revisions.length === 1) await first.promise;
      }
      return null;
    }, { files });
    const screen = await renderSavedSkill();
    const editor = (value: string) => screen.findAllByTestId('skill.test.editor').find(node => node.props.value === value);
    const newestInstructions = `${SKILL_MD}B`;
    const newestFile = 'Updated checklist.';
    try {
      await screen.pressByTestIdAsync(`${instructions}:edit`);
      await screen.pressByTestIdAsync(fileRow(firstFile));
      await vi.waitFor(() => expect(editor('Checklist.')).toBeDefined());
      await act(async () => editor(SKILL_MD)!.props.onChangeText(`${SKILL_MD}A`));
      await vi.waitFor(() => expect(revisions).toEqual([1]), { timeout: 2500 });
      await act(async () => {
        editor(`${SKILL_MD}A`)!.props.onChangeText(newestInstructions);
        editor('Checklist.')!.props.onChangeText(newestFile);
        screen.pressByTestId(`${instructions}:done`);
        screen.pressByTestId(`${instructions}:done`);
        screen.pressByTestId(fileRow(firstFile));
      });
      await vi.waitFor(() => expect(screen.findByTestId(`${fileEditor(firstFile)}:saveState`)).not.toBeNull());
      expect(revisions).toEqual([1]);
      expect(screen.findByTestId(`${instructions}:editor`)).not.toBeNull();
      await act(async () => first.resolve());
      await vi.waitFor(() => {
        expect(screen.findByTestId(`${instructions}:edit`)).not.toBeNull();
        expect(editor(newestFile)).toBeUndefined();
        expect(readStoredText(home, 'SKILL.md')).toBe(newestInstructions);
        expect(readStoredText(home, firstFile)).toBe(newestFile);
      });
      expect(revisions).toEqual([1, 2, 3]);
      await screen.pressByTestIdAsync(`${instructions}:edit`);
      expect(editor(newestInstructions)).toBeDefined();
    } finally { first.resolve(); await screen.unmount(); await home.dispose(); }
  });

  it.each(['rail', 'Back', 'tab close'] as const)('stores fresh instructions before %s continues without a question', async departure => {
    const home = await seededHome(`https://skill-exit-${departure === 'tab close' ? 'tab' : departure.toLowerCase()}.test`);
    const { SkillDetailScreen } = await import('./SkillDetailScreen');
    const { SkillsRail } = await import('../SkillsRail');
    const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
    const { prepareMountedTabClose } = await import('@/utils/navigation/runGuardedNavigation');
    const pathname = '/settings/skills/release-notes';
    const content = <SkillDetailScreen skillId="release-notes" />;
    const screen = await renderScreen(departure === 'Back' ? content :
      <DestinationInstanceContext.Provider value={{
        tabId: 'skill-tab', ref: { kind: 'settings', params: { pageId: 'skills/release-notes' } }, pathname, focused: true, visible: true,
        isFocused: () => true, navigation,
      }}>
        {departure === 'rail' ? <SkillsRail variant="rail" /> : null}
        {content}
      </DestinationInstanceContext.Provider>);
    const newest = `${SKILL_MD}Last letter.`;
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${instructions}:edit`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${instructions}:edit`);
      const type = screen.findHostByTestId('skill.test.editor')!.props.onChangeText;
      modalSpies.alert.mockClear();
      navigation.dispatch.mockClear();
      navigation.replace.mockClear();
      if (departure === 'tab close') skillEditorBoundary.flush.mockImplementationOnce(async () => type(newest));
      else await act(async () => type(newest));
      if (departure === 'Back') {
        expect(removal.enabled).toBe(true);
        await act(async () => removal.callback!({ data: { action: { type: 'GO_BACK' } } }));
        await vi.waitFor(() => expect(navigation.dispatch).toHaveBeenCalledWith({ type: 'GO_BACK' }));
      } else if (departure === 'rail') {
        await screen.pressByTestIdAsync('skills.rail.all');
        await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/settings/skills'));
      } else {
        await act(async () => expect(await prepareMountedTabClose('skill-tab')).toBe(true));
      }
      expect(readStoredText(home, 'SKILL.md')).toBe(newest);
      expect(modalSpies.alert).not.toHaveBeenCalled();
    } finally { skillEditorBoundary.flush.mockReset(); await screen.unmount(); await home.dispose(); }
  });

  it('offers Save, Discard and Keep editing on a refused departure', async () => {
    const home = await seededHome('https://skill-exit-refused.test', async (path, init) =>
      isSkillWrite(path, init) ? Response.json({ error: 'operation_failed' }, { status: 403 }) : null, { files });
    const screen = await renderSavedSkill();
    const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
    const leave = vi.fn();
    const newest = 'Edits that could not be saved.';
    try {
      await screen.pressByTestIdAsync(fileRow(firstFile));
      const editor = () => screen.findHostByTestId('skill.test.editor')!;
      await vi.waitFor(() => expect(editor()).not.toBeNull());
      await act(async () => editor().props.onChangeText(newest));
      const request = async (choice: string) => {
        modalSpies.alert.mockClear();
        await act(async () => { void runGuardedNavigation(leave); });
        await vi.waitFor(() => expect(modalSpies.alert).toHaveBeenCalled());
        const buttons = modalSpies.alert.mock.lastCall![2];
        expect(buttons.map((button: { text: string }) => button.text)).toEqual([
          t('common.discard'), t('common.save'), t('common.keepEditing'),
        ]);
        await act(async () => buttons.find((button: { text: string }) => button.text === choice).onPress());
      };
      await request(t('common.keepEditing'));
      expect(leave).not.toHaveBeenCalled();
      expect(editor().props.value).toBe(newest);
      await request(t('common.discard'));
      expect(leave).toHaveBeenCalledOnce();
      expect(readStoredText(home, firstFile)).toBe('Checklist.');
    } finally { await screen.unmount(); await home.dispose(); }
  });

  it('settles a file removed by another device as an error instead of binary content', async () => {
    const home = await seededHome('https://skill-file-removed.test', undefined, {
      files: [skillTextFile('checklist.md', 'Check it.')],
    });
    const { SkillDetailScreen } = await import('./SkillDetailScreen');
    const screen = await renderScreen(<SkillDetailScreen skillId="release-notes" />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('skill.detail.files:file:checklist.md')).not.toBeNull());
      // Another device committed a bundle without that file after this page's inventory read.
      const stored = home.boundary.read('release-notes')!;
      if (stored.bodyVersion === undefined) throw new Error('The skill must have a body revision');
      home.boundary.replaceStoredRow({ ...stored, bodyVersion: stored.bodyVersion + 1,
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(PromptBundleBodyV1Schema.parse({
          v: 1, createdAtMs: 1, updatedAtMs: 2, entries: [skillTextFile('SKILL.md', SKILL_MD)],
        })) }),
      });
      await screen.pressByTestIdAsync('skill.detail.files:file:checklist.md');
      await vi.waitFor(() => expect(screen.findHostByTestId('skill.detail.files:editor:checklist.md:error-details-toggle'), screen.getTextContent()).not.toBeNull());
      await screen.pressByTestIdAsync('skill.detail.files:editor:checklist.md:error-details-toggle');
      const text = screen.getTextContent();
      expect(text).toContain('not_found');
      expect(text).not.toContain(t('capabilities.skillDetail.files.loading'));
      expect(text).not.toContain(t('capabilities.skillDetail.files.binary'));
    } finally {
      await screen.unmount(); await home.dispose();
    }
  });

  it('keeps actual binary files classified as binary', async () => {
    const home = await seededHome('https://skill-file-binary.test', undefined, {
      files: [{ path: 'note.bin', contentKind: 'binary', contentBase64: 'AA==' }],
    });
    const { SkillDetailScreen } = await import('./SkillDetailScreen');
    const screen = await renderScreen(<SkillDetailScreen skillId="release-notes" />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('skill.detail.files:file:note.bin')).not.toBeNull());
      await screen.pressByTestIdAsync('skill.detail.files:file:note.bin');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('capabilities.skillDetail.files.binary')));
    } finally {
      await screen.unmount(); await home.dispose();
    }
  });

  it.each(['keepMine', 'takeTheirs'] as const)('retains dirty instructions and outside-reference warnings through width/focus changes, then resolves %s against the current revision', async choice => {
    const original = `${SKILL_MD}\nRead [the checklist](../../shared/checklist.md).\n`;
    const mine = `${original}\nMy unsaved instructions.\n`;
    const theirs = `${original}\nAnother device's instructions.\n`;
    const home = await seededHome(`https://skill-editor-continuity-${choice.toLowerCase()}.test`, undefined, {
      text: original, header: { skillLock: { provenance: { kind: 'upload', importedAt: 1 }, updatePolicy: 'manual' } },
    });
    const { SkillDetailScreen } = await import('./SkillDetailScreen');
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const { Dimensions } = await import('react-native');
    const windowSize = Dimensions.get('window');
    const dimensions = vi.spyOn(Dimensions, 'get');
    const view = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
      <SkillDetailScreen skillId="release-notes" />
    </PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(view(true));
    const otherDevice = await renderHook(() => useSkillDetail('release-notes'));
    const editor = () => screen.findHostByTestId('skill.test.editor')!;
    try {
      await vi.waitFor(() => expect(screen.findByTestId('skill.detail.instructions:edit')).not.toBeNull());
      await vi.waitFor(() => expect(otherDevice.getCurrent().status).toBe('ready'));
      await screen.pressByTestIdAsync('skill.detail.instructions:edit');
      await act(async () => { editor().props.onChangeText(mine); });
      for (const [width, active] of [[390, true], [1440, false], [390, true]] as const) {
        dimensions.mockReturnValue({ ...windowSize, width });
        await screen.update(view(active));
        expect(editor().props.value).toBe(mine);
        expect(screen.findByTestId('skill.detail.source:outsideReferences')).not.toBeNull();
        expect(screen.getTextContent()).toContain('../../shared/checklist.md');
        expect(screen.findByTestId('skill.detail.files')).not.toBeNull();
        expect(screen.findByTestId('skill.detail.where')).not.toBeNull();
        expect(screen.findByTestId('skill.detail.remove')).not.toBeNull();
      }
      await act(async () => {
        expect(await otherDevice.getCurrent().update({ files: [{ kind: 'upsert', file: skillTextFile('SKILL.md', theirs) }] }))
          .toMatchObject({ ok: true });
      });
      await vi.waitFor(() => expect(screen.findByTestId('skill.detail.instructions:reviewBoth')).not.toBeNull());
      expect(editor().props.value).toBe(mine);
      await screen.pressByTestIdAsync('skill.detail.instructions:reviewBoth');
      await vi.waitFor(() => expect(screen.findByTestId('skill.detail.instructions:review')).not.toBeNull());
      const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
      expect(screen.findByType(DiffViewer).props).toMatchObject({ oldText: theirs, newText: mine });
      await screen.pressByTestIdAsync(`skill.detail.instructions:${choice}`);
      const expected = choice === 'keepMine' ? mine : theirs;
      await vi.waitFor(async () => expect((await otherDevice.getCurrent().readLatest())?.skillMd).toBe(expected));
      await vi.waitFor(() => expect(editor().props.value).toBe(expected));
      expect(screen.findByTestId('skill.detail.instructions:review')).toBeNull();
      expect(screen.findByTestId('skill.detail.instructions:conflict')).toBeNull();
      expect(screen.findByTestId('skill.detail.source:outsideReferences')).not.toBeNull();
    } finally { dimensions.mockRestore(); await otherDevice.unmount(); await screen.unmount(); await home.dispose(); }
  });

  it.each(['draft', 'duplicate'] as const)('retains the %s acknowledgment and repairs only rules after a refused CAS', async entry => {
    let refuse = true;
    let refusedWrites = 0;
    modalSpies.confirm.mockResolvedValue(true);
    navigation.push.mockClear(); navigation.replace.mockClear();
    const home = await seededHome(`https://skill-${entry}-partial.test`, async (path, init) => {
      if (refuse && path.endsWith('/prompt-library/skill-rules') && init?.method === 'POST') {
        refusedWrites++;
        return Response.json({ status: 'conflict', revision: 2 });
      }
      return null;
    });
    const { SkillDetailScreen } = await import('./SkillDetailScreen');
    const { CapabilityDetailHeader } = await import('@/components/capabilities/detail/CapabilityDetailHeader');
    const screen = await renderScreen(<SkillDetailScreen skillId={entry === 'draft' ? null : 'release-notes'} />);
    try {
      if (entry === 'draft') await screen.pressByTestIdAsync('skill.draft.add');
      else {
        await vi.waitFor(() => expect(screen.findByType(CapabilityDetailHeader).props.menuItems).toBeDefined());
        await act(async () => { await screen.findByType(CapabilityDetailHeader).props.menuItems.find((item: { id: string }) => item.id === 'duplicate').onSelect(); });
        const { Modal } = await import('@/modal');
        const sheet = vi.mocked(Modal.show).mock.lastCall?.[0];
        if (!sheet?.component) throw new Error('Expected the Copy to sheet');
        const copy = await renderScreen(React.createElement(sheet.component, { ...sheet.props, onClose: () => {} }));
        try {
          await copy.pressByTestIdAsync('artifact-copy-destination:yours');
          await copy.pressByTestIdAsync('artifact-copy-destination.copy');
        } finally { await copy.unmount(); }
      }
      await vi.waitFor(() => expect(refusedWrites).toBeGreaterThan(0));
      const ids = home.boundary.list().map(row => row.id);
      expect(ids).toHaveLength(2);
      const createdId = ids.find(id => id !== 'release-notes')!;
      const partialID = `skill.${entry === 'draft' ? 'draft' : 'detail'}.partial`;
      expect(screen.findByTestId(partialID)).not.toBeNull();
      expect(navigation.push).not.toHaveBeenCalled();
      expect(navigation.replace).not.toHaveBeenCalled();
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const repair = () => screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === partialID)!.props.action.onPress();
      // A refused retry stays recoverable; it must never repeat the content write.
      await act(async () => { await repair(); });
      expect(home.boundary.list().map(row => row.id)).toEqual(ids);
      expect(screen.findByTestId(partialID)).not.toBeNull();
      refuse = false;
      await act(async () => { await repair(); });
      expect(home.boundary.list().map(row => row.id)).toEqual(ids);
      const record = home.catalog.read('skill-rules');
      expect(record.value).toMatchObject({ rules: expect.arrayContaining([expect.objectContaining({ skillId: createdId, enabled: true })]) });
      expect(entry === 'draft' ? navigation.replace : navigation.push).toHaveBeenCalledWith(expect.stringContaining(createdId));
    } finally { await screen.unmount(); await home.dispose(); modalSpies.confirm.mockResolvedValue(false); }
  });

  it('honors the delete Action waiver without a local removal dialog', async () => {
    modalSpies.confirm.mockClear();
    const home = await seededHome('https://skill-delete-waived.test', async (path) => path === '/v2/account/settings'
      ? Response.json({ version: 1, content: { t: 'plain', v: { actionsSettingsV1: { v: 1,
        approvalWaivedSurfaces: { 'skills.delete': ['ui'] },
      } } } }) : null);
    await home.hydrateAccountSettings();
    const detail = await renderHook(() => useSkillDetail('release-notes'));
    try {
      await vi.waitFor(() => expect(detail.getCurrent().status).toBe('ready'));
      let removed: boolean | 'cancelled' | undefined;
      await act(async () => { removed = await detail.getCurrent().remove(); });
      expect(removed).toBe(true);
      expect(home.boundary.read('release-notes')).toBeNull();
      expect(modalSpies.confirm).not.toHaveBeenCalled();
    } finally { await detail.unmount(); await home.dispose(); }
  });

  it('keeps rules retry incomplete on a refused Account CAS and recovers without reinstalling', async () => {
    let refuse = true;
    let refusedWrites = 0;
    // Accept the shared admission prompt so the test reaches the real Account CAS.
    modalSpies.confirm.mockResolvedValue(true);
    const home = await seededHome('https://skill-rules-retry.test', async (path, init) => {
      if (refuse && path.endsWith('/prompt-library/skill-rules') && init?.method === 'POST') {
        refusedWrites += 1;
        return Response.json({ status: 'conflict', revision: 2 });
      }
      return null;
    });
    const author = await renderHook(() => {
      const library = useSkillsLibrary();
      return { ...useMountedActionExecution(library.scope), retry: library.retry };
    });
    try {
      await vi.waitFor(() => expect(author.getCurrent().ready).toBe(true));
      const input = { skillId: 'release-notes', change: { kind: 'replace' as const,
        rules: [{ target: { t: 'allMachines' as const }, enabled: true }] } };
      expect(await retrySkillRules(author.getCurrent().execute, input)).toMatchObject({ ok: false, code: 'conflict' });
      expect(refusedWrites).toBeGreaterThan(0);
      expect(home.catalog.read('skill-rules').value).not.toMatchObject({ rules: expect.arrayContaining([expect.objectContaining({ skillId: 'release-notes' })]) });
      refuse = false;
      await act(async () => { author.getCurrent().retry(); });
      await vi.waitFor(() => expect(getPromptLibraryCatalogValue(storage.getState().settingsScope, 'skill-rules').status).toBe('ready'));
      expect(await retrySkillRules(author.getCurrent().execute, input)).toMatchObject({ ok: true });
      expect(home.boundary.list()).toHaveLength(1);
      expect(home.catalog.read('skill-rules').value).toMatchObject({ rules: expect.arrayContaining([expect.objectContaining({ skillId: 'release-notes', enabled: true })]) });
    } finally { modalSpies.confirm.mockResolvedValue(false); await author.unmount(); await home.dispose(); }
  });

  it('keeps a second-device edit when applying choices from an older reviewed revision, then reloads the review', async () => {
    modalSpies.confirm.mockResolvedValue(true);
    const commit = '2'.repeat(40);
    const url = 'https://github.com/fixture/skills';
    const upstreamText = `${SKILL_MD}\nUpstream instructions.`;
    const upstream = createPromptRegistrySkillFixture({ sourceId: 'reviewed-update', itemId: 'review', title: 'release-notes',
      files: [{ path: 'SKILL.md', content: upstreamText }] });
    if (upstream.item.payload.kind !== 'skill') throw new Error('Expected a skill fixture');
    const skill = upstream.item.payload.skill;
    const ref = { ...skill.ref, commit };
    const externalRequests: string[] = [];
    const home = await seededHome('https://skill-reviewed-update.test', undefined, { header: { skillLock: {
      provenance: { kind: 'link', url, ref: { ...ref, commit: '1'.repeat(40), treeSha: '4'.repeat(40) } },
      updatePolicy: 'manual', upstream: { state: 'update_available', latest: ref }, importedDigest: 'old-digest',
    } }, handleExternalRequest: async request => {
      externalRequests.push(request);
      if (request === 'https://api.github.com/repos/fixture/skills') return Response.json({ name: 'skills', default_branch: 'main' });
      if (request.includes('/marketplace.json') || request.endsWith('/plugin.json')) return new Response(null, { status: 404 });
      if (request.includes('/commits/')) return Response.json({ sha: commit });
      if (request.includes('/git/trees/')) return Response.json({ sha: ref.treeSha, tree: [
        { path: 'review', type: 'tree', mode: '040000', sha: ref.treeSha },
        ...skill.files.map(file => ({ path: `review/${file.path}`, type: 'blob', mode: '100644', sha: file.blobSha, size: file.size })),
      ] });
      if (request.endsWith('/review/SKILL.md')) return new Response(upstreamText);
      return new Response(null, { status: 404 });
    } });
    const hook = await renderHook(() => { const library = useSkillsLibrary(); return { library, updates: useSkillsUpdates(library) }; });
    try {
      await vi.waitFor(() => expect(hook.getCurrent().library.items.find(item => item.skillId === 'release-notes')).toBeDefined());
      await act(async () => { await hook.getCurrent().updates.loadDiff('release-notes'); });
      const reviewed = hook.getCurrent().library.items.find(item => item.skillId === 'release-notes')!;
      const applyReviewed = hook.getCurrent().updates.apply;
      expect(hook.getCurrent().updates.diffs.get(reviewed.skillId), JSON.stringify({ diff: hook.getCurrent().updates.diffs.get(reviewed.skillId), externalRequests, requests: home.requests })).toMatchObject({ status: 'ready' });
      const stored = home.boundary.read(reviewed.skillId)!;
      if (stored.bodyVersion === undefined) throw new Error('The reviewed skill must have a body revision');
      const otherText = `${SKILL_MD}\nSecond device edit.`;
      const body = PromptBundleBodyV1Schema.parse({ v: 1, createdAtMs: 1, updatedAtMs: 2,
        entries: [{ path: 'SKILL.md', contentKind: 'utf8', contentBase64: encodeBase64(new TextEncoder().encode(otherText)) }] });
      home.boundary.replaceStoredRow({ ...stored, bodyVersion: stored.bodyVersion + 1,
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }) });
      const account = await import('@/sync/ops/actions/actionAccountContext');
      const reader = await account.captureLazyActionAccountContext(home.home.id);
      try { await reader.fetchArtifact(reviewed.skillId); } finally { reader.dispose(); }
      await act(async () => { hook.getCurrent().library.retry(); });
      await vi.waitFor(() => expect(hook.getCurrent().library.items.find(item => item.skillId === reviewed.skillId)!.revision).not.toBe(reviewed.revision));
      const newest = hook.getCurrent().library.items.find(item => item.skillId === reviewed.skillId)!;
      // A still-live callback from the old review must carry its revision even after the list refreshed.
      await act(async () => { await applyReviewed(newest, { 'SKILL.md': 'theirs' }); });
      expect(hook.getCurrent().updates.applies.get(reviewed.skillId)).toMatchObject({ status: 'failed', code: 'revision_conflict' });
      expect(home.boundary.readPlainBody(reviewed.skillId)).toBe(JSON.stringify(body));
      await vi.waitFor(() => expect(hook.getCurrent().updates.diffs.get(reviewed.skillId)).toMatchObject({ status: 'ready', revision: newest.revision }));
    } finally { modalSpies.confirm.mockResolvedValue(false); await hook.unmount(); await home.dispose(); }
  });

  it('publishes a rule flip immediately, offers Undo after acknowledgement, and rolls back a refused write', async () => {
    const issued = createDeferred<void>();
    const reply = createDeferred<void>();
    let held = true;
    let refuse = false;
    const home = await seededHome('https://skill-rule-undo.test', async (path, init) => {
      if (path.endsWith('/prompt-library/skill-rules') && init?.method === 'POST') {
        if (held) { issued.resolve(); await reply.promise; }
        if (refuse) return Response.json({ status: 'conflict', revision: 3 });
      }
      return null;
    });
    const author = await renderHook(() => useReachRules('skill', 'release-notes'));
    const reader = await renderHook(() => useReachRules('skill', 'release-notes'));
    const library = await renderHook(() => useSkillsLibrary());
    try {
      await vi.waitFor(() => expect(author.getCurrent().status).toBe('ready'));
      await vi.waitFor(() => expect(library.getCurrent().items.some(item => item.skillId === 'release-notes')).toBe(true));
      let change!: ReturnType<ReturnType<typeof useReachRules>['change']>;
      act(() => { change = author.getCurrent().change({ kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] }); });
      await issued.promise;
      expect(reader.getCurrent().rules[0]?.enabled).toBe(true);
      expect(getPromptLibraryCatalogValue(storage.getState().settingsScope, 'skill-rules').value?.rules.find(rule => rule.skillId === 'release-notes')?.enabled).toBe(true);
      expect(library.getCurrent().items.find(item => item.skillId === 'release-notes')?.rules[0]?.enabled).toBe(true);
      expect(readPresentationNotice()?.undo).toBeUndefined();
      held = false;
      await act(async () => { reply.resolve(); expect(await change).toEqual({ ok: true }); });
      expect(reader.getCurrent().rules[0]?.enabled).toBe(true);
      expect(readPresentationNotice()?.undo).toBeDefined();
      await act(async () => { readPresentationNotice()!.undo!.run(); });
      await vi.waitFor(() => expect(reader.getCurrent().rules).toEqual([]));
      await vi.waitFor(() => expect(library.getCurrent().items.find(item => item.skillId === 'release-notes')?.rules).toEqual([]));
      // Empty display is optimistic: the next refusal must start only after Undo's HTTP receipt.
      await vi.waitFor(() => expect(home.catalog.read('skill-rules').value).toMatchObject({
        rules: expect.not.arrayContaining([expect.objectContaining({ skillId: 'release-notes' })]),
      }));
      retirePresentationNotice();
      refuse = true;
      await act(async () => { expect(await author.getCurrent().change({ kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] })).toEqual({ ok: false, code: 'conflict', message: 'conflict' }); });
      await vi.waitFor(() => expect(reader.getCurrent().rules).toEqual([]));
      await vi.waitFor(() => expect(library.getCurrent().items.find(item => item.skillId === 'release-notes')?.rules).toEqual([]));
      expect(readPresentationNotice()?.undo).toBeUndefined();
    } finally {
      reply.resolve();
      await library.unmount(); await reader.unmount(); await author.unmount(); await home.dispose();
    }
  });
  it('updates with the read revision, answers revision_conflict to a stale edit, and Remove asks before skills.delete', async () => {
    const home = await seededHome('https://skill-detail.test');
    const mine = await renderHook(() => useSkillDetail('release-notes'));
    const stale = await renderHook(() => useSkillDetail('release-notes'));
    try {
      await vi.waitFor(() => expect(mine.getCurrent().status).toBe('ready'), {
        timeout: 10_000,
      });
      await vi.waitFor(() => expect(stale.getCurrent().status).toBe('ready'), {
        timeout: 10_000,
      });
      expect(mine.getCurrent().read?.provenance).toEqual({ kind: 'written' });
      stale.getCurrent().setHold(true);
      const first = mine.getCurrent().read!.revision;

      let result:
        | Awaited<ReturnType<ReturnType<typeof useSkillDetail>['update']>>
        | undefined;
      await act(async () => {
        result = await mine
          .getCurrent()
          .update({
            files: [
              {
                kind: 'upsert',
                file: skillTextFile('SKILL.md', `${SKILL_MD}One.\n`),
              },
            ],
          });
      });
      expect(result).toMatchObject({ ok: true });
      expect(mine.getCurrent().read!.revision).not.toBe(first);
      await act(async () => {
        result = await mine
          .getCurrent()
          .update({
            files: [
              {
                kind: 'upsert',
                file: skillTextFile('SKILL.md', `${SKILL_MD}Two.\n`),
              },
            ],
          });
      });
      expect(result).toMatchObject({ ok: true });

      await act(async () => {
        result = await stale
          .getCurrent()
          .update({
            files: [
              {
                kind: 'upsert',
                file: skillTextFile('SKILL.md', `${SKILL_MD}Stale.\n`),
              },
            ],
          });
      });
      expect(result).toEqual({ ok: false, code: 'revision_conflict' });
      const latest = await mine.getCurrent().readLatest();
      expect(latest?.skillMd).toBe(`${SKILL_MD}Two.\n`);

      modalSpies.confirm.mockResolvedValueOnce(false);
      let removed: boolean | 'cancelled' | undefined;
      await act(async () => {
        removed = await mine.getCurrent().remove();
      });
      expect(removed).toBe('cancelled');
      expect(modalSpies.confirm).toHaveBeenCalledTimes(1);
      expect((await mine.getCurrent().readLatest())?.skillId).toBe(
        'release-notes',
      );

      modalSpies.confirm.mockResolvedValueOnce(true);
      await act(async () => {
        removed = await mine.getCurrent().remove();
      });
      expect(removed).toBe(true);
      expect(modalSpies.confirm).toHaveBeenCalledTimes(2);
      expect(await mine.getCurrent().readLatest()).toBeNull();
    } finally {
      await stale.unmount();
      await mine.unmount();
      await home.dispose();
    }
  });

  it('moves the skill to another folder through artifact.folder.set and the reloaded library lists it there, even when its old placement was only a legacy header', async () => {
    const home = await seededHome('https://skill-folder-move.test', undefined, {
      records: [{ key: 'folders', value: { v: 1, folders: [
        { id: 'old', name: 'Old', parentId: null }, { id: 'work', name: 'Work', parentId: null },
      ] } }],
      header: { folderId: 'old' },
    });
    const detail = await renderHook(() => useSkillDetail('release-notes'));
    const library = await renderHook(() => useSkillsLibrary());
    try {
      await vi.waitFor(() => expect(library.getCurrent().items.find((item) => item.skillId === 'release-notes')?.folderId).toBe('old'), { timeout: 10_000 });
      await vi.waitFor(() => expect(detail.getCurrent().folders.status).toBe('ready'), { timeout: 10_000 });
      let moved: boolean | undefined;
      await act(async () => { moved = await detail.getCurrent().moveToFolder('work'); });
      expect(moved).toBe(true);
      expect(home.catalog.read('folders')).toMatchObject({ key: 'folders', value: {
        artifactHeadersById: { 'release-notes': { folderId: 'work' } },
      } });
      await vi.waitFor(() => expect(library.getCurrent().items.find((item) => item.skillId === 'release-notes')?.folderId).toBe('work'), { timeout: 10_000 });
      // Reopening reads the personal placement again; a transient optimistic DTO cannot satisfy this.
      const reopened = await renderHook(() => useSkillsLibrary());
      try {
        await vi.waitFor(() => expect(reopened.getCurrent().items.find(item => item.skillId === 'release-notes')?.folderId).toBe('work'));
        const groups = groupSkillsByFolder(reopened.getCurrent().items, { v: 1, folders: [
          { id: 'old', name: 'Old', parentId: null }, { id: 'work', name: 'Work', parentId: null },
        ] });
        expect(groups?.find(group => group.id === 'work')?.rows.map(item => item.skillId)).toEqual(['release-notes']);
        expect(groups?.some(group => group.id === 'old')).toBe(false);
        await act(async () => { expect(await detail.getCurrent().moveToFolder(null)).toBe(true); });
        await vi.waitFor(() => expect(library.getCurrent().items.find(item => item.skillId === 'release-notes')?.folderId).toBeNull());
        await vi.waitFor(() => expect(reopened.getCurrent().items.find(item => item.skillId === 'release-notes')?.folderId).toBeNull());
        // The legacy header is deliberately unchanged: canonical personal placement must win it.
        expect(home.boundary.read('release-notes')?.header).toBe(encodePlainArtifactStoredContent(
          PromptBundleArtifactHeaderV1Schema.parse({ v: 1, kind: 'prompt_bundle.v2', title: 'release-notes',
            bundleSchemaId: 'skills.skill_md_v1', folderId: 'old' }),
        ));
      } finally { await reopened.unmount(); }
    } finally {
      await library.unmount(); await detail.unmount(); await home.dispose();
    }
  });

  it('exports the skill as an Agent Skills zip through skills.export and hands those bytes to the person', async () => {
    const home = await seededHome('https://skill-export.test');
    const detail = await renderHook(() => useSkillDetail('release-notes'));
    try {
      await vi.waitFor(() => expect(detail.getCurrent().status).toBe('ready'), { timeout: 10_000 });
      let exported: boolean | undefined;
      await act(async () => { exported = await detail.getCurrent().exportZip(); });
      expect(exported).toBe(true);
      const saved = fileSaves.saveFileBytes.mock.calls[0]![0];
      expect(saved).toMatchObject({ fileName: 'release-notes.zip', mimeType: 'application/zip' });
      const { readSkillZipFilesV1 } = await import('@happier-dev/protocol/prompts/library/skills/skillZipV1');
      const files = await readSkillZipFilesV1(saved.bytes);
      expect(files.map((file) => file.path)).toEqual(['release-notes/SKILL.md']);
      expect(readSkillText(files[0]!.contentBase64)).toBe(SKILL_MD);
    } finally {
      await detail.unmount(); await home.dispose();
    }
  });
});
