import { describe, expect, it } from 'vitest';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { claimedPendingInputOriginal, nativePendingVerifiedPresentWriter } from '@/api/types';
import { prepareSessionInputForProviderDispatch } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import { parseSpecialCommand } from '@/cli/parsers/specialCommands';
import { resolveSessionFollowTurnEventV1, SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { formatFileReviewNoteV1 } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

import {
  appendNextTurnContextToQueuedPrompt,
  canRetainCollectedSessionMessage,
  combinePermissionModeQueuedPrompts,
  isNextTurnContextQueuedPrompt,
  normalizePermissionModeQueuedPromptLocalIds,
  type PermissionModeQueuedPrompt,
  type PermissionModeQueuedPromptMode,
} from './queuedPrompt';

describe('combinePermissionModeQueuedPrompts', () => {
  it('carries verified owner proof only for the original single Pending input', () => {
    const owner: PermissionModeQueuedPrompt = { text: 'Owner message', localId: 'owner', [nativePendingVerifiedPresentWriter]: 'owner' };
    const other: PermissionModeQueuedPrompt = { text: 'Another message', localId: 'other' };
    expect(combinePermissionModeQueuedPrompts([owner])[nativePendingVerifiedPresentWriter]).toBe('owner');
    expect(combinePermissionModeQueuedPrompts([owner, other])[nativePendingVerifiedPresentWriter]).toBeUndefined();
  });
  it.each(['Continue', '/native-command'])('preserves primary grammar and renders a review note only at dispatch (%s)', async primary => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => mode.permissionMode, {
      batcher: combinePermissionModeQueuedPrompts, isContextOnly: isNextTurnContextQueuedPrompt,
      withContext: appendNextTurnContextToQueuedPrompt,
    });
    const mode = { permissionMode: 'default' as const };
    queue.push({ text: 'Review facts', localId: 'note', fileReviewNote: { action: 'discard', paths: ['app.ts'] } }, mode);
    queue.push({ text: '/compact', localId: 'local-command' }, mode);
    const command = (await queue.waitForMessagesAndGetAsString())!.message;
    expect(parseSpecialCommand(command.text).type).toBe('compact');
    // Local command handling never dispatches or retires the retained note.
    expect(queue.getContextOnlyMessages().map(note => note.localId)).toEqual(['note']);
    queue.push({ text: primary, localId: 'actual' }, mode);
    const input = (await queue.waitForMessagesAndGetAsString())!.message;
    expect(input.text).toBe(primary);
    const prepared = await prepareSessionInputForProviderDispatch({ prompt: input, transformedUserText: input.text,
      providerNativeCommand: primary.startsWith('/'), signal: new AbortController().signal, localId: 'actual' });
    expect(prepared.renderPrompt()).toBe(primary.startsWith('/') ? primary
      : `${primary}\n\n<happier_review_note>${JSON.stringify({ text:
        'The person reviewing your work discarded your changes in "app.ts". Do not reapply them unless asked.',
      })}</happier_review_note>`);
    expect(queue.getContextOnlyMessages().map(note => note.localId)).toEqual(['note']);
    expect(input.localIds).toEqual(['actual']);
  });
  it('adds only newly joined file review note text when a composed input is requeued', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => mode.permissionMode, {
      batcher: combinePermissionModeQueuedPrompts, isContextOnly: isNextTurnContextQueuedPrompt,
      withContext: appendNextTurnContextToQueuedPrompt,
    });
    const mode = { permissionMode: 'default' as const };
    const first: PermissionModeQueuedPrompt = { text: 'First review note', localId: 'note-1', userMessageSeq: 1,
      fileReviewNote: { action: 'discard', paths: ['one.ts'] } };
    const second: PermissionModeQueuedPrompt = { text: 'Second review note', localId: 'note-2', userMessageSeq: 2,
      fileReviewNote: { action: 'restore', paths: ['two.ts'] } };
    queue.push(first, mode);
    queue.push({ text: 'Continue', localId: 'actual', userMessageSeq: 3 }, mode);
    const composed = (await queue.waitForMessagesAndGetAsString())!.message;
    queue.push(second, mode);
    queue.push(composed, mode);
    const requeued = (await queue.waitForMessagesAndGetAsString())!.message;
    expect(requeued.text).toBe('Continue');
    const prepared = await prepareSessionInputForProviderDispatch({ prompt: requeued, transformedUserText: requeued.text,
      providerNativeCommand: false, signal: new AbortController().signal, localId: 'actual' });
    for (const item of [first, second]) {
      expect(prepared.renderPrompt().split(JSON.stringify({ text: formatFileReviewNoteV1(item.fileReviewNote!, 'agent') }))).toHaveLength(2);
    }
    expect(requeued.fileReviewNoteContext?.map(note => note.localId)).toEqual(['note-1', 'note-2']);
    expect(requeued.localIds).toEqual(['actual']);
    expect(requeued.userMessageSeqs).toEqual([3]);
  });
  it('retains a quiet returned answer without replacing the natural input native witness', async () => {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => mode.permissionMode, {
      batcher: combinePermissionModeQueuedPrompts, isContextOnly: isNextTurnContextQueuedPrompt,
      withContext: appendNextTurnContextToQueuedPrompt,
    });
    const reply = { requestSessionId: 'requester', requestLocalId: 'question', outcome: 'answer' as const,
      delivery: 'next_turn' as const };
    queue.push({ text: 'The retained answer', localId: 'quiet-answer', userMessageSeq: 8, returnedAnswer: reply },
      { permissionMode: 'read-only' });
    expect(queue.size()).toBe(0);
    const authority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const };
    queue.push({ text: 'Continue', localId: 'natural-input', userMessageSeq: 9, causalPermissionAuthority: authority },
      { permissionMode: 'default' });
    const batch = await queue.waitForMessagesAndGetAsString();
    expect(batch?.message).toMatchObject({ localId: 'natural-input', localIds: ['natural-input'], userMessageSeq: 9,
      userMessageSeqs: [9], causalPermissionAuthority: authority,
      returnedAnswerContext: [{ reply, text: 'The retained answer', localId: 'quiet-answer', userMessageSeq: 8 }] });
  });

  it('does not merge distinct protected Discussion questions into one turn cutoff', () => {
    const discussionAddressing = { discussionId: 'discussion', messageId: 'first', throughSeq: 2, participantSessionId: 'receiver' };
    const prompt = { text: 'First question', localId: 'first-input', discussionAddressing };
    expect(combinePermissionModeQueuedPrompts([prompt])).toMatchObject({ discussionAddressing });
    expect(() => combinePermissionModeQueuedPrompts([prompt, { text: 'Second question', localId: 'second-input',
      discussionAddressing: { ...discussionAddressing, messageId: 'second', throughSeq: 3 } }])).toThrow();
  });
  it('retains the exact request cause and refuses to coalesce different requesters', () => {
    const bob = { requestRef: 'bob-input', requester: { serverId: 'home', accountId: 'bob' },
      persona: { serverId: 'home', sessionId: 'bot' }, origin: null };
    const prompt = { text: 'work', localId: 'bob-input', actionRequestAttributionV1: bob };
    expect(combinePermissionModeQueuedPrompts([prompt])).toMatchObject({ actionRequestAttributionV1: bob });
    expect(() => combinePermissionModeQueuedPrompts([prompt, {
      text: 'other work', localId: 'carol-input', actionRequestAttributionV1: {
        ...bob, requestRef: 'carol-input', requester: { serverId: 'home', accountId: 'carol' },
      },
    }])).toThrow();
  });

  const requesterPersona = { serverId: 'home', sessionId: 'bot' } as const;
  const deriveCause = (requestRef: string, accountId: string, opts: { visitor?: boolean } = {}) =>
    deriveSessionInputActionRequestAttributionV1({ requestRef, persona: requesterPersona, messageRole: 'user', origin: null,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: 'sharedEditor',
        ...(opts.visitor ? { sentByEmbedVisitor: true as const } : {}) } });
  const queuedPrompt = (localId: string, cause: ReturnType<typeof deriveCause>, followDeliveries?: PermissionModeQueuedPrompt['followDeliveries']) => ({
    message: { text: localId, localId, ...(cause ? { actionRequestAttributionV1: cause } : {}), ...(followDeliveries ? { followDeliveries } : {}),
      [claimedPendingInputOriginal]: [{ localId, readOriginal: () => undefined }] },
    mode: { permissionMode: 'default' as const, ...(cause ? { actionRequestAttributionV1: cause } : {}) },
  });

  it.each([
    ['guest then owner', deriveCause('guest', 'guest'), deriveCause('owner', 'owner')],
    ['owner then guest', deriveCause('owner', 'owner'), deriveCause('guest', 'guest')],
    ['Embed visitor then owner', deriveCause('visitor', 'owner', { visitor: true }), deriveCause('owner', 'owner')],
  ] as const)('retention requester boundary refuses %s', (_name, firstCause, nextCause) => {
    const first = queuedPrompt('first', firstCause);
    expect(canRetainCollectedSessionMessage(first, queuedPrompt('next', nextCause), [first])).toBe(false);
  });

  it('retains two messages from the same owner', () => {
    const cause = deriveCause('owner-1', 'owner');
    const nextCause = deriveCause('owner-2', 'owner');
    const first = queuedPrompt('first', cause);
    expect(canRetainCollectedSessionMessage(first, queuedPrompt('next', nextCause), [first])).toBe(true);
  });

  const reportDelivery = (delivery: 'wake' | 'next_turn') => {
    const sourceTurn = { id: 'report-turn', status: 'completed' } as const;
    return SessionFollowInputV1Schema.parse({ v: 1, delivery,
      original: { sourceSessionId: 'helper', sourceTurn }, event: resolveSessionFollowTurnEventV1(sourceTurn) });
  };

  it('keeps helper reports with the owner message and a person message after their own agent reports', () => {
    const owner = deriveCause('owner', 'owner');
    const report = [{ localInputId: 'report', userMessageSeq: 2, delivery: reportDelivery('next_turn') }];
    const ownerPrompt = queuedPrompt('owner', owner);
    const reportPrompt = queuedPrompt('report', undefined, report);
    expect(canRetainCollectedSessionMessage(reportPrompt, ownerPrompt, [reportPrompt])).toBe(true);
    expect(canRetainCollectedSessionMessage(ownerPrompt, reportPrompt, [ownerPrompt])).toBe(true);
  });

  it.each([
    ['a named guest', deriveCause('guest', 'guest')],
    ['an Embed visitor', deriveCause('guest', 'owner', { visitor: true })],
  ] as const)('keeps %s out of the owner turn behind a helper report in the queue a Session uses', async (_name, guestCause) => {
    const mode = { permissionMode: 'default' as const };
    const { messageQueue: queue, turnRequester } = createPermissionModeQueueState({
      session: { onUserMessage() {}, updateMetadata() {}, getMetadataSnapshot: () => ({}),
        sessionId: 'bot', ownAccountId: 'owner', createdHere: true, getServerIdentityId: () => 'home' } as unknown as Parameters<typeof createPermissionModeQueueState>[0]['session'],
      agentTargetKey: 'agent.test', initialPermissionMode: 'default',
    });
    // The owner's computer delivers a report: its cause names nobody.
    const reportCause = deriveSessionInputActionRequestAttributionV1({ requestRef: 'report', persona: requesterPersona, messageRole: 'user',
      origin: null, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } });
    expect(reportCause).toMatchObject({ requester: null });
    const report = queuedPrompt('report', reportCause, [{ localInputId: 'report', userMessageSeq: 2,
      delivery: reportDelivery('wake') }]);
    queue.pushIsolate(queuedPrompt('guest', guestCause).message, mode);
    queue.pushIsolate({ ...report.message, nobodyTyped: true }, mode);
    queue.pushIsolate(queuedPrompt('owner', deriveCause('owner', 'owner')).message, mode);
    // The owner's message was already noted as the last one typed when joining it is refused.
    turnRequester.observe({ role: 'user', localId: 'owner', content: { type: 'text', text: 'owner' },
      actionRequestAttributionV1: deriveCause('owner', 'owner'),
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner' } });
    expect(queue.retainCollectionContext(item => item.localId === 'guest', item => item.localId === 'report')).toBe(true);
    expect(queue.retainCollectionContext(item => item.localId === 'report', item => item.localId === 'owner')).toBe(false);
    const first = (await queue.waitForMessagesAndGetAsString())!;
    const second = (await queue.waitForMessagesAndGetAsString())!;
    expect(first.message.localIds).toEqual(['guest', 'report']);
    await expect(turnRequester.resolve(first.message)).resolves.toEqual(guestCause);
    expect(second.message.localIds).toEqual(['owner']);
  });

  it('carries the exact collected claim timestamp for a report returned to Home', () => {
    const combined = appendNextTurnContextToQueuedPrompt(
      { text: 'open', localId: 'open' },
      [],
      [{ text: '', localId: 'report', pendingClaimUpdatedAt: 42, followDeliveries: [{
        localInputId: 'report', userMessageSeq: null, delivery: reportDelivery('next_turn'),
      }] }],
    );
    expect(combined.collectedSessionMessages).toEqual([{ kind: 'follow', localId: 'report', userMessageSeq: null, claimUpdatedAt: 42 }]);
  });

  it('joins prompt texts and keeps the first localId', () => {
    const combined = combinePermissionModeQueuedPrompts([
      { text: 'one', localId: 'a' },
      { text: 'two', localId: 'b' },
    ]);
    expect(combined.text).toBe('one\ntwo');
    expect(combined.localId).toBe('a');
  });

  it('aggregates every localId in an ordinary non-Pending batch', () => {
    const combined = combinePermissionModeQueuedPrompts([
      { text: 'one', localId: 'a' },
      { text: 'two', localId: 'b' },
      { text: 'again', localId: 'a' },
      { text: 'anonymous', localId: null },
    ]);

    expect(combined).toMatchObject({
      localId: 'a',
      localIds: ['a', 'b'],
    });
  });

  it('preserves whitespace-distinct opaque local ids for exact provider outcome correlation', () => {
    expect(normalizePermissionModeQueuedPromptLocalIds({
      text: 'opaque ids',
      localId: ' local-id ',
      localIds: ['local-id', ' local-id ', '   '],
    })).toEqual([' local-id ', 'local-id']);
  });

  it('carries exact committed user-message seqs for host-consumed command replay suppression', () => {
    const combined = combinePermissionModeQueuedPrompts([
      { text: 'one', localId: 'a', userMessageSeq: 5 },
      { text: 'two', localId: 'b' },
      { text: 'three', localId: 'c', userMessageSeq: 9 },
    ]);
    expect(combined.userMessageSeq).toBe(9);
    expect(combined.userMessageSeqs).toEqual([5, 9]);
  });

  it('preserves the exact admitted authority when queue-key-compatible prompts batch', () => {
    const authority = {
      kind: 'admittedSessionInputV1' as const,
      admittedPermissionCeiling: 'read-only' as const,
      sourceAuthority: {
        kind: 'mediatedExternal' as const,
        mediatorPluginId: 'example.plugin',
        sourceRef: 'source-1',
        sourceRevisionOrEpoch: 'rev-1',
        admittedPermissionCeiling: 'read-only' as const,
        remoteApprovalMaxScope: 'request' as const,
      },
    };
    expect(combinePermissionModeQueuedPrompts([
      { text: 'one', localId: 'a', causalPermissionAuthority: authority },
      { text: 'two', localId: 'b', causalPermissionAuthority: authority },
    ] as any)).toMatchObject({ causalPermissionAuthority: authority });
  });

  it('rejects an invalid batch containing multiple structured prompts instead of discarding later context', () => {
    expect(() => combinePermissionModeQueuedPrompts([
      {
        text: 'first structured prompt',
        localId: 'structured-1',
        structuredInput: {
          v: 1,
          skillMentions: [{ name: 'first', path: '/skills/first/SKILL.md' }],
        },
      },
      {
        text: 'second structured prompt',
        localId: 'structured-2',
        structuredInput: {
          v: 1,
          skillMentions: [{ name: 'second', path: '/skills/second/SKILL.md' }],
        },
      },
    ])).toThrow('Cannot combine multiple structured prompts');
  });

  it('leaves userMessageSeq unset when no prompt in the batch carries one', () => {
    const combined = combinePermissionModeQueuedPrompts([
      { text: 'one', localId: 'a' },
      { text: 'two', localId: null },
    ]);
    expect(combined.userMessageSeq ?? null).toBeNull();
  });
});
