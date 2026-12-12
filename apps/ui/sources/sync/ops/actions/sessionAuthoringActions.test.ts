import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as React from 'react';
import { storage } from '@/sync/domains/state/storage';
import {
  publishAppliedActiveServerSnapshot,
  publishAppliedActiveServerRuntimeAvailability,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  captureActiveServerAccountScopeLifetime,
  retireActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import {
  readPresentationNotice,
  retirePresentationNotice,
} from '@/components/sessions/presentation/presentationNotices';
import { openSessionAuthoringAction, type SessionAuthoringOpenOutcome } from './sessionAuthoringActions';
import { CREATE_PET_SESSION_INTRO_V1, useCreatePetSession } from '@/components/pets/useCreatePetSession';
import { act, renderHook } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import { NewSessionShellHostProvider, useNewSessionShellHost } from '@/components/sessions/new/navigation/newSessionEntry';
import { getAttachmentDraftsSnapshotForKey, loadAttachmentDraftsForKey, retainAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import { newSessionAttachmentDraftKey } from '@/components/sessions/new/attachments/newSessionAttachmentDraftStore';
import { resolveNewSessionDraftAttachmentFlowId } from '@/components/sessions/new/attachments/newSessionDraftAttachmentFlowId';
import { createFrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';
import { createExistingSessionComposerDocumentOwner } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';
import { projectComposerDocumentSnapshot } from '@/components/sessions/composer/composerSnapshotProjection';
import { registerSessionComposerPresentationTarget } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { buildMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { INLINE_REFERENCE_ATTACHMENT_SCHEME_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
const media = vi.hoisted(() => ({ pick: vi.fn(), native: vi.fn() }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: media.pick }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
  ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
  listenDesktopHostEvent: async () => () => {},
}));
// Navigation and the Home's HTTP are the boundaries; the Action front door, its persisted policy and the draft owner run for real.
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      router: navigation,
    }).module,
);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries({
  ...homes,
  request: createSessionReadBatchFetchBoundary(homes.request),
});
let serverId = '';
beforeAll(async () => {
  await loadSyncSingletonForTests();
  await prepareSessionDraftPersistenceStorage();
});
beforeEach(async () => {
  await homes.reset();
  serverId = await homes.addHome({
    name: 'Authoring',
    serverUrl: 'https://authoring-presenter.test',
    accountId: 'authoring-account',
    currentAccount: true,
  });
  publishAppliedActiveServerSnapshot({
    serverId,
    serverUrl: 'https://authoring-presenter.test',
    generation: 1,
  });
  storage
    .getState()
    .activateProfileScope({ serverId, accountId: 'authoring-account' });
  navigation.push.mockClear();
  retirePresentationNotice();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  retirePresentationNotice();
  resetSessionDraftRepositoryForTests();
  publishAppliedActiveServerRuntimeAvailability(false);
  await homes.reset();
});

const lifetime = () => {
  const captured = captureActiveServerAccountScopeLifetime();
  if (!captured) throw new Error('Expected the active Account');
  return captured;
};

