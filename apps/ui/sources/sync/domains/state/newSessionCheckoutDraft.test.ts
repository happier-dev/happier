import { describe, expect, it } from 'vitest';

import { readNewSessionCheckoutChoice } from './newSessionCheckoutDraft';

describe('readNewSessionCheckoutChoice', () => {
    it('reads a new worktree and normalizes an empty base ref to null', () => {
        expect(readNewSessionCheckoutChoice({ kind: 'git_worktree', displayName: 'feature/auth', baseRef: '   ' }))
            .toEqual({ kind: 'git_worktree', displayName: 'feature/auth', baseRef: null, branchMode: 'new' });
    });

    it('keeps an existing-branch worktree', () => {
        const choice = { kind: 'git_worktree', displayName: 'feature/auth', baseRef: 'main', branchMode: 'existing' };
        expect(readNewSessionCheckoutChoice(choice)).toEqual(choice);
    });

    it('tells the folder itself from no choice and from an unreadable one', () => {
        expect(readNewSessionCheckoutChoice(null)).toBeNull();
        expect(readNewSessionCheckoutChoice(undefined)).toBeUndefined();
        expect(readNewSessionCheckoutChoice({ kind: 'git_worktree', displayName: ' ', baseRef: 'main' })).toBeUndefined();
    });
});
