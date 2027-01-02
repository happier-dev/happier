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
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { t } from '@/text';
import { presentActionExecutionFailure } from './resolveActionExecutionFailureMessage';
import { decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { createPluginSurfaceApprovalResultStore } from '@/components/plugins/surfaces/pluginSurfaceApprovalResultStore';
import { dispatchPluginSurfaceAction } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { serverAccountScopedStorageKey } from '@/sync/domains/scope/serverAccountScope';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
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
import { useAskAgentAboutStorage } from '@/components/storage/account/useAskAgentAboutStorage';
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
import { readAttachmentDraftRecord } from '@/components/sessions/attachments/attachmentDraftPersistence';
import { registerSideChatActionOwner } from '@/components/sessions/sideChat/sideChatActionOwner';
import { createSideChatPresentation } from '@/components/sessions/sideChat/sideChatPresentation';
import { registerSessionComposerPresentationTarget } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { NativeCaptureSnapshot } from '@/desktop/capture/nativeCapture';
import { createDesktopHostInternals } from '@/dev/testkit/harness/desktopHttpHost';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { buildMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { INLINE_REFERENCE_ATTACHMENT_SCHEME_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
const media = vi.hoisted(() => ({ pick: vi.fn(), native: vi.fn(),
  captureStateListeners: new Set<(snapshot: NativeCaptureSnapshot) => void>(),
  captureStateOnSubscribe: undefined as NativeCaptureSnapshot | undefined,
}));
const installCaptureBridge = () => {
  const desktop = createDesktopHostInternals(({ command, args }) => media.native(command, args));
  vi.stubGlobal('__TAURI_INTERNALS__', desktop.internals);
  vi.stubGlobal('window', { __TAURI_INTERNALS__: desktop.internals });
  return desktop;
};
vi.mock('expo-document-picker', () => ({ getDocumentAsync: media.pick }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
  ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
  listenDesktopHostEvent: async (event: string, handler: (snapshot: NativeCaptureSnapshot) => void) => {
    if (event === 'desktopCapture://state') {
      media.captureStateListeners.add(handler);
      if (media.captureStateOnSubscribe) handler(media.captureStateOnSubscribe);
    }
    return () => { media.captureStateListeners.delete(handler); };
  },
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
  it('composes an admitted handoff when the Session uses another identifier for the mounted Home', async () => {
    const accountId = 'drawings-account';
    const homeIdentity = 'srv_drawings_home';
    const serverUrl = 'https://drawings.test';
    const profileId = await homes.addHome({
      name: 'Drawings', serverUrl, serverIdentityId: homeIdentity, accountId, currentAccount: true,
    });
    expect(profileId).not.toBe(homeIdentity);
    const scope = { serverId: homeIdentity, accountId };
    publishAppliedActiveServerSnapshot({ serverId: homeIdentity, serverUrl, generation: 2 });
    storage.getState().activateProfileScope(scope);
    const ref = { kind: 'session', sessionId: 'approved-studio-handoff' } as const;
    const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
    owner.replaceDocument({ text: '', structuredInputMentions: [], composerAttachments: [] });
    onTestFinished(registerSessionComposerPresentationTarget({ serverId: homeIdentity, sessionId: ref.sessionId }, {
      readScope: () => scope, readRevision: () => owner.read().revision, replace: () => owner.read().revision,
      readSnapshot: () => projectComposerDocumentSnapshot({ owner, attachmentCatalog: { entriesById: null },
        presentation: { layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false } }),
      commitDocument: ({ expectedRevision, mutation }) => owner.apply(expectedRevision, mutation),
      commitDocumentEmitsChange: true,
    }));
    const { composeSessionInputHandoff } = await import('./sessionInputHandoffCompose');
    const handoff = {
      session: { serverId: profileId, sessionId: ref.sessionId },
      input: { text: 'Follow the approved sketch.' },
      context: { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId },
    } as const;
    await expect(composeSessionInputHandoff({
      ...handoff, context: { ...handoff.context, runtimeAccountId: 'another-account' },
    })).resolves.toBe('composerUnavailable');
    await expect(composeSessionInputHandoff({
      ...handoff, session: { ...handoff.session, serverId: homeIdentity }, input: { text: 'Prior notes' },
    })).resolves.toBe('composed');
    await expect(composeSessionInputHandoff(handoff)).resolves.toBe('composed');
    expect(owner.read().document.text).toBe('Prior notes\n\nFollow the approved sketch.');
  });

  it.each([
    { source: 'url', text: 'Redesign https://example.com/pricing as editable frames.', draftName: undefined },
    { source: 'supplied', text: 'Change Work work-1, frame pricing-page, revision 7.', draftName: 'design-markup.png' },
    { source: 'supplied', text: 'Change this Work in a new draft.', draftName: 'design-markup.png', newDraft: true },
    { source: 'supplied', text: 'Oversize marked Work', draftName: 'design-markup.png', overLimit: true },
    { source: 'supplied', text: 'Pending marked Work', draftName: 'design-markup.png', approval: true },
    { source: 'supplied', text: 'Approve marked Work from Studio', draftName: 'design-markup.png', inbox: 'available' },
    { source: 'supplied', text: 'Approve marked Work with an unreadable draft', draftName: 'design-markup.png', inbox: 'restoreFailure' },
    { source: 'supplied', text: 'Approve marked Work when saving the local attachment fails', draftName: 'design-markup.png', inbox: 'saveFailure' },
    { source: 'image', text: 'Redesign this image as editable frames.', draftName: 'mockup.png' },
    { source: 'window', text: 'Redesign this captured app window as editable frames.', draftName: 'window.png' },
    { source: 'image', text: 'Redesign this image in a new draft.', draftName: 'mockup.png', newDraft: true },
  ])('delivers $text to the configured Session composer', async ({ source, text, draftName, newDraft, overLimit, approval, inbox }) => {
    // A real 1×1 RGBA PNG (standard IHDR/IDAT/IEND with CRCs); the larger image adds a valid tEXt chunk.
    const pixelBytes = [...decodeBase64(overLimit ? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAECHRFWHRDb21tZW50AHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHj1yE+LAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==' : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==')];
    if (overLimit) storage.setState(state => ({ settings: { ...state.settings, attachmentsUploadsMaxFileBytes: 1024 } }));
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
          const admission = args?.handoffAdmission as { id: number } | undefined;
          if (admission) desktop?.deliver(admission.id, { index: 0, message: 4 });
          return { status: 'completed', operationRef: 4, result: capture };
        case 'desktop_capture_settle':
          return { status: 'completed', operationRef: 4, result: capture };
        case 'desktop_capture_read_delivery_state':
          return { inUse: false, disclosure: null };
        case 'desktop_capture_write_prepared_png':
          return capture;
        case 'desktop_capture_read_source_png':
          return pixelBytes;
        default: throw new Error(`Unexpected desktop call: ${command}`);
      }
    });
    const desktop = source === 'window' ? installCaptureBridge() : undefined;
    const scope = lifetime().scope;
    const ref = { kind: 'session', sessionId: inbox ? `design-drawing-approval-${inbox}` : `configured-redesign-${source}` } as const;
    const session = { serverId: scope.serverId, sessionId: ref.sessionId };
    storage.setState(state => ({ sessions: { ...state.sessions, [ref.sessionId]: createSessionFixture({
      id: ref.sessionId, access: createSessionAccessFixture('owner', { readTranscript: false }),
    }) } }));
    const existing = createExistingSessionComposerDocumentOwner({ scope, ref });
    existing.replaceDocument({ text: 'Prior notes', structuredInputMentions: [], composerAttachments: [] });
    const mountComposer = (address: typeof session) => registerSessionComposerPresentationTarget(address, {
      readScope: () => scope, readRevision: () => existing.read().revision, replace: () => existing.read().revision,
      readSnapshot: () => projectComposerDocumentSnapshot({ owner: existing, attachmentCatalog: { entriesById: null },
        presentation: { layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false } }),
      commitDocument: ({ expectedRevision, mutation }) => existing.apply(expectedRevision, mutation),
      commitDocumentEmitsChange: true,
    });
    let releaseComposer: (() => void) | undefined;
    if (inbox) {
      const presentation = createSideChatPresentation(scope.serverId, true);
      onTestFinished(registerSideChatActionOwner({
        lifetime: lifetime(), presentation, isWindowPresented: () => true,
        open: async target => {
          expect(target).toEqual(session);
          presentation.open(target);
          releaseComposer = mountComposer(target);
          return { status: 'applied' };
        },
        close: presentation.close,
      }));
    } else {
      releaseComposer = mountComposer(session);
    }
    onTestFinished(() => releaseComposer?.());
    const suppliedBase64 = encodeBase64(new Uint8Array(pixelBytes));
    // Observe the active native allocation boundary, including runtimes that prefer Uint8Array.fromBase64.
    const nativeBytes = Uint8Array as typeof Uint8Array & { fromBase64?: (input: string) => Uint8Array<ArrayBuffer> };
    const nativeDecoder = typeof nativeBytes.fromBase64 === 'function';
    const decodeAllocations = !overLimit ? undefined : nativeDecoder
      ? vi.spyOn(nativeBytes, 'fromBase64') : vi.spyOn(Buffer, 'from');
    if (decodeAllocations) onTestFinished(() => decodeAllocations.mockRestore());
    const composerAttachmentKey = sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope({
      ...scope, sessionId: ref.sessionId,
    }));
    const presentUserActionConfirmation = approval ? vi.fn(async () => {
      expect(existing.read().document.text).toBe('Prior notes');
      expect(existing.read().document.structuredInputMentions).toEqual([]);
      expect(getAttachmentDraftsSnapshotForKey(composerAttachmentKey)).toEqual([]);
      return false;
    }) : undefined;
    if (approval) await homes.requireUiApproval(scope.serverId, ['session.input.handoff']);
    const execute = createFrontDoorActionExecute(undefined, { presentUserActionConfirmation });
    const input: NonNullable<Parameters<typeof dispatchPluginSurfaceAction>[0]['input']> = {
      v: 1, sessionChoice: { kind: 'configured' }, delivery: 'configured',
      defaults: { destination: newDraft ? { kind: 'new', seed: {} } : { kind: 'existing', session: ref.sessionId }, delivery: 'compose' },
      input: source === 'url' ? { text } : { text, mediaSource: source === 'supplied'
        ? { kind: 'suppliedImage', pngBase64: suppliedBase64, name: 'design-markup.png' } : source },
      idempotencyKey: `redesign:${source}`,
    };
    const context = { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId } as const;
    const outcome = inbox ? await (async () => {
      await homes.requireActionApproval(scope.serverId, 'session.input.handoff', 'plugin');
      const pluginId = 'happier.design';
      const contributionLocalId = 'studio';
      const proposed = await dispatchPluginSurfaceAction({
        action: 'session.input.handoff', input, activeMountedUi: true,
        actionAccountLifetime: lifetime(), callerPageOrigin: { kind: 'account' },
        callerPluginId: pluginId, callerContributionLocalId: contributionLocalId,
        callerBinding: { pluginId, contributionLocalId, occurrenceId: 'studio-draw',
          sourceCustody: { kind: 'development', registeredRootId: 'test-design' } },
        hostAction: { execute, context },
      });
      expect(proposed).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } });
      if (!proposed.ok) throw new Error('Studio could not propose the draft');
      const { artifactId } = proposed.result as { artifactId: string };
      expect(existing.read().document.text).toBe('Prior notes');
      expect(getAttachmentDraftsSnapshotForKey(composerAttachmentKey)).toEqual([]);
      const record = `${serverAccountScopedStorageKey('composer-attachment-sources-v1', scope)}:${composerAttachmentKey}`;
      const saveAborted = inbox === 'saveFailure' ? createDeferred<void>() : undefined;
      if (inbox === 'restoreFailure') {
        const { updateBrowserRecords } = await import('@/sync/domains/state/browserRecordStorage');
        await updateBrowserRecords([], () => ({ values: new Map([[record, 'unreadable saved attachment']]), result: undefined }));
      }
      if (saveAborted) {
        const put = IDBObjectStore.prototype.put;
        let abortNext = true;
        const boundary = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
          const request = put.call(this, value, key);
          if (key === record && abortNext) {
            abortNext = false;
            this.transaction.addEventListener('abort', () => saveAborted.resolve(), { once: true });
            this.transaction.abort();
          }
          return request;
        });
        onTestFinished(() => boundary.mockRestore());
      }
      expect(releaseComposer).toBeUndefined();
      const approved = await decideApprovalAsInbox(scope.serverId, artifactId, 'approve');
      expect(approved.ok).toBe(true);
      expect(releaseComposer).toBeDefined();
      if (inbox !== 'restoreFailure') {
        await saveAborted?.promise;
        releaseComposer?.();
        const reopened = createExistingSessionComposerDocumentOwner({ scope, ref }).read().document;
        const durable = await readAttachmentDraftRecord(composerAttachmentKey, scope);
        expect(reopened.structuredInputMentions).toEqual(durable.map(draft => expect.objectContaining({
          ref: buildMentionRefV1(INLINE_REFERENCE_ATTACHMENT_SCHEME_V1, draft.id),
        })));
        expect(durable.map(draft => draft.source.kind === 'web' ? draft.source.file.name : draft.source.name))
          .toEqual(inbox === 'available' ? [draftName] : []);
      }
      const approvalResults = createPluginSurfaceApprovalResultStore(lifetime(), pluginId);
      try {
        const receipt = await approvalResults.getEntry({ hostRead: 'approval.result',
          input: { artifactId, actionId: 'session.input.handoff' } }).refresh();
        expect(receipt.error).toBeUndefined();
        if (!receipt.value) throw new Error('Studio could not read the approval result');
        const observed = JSON.parse(new TextDecoder().decode(receipt.value.bytes)) as { settled: boolean; result: unknown };
        expect(observed.settled).toBe(true);
        const settled = ActionExecuteResultSchema.parse(observed.result);
        if (inbox === 'available') return settled;
        // A draft that could not take the picture is a failure with its own reason, never a finished approval.
        expect(settled).toMatchObject({
          ok: false, errorCode: 'attachment_persistence_failed', effectAttempted: false,
          failureCause: { phase: inbox === 'restoreFailure' ? 'attachment.draft.restore' : 'attachment.draft.persist' },
        });
        if (settled.ok) throw new Error('The handoff failure was lost in the approval settlement');
        if (inbox === 'restoreFailure') {
          expect(presentActionExecutionFailure(settled, undefined, { pluginId }).reason)
            .toBe(t('attachments.alerts.recoveryFailedBody'));
        }
        expect(existing.read().document.text).toBe('Prior notes');
        expect(getAttachmentDraftsSnapshotForKey(composerAttachmentKey)).toEqual([]);
        return null;
      } finally {
        approvalResults.dispose();
      }
    })() : await execute('session.input.handoff', input, context);
    if (outcome === null) return;
    if (presentUserActionConfirmation) {
      expect(outcome).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
      expect(presentUserActionConfirmation).toHaveBeenCalledOnce();
      expect(existing.read().document.text).toBe('Prior notes');
      expect(existing.read().document.structuredInputMentions).toEqual([]);
      expect(getAttachmentDraftsSnapshotForKey(composerAttachmentKey)).toEqual([]);
      return;
    }
    expect(outcome).toMatchObject({ ok: true });
    if (!outcome.ok) return;
    if (overLimit) {
      expect(outcome.result).toMatchObject({ kind: 'failed', phase: 'compose', failure: { errorCode: 'attachment_too_large' } });
      expect(decodeAllocations?.mock.calls).not.toContainEqual(nativeDecoder ? [suppliedBase64] : [suppliedBase64, 'base64']);
      expect(existing.read().document.text).toBe('Prior notes');
      expect(existing.read().document.structuredInputMentions).toEqual([]);
      expect(getAttachmentDraftsSnapshotForKey(composerAttachmentKey)).toEqual([]);
      return;
    }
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

  it.each(['admitted', 'waiting', 'incumbent'] as const)('cancels only the handoff picker while native start is %s', async start => {
    // An earlier native operation may publish while the subscription is being installed.
    media.captureStateOnSubscribe = { status: 'acquiring', operationRef: 99 };
    onTestFinished(() => { media.captureStateOnSubscribe = undefined; });
    const pickerOpened = createDeferred<void>();
    const pickerResult = createDeferred<unknown>();
    let incumbentActive = start === 'incumbent';
    let admission: { id: number } | undefined;
    const secureStorage = createDesktopSecureStorageBoundary();
    media.native.mockReset().mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command.startsWith('desktop_secure_storage_')) return secureStorage.invoke(command, args);
      if (command === 'desktop_capture_start') {
        admission = args?.handoffAdmission as { id: number } | undefined;
        if (start !== 'waiting') {
          for (const listener of media.captureStateListeners) {
            listener({ status: 'acquiring', operationRef: incumbentActive ? 99 : 4 });
          }
        }
        if (start === 'admitted' && admission) desktop.deliver(admission.id, { index: 0, message: 4 });
        pickerOpened.resolve();
        return pickerResult.promise;
      }
      if (command === 'desktop_capture_cancel') {
        if (args?.operationRef === 99) incumbentActive = false;
        if (start === 'waiting' && args?.operationRef === 4) {
          return { status: 'completed', operationRef: 4, result: { captureRef: 'own-capture' } };
        }
        return { status: 'cancelled' };
      }
      if (command === 'desktop_capture_settle') return { status: 'idle' };
      throw new Error(`Unexpected desktop call: ${command}`);
    });
    const desktop = installCaptureBridge();
    onTestFinished(() => pickerResult.resolve({ status: 'cancelled' }));
    const scope = lifetime().scope;
    const ref = { kind: 'session', sessionId: 'configured-redesign-cancel' } as const;
    const session = { serverId: scope.serverId, sessionId: ref.sessionId };
    storage.setState(state => ({ sessions: { ...state.sessions, [ref.sessionId]: createSessionFixture({
      id: ref.sessionId, access: createSessionAccessFixture('owner', { readTranscript: false }),
    }) } }));
    const composer = createExistingSessionComposerDocumentOwner({ scope, ref });
    composer.replaceDocument({ text: 'Prior notes', structuredInputMentions: [], composerAttachments: [] });
    const release = registerSessionComposerPresentationTarget(session, {
      readScope: () => scope, readRevision: () => composer.read().revision, replace: () => composer.read().revision,
      readSnapshot: () => projectComposerDocumentSnapshot({ owner: composer, attachmentCatalog: { entriesById: null },
        presentation: { layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false } }),
      commitDocument: ({ expectedRevision, mutation }) => composer.apply(expectedRevision, mutation),
      commitDocumentEmitsChange: true,
    });
    onTestFinished(release);
    const controller = new AbortController();
    const action = createFrontDoorActionExecute()('session.input.handoff', {
      v: 1, sessionChoice: { kind: 'configured' }, delivery: 'configured',
      defaults: { destination: { kind: 'existing', session: ref.sessionId }, delivery: 'compose' },
      input: { text: 'Redesign this window', mediaSource: 'window' }, idempotencyKey: 'redesign:cancel-window',
    }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId, signal: controller.signal });
    await Promise.race([pickerOpened.promise, action.then(early => { throw new Error(JSON.stringify(early)); })]);
    controller.abort();
    // The portal is still awaiting its response: cancellation must reach its native owner now.
    if (start === 'incumbent') {
      expect(incumbentActive).toBe(true);
      expect(media.native).not.toHaveBeenCalledWith('desktop_capture_cancel', { operationRef: 99 });
    }
    if (start === 'admitted') {
      expect(media.native).toHaveBeenCalledWith('desktop_capture_cancel', { operationRef: 4 });
    } else {
      expect(media.native.mock.calls.some(([command]) => command === 'desktop_capture_cancel')).toBe(false);
    }
    // The chooser returns even while the native start is pending. A later receipt can release
    // a completed capture through the scoped cancel response without reopening the composer.
    await expect(action).resolves.toMatchObject({ ok: true, result: { kind: 'cancelled' } });
    if (start === 'waiting') {
      expect(admission).toBeDefined();
      desktop.deliver(admission!.id, { index: 0, message: 4 });
      await vi.waitFor(() => expect(media.native).toHaveBeenCalledWith('desktop_capture_settle', { captureRef: 'own-capture' }));
    }
    if (start === 'incumbent' && admission) pickerResult.reject('operation_unavailable');
    else pickerResult.resolve(start === 'incumbent'
      ? { status: 'acquiring', operationRef: 99 } : { status: 'cancelled' });
    expect(navigation.push).not.toHaveBeenCalled();
    expect(media.native.mock.calls.some(([command]) => command === 'desktop_capture_read_source_png')).toBe(false);
    expect(composer.read().document).toMatchObject({ text: 'Prior notes', structuredInputMentions: [], composerAttachments: [] });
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
  it.each(['pet', 'storage'] as const)('opens an unbound %s draft after removing the remembered Machine', async entry => {
    const machine = createMachineFixture({ id: 'removed-machine' });
    storage.setState(state => ({
      machines: { [machine.id]: machine },
      authoringMemory: { ...state.authoringMemory, recentMachinePaths: [{ machineId: machine.id, path: '/repo' }] },
    }));
    const hook = await renderHook(() => ({ pet: useCreatePetSession(), storage: useAskAgentAboutStorage() }));
    try {
      await act(async () => { storage.setState({ machines: {} }); });
      let outcome!: SessionAuthoringOpenOutcome;
      await act(async () => { outcome = await hook.getCurrent()[entry]('Review storage'); });
      expect(outcome).toMatchObject({ kind: 'opened' });
      if (outcome.kind !== 'opened') throw new Error('Expected the new Session draft');
      const draft = readNewSessionDraftFromRepository({ scope: lifetime().scope, draftId: outcome.draftId });
      expect(draft).toMatchObject({ selectedMachineId: null });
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

  it('opens one credited New Session draft from an approved plugin handoff', async () => {
    const active = lifetime();
    const pluginId = 'happier.design';
    const contributionLocalId = 'studio';
    const note = 'Ask about this checkout layer.';
    const selection = {
      attachmentLocalId: 'refinement-selection',
      value: { key: 'checkout-layer', value: { frameId: 'checkout', nodeId: 'header' }, presentation: { label: 'Design selection' } },
    };
    await homes.requireActionApproval(serverId, 'session.input.handoff', 'plugin');
    const proposed = await dispatchPluginSurfaceAction({
      action: 'session.input.handoff',
      input: { v: 1, sessionChoice: { kind: 'new' }, newSession: { kind: 'new', seed: {} }, delivery: 'compose',
        input: { text: note, attachments: [selection] }, idempotencyKey: 'checkout-layer-ask' },
      activeMountedUi: true,
      actionAccountLifetime: active,
      callerPageOrigin: { kind: 'account' },
      callerPluginId: pluginId,
      callerContributionLocalId: contributionLocalId,
      callerBinding: { pluginId, contributionLocalId, occurrenceId: 'studio-ask',
        sourceCustody: { kind: 'development', registeredRootId: 'test-design' } },
      hostAction: { execute: createFrontDoorActionExecute(),
        context: { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: active.scope.accountId } },
    });
    expect(proposed).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } });
    if (!proposed.ok) throw new Error('Studio could not request approval');
    const { artifactId } = proposed.result as { artifactId: string };
    expect(navigation.push).not.toHaveBeenCalled();

    await decideApprovalAsInbox(serverId, artifactId, 'approve');
    const receipts = createPluginSurfaceApprovalResultStore(active, pluginId);
    try {
      const receipt = await receipts.getEntry({ hostRead: 'approval.result',
        input: { artifactId, actionId: 'session.input.handoff' } }).refresh();
      if (!receipt.value) throw new Error('Studio could not read its approval');
      const observed = JSON.parse(new TextDecoder().decode(receipt.value.bytes));
      expect(observed).toMatchObject({ settled: true, result: { ok: true,
        result: { kind: 'authoringResult', result: { kind: 'opened', draftId: expect.any(String) } } } });
      const draftId: string = observed.result.result.result.draftId;
      const owner = createNewSessionComposerDocumentOwner({ scope: active.scope, ref: { kind: 'newSession', instanceId: draftId } });
      expect(owner.read().document.text).toBe(note);
      expect(readNewSessionDraftFromRepository({ scope: active.scope, draftId })?.composerAttachmentSeeds)
        .toEqual([expect.objectContaining({ pluginId, ...selection })]);
      await decideApprovalAsInbox(serverId, artifactId, 'approve');
      expect(navigation.push).toHaveBeenCalledOnce();
    } finally {
      receipts.dispose();
    }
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
