import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { resolveRewindScopePlan } from '@/sync/domains/sessionRollback/rewindScopeChoices';

vi.mock('@/text', () => ({
  t: (key: string) => key,
}));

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

  it('keeps the owner refusal in the sheet, word for word, and stays open', async () => {
    const run = vi.fn(async () => ({
      kind: 'refused' as const,
      message: 'The exact provider rewind point is unavailable.',
    }));
    const { screen, onFinish } = await renderSheet({
      choices: choicesFor({ rollbackModes: ['workspace_only'] }),
      run,
    });
    await screen.pressByTestIdAsync('rewind-scope-confirm');
    expect(screen.findByTestId('rewind-scope-outcome')).not.toBeNull();
    expect(screen.getTextContent()).toContain(
      'The exact provider rewind point is unavailable.',
    );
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

  it('holds a code-only checkpoint rewind until the person confirms the transcript stays', async () => {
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
    expect(
      screen.findByTestId('rewind-scope-confirm')?.props.accessibilityState
        ?.disabled,
    ).toBe(true);
    await screen.pressByTestIdAsync('rewind-scope-code-only-confirmation');
    await screen.pressByTestIdAsync('rewind-scope-confirm');
    expect(run).toHaveBeenCalledWith({
      kind: 'checkpoint',
      mode: 'code_only_without_stash',
      backupMode: 'happier_checkpoint_only',
    });
    await screen.unmount();
  });
});
