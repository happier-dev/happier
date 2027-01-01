import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as React from 'react';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { IModal } from '@/modal';
import type { SessionRollbackRpcResult } from '@happier-dev/protocol/sessions/rollback';
import type { TranscriptRewindOutcome } from './transcriptRewindOutcome';
import { createReducer } from '@happier-dev/session-core/reducer';
import {
  MessageMetaSchema,
  type UserTextMessage,
} from '@happier-dev/session-core/messages';
import type { StorageState } from '@/sync/store/types';
import { createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { createExistingSessionComposerDocumentOwner } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';

import {
  getTranscriptModalMockRef,
  installTranscriptCommonModuleMocks,
  resetTranscriptCommonModuleMockState,
} from './transcriptTestHelpers';

const executeSpy = vi.fn();
const writeExistingSessionDraftSpy = vi.fn();
const rollbackStorageState = vi.hoisted(() => ({
  value: {} as Partial<StorageState>,
}));

installTranscriptCommonModuleMocks({
  storage: async (importOriginal) => {
    const { createStorageModuleMock, createLiveStorageStoreMock } =
      await import('@/dev/testkit/mocks/storage');
    return createStorageModuleMock({
      importOriginal,
      overrides: {
        storage: createLiveStorageStoreMock(() => rollbackStorageState.value),
      },
    });
  },
});
resetTranscriptCommonModuleMockState();

const homes = createHomeGovernanceHarness();
const rewindAccountId = 'account-test';
let rewindHome: { serverId: string; accountId: string };

beforeEach(async () => {
  const serverId = await homes.addHome({
    name: 'Rewind Home',
    serverUrl: 'https://rewind.example.test',
    accountId: rewindAccountId,
  });
  const bound = await resolveServerCredentialAccountScope(serverId);
  expect(bound.kind).toBe('bound');
  if (bound.kind !== 'bound') throw new Error('Expected the signed-in Rewind Home');
  rewindHome = bound.scope;
  expect(rewindHome.accountId).toBe(rewindAccountId);
});

afterEach(async () => {
  resetSessionDraftRepositoryForTests();
  await homes.reset();
});

// Observes the write; the real repository keeps the draft.
vi.mock('@/sync/ops/sessionDrafts/sessionDraftRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/ops/sessionDrafts/sessionDraftRepository')>();
  return {
    ...actual,
    writeExistingSessionDraft: (input: Parameters<typeof actual.writeExistingSessionDraft>[0]) => {
      writeExistingSessionDraftSpy(input);
      return actual.writeExistingSessionDraft(input);
    },
  };
});

// Cold production imports belong to collection; they also install the modal mock the tests read.
await import('./transcriptRollbackActionRunner');

const executor = {
  execute: (actionId: unknown, input: unknown, ctx: unknown) =>
    executeSpy(actionId, input, ctx),
} as any;
const UI = { defaultSessionId: 'session-1', surface: 'ui' };
const CHECKPOINT = {
  turnId: 'turn-1',
  cwd: '/repo',
  expectedStartRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/turn-start/turn-1',
  expectedFinalRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/turn-final/turn-1',
};

function modal() {
  return getTranscriptModalMockRef().current!.spies;
}

/** The person picks `id` in the rewind sheet and presses its primary; the sheet then reports what it showed. */
function pickInSheet(
  id: string,
  seen: { choices?: string[]; outcome?: TranscriptRewindOutcome } = {},
) {
  modal().show.mockImplementationOnce((config: any) => {
    const { choices, run, onFinish } = config.props;
    seen.choices = choices.map((choice: any) => choice.id);
    const choice = choices.find((candidate: any) => candidate.id === id);
    void run(choice.selection).then((outcome: TranscriptRewindOutcome) => {
      seen.outcome = outcome;
      onFinish();
    });
    return 'modal-1';
  });
  return seen;
}

async function run(params: Record<string, unknown>) {
  const { executeTranscriptRollbackAction } =
    await import('./transcriptRollbackActionRunner');
  await executeTranscriptRollbackAction({
    executor,
    sessionId: 'session-1',
    ...(typeof params.restoredDraftText === 'string' ? { serverId: rewindHome.serverId } : {}),
    ...params,
  } as any);
}

