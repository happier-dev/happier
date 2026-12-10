import { describe, expect, it } from 'vitest';

import {
  resolveRewindScopePlan,
  rewindSelectionRestoresConversation,
} from './rewindScopeChoices';

const ids = (plan: ReturnType<typeof resolveRewindScopePlan>) =>
  plan.kind === 'choose' ? plan.choices.map((choice) => choice.id) : null;

describe('resolveRewindScopePlan', () => {
  it('offers exactly the scopes the Agent published, everything first', () => {
    expect(
      ids(
        resolveRewindScopePlan({
          rollbackModes: ['conversation_only', 'conversation_and_workspace'],
        }),
      ),
    ).toEqual(['conversation_and_workspace', 'conversation_only']);
  });

  it('confirms a files-only Agent instead of offering a conversation scope it cannot run', () => {
    const plan = resolveRewindScopePlan({ rollbackModes: ['workspace_only'] });
    expect(ids(plan)).toEqual(['workspace_only']);
    expect(plan.kind === 'choose' && plan.choices[0]?.selection).toEqual({
      kind: 'native',
      mode: 'workspace_only',
    });
  });

  it('runs a single conversation scope at once, carrying its published mode', () => {
    expect(
      resolveRewindScopePlan({ rollbackModes: ['conversation_only'] }),
    ).toEqual({ kind: 'direct', mode: 'conversation_only' });
    expect(resolveRewindScopePlan({})).toEqual({ kind: 'direct' });
  });

  it('lets native file scopes own files, and offers Git checkpoint choices only without them', () => {
    const checkpoint = { conversationRollbackSupported: true };
    expect(
      ids(
        resolveRewindScopePlan({
          rollbackModes: ['conversation_only', 'conversation_and_workspace'],
          checkpoint,
        }),
      ),
    ).toEqual(['conversation_and_workspace', 'conversation_only']);
    expect(
      ids(
        resolveRewindScopePlan({
          rollbackModes: ['conversation_only'],
          checkpoint,
        }),
      ),
    ).toEqual([
      'conversation_only',
      'conversation_and_code_with_stash',
      'conversation_and_code_without_stash',
      'code_only_with_stash',
      'code_only_without_stash',
    ]);
  });
});

describe('rewindSelectionRestoresConversation', () => {
  it('restores the draft only when the conversation is rewound', () => {
    expect(
      rewindSelectionRestoresConversation({
        kind: 'native',
        mode: 'workspace_only',
      }),
    ).toBe(false);
    expect(
      rewindSelectionRestoresConversation({
        kind: 'native',
        mode: 'conversation_and_workspace',
      }),
    ).toBe(true);
    expect(
      rewindSelectionRestoresConversation({
        kind: 'checkpoint',
        mode: 'code_only_with_stash',
        backupMode: 'happier_checkpoint_and_git_stash',
      }),
    ).toBe(false);
    expect(rewindSelectionRestoresConversation(undefined)).toBe(true);
  });
});
