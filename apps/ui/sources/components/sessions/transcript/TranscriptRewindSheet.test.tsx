import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { resolveRewindScopePlan } from '@/sync/domains/sessionRollback/rewindScopeChoices';
import type { TranscriptRewindOutcome } from './transcriptRewindOutcome';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key: string) => key });
});

// The runner's cold graph belongs to collection, not to one test's timer.
const { runTranscriptRewind } = await import('./transcriptRollbackActionRunner');

function choicesFor(input: Parameters<typeof resolveRewindScopePlan>[0]) {
  const plan = resolveRewindScopePlan(input);
  if (plan.kind !== 'choose') throw new Error('expected the sheet');
  return plan.choices;
}

async function renderSheet(
  props: Partial<
    React.ComponentProps<
      (typeof import('./TranscriptRewindSheet'))['TranscriptRewindSheet']
    >
  > & {
    choices: ReturnType<typeof choicesFor>;
  },
) {
  const { TranscriptRewindSheet } = await import('./TranscriptRewindSheet');
  const run = props.run ?? vi.fn(async () => ({ kind: 'done' as const }));
  const onFinish = props.onFinish ?? vi.fn();
  const screen = await renderScreen(
    <TranscriptRewindSheet
      targetKind="before_user_message"
      {...props}
      run={run}
      onFinish={onFinish}
    />,
  );
  return { screen, run, onFinish };
}