describe('session.authoring.open: one owner reads and presents the result', () => {
  it.each([
    { source: 'url', text: 'Redesign https://example.com/pricing as editable frames.', draftName: undefined },
    { source: 'image', text: 'Redesign this image as editable frames.', draftName: 'mockup.png' },
    { source: 'window', text: 'Redesign this captured app window as editable frames.', draftName: 'window.png' },
    { source: 'image', text: 'Redesign this image in a new draft.', draftName: 'mockup.png', newDraft: true },
  ])('delivers $text to the configured Session composer', async ({ source, text, draftName, newDraft }) => {
    const pixelBytes = [137, 80, 78, 71, 13, 10, 26, 10];
    const capture = { captureRef: 'capture-redesign', kind: 'still', path: '/captures/window.png', mimeType: 'image/png',
      byteSize: pixelBytes.length, pixelSize: { width: 1, height: 1 }, scale: null, origin: null, source: null, windowTextRef: null };
    media.pick.mockReset().mockResolvedValue({
      canceled: false, assets: [{ file: new File([new Uint8Array(pixelBytes)], 'mockup.png', { type: 'image/png' }) }],
    });
    const secureStorage = createDesktopSecureStorageBoundary();
    media.native.mockReset().mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command.startsWith('desktop_secure_storage_')) return secureStorage.invoke(command, args);
      switch (command) {
        case 'desktop_capture_start':
        case 'desktop_capture_settle':
          return { status: 'completed', operationRef: 4, result: capture };
        case 'desktop_capture_read_delivery_state':
          return { inUse: false, disclosure: null };
        case 'desktop_capture_write_prepared_png':
          return capture;
        case 'desktop_capture_retain_prepared_png':
          return { ...capture, captureRef: 'retained-redesign' };
        case 'desktop_capture_read_source_png':
          return pixelBytes;
        default: throw new Error(`Unexpected desktop call: ${command}`);
      }
    });
    if (source === 'window') vi.stubGlobal('__TAURI_INTERNALS__', { invoke: media.native });
    const scope = lifetime().scope;
    const ref = { kind: 'session', sessionId: `configured-redesign-${source}` } as const;
    const session = { serverId: scope.serverId, sessionId: ref.sessionId };
    storage.setState(state => ({ sessions: { ...state.sessions, [ref.sessionId]: createSessionFixture({
      id: ref.sessionId, access: createSessionAccessFixture('owner', { readTranscript: false }),
    }) } }));
    const existing = createExistingSessionComposerDocumentOwner({ scope, ref });
    existing.replaceDocument({ text: 'Prior notes', structuredInputMentions: [], composerAttachments: [] });
    const release = registerSessionComposerPresentationTarget(session, {
      readScope: () => scope, readRevision: () => existing.read().revision, replace: () => existing.read().revision,
      readSnapshot: () => projectComposerDocumentSnapshot({ owner: existing, attachmentCatalog: { entriesById: null },
        presentation: { layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false } }),
      commitDocument: ({ expectedRevision, mutation }) => existing.apply(expectedRevision, mutation),
      commitDocumentEmitsChange: true,
    });
    onTestFinished(release);
    const outcome = await createFrontDoorActionExecute()('session.input.handoff', {
      v: 1, sessionChoice: { kind: 'configured' }, delivery: 'configured',
      defaults: { destination: newDraft ? { kind: 'new', seed: {} } : { kind: 'existing', session: ref.sessionId }, delivery: 'compose' },
      input: { text, ...(source === 'url' ? {} : { mediaSource: source }) },
      idempotencyKey: `redesign:${source}`,
    }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
    if (!outcome.ok) throw new Error(JSON.stringify(outcome));
    const readDraft = () => {
      if (newDraft) {
        expect(outcome.result).toMatchObject({ kind: 'authoringResult', result: { kind: 'opened', draftId: expect.any(String) } });
        const { draftId } = (outcome.result as { result: { draftId: string } }).result;
        const document = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: draftId } }).read().document;
        return { document, key: newSessionAttachmentDraftKey(resolveNewSessionDraftAttachmentFlowId(draftId), scope) };
      }
      expect(outcome.result).toMatchObject({ kind: 'composed', destination: { kind: 'existing', session } });
      expect(existing.read().document.text).toContain('Prior notes');
      return { document: existing.read().document, key: sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope({ ...scope, sessionId: ref.sessionId })) };
    };
    const { document, key } = readDraft();
    onTestFinished(retainAttachmentDraftsForKey(key));
    await loadAttachmentDraftsForKey(key);
    const drafts = getAttachmentDraftsSnapshotForKey(key);
    expect(document.text).toContain(text);
    expect(drafts.map(draft => draft.source.kind === 'web' ? draft.source.file.name : draft.source.name)).toEqual(draftName ? [draftName] : []);
    if (draftName) {
      const source = drafts[0]?.source;
      const bytes = source?.kind === 'memory' ? source.bytes : source?.kind === 'web' ? new Uint8Array(await source.file.arrayBuffer()) : undefined;
      expect(bytes).toEqual(new Uint8Array(pixelBytes));
    }
    expect(document.structuredInputMentions).toEqual(drafts.map(draft => expect.objectContaining({
      ref: buildMentionRefV1(INLINE_REFERENCE_ATTACHMENT_SCHEME_V1, draft.id),
    })));
    expect(media.pick).toHaveBeenCalledTimes(source === 'image' ? 1 : 0);
    expect(media.native.mock.calls.filter(([command]) => command === 'desktop_capture_start')).toHaveLength(source === 'window' ? 1 : 0);
  });

  it('opens Create pet on the full page from a docked host with its intro and Hatch pet skill', async () => {
    storage.getState().applySettingsLocal({ newSessionPresentationModeV1: 'docked' });
    const machine = createMachineFixture({ id: 'pet-machine',
      metadata: createMachineMetadataFixture({ platform: 'win32', homeDir: 'C:\\Users\\pet-maker' }) });
    storage.setState(state => ({ machines: { [machine.id]: machine },
      authoringMemory: { ...state.authoringMemory, recentMachinePaths: [{ machineId: machine.id, path: 'C:\\repo' }] } }));
    const hook = await renderHook(() => ({ create: useCreatePetSession(), shell: useNewSessionShellHost() }), {
      wrapper: ({ children }: React.PropsWithChildren) => React.createElement(NewSessionShellHostProvider, null, children),
    });
    try {
      expect(hook.getCurrent().shell?.enabled).toBe(true);
      let outcome!: SessionAuthoringOpenOutcome;
      await act(async () => { outcome = await hook.getCurrent().create(); });
      expect(outcome?.kind).toBe('opened');
      if (outcome?.kind !== 'opened') throw new Error(JSON.stringify(outcome));
      const scope = lifetime().scope;
      const draft = readNewSessionDraftFromRepository({ scope, draftId: outcome.draftId });
      expect(draft).toMatchObject({ selectedMachineId: machine.id, selectedPath: 'C:\\Users\\pet-maker',
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        capabilitySelection: { skills: { forceIncludeSkillIds: ['happier:hatch-pet'] } } });
      expect(draft?.intro).toEqual(CREATE_PET_SESSION_INTRO_V1);
      const document = createNewSessionComposerDocumentOwner({ scope,
        ref: { kind: 'newSession', instanceId: outcome.draftId } }).read().document;
      expect(document.text).toBe('');
      expect(document.structuredInputMentions).toEqual([]);
      expect(navigation.push).toHaveBeenCalledOnce();
      expect(navigation.push).toHaveBeenCalledWith({ pathname: '/new', params: expect.objectContaining({
        draftId: outcome.draftId, draftServerId: scope.serverId, draftAccountId: scope.accountId,
      }) });
      expect(hook.getCurrent().shell?.visible).toBe(false);
    } finally { await hook.unmount(); }
  });
  it('opens New Session and shows nothing else when the Action is allowed', async () => {
    const outcome = await openSessionAuthoringAction(
      { seed: { prompt: 'Set this up' } },
      lifetime(),
    );
    expect(outcome).toMatchObject({
      kind: 'opened',
      draftId: expect.any(String),
    });
    expect(navigation.push).toHaveBeenCalledOnce();
    expect(readPresentationNotice()).toBeNull();
  });

  it('says why when the person turned the Action off, and opens nothing', async () => {
    await homes.setActionPolicy(
      serverId,
      'session.authoring.open',
      'ui',
      'off',
    );
    const outcome = await openSessionAuthoringAction(
      { seed: { prompt: 'Set this up' } },
      lifetime(),
    );
    expect(outcome).toMatchObject({
      kind: 'refused',
      errorCode: expect.any(String),
    });
    expect(navigation.push).not.toHaveBeenCalled();
    expect(readPresentationNotice()).toMatchObject({
      severity: 'error',
      message: expect.any(String),
    });
  });

  // A mounted caller's executor reports a created approval request in either published envelope (a receipt, or the
  // approval_required refusal); both read the same way and announce it once, with a way to review it.
  it.each([
    ['receipt', { ok: true as const, result: { kind: 'approval_request_created', actionId: 'session.authoring.open', artifactId: 'approval-1' } }],
    ['refusal', { ok: false as const, errorCode: 'approval_required', error: 'approval_required',
      details: { kind: 'approval_request_created', actionId: 'session.authoring.open', artifactId: 'approval-1' } }],
  ])('announces a waiting approval delivered as a %s', async (_shape, settlement) => {
    const outcome = await openSessionAuthoringAction({ seed: { prompt: 'Set this up' } }, lifetime(),
      { executeAction: async () => settlement });
    expect(outcome).toEqual({ kind: 'approvalPending', artifactId: 'approval-1' });
    expect(navigation.push).not.toHaveBeenCalled();
    expect(readPresentationNotice()).toMatchObject({ severity: 'info', undo: { label: expect.any(String) } });
  });

  it('stays quiet when the Account it was asked for has gone', async () => {
    const captured = lifetime();
    retireActiveServerAccountScopeLifetime();
    const outcome = await openSessionAuthoringAction(
      { seed: { prompt: 'Set this up' } },
      captured,
    );
    expect(outcome).toMatchObject({ kind: 'stale' });
    expect(readPresentationNotice()).toBeNull();
  });
});