// The OpenCode adapter emits these code-only workspace failures after confirming the conversation rewind.
const OPENCODE_WORKSPACE_FAILURES = [
  'opencode_rollback_snapshot_unavailable',
  'opencode_rollback_workspace_unconfirmed',
] as const;
const PARTIAL_REWIND_TARGET = { type: 'before_user_message', userMessageSeq: 7 } as const;

function openCodePartialResult(code: (typeof OPENCODE_WORKSPACE_FAILURES)[number]) {
  return {
    ok: true,
    result: {
      ok: true,
      target: PARTIAL_REWIND_TARGET,
      effects: {
        restoredScopes: ['conversation'],
        failedScopes: [{ scope: 'workspace', code }],
      },
    } satisfies SessionRollbackRpcResult,
  };
}

describe('executeTranscriptRollbackAction', () => {
  beforeEach(() => {
    executeSpy.mockReset();
    writeExistingSessionDraftSpy.mockReset();
    rollbackStorageState.value = {};
    modal().alert.mockReset();
    modal().show.mockClear();
  });
  afterEach(() => standardCleanup());

  it('asks for another try when the Session has no runner, and not when the method is missing', async () => {
    const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
    const { t } = await import('@/text');
    const missing = { ok: false as const, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available' };
    const noRunner = { ...missing, effectAttempted: false, failureCause: { phase: 'rpc.session_runner',
      errorClass: 'RpcError' as const, errorCode: 'session_runner_unavailable', httpStatus: null } };
    const retry = t('errors.sessionRunnerUnavailable');
    for (const [failure, asksForRetry] of [[noRunner, true], [missing, false]] as const) {
      executeSpy.mockResolvedValueOnce(failure);
      modal().alert.mockReset();
      await run({});
      expect(modal().alert).toHaveBeenCalledOnce();
      expect(presentActionExecutionFailure(failure).reason === retry).toBe(asksForRetry);
      expect(JSON.stringify(modal().alert.mock.calls).includes(retry)).toBe(asksForRetry);
    }
    expect(writeExistingSessionDraftSpy).not.toHaveBeenCalled();
  });

  it('runs a legacy conversation rewind at once, without a scope', async () => {
    executeSpy.mockResolvedValueOnce({ ok: true, result: { ok: true } });
    await run({});
    expect(executeSpy).toHaveBeenCalledWith(
      'session.rollback',
      { sessionId: 'session-1', target: { type: 'latest_turn' } },
      UI,
    );
    expect(modal().show).not.toHaveBeenCalled();
    expect(modal().alert).not.toHaveBeenCalled();
  });

  it('carries the published mode of a single conversation scope', async () => {
    executeSpy.mockResolvedValueOnce({ ok: true, result: { ok: true } });
    await run({
      target: { type: 'before_user_message', userMessageSeq: 3 },
      rollbackModes: ['conversation_only'],
    });
    expect(executeSpy).toHaveBeenCalledWith(
      'session.rollback',
      {
        sessionId: 'session-1',
        target: { type: 'before_user_message', userMessageSeq: 3 },
        mode: 'conversation_only',
      },
      UI,
    );
  });

  it('sends the native scope the person chose and keeps the draft only when the conversation went back', async () => {
    executeSpy.mockResolvedValue({
      ok: true,
      result: {
        ok: true,
        target: { type: 'before_user_message', userMessageSeq: 7 },
        effects: { restoredScopes: ['conversation', 'workspace'] },
      },
    });
    const seen = pickInSheet('conversation_and_workspace');
    await run({
      target: { type: 'before_user_message', userMessageSeq: 7 },
      restoredDraftText: 'tidy the parser',
      rollbackModes: ['conversation_only', 'conversation_and_workspace'],
      checkpointCodeRollback: {
        conversationRollbackSupported: true,
        ...CHECKPOINT,
      },
    });

    expect(seen.choices).toEqual([
      'conversation_and_workspace',
      'conversation_only',
    ]);
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(executeSpy).toHaveBeenCalledWith(
      'session.rollback',
      {
        sessionId: 'session-1',
        target: { type: 'before_user_message', userMessageSeq: 7 },
        mode: 'conversation_and_workspace',
      },
      { ...UI, serverId: rewindHome.serverId, expectedAccountId: rewindHome.accountId },
    );
    expect(writeExistingSessionDraftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({ text: 'tidy the parser' }),
      }),
    );
    expect(seen.outcome).toEqual({ kind: 'done' });
  });

  it('confirms a files-only rewind and leaves the composer alone', async () => {
    executeSpy.mockResolvedValueOnce({
      ok: true,
      result: { ok: true, effects: { restoredScopes: ['workspace'] } },
    });
    const seen = pickInSheet('workspace_only');
    await run({
      target: { type: 'before_user_message', userMessageSeq: 7 },
      restoredDraftText: 'tidy the parser',
      rollbackModes: ['workspace_only'],
    });

    expect(seen.choices).toEqual(['workspace_only']);
    expect(executeSpy).toHaveBeenCalledWith(
      'session.rollback',
      expect.objectContaining({ mode: 'workspace_only' }),
      { ...UI, serverId: rewindHome.serverId },
    );
    expect(writeExistingSessionDraftSpy).not.toHaveBeenCalled();
  });

  it('hands the owner refusal back as its typed code, without its English prose', async () => {
    executeSpy.mockResolvedValueOnce({
      ok: true,
      result: {
        ok: false,
        errorCode: 'native_conversation_rollback_mode_unsupported',
        errorMessage: 'This Agent does not support the requested rewind mode.',
      },
    });
    const seen = pickInSheet('workspace_only');
    await run({
      rollbackModes: ['workspace_only'],
      restoredDraftText: 'keep me',
    });
    expect(seen.outcome).toEqual({
      kind: 'refused',
      code: 'native_conversation_rollback_mode_unsupported',
    });
    if (seen.outcome?.kind !== 'refused') throw new Error('expected a refused rewind');
    const { presentUnsettledTranscriptRewind } = await import('./transcriptRewindOutcome');
    // A code says it alone: the title, then the code under Technical details.
    expect(presentUnsettledTranscriptRewind(seen.outcome)).toEqual([{
      id: 'rewind',
      title: 'session.rollback.rewind.refusedTitle',
      reason: null,
      code: 'native_conversation_rollback_mode_unsupported',
    }]);
    expect(writeExistingSessionDraftSpy).not.toHaveBeenCalled();
  });

  it('reports files the owner could not restore after the conversation went back', async () => {
    executeSpy.mockResolvedValueOnce({
      ok: true,
      result: {
        ok: true,
        effects: {
          restoredScopes: ['conversation'],
          failedScopes: [
            {
              scope: 'workspace',
              code: 'snapshot_missing',
              message: 'OpenCode kept no snapshot for that turn.',
            },
          ],
        },
      },
    });
    const seen = pickInSheet('conversation_and_workspace');
    await run({
      rollbackModes: ['conversation_only', 'conversation_and_workspace'],
    });
    if (seen.outcome?.kind !== 'partial') throw new Error('expected a partial rewind');
    const { presentUnsettledTranscriptRewind } = await import('./transcriptRewindOutcome');
    // The Agent's prose is never the reason: it is not localized. Its typed code alone stays in Technical details.
    expect(presentUnsettledTranscriptRewind(seen.outcome)).toEqual([
      expect.objectContaining({ title: 'session.rollback.rewind.partialTitle', reason: null, code: 'snapshot_missing' }),
    ]);
  });

  it.each(OPENCODE_WORKSPACE_FAILURES)('reveals %s on the native rewind sheet without retrying', async (code) => {
    executeSpy.mockResolvedValueOnce(openCodePartialResult(code));
    const closed = run({
      target: PARTIAL_REWIND_TARGET,
      restoredDraftText: 'tidy the parser',
      rollbackModes: ['conversation_only', 'conversation_and_workspace'],
    });
    const show = modal().show as ReturnType<typeof vi.fn<IModal['show']>>;
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    const [config] = show.mock.calls[0]!;
    const screen = await renderScreen(React.createElement(config.component, config.props));
    await screen.pressByTestIdAsync('rewind-scope-choice:conversation_and_workspace');
    await screen.pressByTestIdAsync('rewind-scope-confirm');
    expect(screen.getTextContent()).toContain('session.rollback.rewind.partialTitle');
    expect(screen.getTextContent()).not.toContain('session.rollback.rewind.checkpoint');
    expect(screen.getTextContent()).toContain('common.done');
    expect(screen.getTextContent()).not.toContain(code);
    expect(writeExistingSessionDraftSpy).toHaveBeenCalledOnce();
    expect(writeExistingSessionDraftSpy).toHaveBeenCalledWith(expect.objectContaining({
      patch: expect.objectContaining({ text: 'tidy the parser' }),
    }));
    expect(executeSpy).toHaveBeenCalledOnce();
    expect(executeSpy).toHaveBeenCalledWith('session.rollback', {
      sessionId: 'session-1',
      target: PARTIAL_REWIND_TARGET,
      mode: 'conversation_and_workspace',
    }, { ...UI, serverId: rewindHome.serverId, expectedAccountId: rewindHome.accountId });
    expect(screen.findByTestId('rewind-scope-outcome-details-toggle')).not.toBeNull();
    await screen.pressByTestIdAsync('rewind-scope-outcome-details-toggle');
    expect(screen.getTextContent()).toContain(code);
    await screen.pressByTestIdAsync('rewind-scope-confirm');
    await closed;
    expect(executeSpy).toHaveBeenCalledOnce();
    await screen.unmount();
  });

  it.each(OPENCODE_WORKSPACE_FAILURES)('reveals %s in the direct warning technical details', async (code) => {
    executeSpy.mockResolvedValueOnce(openCodePartialResult(code));
    // The direct path also consumes daemon receipts when rollback scope metadata is absent.
    await run({ target: PARTIAL_REWIND_TARGET, restoredDraftText: 'tidy the parser' });
    expect(modal().show).not.toHaveBeenCalled();
    expect(writeExistingSessionDraftSpy).toHaveBeenCalledOnce();
    expect(writeExistingSessionDraftSpy).toHaveBeenCalledWith(expect.objectContaining({
      patch: expect.objectContaining({ text: 'tidy the parser' }),
    }));
    const alert = modal().alert as ReturnType<typeof vi.fn<IModal['alert']>>;
    const [title, body, buttons] = alert.mock.calls[0]!;
    expect(title).toBe('session.rollback.rewind.partialTitle');
    expect(body).toBeUndefined();
    const technical = buttons?.find((button) => button.text === 'approvals.technicalDetails');
    expect(technical?.onPress).toBeTypeOf('function');
    technical?.onPress?.();
    expect(alert).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.stringContaining(code));
    expect(executeSpy).toHaveBeenCalledOnce();
  });

  it('keeps the Action failure typed for the sheet when the Machine is unreachable', async () => {
    executeSpy.mockResolvedValueOnce({
      ok: false,
      errorCode: 'target_unavailable',
      error: 'target_unavailable',
    });
    const seen = pickInSheet('conversation_only');
    await run({
      rollbackModes: ['conversation_only', 'conversation_and_workspace'],
    });
    expect(seen.outcome).toEqual({
      kind: 'failed',
      failure: {
        ok: false,
        errorCode: 'target_unavailable',
        error: 'target_unavailable',
      },
    });
  });

  it('alerts the owner refusal for a rewind that ran without the sheet, by its code alone', async () => {
    executeSpy.mockResolvedValueOnce({
      ok: true,
      result: { ok: false, errorCode: 'native_rollback_target_missing', errorMessage: 'nope' },
    });
    await run({
      target: { type: 'before_user_message', userMessageSeq: 7 },
      restoredDraftText: 'do not restore',
    });
    const alert = modal().alert as ReturnType<typeof vi.fn<IModal['alert']>>;
    const [title, body, buttons] = alert.mock.calls[0]!;
    expect(title).toBe('session.rollback.rewind.refusedTitle');
    expect(body).toBeUndefined();
    buttons?.find((button) => button.text === 'approvals.technicalDetails')?.onPress?.();
    expect(alert).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.stringContaining('native_rollback_target_missing'));
    expect(alert.mock.calls.flat().join(' ')).not.toContain('nope');
    expect(writeExistingSessionDraftSpy).not.toHaveBeenCalled();
  });

  it('says a rewind that ran without the sheet was not recorded, once, and still hands the prompt back', async () => {
    executeSpy.mockResolvedValueOnce({
      ok: true,
      result: {
        ok: true,
        target: { type: 'before_user_message', userMessageSeq: 7 },
        threadId: 'thread-1',
        rangePublicationFailure: {
          code: 'session_rollback_range_not_recorded',
        },
      },
    });
    await run({
      target: { type: 'before_user_message', userMessageSeq: 7 },
      restoredDraftText: 'tidy the parser',
    });
    expect(modal().alert).toHaveBeenCalledTimes(1);
    const [title, reason, buttons] = modal().alert.mock.calls[0]!;
    expect([title, reason]).toEqual([
      'session.rollback.rewind.notRecordedTitle',
      'session.rollback.rewind.notRecorded',
    ]);
    expect(writeExistingSessionDraftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({ text: 'tidy the parser' }),
      }),
    );

    // The typed reason stays one press away, and no press runs the rewind again.
    for (const button of buttons) button.onPress?.();
    expect(modal().alert).toHaveBeenLastCalledWith(
      'approvals.technicalDetails',
      expect.stringContaining('session_rollback_range_not_recorded'),
    );
    expect(executeSpy).toHaveBeenCalledTimes(1);
  });

  it('does not prefill the draft when rollback is only routed to an approval request', async () => {
    executeSpy.mockResolvedValueOnce({
      ok: true,
      result: {
        kind: 'approval_request_created',
        artifactId: 'artifact-1',
        actionId: 'session.rollback',
      },
    });
    await run({
      target: { type: 'before_user_message', userMessageSeq: 7 },
      restoredDraftText: 'edit this prompt',
    });
    expect(writeExistingSessionDraftSpy).not.toHaveBeenCalled();
    expect(modal().alert).not.toHaveBeenCalled();
  });

  it('prefills the session draft with its references after rollback-to-point succeeds', async () => {
    executeSpy.mockResolvedValueOnce({ ok: true, result: { ok: true } });
    const token = '[Auth fix](happier-ref:session:auth)';
    const attachment = { v: 1, instanceId: 'issue-42', attachment: { pluginId: 'acme.issues', localId: 'issue' },
      key: '42', value: { issueId: 42 }, presentation: { label: 'Issue #42', typeLabel: 'Issue' } };
    const message: UserTextMessage = {
      kind: 'user-text',
      id: 'source',
      localId: null,
      createdAt: 1,
      seq: 7,
      text: `${token} please`,
      meta: MessageMetaSchema.parse({
        happierStructuredInputV1: {
          v: 1,
          composerAttachments: [{ ...attachment, presentation: { ...attachment.presentation, dispatchContext: 'Earlier issue text' } }],
          mentions: [
            {
              kind: 'happier.session',
              ref: 'session:auth',
              token,
              label: 'Auth fix',
            },
          ],
        },
      }),
    };
    const messagesById = { source: message };
    rollbackStorageState.value = {
      sessions: { 'session-1': createSessionFixture({ id: 'session-1', serverId: rewindHome.serverId }) },
      sessionMessages: {
        'session-1': {
          messagesById,
          messagesMap: messagesById,
          messageIdsOldestFirst: ['source'],
          messagesVersion: 1,
          reducerState: createReducer(),
          latestThinkingMessageId: null,
          latestThinkingMessageActivityAtMs: null,
          isLoaded: true,
        },
      },
    };
    await run({
      target: { type: 'before_user_message', userMessageSeq: 7 },
      restoredDraftText: message.text,
    });
    expect(writeExistingSessionDraftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        patch: expect.objectContaining({
          text: message.text,
          attachments: [attachment],
          mentions: [
            expect.objectContaining({
              ref: 'session:auth',
              start: 0,
              end: token.length,
            }),
          ],
        }),
      }),
    );
  });

  it('puts the rewound prompt before what the person wrote, also while the rewind ran', async () => {
    const owner = createExistingSessionComposerDocumentOwner({
      scope: rewindHome,
      ref: { kind: 'session', sessionId: 'session-1' },
    });
    const token = '[Auth fix](happier-ref:session:auth)';
    const attachment = {
      v: 1 as const,
      instanceId: 'note-1',
      attachment: { pluginId: 'acme.notes', localId: 'note' },
      key: 'note',
      value: { id: 'note-1' },
      presentation: { label: 'Note', typeLabel: 'Note' },
    };
    const mentionsOf = (text: string) => [{
      kind: 'happier.session' as const, ref: 'session:auth', label: 'Auth fix', tokenText: token,
      start: text.indexOf(token), end: text.indexOf(token) + token.length,
    }];
    owner.replaceDocument({ text: 'written before', structuredInputMentions: [], composerAttachments: [attachment] });
    executeSpy.mockImplementationOnce(async () => {
      const text = `see ${token} later`;
      owner.replaceDocument({ text, structuredInputMentions: mentionsOf(text), composerAttachments: [attachment] });
      return { ok: true, result: { ok: true } };
    });

    await run({
      target: { type: 'before_user_message', userMessageSeq: 7 },
      restoredDraftText: 'tidy the parser',
    });

    const { document } = owner.read();
    expect(document.text).toBe(`tidy the parser\n\nsee ${token} later`);
    expect(document.structuredInputMentions).toEqual([expect.objectContaining(mentionsOf(document.text)[0]!)]);
    expect(document.composerAttachments.map((item) => item.instanceId)).toEqual(['note-1']);
  });

  it('runs a code-only Git checkpoint rewind through its own Action', async () => {
    executeSpy.mockResolvedValueOnce({
      ok: true,
      result: { status: 'applied', changedPaths: [], skippedPaths: [], receipts: [], diagnostics: [] },
    });
    const seen = pickInSheet('code_only_without_stash');
    await run({
      checkpointCodeRollback: {
        conversationRollbackSupported: false,
        ...CHECKPOINT,
      },
    });
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(executeSpy).toHaveBeenCalledWith(
      'session.checkpoint_code_rollback',
      {
        v: 1,
        sessionId: 'session-1',
        ...CHECKPOINT,
        codeMode: 'code_only_without_stash',
        backupMode: 'happier_checkpoint_only',
        codeOnlyTranscriptDivergenceConfirmed: true,
      },
      UI,
    );
    expect(seen.outcome).toEqual({ kind: 'done' });
  });

  it.each(['code_only_without_stash', 'conversation_and_code_without_stash'])(
    'confirms other changes through a second code Action for %s',
    async (choice) => {
      const rewindsConversation = choice === 'conversation_and_code_without_stash';
      if (rewindsConversation) executeSpy.mockResolvedValueOnce({ ok: true, result: { ok: true } });
      executeSpy
        .mockResolvedValueOnce({
          ok: true,
          result: {
            status: 'conflict',
            changedPaths: [],
            skippedPaths: ['mixed.txt', 'new.txt'],
            receipts: ['checkpoint.rollback_conflict'],
            diagnostics: ['checkpoint_rollback_unattributed_changes'],
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          result: {
            status: 'applied',
            backupCheckpointRef: 'refs/happier/checkpoints/backup',
            changedPaths: ['mixed.txt', 'new.txt'],
            skippedPaths: [],
            receipts: ['checkpoint.rollback_backup_captured', 'checkpoint.rollback_applied'],
            diagnostics: [],
          },
        });
      const seen = pickInSheet(choice);
      await run({ checkpointCodeRollback: { conversationRollbackSupported: rewindsConversation, ...CHECKPOINT } });

      expect(seen.outcome).toMatchObject({ kind: 'otherChangesInTurn', skippedPaths: ['mixed.txt', 'new.txt'] });
      if (seen.outcome?.kind !== 'otherChangesInTurn') throw new Error('expected a confirmable checkpoint rewind');
      expect(await seen.outcome.confirm()).toEqual({ kind: 'done', backupCheckpointRef: 'refs/happier/checkpoints/backup' });
      const expectedActions = rewindsConversation
        ? ['session.rollback', 'session.checkpoint_code_rollback', 'session.checkpoint_code_rollback']
        : ['session.checkpoint_code_rollback', 'session.checkpoint_code_rollback'];
      expect(executeSpy.mock.calls.map(([id]) => id)).toEqual(expectedActions);
      const [first, confirmed] = executeSpy.mock.calls.slice(-2);
      expect(first![1]).not.toHaveProperty('includeUnattributedChanges');
      expect(confirmed![1]).toEqual({ ...first![1], includeUnattributedChanges: true });
      expect(confirmed![2]).toEqual(first![2]);
    },
  );

  it('preserves the code Action refusal when the conversation already rewound', async () => {
    const failure = { ok: false, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false } as const;
    executeSpy
      .mockResolvedValueOnce({ ok: true, result: { ok: true } })
      .mockResolvedValueOnce(failure);
    const seen = pickInSheet('conversation_and_code_without_stash');
    await run({ checkpointCodeRollback: { conversationRollbackSupported: true, ...CHECKPOINT } });
    expect(seen.outcome).toEqual({ kind: 'partial', failure });
  });

  it('rewinds the conversation before the Git checkpoint, and reports a code conflict beside it', async () => {
    executeSpy
      .mockResolvedValueOnce({ ok: true, result: { ok: true } })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          status: 'conflict',
          changedPaths: [],
          skippedPaths: [],
          receipts: [],
          diagnostics: ['reverse patch did not apply cleanly'],
        },
      });
    const seen = pickInSheet('conversation_and_code_without_stash');
    await run({
      target: { type: 'before_user_message', userMessageSeq: 7 },
      checkpointCodeRollback: {
        conversationRollbackSupported: true,
        ...CHECKPOINT,
      },
    });
    expect(executeSpy).toHaveBeenNthCalledWith(
      1,
      'session.rollback',
      {
        sessionId: 'session-1',
        target: { type: 'before_user_message', userMessageSeq: 7 },
      },
      UI,
    );
    expect(executeSpy).toHaveBeenNthCalledWith(
      2,
      'session.checkpoint_code_rollback',
      expect.objectContaining({ codeMode: 'code_only_without_stash' }),
      UI,
    );
    // The checkpoint's status is the typed fact; its English diagnostic is not the person's reason.
    expect(seen.outcome).toEqual({
      kind: 'partial',
      checkpointStatus: 'conflict',
    });
  });

  it.each(['conflict', 'aborted', 'unavailable'] as const)(
    'refuses a code-only Git checkpoint rewind that ended %s with that status\'s own reason',
    async (status) => {
      executeSpy.mockResolvedValueOnce({
        ok: true,
        result: { status, changedPaths: [], skippedPaths: [], receipts: [], diagnostics: ['git apply --check failed: patch does not apply'] },
      });
      const seen = pickInSheet('code_only_without_stash');
      await run({ checkpointCodeRollback: { conversationRollbackSupported: false, ...CHECKPOINT } });
      expect(seen.outcome).toEqual({ kind: 'refused', checkpointStatus: status });
      if (seen.outcome?.kind !== 'refused') throw new Error('expected a refused rewind');
      const { presentUnsettledTranscriptRewind } = await import('./transcriptRewindOutcome');
      const reasons = { conflict: 'checkpointConflict', aborted: 'checkpointAborted', unavailable: 'checkpointUnavailable' };
      // The refusal and the partial rewind say the same status the same way.
      expect(presentUnsettledTranscriptRewind(seen.outcome)).toEqual([{
        id: 'rewind',
        title: 'session.rollback.rewind.refusedTitle',
        reason: `session.rollback.rewind.${reasons[status]}`,
        code: status,
      }]);
      expect(presentUnsettledTranscriptRewind({ kind: 'partial', checkpointStatus: status })).toEqual([
        expect.objectContaining({ reason: `session.rollback.rewind.${reasons[status]}`, code: status }),
      ]);
    },
  );
});