describe('TranscriptRewindSheet', () => {
  afterEach(() => standardCleanup());

  it('keeps the registered sheet open until the checkpoint conflict can be read', async () => {
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const { showTranscriptRewindSheet } = await import('./TranscriptRewindSheet');
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    const checkpoint = {
      conversationRollbackSupported: true,
      turnId: 'turn-1',
      cwd: '/repo',
      expectedStartRef: 'refs/happier/start',
      expectedFinalRef: 'refs/happier/final',
    };
    const started = createDeferred<void>();
    const conflict = { ok: true, result: { status: 'conflict', changedPaths: [], skippedPaths: [], receipts: [], diagnostics: [] } };
    const pending = createDeferred<typeof conflict>();
    const execute = vi.fn().mockResolvedValueOnce({ ok: true, result: {
      ok: true, target: { type: 'before_user_message', userMessageSeq: 7 }, threadId: 'thread-1',
    } }).mockImplementationOnce(() => { started.resolve(); return pending.promise; });
    let closed = false;
    await act(async () => {
      void showTranscriptRewindSheet({
        choices: choicesFor({ checkpoint }),
        targetKind: 'before_user_message',
        run: selection => runTranscriptRewind({ sessionId: 'session-1', serverId: undefined,
          selection, executor: { execute }, checkpointCodeRollback: checkpoint }),
      }).then(() => { closed = true; });
    });
    try {
      await screen.pressByTestIdAsync('rewind-scope-choice:conversation_and_code_with_stash');
      await screen.pressByTestIdAsync('rewind-scope-confirm');
      await started.promise;
      await screen.pressByTestIdAsync('modal-card-close');
      expect(closed).toBe(false);
      await screen.pressByTestIdAsync('modal-scrim-target');
      expect(closed).toBe(false);
      await act(async () => pending.resolve(conflict));
      expect(screen.getTextContent()).toContain('session.rollback.rewind.checkpointConflict');
      expect(execute).toHaveBeenCalledTimes(2);
      await screen.pressByTestIdAsync('modal-card-close');
      expect(closed).toBe(true);
    } finally { await screen.unmount(); }
  });

  it('shows the saved Git backup after a successful file rewind', async () => {
    const checkpoint = {
      conversationRollbackSupported: false,
      turnId: 'turn-1',
      cwd: '/repo',
      expectedStartRef: 'refs/happier/start',
      expectedFinalRef: 'refs/happier/final',
    };
    const backupCheckpointRef = 'refs/happier/checkpoints/session/rollback-backup/rewind-1';
    const execute = vi.fn().mockResolvedValue({
      ok: true,
      result: { status: 'applied', backupCheckpointRef, changedPaths: ['x', 'y'],
        skippedPaths: [], receipts: ['checkpoint.rollback_backup_captured', 'checkpoint.rollback_applied'], diagnostics: [] },
    });
    const { screen, onFinish } = await renderSheet({
      choices: choicesFor({ checkpoint }),
      run: selection => runTranscriptRewind({ sessionId: 'session-1', serverId: undefined,
        selection, executor: { execute }, checkpointCodeRollback: checkpoint }),
    });

    try {
      await screen.pressByTestIdAsync('rewind-scope-show-advanced');
      await screen.pressByTestIdAsync('rewind-scope-choice:code_only_without_stash');
      await screen.pressByTestIdAsync('rewind-scope-confirm');
      expect(execute).toHaveBeenCalledOnce();
      expect(screen.getTextContent()).toContain('session.rollback.rewind.backupKept');
      await screen.pressByTestIdAsync('rewind-scope-backup-outcome-details-toggle');
      expect(screen.getTextContent()).toContain(backupCheckpointRef);
      expect(onFinish).not.toHaveBeenCalled();
      await screen.pressByTestIdAsync('rewind-scope-confirm');
      expect(onFinish).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
  });

  describe('when the turn also holds changes the Agent did not report', () => {
    const checkpointChoices = (conversationRollbackSupported: boolean) =>
      choicesFor({ checkpoint: { conversationRollbackSupported } });
    const otherChanges = (skippedPaths: string[], confirm: () => Promise<TranscriptRewindOutcome>) =>
      vi.fn(async () => ({ kind: 'otherChangesInTurn' as const, skippedPaths, confirm }));

    it('names the files and undoes them only after the person agrees', async () => {
      const confirm = vi.fn(async () => ({ kind: 'done' as const, backupCheckpointRef: 'refs/happier/checkpoints/backup' }));
      const run = otherChanges(['src/mixed.ts', 'new.txt'], confirm);
      const { screen, onFinish } = await renderSheet({ choices: checkpointChoices(false), run });
      await screen.pressByTestIdAsync('rewind-scope-show-advanced');
      await screen.pressByTestIdAsync('rewind-scope-choice:code_only_without_stash');
      await screen.pressByTestIdAsync('rewind-scope-confirm');

      expect(screen.getTextContent()).toContain('src/mixed.ts\nnew.txt');
      expect(screen.getTextContent()).toContain('session.rollback.rewind.otherChangesPrimary');
      expect(confirm).not.toHaveBeenCalled();
      expect(onFinish).not.toHaveBeenCalled();
      await screen.pressByTestIdAsync('rewind-scope-confirm');
      expect(run).toHaveBeenCalledOnce();
      expect(confirm).toHaveBeenCalledOnce();
      expect(screen.findByTestId('rewind-scope-other-changes')).toBeNull();
      expect(screen.getTextContent()).toContain('session.rollback.rewind.backupKept');
      await screen.unmount();
    });

    it('leaves the files alone on Cancel', async () => {
      const confirm = vi.fn(async () => ({ kind: 'done' as const }));
      const { screen, onFinish } = await renderSheet({
        choices: checkpointChoices(true),
        run: otherChanges(['new.txt'], confirm),
      });
      await screen.pressByTestIdAsync('rewind-scope-choice:conversation_and_code_with_stash');
      await screen.pressByTestIdAsync('rewind-scope-confirm');
      await screen.pressByTestIdAsync('rewind-scope-cancel');
      expect(onFinish).toHaveBeenCalledOnce();
      expect(confirm).not.toHaveBeenCalled();
      await screen.unmount();
    });

    it('says that the conversation already went back, and stays open while the agreed undo runs', async () => {
      const { ModalProvider } = await import('@/modal/ModalProvider');
      const { showTranscriptRewindSheet } = await import('./TranscriptRewindSheet');
      const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
      const undo = createDeferred<TranscriptRewindOutcome>();
      let closed = false;
      await act(async () => {
        void showTranscriptRewindSheet({
          choices: checkpointChoices(true),
          targetKind: 'latest_turn',
          run: otherChanges(['new.txt'], () => undo.promise),
        }).then(() => { closed = true; });
      });
      try {
        await screen.pressByTestIdAsync('rewind-scope-choice:conversation_and_code_with_stash');
        await screen.pressByTestIdAsync('rewind-scope-confirm');
        expect(screen.getTextContent()).toContain('session.rollback.rewind.otherChangesSubtitleConversationBack');
        await screen.pressByTestIdAsync('rewind-scope-confirm');
        await screen.pressByTestIdAsync('modal-card-close');
        expect(closed).toBe(false);
        await act(async () => undo.resolve({ kind: 'done' }));
        expect(closed).toBe(true);
      } finally { await screen.unmount(); }
    });
  });

  it('offers only the published scopes and runs the one chosen', async () => {
    const { screen, run, onFinish } = await renderSheet({
      choices: choicesFor({
        rollbackModes: ['conversation_only', 'conversation_and_workspace'],
      }),
    });
    expect(
      screen.findByTestId('rewind-scope-choice:conversation_and_workspace'),
    ).not.toBeNull();
    expect(
      screen.findByTestId('rewind-scope-choice:conversation_only'),
    ).not.toBeNull();
    expect(
      screen.findByTestId('rewind-scope-choice:workspace_only'),
    ).toBeNull();

    await screen.pressByTestIdAsync('rewind-scope-choice:conversation_only');
    await screen.pressByTestIdAsync('rewind-scope-confirm');
    expect(run).toHaveBeenCalledWith({
      kind: 'native',
      mode: 'conversation_only',
    });
    expect(onFinish).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('asks a files-only Agent to confirm without a needless choice', async () => {
    const { screen, run } = await renderSheet({
      choices: choicesFor({ rollbackModes: ['workspace_only'] }),
    });
    expect(
      screen.findByTestId('rewind-scope-choice:workspace_only'),
    ).toBeNull();
    expect(screen.getTextContent()).toContain(
      'session.rollback.rewind.filesOnlyPrimary',
    );
    await screen.pressByTestIdAsync('rewind-scope-confirm');
    expect(run).toHaveBeenCalledWith({
      kind: 'native',
      mode: 'workspace_only',
    });
    await screen.unmount();
  });

  it('keeps the owner refusal in the sheet as its title and code, without its English prose, and stays open', async () => {
    // What the Session runtime returns when the Agent refuses: a code and an English message.
    const execute = vi.fn().mockResolvedValueOnce({
      ok: true,
      result: {
        ok: false,
        errorCode: 'native_conversation_rollback_mode_unsupported',
        errorMessage: 'The exact provider rewind point is unavailable.',
      },
    });
    const { screen, onFinish } = await renderSheet({
      choices: choicesFor({ rollbackModes: ['workspace_only'] }),
      run: (selection) =>
        runTranscriptRewind({ sessionId: 'session-1', serverId: undefined, selection, executor: { execute } }),
    });
    await screen.pressByTestIdAsync('rewind-scope-confirm');
    expect(screen.findByTestId('rewind-scope-outcome')).not.toBeNull();
    expect(screen.getTextContent()).toContain('session.rollback.rewind.refusedTitle');
    expect(screen.getTextContent()).not.toContain('The exact provider rewind point is unavailable.');
    await screen.pressByTestIdAsync('rewind-scope-outcome-details-toggle');
    expect(screen.getTextContent()).toContain('native_conversation_rollback_mode_unsupported');
    expect(onFinish).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('explains that the selected target is unavailable and keeps the rewind sheet open', async () => {
    const run = vi.fn(async () => ({
      kind: 'failed' as const,
      failure: {
        ok: false as const,
        errorCode: 'target_unavailable',
        error: 'target_unavailable',
      },
    }));
    const { screen, onFinish } = await renderSheet({
      choices: choicesFor({
        rollbackModes: ['conversation_only', 'conversation_and_workspace'],
      }),
      run,
    });
    await screen.pressByTestIdAsync('rewind-scope-confirm');
    expect(screen.findByTestId('rewind-scope-outcome')).not.toBeNull();
    expect(screen.getTextContent()).toContain('errors.actionTargetUnavailable');
    expect(onFinish).not.toHaveBeenCalled();
    await screen.unmount();
  });

  describe('when the rewind ran but its range was not recorded', () => {
    // What the Session's runtime returns: the receipt and the code, never a message.
    const notRecorded = (effects?: Record<string, unknown>) => ({
      ok: true,
      result: {
        ok: true,
        target: { type: 'before_user_message', userMessageSeq: 7 },
        threadId: 'thread-1',
        ...(effects ? { effects } : {}),
        rangePublicationFailure: {
          code: 'session_rollback_range_not_recorded',
        },
      },
    });
    const checkpoint = {
      conversationRollbackSupported: true,
      turnId: 'turn-1',
      cwd: '/repo',
      expectedStartRef: 'refs/happier/start',
      expectedFinalRef: 'refs/happier/final',
    };
    const native = {
      rollbackModes: [
        'conversation_only',
        'conversation_and_workspace',
      ] as const,
    };
    const unreachable = {
      ok: false as const,
      errorCode: 'target_unavailable',
      error: 'target_unavailable',
    };

    it.each([
      {
        name: 'the conversation alone went back',
        offer: native,
        pick: 'conversation_only',
        results: [notRecorded({ restoredScopes: ['conversation'] })],
        filesRestored: false,
        files: null,
      },
      {
        name: 'the Agent put the files back',
        offer: native,
        pick: 'conversation_and_workspace',
        results: [
          notRecorded({ restoredScopes: ['conversation', 'workspace'] }),
        ],
        filesRestored: true,
        files: null,
      },
      {
        name: 'the Agent could not put the files back',
        offer: native,
        pick: 'conversation_and_workspace',
        results: [
          notRecorded({
            restoredScopes: ['conversation'],
            failedScopes: [
              { scope: 'workspace', code: 'provider_workspace_restore_failed' },
            ],
          }),
        ],
        filesRestored: false,
        // The Agent's code alone: the title, with the code under Technical details.
        files: null,
        filesCard: true,
      },
      {
        name: 'the Git checkpoint put the files back',
        offer: { checkpoint },
        pick: 'conversation_and_code_with_stash',
        results: [notRecorded(), { ok: true, result: {
          status: 'applied', backupCheckpointRef: 'refs/happier/checkpoints/session/rollback-backup/combined',
          changedPaths: [], skippedPaths: [], receipts: [], diagnostics: [],
        } }],
        filesRestored: true,
        files: null,
      },
      {
        name: 'the Git checkpoint conflicted',
        offer: { checkpoint },
        pick: 'conversation_and_code_with_stash',
        results: [
          notRecorded(),
          {
            ok: true,
            result: {
              status: 'conflict',
              changedPaths: [],
              skippedPaths: [],
              receipts: [],
              diagnostics: ['reverse patch did not apply cleanly'],
            },
          },
        ],
        filesRestored: false,
        // The checkpoint's own diagnostic is English prose; the notice says its status in the person's language.
        files: 'session.rollback.rewind.checkpointConflict',
      },
      {
        name: 'the Git checkpoint Action failed',
        offer: { checkpoint },
        pick: 'conversation_and_code_with_stash',
        results: [notRecorded(), unreachable],
        filesRestored: false,
        files: 'errors.actionTargetUnavailable',
      },
    ])(
      'says so, and what happened to the files, when $name',
      async ({ offer, pick, results, filesRestored, files, filesCard }) => {
        const execute = vi.fn();
        for (const result of results) execute.mockResolvedValueOnce(result);
        const { screen, onFinish } = await renderSheet({
          choices: choicesFor(offer),
          run: (selection) =>
            runTranscriptRewind({
              sessionId: 'session-1',
              serverId: undefined,
              selection,
              executor: { execute },
              ...('checkpoint' in offer
                ? { checkpointCodeRollback: offer.checkpoint }
                : {}),
            }),
        });
        await screen.pressByTestIdAsync(`rewind-scope-choice:${pick}`);
        await screen.pressByTestIdAsync('rewind-scope-confirm');

        expect(
          screen.findByTestId('rewind-scope-range-outcome'),
        ).not.toBeNull();
        const text = screen.getTextContent();
        expect(text).toContain('session.rollback.rewind.notRecordedTitle');
        expect(text.includes('notRecordedFilesRestored')).toBe(filesRestored);
        expect(text.includes('session.rollback.rewind.backupKept')).toBe('checkpoint' in offer && filesRestored);
        if (files || filesCard) {
          expect(screen.findByTestId('rewind-scope-outcome')).not.toBeNull();
          expect(text).toContain('session.rollback.rewind.partialTitle');
          if (files) expect(text).toContain(files);
          expect(text).not.toContain('reverse patch did not apply cleanly');
          // The files the person must still put right come first.
          expect(text.indexOf('session.rollback.rewind.partialTitle')).toBeLessThan(
            text.indexOf('session.rollback.rewind.notRecordedTitle'),
          );
        } else {
          expect(screen.findByTestId('rewind-scope-outcome')).toBeNull();
        }

        // The rewind already ran: leaving the sheet must not run it again.
        expect(onFinish).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('rewind-scope-confirm');
        expect(onFinish).toHaveBeenCalledTimes(1);
        expect(execute).toHaveBeenCalledTimes(results.length);
        await screen.unmount();
      },
    );
  });

  it('rewinds files once after selecting code only and pressing Rewind', async () => {
    const { screen, run } = await renderSheet({
      choices: choicesFor({
        checkpoint: { conversationRollbackSupported: false },
      }),
    });
    expect(
      screen.findByTestId('rewind-scope-choice:conversation_only')?.props
        .accessibilityState?.disabled,
    ).toBe(true);
    expect(
      screen.findByTestId('rewind-scope-choice:code_only_without_stash'),
    ).toBeNull();
    await screen.pressByTestIdAsync('rewind-scope-show-advanced');
    await screen.pressByTestIdAsync(
      'rewind-scope-choice:code_only_without_stash',
    );
    await screen.pressByTestIdAsync('rewind-scope-confirm');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({
      kind: 'checkpoint',
      mode: 'code_only_without_stash',
      backupMode: 'happier_checkpoint_only',
    });
    await screen.unmount();
  });
});
