import { describe, expect, it, vi } from 'vitest';
import { buildHappierReplayPromptFromDialog } from '@happier-dev/agents';
import { configuration } from '@/configuration';

import type { Metadata, PermissionMode, UserMessage } from '@/api/types';
import { registerPermissionModeMessageQueueBinding } from './bindModeQueue';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createSessionModelTransitionCoordinator } from '@/providers/sessions/sessionModelTransitionCoordinator';
import { RuntimeInputRejectionError } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { createManualCompactionQueue } from '@/agent/runtime/queueSpecialCommands';
import type {
  PermissionModeQueuedPrompt,
  PermissionModeQueuedPromptMode,
} from '@/agent/runtime/permissions/queuedPrompt';
import { appendNextTurnContextToQueuedPrompt, combinePermissionModeQueuedPrompts, isNextTurnContextQueuedPrompt } from '@/agent/runtime/permissions/queuedPrompt';
import { buildTrustedHostSessionInputAdmissionV1, SessionInputAdmissionReceiptV1Schema, SessionInputRequestV1Schema, SessionInputRequestV2Schema, settleSessionInputRequestV1, settleSessionInputRequestV2,
  withSessionInputAuthorityV1, withSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveSenderPermissionMode } from '@happier-dev/agent-session-host/sessionInputPermission';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { buildSessionReactionWakeMessageV1, SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { formatFileReviewNoteV1 } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import { withSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { NON_BYPASSING_SESSION_PERMISSION_MODES } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { prepareSessionInputForProviderDispatch } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import { renderSessionInputContextPromptV1, SessionInputForgeEvidenceV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import {
  ProviderConnectionIdSchema,
  withParticipantRecipientV1,
  buildMentionRefForKindV1,
  MENTION_KIND_V1,
  type ProviderBoundModelRef,
  type SessionModelRef,
} from '@happier-dev/protocol';

const LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK = `<happier_input_context v="1">
source_kind="legacyUnknown"
</happier_input_context>`;

describe('registerPermissionModeMessageQueueBinding', () => {
  it.each(['standalone', 'attachment mirror', 'mixed', 'pre-rendered'] as const)(
    'dispatches %s forge evidence exactly once from retained input',
    async (kind) => {
      const standalone = { source: { kind: 'pullRequest', label: 'PR #42' }, author: { kind: 'bot' },
        text: 'Standalone review event' } as const;
      const attached = { ...standalone, text: 'Distinct attached check result' };
      const withAttachment = kind !== 'standalone';
      const hasStandalone = kind !== 'attachment mirror';
      const forgeEvidence = SessionInputForgeEvidenceV1Schema.parse({
        v: 1, items: hasStandalone ? [standalone] : [attached],
      });
      const task = 'Investigate the pull request';
      const text = kind === 'pre-rendered'
        ? renderSessionInputContextPromptV1({ transformedUserText: task, forgeEvidence })
        : task;

      const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
        batcher: combinePermissionModeQueuedPrompts,
      });
      const harness = createSessionHarness();
      registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
        getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
      harness.emit({ role: 'user', localId: 'forge-input', content: { type: 'text', text }, meta: {
        forgeEvidence,
        ...(withAttachment ? { happierStructuredInputV1: { v: 1, composerAttachments: [{
          v: 1, instanceId: 'pr-details', attachment: { pluginId: 'acme.entries', localId: 'entry' },
          key: 'pr-42', value: { number: 42 }, presentation: { label: 'PR #42', typeLabel: 'Entry' },
        }] } } : {}),
      } });
      const batch = (await queue.waitForMessagesAndGetAsString())!;
      const prepared = await prepareSessionInputForProviderDispatch({ prompt: batch.message,
        transformedUserText: batch.message.text, providerNativeCommand: false,
        signal: new AbortController().signal, localId: batch.message.localId ?? null,
        services: { sessionId: 'receiver',
          resolveComposerAttachmentForDispatch: async ({ request }) => ({
            attachments: request.attachments.map(({ instanceId }) => ({
              instanceId, status: 'ready',
              forgeEvidence: { v: 1, items: kind === 'pre-rendered' ? [standalone, attached] : [attached] },
            })),
          }),
        },
      });
      expect(prepared.requiredPrompt).toContain(task);
      expect(prepared.requiredPrompt.split(standalone.text)).toHaveLength(hasStandalone ? 2 : 1);
      expect(prepared.requiredPrompt.split(attached.text)).toHaveLength(withAttachment ? 2 : 1);
    },
  );

  it('keeps the sealed Git name of a message with that message alone', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
    const emit = (localId: string) => harness.emit({ role: 'user', localId, content: { type: 'text', text: localId },
      meta: { sealedGitIdentityV1: `name-of-${localId}` } });
    emit('one');
    expect((await queue.waitForMessagesAndGetAsString())?.message.sealedGitIdentityV1).toBe('name-of-one');
    emit('two');
    emit('three');
    expect((await queue.waitForMessagesAndGetAsString())?.message).not.toHaveProperty('sealedGitIdentityV1');
  });

  it('keeps what the person wrote beside the rendered prompt of a Discussion question', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
    const text = renderSessionInputContextPromptV1({ transformedUserText: '@[Reviewer] Is this plan sound?',
      discussionRequest: { discussionId: 'discussion-1', messageId: 'question-1', throughSeq: 1, sender: { kind: 'person' } } });
    harness.emit({ role: 'user', localId: 'question', content: { type: 'text', text }, meta: { displayText: 'Is this plan sound?' } });
    expect((await queue.waitForMessagesAndGetAsString())?.message).toMatchObject({ text, displayText: 'Is this plan sound?' });
  });

  it("keeps the choices of the Session's own person, not those of an Embed's visitor", async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    let kept = 0;
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {}, onSessionChoices: () => { kept += 1; } });
    const receipt = { v: 1 as const, issuer: 'authenticatedAccount' as const, actorAccountId: 'owner-account', sessionRelationship: 'owner' as const };
    const send = (localId: string, inputAdmissionReceipt: NonNullable<Parameters<typeof harness.emit>[0]['inputAdmissionReceipt']>) => harness.emit({ role: 'user', localId, content: { type: 'text', text: localId },
      meta: { permissionMode: 'default' }, inputAdmissionReceipt });
    send('visitor', { ...receipt, sentByEmbedVisitor: true });
    expect(kept).toBe(0);
    send('owner', receipt);
    expect(kept).toBe(1);
  });

  it('does not attribute ordinary input with reaction-shaped metadata and a caller-chosen id', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
    const record = buildSessionReactionWakeMessageV1({ emoji: '👍' });
    harness.emit({ ...record, content: { type: 'text', text: 'Ordinary input' },
      localId: `${SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1}caller-chosen`,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'editor-account', sessionRelationship: 'sharedEditor' },
    });
    expect((await queue.waitForMessagesAndGetAsString())?.message.text).toBe('Ordinary input');
  });

  it.each(['owner', 'sharedEditor'] as const)('attributes the submitted reaction to its %s at provider dispatch', async sessionRelationship => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
    const actorAccountId = sessionRelationship === 'owner' ? 'owner-account' : 'editor-account';
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedAccount', actorAccountId, sessionRelationship, eventKind: 'reaction',
      callerInputConstraints: { models: null, permissionModes: ['default'] },
    });
    harness.emit({
      ...buildSessionReactionWakeMessageV1({ emoji: '👍', quote: 'Continue?' }),
      localId: `${SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1}occurrence`,
      inputAdmissionReceipt, callerInputConstraints: inputAdmissionReceipt.callerInputConstraints,
    });
    const batch = await queue.waitForMessagesAndGetAsString();
    const prepared = await prepareSessionInputForProviderDispatch({ prompt: batch!.message,
      transformedUserText: batch!.message.text, providerNativeCommand: false,
      signal: new AbortController().signal, localId: batch!.message.localId ?? null });
    expect(prepared.requiredPrompt).toContain(`<happier_reaction emoji="👍" actor_account_id="${actorAccountId}">\n> Continue?\n</happier_reaction>`);
  });

  it('queues an admitted reaction behind earlier input without clearing or steering it', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    let busy = false;
    const steerText = vi.fn(async () => {});
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
      inFlightSteer: { isTurnInFlight: () => busy, supportsInFlightSteer: () => true,
        steerText, registerProviderAcceptedEffect() {} },
    });
    harness.emit({ role: 'user', localId: 'earlier', content: { type: 'text', text: 'Earlier instruction' }, meta: {} });
    busy = true;
    harness.emit({
      ...buildSessionReactionWakeMessageV1({ emoji: '👎', changedFrom: '👍', quote: 'Continue?' }),
      localId: `${SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1}replacement`,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'editor-account',
        sessionRelationship: 'sharedEditor', eventKind: 'reaction' },
      pendingProviderAction: 'send', pendingRequestedAction: { v: 1, kind: 'enqueue' },
    });
    expect(queue.size()).toBe(2);
    expect((await queue.waitForMessagesAndGetAsString())?.message.text).toBe('Earlier instruction');
    expect((await queue.waitForMessagesAndGetAsString())?.message.text)
      .toContain('<happier_reaction emoji="👎" changed_from="👍" actor_account_id="editor-account">');
    expect(steerText).not.toHaveBeenCalled();
  });

  describe.each([
    { kind: 'structured', meta: { happierStructuredInputV1: { v: 1,
      skillMentions: [{ name: 'review', path: '/skills/review/SKILL.md' }] } } },
    { kind: 'attachment', meta: { happier: { kind: 'attachments.v1', payload: { attachments: [
      { id: 'report', name: 'report.txt', path: '.happier/uploads/messages/input/report.txt', sizeBytes: 42 },
    ] } } } },
  ])('manual compaction with $kind input', ({ meta }) => {
    it.each(['queued', 'running', 'unsupported'] as const)('enforces %s admission and retains ordinary input separately', async state => {
      const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
        batcher: combinePermissionModeQueuedPrompts,
      });
      const manualCompaction = createManualCompactionQueue({ queue,
        readText: (message: PermissionModeQueuedPrompt) => message.text,
        isAvailable: () => state !== 'unsupported',
      });
      manualCompaction.setRunning(state === 'running');
      const harness = createSessionHarness();
      registerPermissionModeMessageQueueBinding({ session: harness.session, queue, manualCompaction,
        getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
      const settlements: unknown[] = [];
      Object.assign(harness.session, { observeProviderInputSettlement: (outcome: unknown) => { settlements.push(outcome); } });
      harness.emit({ role: 'user', localId: 'before', content: { type: 'text', text: 'Before' }, meta: {} });
      if (state === 'queued') {
        harness.emit({ role: 'user', localId: 'compact', content: { type: 'text', text: '/compact retain decisions' }, meta });
      }
      harness.emit({ role: 'user', localId: 'second-compact', content: { type: 'text', text: '/compact retain decisions' }, meta });
      harness.emit({ role: 'user', localId: 'after', content: { type: 'text', text: 'After' }, meta: {} });

      expect(queue.queue.map(item => item.message.localId)).toEqual(state === 'queued'
        ? ['before', 'compact', 'after'] : state === 'running' ? ['before', 'after'] : ['before', 'second-compact', 'after']);
      // A second command asks for what is already coming; one the Agent lacks goes to the loop, which says so.
      expect(settlements).toEqual(state === 'unsupported' ? []
        : [expect.objectContaining({ kind: 'accepted', localId: 'second-compact' })]);
      if (state !== 'running') {
        expect((await queue.waitForMessagesAndGetAsString())?.message.text).toBe('Before');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toMatchObject({
          localId: state === 'queued' ? 'compact' : 'second-compact', text: '/compact retain decisions',
          ...('happierStructuredInputV1' in meta ? { structuredInput: meta.happierStructuredInputV1 }
            : { attachments: meta.happier.payload.attachments }),
        });
        expect((await queue.waitForMessagesAndGetAsString())?.message.text).toBe('After');
      } else {
        expect((await queue.waitForMessagesAndGetAsString())?.message.localIds).toEqual(['before', 'after']);
      }
      expect(queue.size()).toBe(0);
    });
  });

  it('keeps non-image upload metadata isolated through queue admission and final projection', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
    const attachment = { id: 'report', name: 'report.txt', path: '.happier/uploads/messages/input/report.txt', sizeBytes: 42 };
    const text = 'Read [report](happier-ref:attachment:report)';
    harness.emit({ role: 'user', localId: 'upload-input', content: { type: 'text', text },
      meta: { happier: { kind: 'attachments.v1', payload: { attachments: [attachment] } } } });
    harness.emit({ role: 'user', localId: 'following-input', content: { type: 'text', text: 'Then continue' }, meta: {} });
    const batch = await queue.waitForMessagesAndGetAsString();
    expect(batch?.message.localId).toBe('upload-input');
    expect(batch?.message.attachments).toEqual([attachment]);
    const prepared = await prepareSessionInputForProviderDispatch({ prompt: batch!.message,
      transformedUserText: batch!.message.text, providerNativeCommand: false,
      signal: new AbortController().signal, localId: 'upload-input' });
    expect(prepared.requiredPrompt).toContain('Read [File: report.txt]');
    expect(prepared.requiredPrompt).not.toContain('happier-ref:');
    expect(prepared.requiredPrompt).not.toContain('Then continue');
    expect((await queue.waitForMessagesAndGetAsString())?.message.localId).toBe('following-input');
  });
  it.each([false, true])('retains file review notes until actual input without steering or waking (running=%s)', async running => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts, isContextOnly: isNextTurnContextQueuedPrompt,
      withContext: appendNextTurnContextToQueuedPrompt,
    });
    const harness = createSessionHarness();
    const steerText = vi.fn(async () => {});
    const onPromptQueuedDuringTurn = vi.fn();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
      inFlightSteer: { isTurnInFlight: () => running, supportsInFlightSteer: () => true,
        steerText, registerProviderAcceptedEffect() {}, onPromptQueuedDuringTurn },
    });
    for (const [index, action] of ['discard', 'restore', 'undo'].entries()) {
      harness.emit({ role: 'user', localId: `review-${index}`, content: { type: 'text', text: `File review ${action}` },
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', nextTurnNote: 'file_review_note.v1' },
        meta: { happier: { kind: 'file_review_note.v1', payload: { action, paths: ['src/app.ts'] } } } });
    }
    expect(queue.size()).toBe(0);
    expect(steerText).not.toHaveBeenCalled();
    expect(onPromptQueuedDuringTurn).not.toHaveBeenCalled();
    // Real input keeps its own provider witness; retained notes are descriptive context.
    queue.push({ text: 'Continue', localId: 'actual-input', userMessageSeq: 9 }, { permissionMode: 'default' });
    const batch = await queue.waitForMessagesAndGetAsString();
    expect(batch?.message.localIds).toEqual(['actual-input']);
    expect(batch?.message.userMessageSeq).toBe(9);
    expect(batch?.message.text).toBe('Continue');
    const prepared = await prepareSessionInputForProviderDispatch({ prompt: batch!.message, transformedUserText: batch!.message.text,
      providerNativeCommand: false, signal: new AbortController().signal, localId: 'actual-input' });
    for (const action of ['discard', 'restore', 'undo'] as const) {
      expect(prepared.renderPrompt().split(JSON.stringify({ text: formatFileReviewNoteV1({ action, paths: ['src/app.ts'] }, 'agent') }))).toHaveLength(2);
    }
    expect(prepared.renderPrompt()).not.toContain('File review discard');
  });

  it('rejects an unreceipted or malformed file review note before it can become input', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts, isContextOnly: isNextTurnContextQueuedPrompt,
      withContext: appendNextTurnContextToQueuedPrompt,
    });
    const harness = createSessionHarness();
    const rejectPromptBeforeProvider = vi.fn();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
      inFlightSteer: { isTurnInFlight: () => false, supportsInFlightSteer: () => false, steerText: async () => {},
        registerProviderAcceptedEffect() {}, rejectPromptBeforeProvider },
    });
    harness.emit({ role: 'user', localId: 'unreceipted', content: { type: 'text', text: 'Do not dispatch' },
      meta: { happier: { kind: 'file_review_note.v1', payload: { action: 'discard', paths: ['app.ts'] } } } });
    harness.emit({ role: 'user', localId: 'malformed', content: { type: 'text', text: 'Do not dispatch' },
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', nextTurnNote: 'file_review_note.v1' },
      meta: { happier: { kind: 'file_review_note.v1', payload: { action: 'keep', paths: ['app.ts'] } } } });
    expect(queue.size()).toBe(0);
    expect(rejectPromptBeforeProvider.mock.calls.map(([input]) => input.localIds)).toEqual([['unreceipted'], ['malformed']]);
  });

  it('keeps independently cancellable wake replies separate even with the same admitted cause', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => JSON.stringify(mode), {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
    const request = SessionInputRequestV1Schema.parse({ ...buildTrustedHostSessionInputAdmissionV1('agent').request,
      returnedAnswer: { requestSessionId: 'receiver', requestLocalId: 'question', outcome: 'answer', delivery: 'wake' } });
    const authority = settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default',
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } });
    for (const localId of ['cancelled-reply', 'valid-reply']) harness.emit({ role: 'user', localId,
      content: { type: 'text', text: localId }, meta: withSessionInputAuthority({}, authority) });
    const first = await queue.waitForMessagesAndGetAsString();
    expect(first?.message).toMatchObject({ text: 'cancelled-reply', localIds: ['cancelled-reply'] });
    expect((await queue.waitForMessagesAndGetAsString())?.message).toMatchObject({ text: 'valid-reply', localIds: ['valid-reply'] });
  });

  it('keeps only public-safe matched reasons from the exact admitted Follow receipt on its queued original', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {} });
    const delivery = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'next_turn',
      original: { sourceSessionId: 'source', sourceMessage: { localId: 'source-original', seq: 2 } },
      event: { kind: 'update_posted' } });
    const inputAdmissionReceipt = { v: 1 as const, issuer: 'authenticatedMachine' as const,
      admittedTarget: { homeId: 'home', accountId: 'owner', sessionId: 'receiver', machineId: 'machine', installationId: 'installation' },
      followDeliveryV1: delivery,
      followRelations: [{ relation: 'manager' as const, attachedAt: 1 }, { relation: 'follower' as const }],
      followSources: [{ rule: { ruleId: 'private-rule', ruleVersion: 1 }, sourceSessionId: 'source',
        destinationSessionId: 'receiver', evaluation: 'receiver' as const, selectedDelivery: 'next_turn' as const,
        sourceMessage: { localId: 'source-original', seq: 2 } }],
    };
    const request = SessionInputRequestV1Schema.parse({ ...buildTrustedHostSessionInputAdmissionV1('agent').request,
      followDeliveryV1: delivery });
    const authority = settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
    harness.emit({ role: 'user', content: { type: 'text', text: '' }, localId: 'follow-input', inputAdmissionReceipt,
      meta: withSessionInputAuthorityV1({}, authority) });
    const queued = await queue.waitForMessagesAndGetAsString();
    expect(queued?.message.followDeliveries).toEqual([{ delivery, localInputId: 'follow-input', userMessageSeq: null,
      followMatches: [{ kind: 'relation', relation: 'manager' }, { kind: 'relation', relation: 'follower' }, { kind: 'rule' }],
    }]);
    expect(JSON.stringify(queued)).not.toContain('private-rule');
  });

  it.each([1, 2] as const)('dequeues two admitted V%s Discussion questions as separate native prompts before a later peer answer', async version => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'same-provider-mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {} });
    for (const [index, text] of ['first-question', 'second-question'].entries()) {
      const discussionAddressing = { discussionId: 'discussion', messageId: `question-${index}`, throughSeq: index + 2, participantSessionId: 'receiver' };
      const request = version === 1 ? SessionInputRequestV1Schema.parse({ ...buildTrustedHostSessionInputAdmissionV1('agent').request,
        discussionAddressing, replyIntent: { mode: 'return' } }) : SessionInputRequestV2Schema.parse({ v: 2,
        producer: 'workflow', caller: { kind: 'host' }, permission: {},
        workflow: { purpose: 'invocation', runId: 'workflow', invocationRecordId: `invocation-${index}` },
        discussionAddressing, replyIntent: { mode: 'wait' }, usageLimitRecoveryPreference: index === 0 ? 'wait' : 'ask' });
      const inputAdmissionReceipt = { v: 1 as const, issuer: 'authenticatedMachine' as const, discussionAddressing,
        admittedTarget: { homeId: 'home', accountId: 'owner', sessionId: 'receiver', machineId: 'machine', installationId: 'installation' } };
      const authority = request.v === 1 ? settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt })
        : settleSessionInputRequestV2({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
      harness.emit({ role: 'user', content: { type: 'text', text }, localId: `input-${index}`, inputAdmissionReceipt,
        meta: withSessionInputAuthority({}, authority) });
    }
    harness.emit({ role: 'user', content: { type: 'text', text: 'later-peer-answer' }, localId: 'later', meta: {} });
    const first = await queue.waitForMessagesAndGetAsString();
    expect(first).toMatchObject({ isolate: true, message: { localId: 'input-0', discussionAddressing: { messageId: 'question-0', throughSeq: 2 } } });
    expect(first?.message.text).toContain('first-question');
    expect(first?.message.text).not.toContain('second-question');
    expect(first?.message.text).not.toContain('later-peer-answer');
    if (version === 1) expect(first?.message.inputContextBlock).not.toContain('reply_action=');
    else {
      expect(first?.message.inputContextBlock).toContain('reply_action="session.message.reply"');
      expect(first?.message.inputContextBlock).toContain('request_local_id="input-0"');
      expect(first?.message.inputContextBlock).toContain('reply_mode="wait"');
      expect(first?.message.admittedUsageLimitRecoveryPreference).toBe('wait');
    }
    const second = await queue.waitForMessagesAndGetAsString();
    expect(second).toMatchObject({ isolate: true, message: { localId: 'input-1', discussionAddressing: { messageId: 'question-1', throughSeq: 3 } } });
    expect(second?.message.text).toContain('second-question');
    expect(second?.message.text).not.toContain('later-peer-answer');
    expect((await queue.waitForMessagesAndGetAsString())?.message.text).toContain('later-peer-answer');
  });
  it('settles a Discussion question whose receipt does not match as refused', () => {
    const harness = createSessionHarness();
    const rejected = vi.fn();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue: new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode'),
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
      inFlightSteer: { isTurnInFlight: () => false, supportsInFlightSteer: () => false, steerText: async () => {},
        registerProviderAcceptedEffect() {}, rejectPromptBeforeProvider: rejected } });
    const discussionAddressing = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: 'receiver' };
    const request = SessionInputRequestV1Schema.parse({ ...buildTrustedHostSessionInputAdmissionV1('agent').request,
      discussionAddressing, replyIntent: { mode: 'return' } });
    const receipt = { v: 1 as const, issuer: 'authenticatedMachine' as const, discussionAddressing,
      admittedTarget: { homeId: 'home', accountId: 'owner', sessionId: 'receiver', machineId: 'machine', installationId: 'installation' } };
    const authority = settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: receipt });
    harness.emit({ role: 'user', localId: 'question-input', content: { type: 'text', text: 'Question' }, meta: withSessionInputAuthority({}, authority),
      inputAdmissionReceipt: { ...receipt, discussionAddressing: { ...discussionAddressing, messageId: 'another-question' } } });
    expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ localIds: ['question-input'], reason: 'unsupported_action' }));
  });
  it('keeps a returned Discussion answer as context without telling a running Turn that input waits', () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    const onPromptQueuedDuringTurn = vi.fn();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
      inFlightSteer: { isTurnInFlight: () => true, supportsInFlightSteer: () => false, steerText: async () => {},
        registerProviderAcceptedEffect() {}, onPromptQueuedDuringTurn } });
    const discussionAddressing = { discussionId: 'discussion', messageId: 'answer', throughSeq: 3, participantSessionId: 'receiver' };
    const request = SessionInputRequestV1Schema.parse({ ...buildTrustedHostSessionInputAdmissionV1('agent').request, discussionAddressing,
      replyIntent: { mode: 'return' }, returnedAnswer: { requestSessionId: 'reviewer', requestLocalId: 'review-input', outcome: 'answer',
        delivery: 'next_turn', senderSessionId: 'reviewer' } });
    const inputAdmissionReceipt = { v: 1 as const, issuer: 'authenticatedMachine' as const, discussionAddressing,
      admittedTarget: { homeId: 'home', accountId: 'owner', sessionId: 'receiver', machineId: 'machine', installationId: 'installation' } };
    harness.emit({ role: 'user', localId: 'answer-input', content: { type: 'text', text: 'Use the smaller change.' }, inputAdmissionReceipt,
      meta: withSessionInputAuthority({}, settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt })) });
    const [queued] = queue.queue;
    expect(queued?.message).toMatchObject({ localId: 'answer-input', returnedAnswer: { delivery: 'next_turn' } });
    expect(isNextTurnContextQueuedPrompt(queued!.message)).toBe(true);
    expect(onPromptQueuedDuringTurn).not.toHaveBeenCalled();
  });
  it.each([
    { senderSessionId: 'reviewer' as const, expectedSource: 'reviewer' },
    { senderSessionId: undefined, expectedSource: 'answer-input' },
  ])('counts a held woken returned answer by $expectedSource when the sender is $senderSessionId', ({ senderSessionId, expectedSource }) => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    const heldReturnedAnswers: string[] = [];
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
      holdReturnedAnswer: () => true,
      onReturnedAnswerHeld: source => heldReturnedAnswers.push(source) });
    const trusted = buildTrustedHostSessionInputAdmissionV1('agent');
    const returnedAnswer = {
      requestSessionId: 'reviewer', requestLocalId: 'review-input', outcome: 'answer' as const, delivery: 'wake' as const,
      ...(senderSessionId ? { senderSessionId } : {}),
    };
    const request = SessionInputRequestV1Schema.parse({ ...trusted.request, returnedAnswer });
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedMachine',
      admittedTarget: { homeId: 'home', accountId: 'owner', sessionId: 'receiver', machineId: 'machine', installationId: 'installation' } });
    const authority = settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
    harness.emit({ role: 'user', localId: 'answer-input', pendingRequestedAction: { v: 1, kind: 'enqueue' },
      content: { type: 'text', text: 'Use the smaller change.' }, inputAdmissionReceipt,
      meta: withSessionInputAuthority({}, authority) });
    const [queued] = queue.queue;
    expect(queued?.message).toMatchObject({ localId: 'answer-input', returnedAnswer: { delivery: 'next_turn' } });
    expect(heldReturnedAnswers).toEqual([expectedSource]);
  });
  it.each(['wait', 'return'] as const)('frames an admitted Session %s with its exact reply custody', async mode => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
    const request = SessionInputRequestV1Schema.parse({ ...buildTrustedHostSessionInputAdmissionV1('agent').request,
      sourceSession: { sourceSessionId: 'asker', sourceTurnId: 'asker-turn', via: 'action' }, replyIntent: { mode } });
    const inputAdmissionReceipt = { v: 1 as const, issuer: 'authenticatedMachine' as const };
    const authority = settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
    harness.emit({ role: 'user', localId: 'exact-request', content: { type: 'text', text: 'Question' }, inputAdmissionReceipt,
      meta: withSessionInputAuthority({}, authority) });
    const queued = await queue.waitForMessagesAndGetAsString();
    expect(queued?.message.inputContextBlock).toContain('reply_action="session.message.reply"');
    expect(queued?.message.inputContextBlock).toContain('reply_session_id="receiver"');
    expect(queued?.message.inputContextBlock).toContain('request_local_id="exact-request"');
    expect(queued?.message.inputContextBlock).toContain(`reply_mode="${mode}"`);
  });

  it.each([
    { kind: 'agent_team_member' as const, teamId: 'team-a', memberId: 'member-a' },
    { kind: 'agent_team_broadcast' as const, teamId: 'team-a' },
  ])('refuses retained $kind input without a team message tool before config changes, steer or primary batching', async (recipient) => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>((mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    const harness = createSessionHarness();
    let current: PermissionMode | undefined = 'default';
    let inFlight = false;
    const rejected = vi.fn();
    const steerText = vi.fn(async () => {});
    registerPermissionModeMessageQueueBinding({
      session: harness.session, queue,
      getCurrentPermissionMode: () => current,
      setCurrentPermissionMode: (mode) => { current = mode; },
      inFlightSteer: { isTurnInFlight: () => inFlight, supportsInFlightSteer: () => true,
        steerText, registerProviderAcceptedEffect: () => {}, rejectPromptBeforeProvider: rejected },
    });
    harness.emit({ role: 'user', content: { type: 'text', text: 'primary before' }, localId: 'primary-before', meta: {} });
    for (const busy of [false, true]) {
      inFlight = busy;
      harness.emit({ role: 'user', content: { type: 'text', text: 'native-only secret' }, localId: `native-${busy}`,
        meta: withParticipantRecipientV1({ permissionMode: 'bypassPermissions' }, recipient) });
    }
    inFlight = false;
    harness.emit({ role: 'user', content: { type: 'text', text: 'primary after' }, localId: 'primary-after', meta: {} });
    expect(current).toBe('default');
    expect(harness.getMetadata().permissionMode).toBe('default');
    expect(rejected.mock.calls.map(([info]) => info)).toMatchObject([
      { localIds: ['native-false'], reason: 'session_input_target_unavailable' },
      { localIds: ['native-true'], reason: 'session_input_target_unavailable' },
    ]);
    expect((await queue.waitForMessagesAndGetAsString())?.message).toMatchObject({
      text: 'primary before\nprimary after', localIds: ['primary-before', 'primary-after'],
    });
    expect(steerText).not.toHaveBeenCalled();
  });

  it('rejects bypass mode under a shared editor receipt and preserves unrestricted input', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>((mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    const harness = createSessionHarness();
    let current: PermissionMode | undefined = 'default';
    const rejected = vi.fn();
    registerPermissionModeMessageQueueBinding({
      session: harness.session,
      queue,
      getCurrentPermissionMode: () => current,
      setCurrentPermissionMode: (mode) => { current = mode; },
      inFlightSteer: { isTurnInFlight: () => false, supportsInFlightSteer: () => false,
        steerText: async () => {}, registerProviderAcceptedEffect: () => {}, rejectPromptBeforeProvider: rejected },
    });
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedAccount', actorAccountId: 'editor', sessionRelationship: 'sharedEditor',
      callerInputConstraints: { models: null, permissionModes: ['default'] },
    });
    harness.emit({ role: 'user', content: { type: 'text', text: 'restricted' }, localId: 'restricted',
      meta: { permissionMode: 'bypassPermissions' },
      inputAdmissionReceipt,
      callerInputConstraints: inputAdmissionReceipt.callerInputConstraints,
    });
    expect(current).toBe('default');
    expect(harness.getMetadata().permissionMode).toBe('default');
    expect(queue.size()).toBe(0);
    expect(rejected).toHaveBeenCalledWith(expect.objectContaining({
      localIds: ['restricted'], reason: 'permission_mode_not_granted',
    }));
    harness.emit({ role: 'user', content: { type: 'text', text: 'unrestricted' }, localId: 'unrestricted',
      meta: { permissionMode: 'bypassPermissions' },
    });
    expect((await queue.waitForMessagesAndGetAsString())?.mode.permissionMode).toBe('yolo');
  });

  it.each([['acceptEdits', 'default'], ['bypassPermissions', 'default'], ['safe-yolo', 'default'], ['read-only', 'read-only'], ['plan', 'plan']] as const)(
    'never runs a report somebody else let in above asking first (%s)', (mode, expected) => {
      const followDeliveryV1 = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
        original: { sourceSessionId: 'member', sourceTurn: { id: 'turn', status: 'failed' } }, event: { kind: 'failed_or_stopped' } });
      expect(resolveSenderPermissionMode(mode, { followSetByAnotherPerson: true, followDeliveryV1 })).toBe(expected);
    });

  it.each([
    { source: 'Session', original: { sourceSessionId: 'member', sourceTurn: { id: 'turn', status: 'failed' } }, mode: 'default' },
    // A Run's report brings none of anybody's words.
    { source: 'Run', original: { source: { kind: 'execution_run', sessionId: 'member', runId: 'run' }, terminalEventId: 'end' }, mode: 'yolo' },
  ])('has the owner asked first when a queued report comes from a $source somebody else let report here', async ({ original, mode }) => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>((mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    const harness = createSessionHarness();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => 'yolo', setCurrentPermissionMode: () => {},
      inFlightSteer: { isTurnInFlight: () => false, supportsInFlightSteer: () => false,
        steerText: async () => {}, registerProviderAcceptedEffect: () => {}, rejectPromptBeforeProvider: vi.fn() },
    });
    const followDeliveryV1 = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake', original, event: { kind: 'failed_or_stopped' } });
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedMachine',
      admittedTarget: { homeId: 'home', accountId: 'owner', sessionId: 'receiver', machineId: 'machine', installationId: 'installation' },
      followDeliveryV1, followRelations: [{ relation: 'follower' }], followSetByAnotherPerson: true });
    const { request } = buildTrustedHostSessionInputAdmissionV1('agent');
    harness.emit({ role: 'user', content: { type: 'text', text: 'Followed source changed.' }, localId: 'report', inputAdmissionReceipt,
      meta: withSessionInputAuthorityV1({}, settleSessionInputRequestV1({ request: { ...request, followDeliveryV1 },
        currentSessionPermissionCeiling: 'yolo', inputAdmissionReceipt })) });
    const turn = await queue.waitForMessagesAndGetAsString();
    expect(turn?.mode).toMatchObject({ permissionMode: mode, causalPermissionAuthority: { admittedPermissionCeiling: mode } });
  });

  it.each([
    { sent: 'the Session mode the App sends along', permissionMode: 'yolo' },
    { sent: 'no mode', permissionMode: undefined },
  ])('runs a guest message with $sent in a yolo Session in the highest mode sharing allows, and the owner in yolo again', async ({ permissionMode }) => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>((mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    const harness = createSessionHarness();
    let current: PermissionMode | undefined = 'yolo';
    const rejected = vi.fn();
    registerPermissionModeMessageQueueBinding({
      session: harness.session,
      queue,
      getCurrentPermissionMode: () => current,
      setCurrentPermissionMode: (mode) => { current = mode; },
      inFlightSteer: { isTurnInFlight: () => false, supportsInFlightSteer: () => false,
        steerText: async () => {}, registerProviderAcceptedEffect: () => {}, rejectPromptBeforeProvider: rejected },
    });
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedAccount', actorAccountId: 'editor', sessionRelationship: 'sharedEditor',
      callerInputConstraints: { models: null, permissionModes: [...NON_BYPASSING_SESSION_PERMISSION_MODES] },
    });
    // The Session's mode settles what the work may do at most; background work the turn starts goes on under it.
    const settledIn = (receipt: typeof inputAdmissionReceipt, meta: Record<string, unknown>) => withSessionInputAuthorityV1(meta,
      settleSessionInputRequestV1({ request: buildTrustedHostSessionInputAdmissionV1('ui').request,
        currentSessionPermissionCeiling: 'yolo', inputAdmissionReceipt: receipt }));
    harness.emit({ role: 'user', content: { type: 'text', text: 'from a guest' }, localId: 'guest',
      meta: settledIn(inputAdmissionReceipt, { permissionMode }), inputAdmissionReceipt,
      callerInputConstraints: inputAdmissionReceipt.callerInputConstraints,
    });
    expect(rejected).not.toHaveBeenCalled();
    const guestTurn = await queue.waitForMessagesAndGetAsString();
    expect(guestTurn?.message.text).toBe('from a guest');
    expect(guestTurn?.mode).toMatchObject({ permissionMode: 'safe-yolo', causalPermissionAuthority: { admittedPermissionCeiling: 'safe-yolo' } });
    expect(guestTurn?.message.causalPermissionAuthority).toMatchObject({ admittedPermissionCeiling: 'safe-yolo' });
    expect(current).toBe('yolo');

    const ownerReceipt = SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner' });
    harness.emit({ role: 'user', content: { type: 'text', text: 'from the owner' }, localId: 'owner',
      meta: settledIn(ownerReceipt, {}), inputAdmissionReceipt: ownerReceipt });
    expect((await queue.waitForMessagesAndGetAsString())?.mode)
      .toMatchObject({ permissionMode: 'yolo', causalPermissionAuthority: { admittedPermissionCeiling: 'yolo' } });
  });

  it.each([
    { name: "the owner's message in the mode chosen since", writer: 'owner', written: 'read-only', current: 'yolo', expected: 'yolo' },
    { name: "the owner's message in a stricter mode chosen since", writer: 'owner', written: 'yolo', current: 'read-only', expected: 'read-only' },
    { name: "the owner's message sent through a computer in the mode chosen since", writer: 'owner', throughComputer: 'owner',
      written: 'yolo', current: 'default', expected: 'default' },
    { name: "a guest's message sent through a computer in a stricter mode", writer: 'owner', throughComputer: 'guest',
      written: 'yolo', current: 'default', expected: 'default' },
    { name: "a guest's message sent through a computer never in a wider mode", writer: 'owner', throughComputer: 'guest',
      written: 'read-only', current: 'yolo', expected: 'read-only' },
    { name: "a guest's message in no more than the guest may use", writer: 'sharedEditor', written: 'read-only', current: 'yolo', expected: 'safe-yolo' },
    { name: "a limited guest's message in its own mode when the Session's is out of reach", writer: 'sharedEditor', granted: ['default'],
      written: 'default', current: 'safe-yolo', expected: 'default' },
    { name: "an Agent's message in its own mode", writer: 'owner', fromSession: true, written: 'read-only', current: 'yolo', expected: 'read-only' },
    { name: 'a message that only waited in its own mode', writer: 'owner', waited: true, written: 'read-only', current: 'yolo', expected: 'read-only' },
  ] as const)('sends $name when a person sends it again', async (row) => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>((mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    const harness = createSessionHarness();
    const rejected = vi.fn();
    registerPermissionModeMessageQueueBinding({ session: harness.session, queue,
      getCurrentPermissionMode: () => row.current, setCurrentPermissionMode: () => {},
      inFlightSteer: { isTurnInFlight: () => false, supportsInFlightSteer: () => false,
        steerText: async () => {}, registerProviderAcceptedEffect: () => {}, rejectPromptBeforeProvider: rejected } });
    const callerInputConstraints = row.writer === 'owner' ? undefined
      : { models: null, permissionModes: 'granted' in row && row.granted ? [...row.granted] : [...NON_BYPASSING_SESSION_PERMISSION_MODES] };
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse('fromSession' in row ? { v: 1, issuer: 'authenticatedMachine' }
      : 'throughComputer' in row ? { v: 1, issuer: 'authenticatedMachine', verifiedPresentUser: true, actorAccountId: row.throughComputer,
        sessionRelationship: row.throughComputer === 'owner' ? 'owner' : 'nonOwner',
        admittedTarget: { homeId: 'home', accountId: 'owner', sessionId: 'receiver', machineId: 'computer', installationId: 'installation' } }
      : { v: 1, issuer: 'authenticatedAccount', actorAccountId: row.writer, sessionRelationship: row.writer,
        ...(callerInputConstraints ? { callerInputConstraints } : {}) });
    const { request } = buildTrustedHostSessionInputAdmissionV1('ui');
    const attachment = { id: 'report', name: 'report.txt', path: '.happier/uploads/messages/again/report.txt', sizeBytes: 42 };
    // Admitted while the Session still ran in the mode the message names.
    const meta = withSessionInputAuthorityV1({ permissionMode: row.written,
      happier: { kind: 'attachments.v1', payload: { attachments: [attachment] } } }, settleSessionInputRequestV1({
      request: 'fromSession' in row ? { ...request, producer: 'sessionAction' as const,
        sourceSession: { sourceSessionId: 'helper', sourceTurnId: 'helper-turn', via: 'action' } } : request,
      currentSessionPermissionCeiling: row.written, inputAdmissionReceipt }));
    harness.emit({ role: 'user', content: { type: 'text', text: 'Look at this' }, localId: 'again', meta, inputAdmissionReceipt,
      ...(callerInputConstraints ? { callerInputConstraints } : {}), ...('waited' in row ? {} : { sentAgainAfterRefusal: true }) } as UserMessage);
    expect(rejected).not.toHaveBeenCalled();
    const turn = await queue.waitForMessagesAndGetAsString();
    expect(turn?.message.text).toContain('Look at this');
    expect(turn?.message.attachments).toEqual([attachment]);
    expect(turn?.mode).toMatchObject({ permissionMode: row.expected, causalPermissionAuthority: { admittedPermissionCeiling: row.expected } });
  });

  it('still refuses a yolo message sent with a limited token of the owner', () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>((mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    const harness = createSessionHarness();
    const rejected = vi.fn();
    registerPermissionModeMessageQueueBinding({
      session: harness.session, queue, getCurrentPermissionMode: () => 'yolo', setCurrentPermissionMode: () => {},
      inFlightSteer: { isTurnInFlight: () => false, supportsInFlightSteer: () => false,
        steerText: async () => {}, registerProviderAcceptedEffect: () => {}, rejectPromptBeforeProvider: rejected },
    });
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner',
      callerInputConstraints: { models: null, permissionModes: [...NON_BYPASSING_SESSION_PERMISSION_MODES] },
    });
    harness.emit({ role: 'user', content: { type: 'text', text: 'limited' }, localId: 'limited', meta: { permissionMode: 'yolo' },
      inputAdmissionReceipt, callerInputConstraints: inputAdmissionReceipt.callerInputConstraints });
    expect(queue.size()).toBe(0);
    expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ localIds: ['limited'], reason: 'permission_mode_not_granted' }));
  });

  it('rechecks the effective model before in-flight steer and does not constrain the next caller', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>((mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    const harness = createSessionHarness();
    const modelA: ProviderBoundModelRef = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'A' };
    let active = modelA;
    const rejected = vi.fn();
    const steerText = vi.fn(async () => {});
    registerPermissionModeMessageQueueBinding({
      session: harness.session,
      agentTargetKey: modelA.agentTargetKey,
      queue, getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {},
      inFlightSteer: { readActiveModelSelection: () => active, isTurnInFlight: () => true,
        supportsInFlightSteer: () => true, steerText, registerProviderAcceptedEffect: () => {}, rejectPromptBeforeProvider: rejected,
      },
    });
    harness.emit({ role: 'user', content: { type: 'text', text: 'restricted' }, localId: 'restricted', meta: {},
      callerInputConstraints: { models: [modelA], permissionModes: null },
    });
    active = { ...modelA, modelId: 'B' };
    await vi.waitFor(() => expect(rejected).toHaveBeenCalledWith(expect.objectContaining({
      localIds: ['restricted'], reason: 'model_not_granted',
    })));
    expect(steerText).not.toHaveBeenCalled();
    harness.emit({ role: 'user', content: { type: 'text', text: 'unrestricted' }, localId: 'unrestricted', meta: {} });
    await vi.waitFor(() => expect(steerText).toHaveBeenCalledWith(expect.stringContaining('unrestricted'), expect.anything()));
  });

  function createSessionHarness(initialMetadata?: Metadata) {
    let userMessageHandler: ((message: UserMessage) => boolean | void) | null = null;
    let metadata =
      initialMetadata ?? ({ permissionMode: 'default', permissionModeUpdatedAt: 0 } as unknown as Metadata);

    return {
      session: {
        sessionId: 'receiver',
        onUserMessage: (handler: (message: UserMessage) => boolean | void) => {
          userMessageHandler = handler;
        },
        updateMetadata: (updater: (current: Metadata) => Metadata) => {
          metadata = updater(metadata);
        },
      },
      emit: (message: UserMessage) => {
        if (!userMessageHandler) throw new Error('missing onUserMessage handler');
        return userMessageHandler(message);
      },
      getMetadata: () => metadata,
    };
  }

  function createHarness(activeSelection: SessionModelRef = {
    agentTargetKey: 'agent:happier.agent.opencode/opencode',
    providerConnectionId: null,
    modelId: 'default',
  }) {
    const queueCalls: Array<{
      type: 'push' | 'isolate' | 'clear';
      message: PermissionModeQueuedPrompt;
      mode: PermissionModeQueuedPromptMode;
    }> = [];
    let currentPermissionMode: PermissionMode | undefined;
    const sessionHarness = createSessionHarness();
    const rejectPromptBeforeProvider = vi.fn();

    const binding = registerPermissionModeMessageQueueBinding({
      session: sessionHarness.session,
      agentTargetKey: activeSelection.agentTargetKey,
      queue: {
        getContextOnlyMessages: () => [],
        push: (message: PermissionModeQueuedPrompt, mode: PermissionModeQueuedPromptMode) =>
          queueCalls.push({ type: 'push', message, mode }),
        pushIsolate: (message: PermissionModeQueuedPrompt, mode: PermissionModeQueuedPromptMode) =>
          queueCalls.push({ type: 'isolate', message, mode }),
        pushIsolateAndClear: (message: PermissionModeQueuedPrompt, mode: PermissionModeQueuedPromptMode) =>
          queueCalls.push({ type: 'clear', message, mode }),
      },
      getCurrentPermissionMode: () => currentPermissionMode,
      setCurrentPermissionMode: (mode: PermissionMode | undefined) => {
        currentPermissionMode = mode;
      },
      inFlightSteer: {
        readActiveModelSelection: () => activeSelection,
        supportsInFlightSteer: () => false,
        isTurnInFlight: () => false,
        steerText: async () => undefined,
        rejectPromptBeforeProvider,
        registerProviderAcceptedEffect: () => undefined,
      },
    });

    return {
      bindSession: binding.bindSession,
      emit: sessionHarness.emit,
      session: sessionHarness.session,
      getCurrentPermissionMode: () => currentPermissionMode,
      getMetadata: sessionHarness.getMetadata,
      queueCalls,
      rejectPromptBeforeProvider,
    };
  }

  it.each([
    { name: 'the model the owner took the choice back to', resend: true, owner: true, sameRoute: true, expected: 'working' },
    { name: 'its carried model when the message only waited', resend: false, owner: true, sameRoute: true, expected: 'refused' },
    { name: 'its carried model when a collaborator wrote it', resend: true, owner: false, sameRoute: true, expected: 'refused' },
    { name: 'the model chosen on another gateway', resend: true, owner: true, sameRoute: false, expected: 'working' },
    { name: "its carried model when the owner's limited token sent it", resend: true, owner: true, sameRoute: false, writer: 'limitedToken', expected: 'refused' },
    { name: 'its carried model when an Agent wrote it', resend: true, owner: true, sameRoute: false, writer: 'agent', expected: 'refused' },
  ])('queues a held Connected Account message on $name', ({ resend, owner, sameRoute, writer, expected }) => {
    const ref = {
      source: 'connected_account',
      purpose: { consumer: { pluginId: 'example.gateway', localId: 'gateway' }, purpose: 'inference' },
      endpointTemplateId: 'inference',
      agentTargetKey: 'agent:happier.agent.opencode/opencode',
      modelId: 'refused',
    } as const;
    const harness = createHarness({ ...ref, endpointTemplateId: sameRoute ? ref.endpointTemplateId : 'other', modelId: 'working' });
    const callerInputConstraints = writer === 'limitedToken'
      ? { models: null, permissionModes: [...NON_BYPASSING_SESSION_PERMISSION_MODES] } : undefined;
    const { request } = buildTrustedHostSessionInputAdmissionV1('ui');
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse(writer === 'agent' ? { v: 1, issuer: 'authenticatedMachine' } : {
      v: 1, issuer: 'authenticatedAccount', actorAccountId: owner ? 'owner' : 'editor',
      sessionRelationship: owner ? 'owner' : 'sharedEditor',
      ...(callerInputConstraints ? { callerInputConstraints } : {}),
    });
    const meta = withSessionInputAuthorityV1(withSessionMessageModelSelectionV1({}, { v: 2, updatedAt: 42, ref }), settleSessionInputRequestV1({
      request: writer === 'agent' ? { ...request, producer: 'sessionAction',
        sourceSession: { sourceSessionId: 'helper', sourceTurnId: 'helper-turn', via: 'action' } } : request,
      currentSessionPermissionCeiling: 'default',
      inputAdmissionReceipt,
    }));
    harness.emit({ role: 'user', content: { type: 'text', text: 'held input' }, localId: 'held',
      meta, inputAdmissionReceipt, ...(callerInputConstraints ? { callerInputConstraints } : {}), ...(resend ? { sentAgainAfterRefusal: true } : {}) });
    expect(harness.queueCalls).toMatchObject([
      { message: { localId: 'held', text: 'held input' }, mode: { modelSelection: { ...ref, modelId: expected, ...(expected === 'working' && !sameRoute ? { endpointTemplateId: 'other' } : {}) } } },
    ]);
  });

  it('queues an owner message from a stale gateway copy on the newer Session choice during replacement', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>((mode) => JSON.stringify(mode), {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    const gateway = {
      source: 'connected_account',
      purpose: { consumer: { pluginId: 'example.gateway', localId: 'gateway' }, purpose: 'inference' },
      endpointTemplateId: 'inference',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      modelId: 'gateway-model',
    } as const;
    const native = { agentTargetKey: gateway.agentTargetKey, providerConnectionId: null, modelId: 'native-model' };
    const stale = { v: 2, updatedAt: 42, ref: gateway } as const;
    let currentChoice: SessionModelSelection = stale;
    const inFlightSteer = {
      readSessionModelSelectionIntent: () => currentChoice,
      readSavedNativeModelSelection: () => native,
      readActiveModelSelection: () => null,
      isTurnInFlight: () => false,
      supportsInFlightSteer: () => false,
      steerText: async () => {},
      registerProviderAcceptedEffect: () => {},
    };
    registerPermissionModeMessageQueueBinding({
      session: harness.session, agentTargetKey: gateway.agentTargetKey, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {}, inFlightSteer,
    });
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner',
    });
    const authority = settleSessionInputRequestV1({
      request: buildTrustedHostSessionInputAdmissionV1('ui').request,
      currentSessionPermissionCeiling: 'default', inputAdmissionReceipt,
    });

    // The replacement has committed its choice and the previous runtime no longer has an active model.
    currentChoice = { v: 1, updatedAt: 43, ref: native };
    const later = { ...stale, updatedAt: 44, ref: { ...gateway, modelId: 'picked-after-replacement' } };
    for (const [localId, selection, sentAgainAfterRefusal] of [
      ['stale-device', stale, false],
      ['later-choice', later, true],
    ] as const) {
      harness.emit({
        role: 'user', content: { type: 'text', text: localId }, localId, inputAdmissionReceipt,
        meta: withSessionInputAuthorityV1(withSessionMessageModelSelectionV1({}, selection), authority),
        ...(sentAgainAfterRefusal ? { sentAgainAfterRefusal: true } : {}),
      });
    }

    expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({
      message: { localIds: ['stale-device'] }, mode: { modelSelection: native },
    });
    expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({
      message: { localIds: ['later-choice'] }, mode: { modelSelection: later.ref },
    });
  });

  it.each([1, 2] as const)('delivers an explicitly retried native ACP V%i input with the newly chosen model before the next queued input', async (version) => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>((mode) => JSON.stringify(mode), {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const harness = createSessionHarness();
    const refused = {
      agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:qa-fixture',
      providerConnectionId: null,
      modelId: 'retired',
    } as const;
    const chosen = { ...refused, modelId: 'local' };
    registerPermissionModeMessageQueueBinding({
      session: harness.session, agentTargetKey: refused.agentTargetKey, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {},
      inFlightSteer: {
        readActiveModelSelection: () => refused, readArmedModelSelection: () => chosen,
        isTurnInFlight: () => false, supportsInFlightSteer: () => false,
        steerText: async () => {}, registerProviderAcceptedEffect: () => {},
      },
    });
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner',
    });
    const authority = settleSessionInputRequestV1({
      request: buildTrustedHostSessionInputAdmissionV1('ui').request,
      currentSessionPermissionCeiling: 'default', inputAdmissionReceipt,
    });
    const next = { ...refused, modelId: 'another-queued-model' };
    const nativeSelection = (ref: typeof refused | typeof next) => version === 1
      ? { v: 1 as const, updatedAt: 42, ref }
      : { v: 2 as const, updatedAt: 42, ref: { source: 'native' as const, agentTargetKey: ref.agentTargetKey, modelId: ref.modelId } };
    for (const [localId, ref, retried] of [['held', refused, true], ['later', next, false]] as const) {
      harness.emit({
        role: 'user', content: { type: 'text', text: localId }, localId, inputAdmissionReceipt,
        meta: withSessionInputAuthorityV1(withSessionMessageModelSelectionV1({}, nativeSelection(ref)), authority),
        ...(retried ? { sentAgainAfterRefusal: true } : {}),
      });
    }

    expect((await queue.waitForMessagesAndGetAsString())).toMatchObject({
      message: { localIds: ['held'] }, mode: { modelSelection: chosen },
    });
    expect((await queue.waitForMessagesAndGetAsString())).toMatchObject({
      message: { localIds: ['later'] }, mode: { modelSelection: nativeSelection(next).ref },
    });
  });

  it('queues regular messages with the current permission mode', () => {
    const harness = createHarness();

    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'hello world' },
      localId: 'local-1',
      meta: {},
    } as UserMessage);

    expect(harness.queueCalls).toEqual([
      {
        type: 'push',
        message: {
          text: 'hello world',
          localId: 'local-1',
          localIds: ['local-1'],
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
        mode: {
          permissionMode: 'default',
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
      },
    ]);
  });

  it('preserves canonical image input through structured steer', async () => {
    const sessionHarness = createSessionHarness();
    const queueCalls: Array<{ type: 'push' | 'isolate' | 'clear'; message: PermissionModeQueuedPrompt }> = [];
    const steerText = vi.fn(async (_text: string, _meta?: unknown) => undefined);
    const structuredInput = {
      v: 1 as const,
      imageInputs: [{
        id: 'image-1',
        kind: 'localImage' as const,
        path: '.happier/uploads/messages/message-1/image.png',
        mimeType: 'image/png',
        sizeBytes: 4,
        sha256: 'a'.repeat(64),
        provenance: { kind: 'sessionAttachmentUpload' as const },
      }],
    };

    registerPermissionModeMessageQueueBinding({
      session: sessionHarness.session,
      queue: {
        getContextOnlyMessages: () => [],
        push: (message: PermissionModeQueuedPrompt) => queueCalls.push({ type: 'push', message }),
        pushIsolate: (message: PermissionModeQueuedPrompt) => queueCalls.push({ type: 'isolate', message }),
        pushIsolateAndClear: (message: PermissionModeQueuedPrompt) => queueCalls.push({ type: 'clear', message }),
      },
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => undefined,
      inFlightSteer: {
        supportsInFlightSteer: () => true,
        isTurnInFlight: () => true,
        steerText,
        registerProviderAcceptedEffect: () => undefined,
      },
    });

    sessionHarness.emit({
      role: 'user',
      content: { type: 'text', text: 'inspect this image' },
      localId: 'local-image-1',
      meta: {
        happierStructuredInputV1: structuredInput,
      },
    } as UserMessage);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(queueCalls).toEqual([]);
    expect(steerText.mock.calls[0]?.[1]).toMatchObject({ localId: 'local-image-1',
      structuredInput: { v: 1, imageInputs: [{ id: 'image-1', kind: 'localImage',
        path: '.happier/uploads/messages/message-1/image.png', mimeType: 'image/png' }] } });
  });

  it('renders a Session reference in structured steer', async () => {
    const sessionHarness = createSessionHarness();
    const queueCalls: Array<{ type: 'push' | 'isolate' | 'clear'; message: PermissionModeQueuedPrompt }> = [];
    const steerText = vi.fn(async (_text: string, _meta?: unknown) => undefined);
    const structuredInput = {
      v: 1 as const,
      mentions: [{
        kind: MENTION_KIND_V1.session,
        ref: buildMentionRefForKindV1(MENTION_KIND_V1.session, 'source-session'),
        token: '@session:source',
        start: 0,
        end: 15,
      }],
    };

    registerPermissionModeMessageQueueBinding({
      session: sessionHarness.session,
      queue: {
        getContextOnlyMessages: () => [],
        push: (message: PermissionModeQueuedPrompt) => queueCalls.push({ type: 'push', message }),
        pushIsolate: (message: PermissionModeQueuedPrompt) => queueCalls.push({ type: 'isolate', message }),
        pushIsolateAndClear: (message: PermissionModeQueuedPrompt) => queueCalls.push({ type: 'clear', message }),
      },
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => undefined,
      inFlightSteer: {
        supportsInFlightSteer: () => true,
        isTurnInFlight: () => true,
        steerText,
        registerProviderAcceptedEffect: () => undefined,
      },
    });

    sessionHarness.emit({
      role: 'user',
      content: { type: 'text', text: 'compare with @session:source' },
      localId: 'local-mention-1',
      meta: {
        happierStructuredInputV1: structuredInput,
      },
    } as UserMessage);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(queueCalls).toEqual([]);
    expect(steerText.mock.calls[0]?.[0]).toContain('source-session');
    expect(steerText.mock.calls[0]?.[0]).toContain('compare with @session:source');
    expect(steerText.mock.calls[0]?.[1]).toMatchObject({ localId: 'local-mention-1', structuredInput: { v: 1 } });
  });

  it('carries only the exact admitted SessionMedia items alongside their Composer refs', () => {
    const harness = createHarness();
    const media = {
      id: 'media-review-1',
      role: 'input' as const,
      category: 'attachment' as const,
      mediaKind: 'image' as const,
      mimeType: 'image/png',
      name: 'review.png',
      path: '.happier/uploads/messages/session-1/local-review/review.png',
      sizeBytes: 67,
      sha256: 'a'.repeat(64),
      origin: { source: 'user-upload' as const },
    };

    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'inspect this review image' },
      localId: 'local-review',
      meta: {
        happierStructuredInputV1: {
          v: 1,
          composerAttachments: [{
            v: 1,
            instanceId: 'review-media-1',
            attachment: { pluginId: 'acme.review', localId: 'review-media' },
            key: 'review-image',
            value: { reviewId: '42' },
            presentation: { label: 'Review image', typeLabel: 'Review media' },
            content: { kind: 'sessionMedia', mediaId: media.id },
          }],
        },
        happier: {
          kind: 'session_media.v1',
          payload: { media: [media] },
        },
      },
    } as UserMessage);

    expect(harness.queueCalls).toMatchObject([{
      type: 'isolate',
      message: {
        localId: 'local-review',
        structuredInput: {
          composerAttachments: [{ content: { kind: 'sessionMedia', mediaId: media.id } }],
        },
        sessionMedia: [media],
      },
    }]);
  });

  it('rejects a malformed canonical envelope instead of falling back to a text-only prompt', () => {
    const harness = createHarness();

    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'do not dispatch forged attachment data' },
      localId: 'forged-canonical-input',
      meta: {
        happierStructuredInputV1: {
          v: 1,
          resolvedComposerAttachments: [{ instanceId: 'forged' }],
        },
      },
    } as UserMessage);

    expect(harness.queueCalls).toEqual([]);
    expect(harness.rejectPromptBeforeProvider).toHaveBeenCalledWith({
      localIds: ['forged-canonical-input'],
      userMessageSeq: null,
    });
  });

  it('refuses only the composer attachment whose media is still an unfinalized staged claim', () => {
    // A queued Pending row stores raw Message *ingress*: only the target daemon's
    // `finalizeComposerStagedMediaToSession`, which runs inside canonical Message
    // admission, replaces this transfer-owned claim with the durable `sessionMedia`
    // reference. The queue binding consumes the admitted envelope only, so an envelope
    // that never reached that finalizer must fail closed rather than hand the provider a
    // stage id it cannot resolve — while the same attachment without a staged claim is
    // ordinary admitted input and still reaches the queue.
    const attachment = {
      v: 1,
      instanceId: 'review-media-1',
      attachment: { pluginId: 'acme.review', localId: 'review-media' },
      key: 'review-image',
      value: { reviewId: '42' },
      presentation: { label: 'Review image', typeLabel: 'Review media' },
    };
    const stagedContent = {
      kind: 'stagedMedia',
      handle: {
        v: 1,
        id: 'stage-review-1',
        executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
        owner: { pluginId: 'acme.review', localId: 'review-media' },
        mediaKind: 'image',
        mimeType: 'image/png',
        name: 'review.png',
        sizeBytes: 67,
        sha256: 'a'.repeat(64),
      },
    };

    const staged = createHarness();
    staged.emit({
      role: 'user',
      content: { type: 'text', text: 'look at this screenshot' },
      localId: 'pending-staged-media',
      meta: {
        happierStructuredInputV1: {
          v: 1,
          composerAttachments: [{ ...attachment, content: stagedContent }],
        },
      },
    } as UserMessage);

    expect(staged.queueCalls).toEqual([]);
    expect(staged.rejectPromptBeforeProvider).toHaveBeenCalledWith({
      localIds: ['pending-staged-media'],
      userMessageSeq: null,
    });

    const finalized = createHarness();
    finalized.emit({
      role: 'user',
      content: { type: 'text', text: 'look at this screenshot' },
      localId: 'pending-contentless-attachment',
      meta: {
        happierStructuredInputV1: { v: 1, composerAttachments: [attachment] },
      },
    } as UserMessage);

    expect(finalized.queueCalls).toMatchObject([{
      type: 'isolate',
      message: {
        localId: 'pending-contentless-attachment',
        structuredInput: { composerAttachments: [attachment] },
      },
    }]);
    expect(finalized.rejectPromptBeforeProvider).not.toHaveBeenCalled();
  });

  it('does not decode a raw attachment envelope as structured input', () => {
    const harness = createHarness();
    const attachment = {
      v: 1,
      instanceId: 'review-instance-1',
      attachment: { pluginId: 'acme.review-comments', localId: 'review-comment' },
      key: 'review-42',
      value: { reviewId: '42' },
      presentation: { label: 'Review #42', typeLabel: 'Review comment' },
    };

    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'inspect this review' },
      localId: 'raw-attachment-without-admission',
      meta: {
        happier: {
          kind: 'attachments.v1',
          payload: { attachments: [attachment] },
        },
      },
    } as UserMessage);

    expect(harness.queueCalls).toMatchObject([{
      type: 'push',
      message: {
        text: 'inspect this review',
        localId: 'raw-attachment-without-admission',
      },
    }]);
    expect(harness.queueCalls[0]?.message.structuredInput).toBeUndefined();
  });

  it('threads the committed user-message seq into the queued prompt for exact local-command replay suppression', () => {
    const queueCalls: Array<{ message: PermissionModeQueuedPrompt }> = [];
    let userMessageHandler: ((message: UserMessage) => boolean | void) | null = null;

    registerPermissionModeMessageQueueBinding({
      session: {
        onUserMessage: (handler: (message: UserMessage) => boolean | void) => {
          userMessageHandler = handler;
        },
        updateMetadata: () => void 0,
        getCommittedUserMessageSeq: (localId: string) => (localId === 'local-seq-1' ? 42 : null),
        sessionId: 'receiver',
      },
      queue: {
        getContextOnlyMessages: () => [],
        push: (message: PermissionModeQueuedPrompt) => queueCalls.push({ message }),
        pushIsolate: (message: PermissionModeQueuedPrompt) => queueCalls.push({ message }),
        pushIsolateAndClear: (message: PermissionModeQueuedPrompt) => queueCalls.push({ message }),
      },
      getCurrentPermissionMode: () => 'default' as PermissionMode,
      setCurrentPermissionMode: () => void 0,
    });

    userMessageHandler!({
      role: 'user',
      content: { type: 'text', text: 'confirm me later' },
      localId: 'local-seq-1',
      meta: {},
    } as UserMessage);

    expect(queueCalls).toEqual([
      {
        message: {
          text: 'confirm me later',
          localId: 'local-seq-1',
          localIds: ['local-seq-1'],
          userMessageSeq: 42,
          userMessageSeqs: [42],
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
      },
    ]);
  });

  it('queues the message permission intent without changing the owner baseline', () => {
    const harness = createHarness();

    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'approve this' },
      localId: 'local-2',
      meta: { permissionMode: 'acceptEdits' },
      createdAt: 42,
    } as UserMessage);

    expect(harness.getCurrentPermissionMode()).toBeUndefined();
    expect(harness.getMetadata().permissionMode).toBe('default');
    expect(harness.getMetadata().permissionModeUpdatedAt).toBe(0);
    expect(harness.queueCalls).toEqual([
      {
        type: 'push',
        message: {
          text: 'approve this',
          localId: 'local-2',
          localIds: ['local-2'],
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
        mode: {
          permissionMode: 'safe-yolo',
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
      },
    ]);
  });

  it('delivers a queued Gemini prompt from the released App without applying a model named auto', () => {
    const harness = createHarness({
      source: 'native',
      agentTargetKey: 'agent:happier.agent.gemini/gemini',
      modelId: 'default',
    });
    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'first prompt' },
      localId: 'released-first-prompt',
      meta: { model: 'auto' },
    } as UserMessage);

    expect(harness.rejectPromptBeforeProvider).not.toHaveBeenCalled();
    expect(harness.queueCalls).toHaveLength(1);
    expect(harness.queueCalls[0].message.text).toBe('first prompt');
    expect(harness.queueCalls[0].mode).not.toHaveProperty('modelSelection');
  });

  it.each([
    { source: 'native', agentTargetKey: 'agent:happier.agent.gemini/gemini', modelId: 'auto' },
    { source: 'account_provider_connection', agentTargetKey: 'agent:happier.agent.gemini/gemini',
      providerConnectionId: ProviderConnectionIdSchema.parse('pc_openrouter'), modelId: 'auto' },
    { agentTargetKey: 'agent:happier.agent.cursor/cursor', providerConnectionId: null, modelId: 'auto' },
  ] satisfies SessionModelRef[])('preserves a named auto prompt choice for %j', ref => {
    const harness = createHarness(ref);
    const structured = 'source' in ref && ref.source === 'native' ? { v: 2, updatedAt: 42, ref } : undefined;
    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'use this model' },
      localId: 'explicit-auto',
      meta: { model: 'auto', ...(structured ? { modelSelectionV1: structured } : {}) },
    } as UserMessage);

    expect(harness.queueCalls).toHaveLength(1);
    expect(harness.queueCalls[0].mode.modelSelection).toEqual(ref);
  });

  it('queues model overrides from user message metadata as a prompt mode dimension', () => {
    const harness = createHarness();

    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'use this model' },
      localId: 'local-model-1',
      meta: { model: ' opencode/big-pickle ' },
    } as UserMessage);

    expect(harness.queueCalls).toEqual([
      {
        type: 'push',
        message: {
          text: 'use this model',
          localId: 'local-model-1',
          localIds: ['local-model-1'],
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
        mode: {
          permissionMode: 'default',
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
          modelSelection: {
            agentTargetKey: 'agent:happier.agent.opencode/opencode',
            providerConnectionId: null,
            modelId: 'opencode/big-pickle',
          },
        },
      },
    ]);
  });

  it.each([
    [1, { providerConnectionId: 'pc_openrouter', modelId: 'default' }],
    [2, { source: 'account_provider_connection', providerConnectionId: 'pc_work', modelId: 'provider-model' }],
    [2, { source: 'native', modelId: 'default' }],
  ] as const)('queues the exact message model for selection v%s (%j)', (v, input) => {
    const ref = { agentTargetKey: 'agent:happier.agent.opencode/opencode', ...input };
    const harness = createHarness();

    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'use this model' },
      localId: 'local-structured-model-1',
      meta: {
        model: 'stale-native-model',
        modelSelectionV1: {
          v,
          updatedAt: 42,
          ref,
        },
      },
    } as UserMessage);

    expect(harness.queueCalls).toEqual([
      {
        type: 'push',
        message: {
          text: 'use this model',
          localId: 'local-structured-model-1',
          localIds: ['local-structured-model-1'],
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
        mode: {
          permissionMode: 'default',
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
          modelSelection: ref,
        },
      },
    ]);
  });

  it('fails closed for a legacy model-only message when the active selection is Provider-bound', () => {
    const harness = createHarness({
      agentTargetKey: 'agent:happier.agent.opencode/opencode',
      providerConnectionId: ProviderConnectionIdSchema.parse('pc_openrouter'),
      modelId: 'provider-active',
    });

    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'must not bypass the Provider owner' },
      localId: 'local-provider-legacy-model',
      meta: { model: 'legacy-bypass' },
    } as UserMessage);

    expect(harness.queueCalls).toEqual([]);
  });

  it('rejects before provider effect when structured model metadata is invalid or targets another agent', () => {
    const harness = createHarness();

    for (const [localId, modelSelectionV1] of [
      ['local-invalid-model', { v: 1, updatedAt: 42, ref: { agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: 'pc_1', modelId: 'invalid\nmodel' } }],
      ['local-wrong-target', { v: 1, updatedAt: 43, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_1', modelId: 'provider-model' } }],
    ] as const) {
      harness.emit({
        role: 'user',
        content: { type: 'text', text: localId },
        localId,
        meta: { model: 'must-not-apply', modelSelectionV1 },
      } as UserMessage);
    }

    expect(harness.queueCalls).toEqual([]);
    expect(harness.rejectPromptBeforeProvider.mock.calls).toEqual([
      [{
        localIds: ['local-invalid-model'],
        userMessageSeq: null,
      }],
      [{
        localIds: ['local-wrong-target'],
        userMessageSeq: null,
      }],
    ]);
  });

  it('keeps turn overrides local after bindSession swaps the client', () => {
    const harness = createHarness();
    const reboundSession = createSessionHarness();

    harness.bindSession(reboundSession.session);

    reboundSession.emit({
      role: 'user',
      content: { type: 'text', text: 'approve this' },
      localId: 'local-rebind-1',
      meta: { permissionMode: 'acceptEdits' },
      createdAt: 42,
    } as UserMessage);

    expect(reboundSession.getMetadata().permissionMode).toBe('default');
    expect(reboundSession.getMetadata().permissionModeUpdatedAt).toBe(0);
    expect(harness.getMetadata().permissionMode).toBe('default');
    expect(harness.getMetadata().permissionModeUpdatedAt).toBe(0);
    expect(harness.queueCalls).toEqual([
      {
        type: 'push',
        message: {
          text: 'approve this',
          localId: 'local-rebind-1',
          localIds: ['local-rebind-1'],
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
        mode: {
          permissionMode: 'safe-yolo',
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
      },
    ]);
  });

  it('ignores old-session user messages after bindSession swaps to a new client', () => {
    const harness = createHarness();
    const reboundSession = createSessionHarness();

    harness.bindSession(reboundSession.session);

    const accepted = harness.emit({
      role: 'user',
      content: { type: 'text', text: 'stale session message' },
      localId: 'local-stale-1',
      meta: { permissionMode: 'acceptEdits' },
      createdAt: 42,
    } as UserMessage);

    expect(accepted).toBe(false);
    expect(harness.getCurrentPermissionMode()).toBeUndefined();
    expect(harness.getMetadata().permissionMode).toBe('default');
    expect(harness.getMetadata().permissionModeUpdatedAt).toBe(0);
    expect(reboundSession.getMetadata().permissionMode).toBe('default');
    expect(reboundSession.getMetadata().permissionModeUpdatedAt).toBe(0);
    expect(harness.queueCalls).toEqual([]);
  });

  it('routes clear commands through isolate-and-clear queue path', () => {
    const harness = createHarness();

    harness.emit({
      role: 'user',
      content: { type: 'text', text: '/clear' },
      localId: 'local-3',
      meta: {},
    } as UserMessage);

    expect(harness.queueCalls).toEqual([
      {
        type: 'clear',
        message: {
          text: '/clear',
          localId: 'local-3',
          localIds: ['local-3'],
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
        mode: {
          permissionMode: 'default',
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
      },
    ]);
  });

  it.each(['/clear', '/compact preserve the summary'])('isolates structured input even when %s is non-steerable', (text) => {
    const harness = createHarness();

    harness.emit({
      role: 'user',
      content: { type: 'text', text },
      localId: `local-structured-${text.startsWith('/clear') ? 'clear' : 'compact'}`,
      meta: {
        happierStructuredInputV1: {
          v: 1,
          skillMentions: [{ name: 'review', path: '/skills/review/SKILL.md' }],
        },
      },
    } as UserMessage);

    expect(harness.queueCalls).toMatchObject([
      {
        type: 'isolate',
        message: {
          text,
          localId: `local-structured-${text.startsWith('/clear') ? 'clear' : 'compact'}`,
          localIds: [`local-structured-${text.startsWith('/clear') ? 'clear' : 'compact'}`],
          structuredInput: {
            v: 1,
            skillMentions: [{ name: 'review', path: '/skills/review/SKILL.md' }],
          },
        },
        mode: { permissionMode: 'default' },
      },
    ]);
  });

  it('steers ordinary input while the saved native default has a different opened model id', async () => {
    const harness = createSessionHarness();
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode');
    const active = { agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: null, modelId: 'opened-model' } as const;
    const unexpectedTransition = async (): Promise<never> => { throw new Error('Expected to steer the running turn'); };
    const coordinator = createSessionModelTransitionCoordinator({
      runId: 'receiver', agentTargetKey: active.agentTargetKey, initialActiveTargetConfirmed: true,
      initialActiveTarget: {
        selection: active, policy: 'live', providerBinding: null,
        sessionBindingMetadata: null, runtimeBindingBasis: null, revalidateBeforeEffect: async () => true,
      },
      readModelSelectionIntent: () => ({ v: 1, ref: { ...active, modelId: 'default' }, updatedAt: 1 }),
      isCurrentRun: () => true, checkCurrentPublisherAuthority: unexpectedTransition,
      authorize: unexpectedTransition, publishIntent: unexpectedTransition, applyRuntime: unexpectedTransition,
      publishActive: unexpectedTransition, revokeActiveSelectionProof: unexpectedTransition,
      fencePromptAdmission: unexpectedTransition, clearPromptAdmission: unexpectedTransition,
      transferPromptAdmission: unexpectedTransition,
    });
    const steerText = vi.fn(async () => {});
    registerPermissionModeMessageQueueBinding({
      session: harness.session, agentTargetKey: active.agentTargetKey, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {},
      inFlightSteer: {
        readActiveModelSelection: coordinator.readEffectiveModelSelection,
        readArmedModelSelection: coordinator.readArmedSelection,
        readSavedNativeModelSelection: coordinator.readSavedNativeSelection,
        isTurnInFlight: () => true, supportsInFlightSteer: () => true, steerText,
        registerProviderAcceptedEffect: () => {},
      },
    });
    harness.emit({ role: 'user', localId: 'nudge', content: { type: 'text', text: 'continue this turn' }, meta: {} });
    expect(queue.size()).toBe(0);
    await vi.waitFor(() => expect(steerText).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('continue this turn'), expect.objectContaining({ localId: 'nudge' }),
    ));
  });

  it.each([false, true])('passes the exact occurrence to a managed Session only while steering (managed: %s)', async (managed) => {
    const sessionHarness = createSessionHarness();
    const queueCalls: PermissionModeQueuedPrompt[] = [];
    const steerCalls: Array<Readonly<{ text: string; localId: string | null | undefined }>> = [];

    registerPermissionModeMessageQueueBinding({
      session: { ...sessionHarness.session, hasSessionManager: () => managed },
      queue: {
        getContextOnlyMessages: () => [],
        push: (message: PermissionModeQueuedPrompt) => {
          queueCalls.push(message);
        },
        pushIsolate: (message: PermissionModeQueuedPrompt) => {
          queueCalls.push(message);
        },
        pushIsolateAndClear: (message: PermissionModeQueuedPrompt) => {
          queueCalls.push(message);
        },
      },
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => undefined,
      inFlightSteer: {
        supportsInFlightSteer: () => true,
        isTurnInFlight: () => true,
        steerText: async (text, options) => {
          steerCalls.push({ text, localId: options?.localId });
        },
        registerProviderAcceptedEffect: () => undefined,
      },
    });

    sessionHarness.emit({
      role: 'user',
      content: { type: 'text', text: 'nudge active turn' },
      localId: 'local-steer-1',
      meta: {},
    } as UserMessage);

    await vi.waitFor(() => {
      expect(steerCalls).toHaveLength(1);
    });

    expect(queueCalls).toEqual([]);
    expect(steerCalls).toEqual([
      {
        text: `${managed ? LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK.replace('</happier_input_context>',
          'reportsOccurrence={"kind":"steer","localId":"local-steer-1"}\n</happier_input_context>') : LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK}\n\nnudge active turn`,
        localId: 'local-steer-1',
      },
    ]);
  });

  it.each([
    ['input_stopped_before_read', []],
    ['native_steer_requires_turn_admission', ['steered']],
  ] as const)('sends a steer refused with %s again only when Stop did not drop it', async (code, queuedAgain) => {
    const harness = createSessionHarness();
    const queue = new MessageQueue2<{ permissionMode: PermissionMode }, PermissionModeQueuedPrompt>(() => 'mode');
    const steerText = vi.fn(async (text: string) => {
      if (text.includes('also this')) {
        throw new RuntimeInputRejectionError({ kind: 'input-rejected', sessionId: 'session', emittedAtMs: 1, inputIds: ['steered'],
          diagnostic: { code, severity: 'error' }, retryable: false });
      }
    });
    registerPermissionModeMessageQueueBinding({
      session: harness.session, queue, getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => undefined,
      inFlightSteer: { supportsInFlightSteer: () => true, isTurnInFlight: () => true, steerText, registerProviderAcceptedEffect: () => undefined },
    });
    for (const [text, localId] of [['also this', 'steered'], ['and this', 'after']]) {
      harness.emit({ role: 'user', content: { type: 'text', text }, localId, meta: {} } as UserMessage);
    }
    await vi.waitFor(() => expect(steerText).toHaveBeenCalledTimes(2));
    expect(queue.queue.map(entry => entry.message.localId)).toEqual(queuedAgain);
  });

  it('lets a message wait for its own turn when the turn it was meant for had just ended', async () => {
    const harness = createSessionHarness();
    const queue = new MessageQueue2<{ permissionMode: PermissionMode }, PermissionModeQueuedPrompt>(() => 'mode');
    const settled: unknown[] = [];
    registerPermissionModeMessageQueueBinding({
      session: harness.session, queue, getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => undefined,
      inFlightSteer: { supportsInFlightSteer: () => true, isTurnInFlight: () => true, registerProviderAcceptedEffect: () => undefined,
        steerText: async () => {
          throw new RuntimeInputRejectionError({ kind: 'input-rejected', sessionId: 'session', emittedAtMs: 1, inputIds: ['late'],
            diagnostic: { code: 'native_steer_requires_turn_admission', severity: 'warning' }, retryable: true });
        },
        rejectPromptBeforeProvider: info => { settled.push(info.reason); },
        reportPromptEffectMayHaveOccurred: () => { settled.push('unknown whether it arrived'); } },
    });
    harness.emit({ role: 'user', content: { type: 'text', text: 'one more thing' }, localId: 'late', meta: {},
      pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_if_active' } } as UserMessage);
    await vi.waitFor(() => expect(settled).toEqual(['conditional_steer_unavailable']));
    expect(queue.size()).toBe(0);
  });

  it('fits an in-flight replay against the actual typed Forge evidence frame', async () => {
    const seedText = buildHappierReplayPromptFromDialog({ previousSessionId: 'parent', strategy: 'recent_messages',
      recentMessagesCount: null, maxPromptChars: configuration.replaySeedMaxChars,
      dialog: Array.from({ length: 180 }, (_unused, index) => ({ role: index % 2 ? 'User' as const : 'Assistant' as const,
        createdAt: index, text: 'T'.repeat(2000) })) });
    const harness = createSessionHarness({ permissionMode: 'default', permissionModeUpdatedAt: 0,
      replaySeedV1: { v: 1, seedText, sourceSessionId: 'parent', sourceCutoffSeqInclusive: 3, createdAtMs: 1 },
    } as unknown as Metadata);
    const session = Object.assign(harness.session, { getMetadataSnapshot: harness.getMetadata,
      readDurableProviderInputAcceptanceV1: async () => 'not_accepted' as const });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
      batcher: combinePermissionModeQueuedPrompts,
    });
    const steerText = vi.fn(async (_text: string) => undefined);
    registerPermissionModeMessageQueueBinding({ session, queue,
      getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
      inFlightSteer: { isTurnInFlight: () => true, supportsInFlightSteer: () => true, steerText,
        registerProviderAcceptedEffect() {},
        readStructuredInputDispatchServices: () => ({ sessionId: 'receiver',
          resolveComposerAttachmentForDispatch: async () => ({ attachments: [{ instanceId: 'entry-1', status: 'ready',
            forgeEvidence: { v: 1, items: [{ source: { kind: 'entry', label: 'Selected entry' },
              author: { kind: 'person' }, text: '<selected-evidence>🚀'.repeat(400) }] } }] }),
        }),
      },
    });
    const userText = 'continue this turn';
    harness.emit({ role: 'user', localId: 'local-steer-evidence', content: { type: 'text', text: userText },
      meta: { happierStructuredInputV1: { v: 1, composerAttachments: [{ v: 1, instanceId: 'entry-1',
        attachment: { pluginId: 'acme.entries', localId: 'entry' }, key: 'entry-1', value: { entryId: 'entry-1' },
        presentation: { label: 'Selected entry', typeLabel: 'Entry' } }] } },
    } as UserMessage);
    await vi.waitFor(() => expect(steerText).toHaveBeenCalledOnce());
    const prompt = steerText.mock.calls[0]?.[0] ?? '';
    expect(prompt).toContain('<happier_forge_evidence v="1">');
    expect(prompt).toContain('<recent_transcript>');
    expect(prompt.length - userText.length - 2).toBeLessThanOrEqual(configuration.replaySeedMaxChars);
    expect(queue.size()).toBe(0);
  });

  it('releases a replay-seed association when steerability is lost before provider dispatch', async () => {
    let metadata = {
      permissionMode: 'default',
      permissionModeUpdatedAt: 0,
      replaySeedV1: {
        v: 1,
        seedText: 'SEED',
        sourceSessionId: 'parent',
        sourceCutoffSeqInclusive: 3,
        createdAtMs: 123,
      },
    } as unknown as Metadata;
    let userMessageHandler: ((message: UserMessage) => boolean | void) | null = null;
    const session = {
      onUserMessage: (handler: (message: UserMessage) => boolean | void) => {
        userMessageHandler = handler;
      },
      getMetadataSnapshot: () => metadata,
      updateMetadata: (updater: (current: Metadata) => Metadata) => {
        metadata = updater(metadata);
      },
      readDurableProviderInputAcceptanceV1: async () => 'not_accepted' as const,
      sessionId: 'receiver',
    };
    const emitUserMessage = (message: UserMessage) => {
      if (!userMessageHandler) throw new Error('missing onUserMessage handler');
      return userMessageHandler(message);
    };
    const queueCalls: PermissionModeQueuedPrompt[] = [];
    const steerText = vi.fn(async () => undefined);
    let steerabilityReadCount = 0;

    registerPermissionModeMessageQueueBinding({
      session,
      queue: {
        getContextOnlyMessages: () => [],
        push: (message: PermissionModeQueuedPrompt) => queueCalls.push(message),
        pushIsolate: (message: PermissionModeQueuedPrompt) => queueCalls.push(message),
        pushIsolateAndClear: (message: PermissionModeQueuedPrompt) => queueCalls.push(message),
      },
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => undefined,
      inFlightSteer: {
        supportsInFlightSteer: () => true,
        isTurnInFlight: () => true,
        canSteerPrompt: () => {
          steerabilityReadCount += 1;
          return steerabilityReadCount === 1;
        },
        steerText,
        registerProviderAcceptedEffect: () => undefined,
      },
    });

    emitUserMessage({
      role: 'user',
      content: { type: 'text', text: 'nudge active turn' },
      localId: 'local-steer-seed',
      meta: {},
    } as UserMessage);

    await vi.waitFor(() => expect(queueCalls).toHaveLength(1));
    expect(steerText).not.toHaveBeenCalled();
    expect((metadata as Metadata & { replaySeedV1?: { seedText?: string; dispatchedToLocalId?: string } }).replaySeedV1)
      .toMatchObject({ seedText: 'SEED' });
    expect((metadata as Metadata & { replaySeedV1?: { dispatchedToLocalId?: string } }).replaySeedV1?.dispatchedToLocalId)
      .toBeUndefined();
  });

  it('reads appendSystemPrompt from prototype-less metadata objects', () => {
    const harness = createHarness();
    const meta = Object.assign(Object.create(null) as Record<string, unknown>, {
      appendSystemPrompt: 'Use the latest project conventions.',
    });

    harness.emit({
      role: 'user',
      content: { type: 'text', text: 'hello world' },
      localId: 'local-4',
      meta,
    } as UserMessage);

    expect(harness.queueCalls).toEqual([
      {
        type: 'push',
        message: {
          text: 'hello world',
          localId: 'local-4',
          localIds: ['local-4'],
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
        mode: {
          permissionMode: 'default',
          appendSystemPrompt: 'Use the latest project conventions.',
          inputContextBlock: LEGACY_UNKNOWN_INPUT_CONTEXT_BLOCK,
        },
      },
    ]);
  });
});
