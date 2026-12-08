import { describe, expect, it } from 'vitest';

import {
  SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN,
  ScmWorktreeCreateRequestSchema,
  ScmWorktreeCreateResponseSchema,
  ScmWorktreePruneRequestSchema,
  ScmWorktreeRemoveRequestSchema,
} from './worktrees.js';

describe('scmWorktrees protocol contracts', () => {
  it('accepts typed failed creation without fabricating success identities', () => {
    expect(ScmWorktreeCreateResponseSchema.safeParse({ success: false, errorCode: 'NOT_REPOSITORY' }).success).toBe(true);
    expect(ScmWorktreeCreateResponseSchema.safeParse({ success: true }).success).toBe(false);
  });

  it('preserves optional worktreeInclude summary on successful create responses and allows omission', () => {
    const withoutInclude = ScmWorktreeCreateResponseSchema.parse({
      success: true,
      reused: false,
      worktreePath: '/repo/.dev/worktree/feature-a',
      branchName: 'feature-a',
    });
    expect(withoutInclude.success).toBe(true);
    if (withoutInclude.success) {
      expect(withoutInclude.worktreeInclude).toBeUndefined();
    }

    const withInclude = ScmWorktreeCreateResponseSchema.parse({
      success: true,
      reused: false,
      worktreePath: '/repo/.dev/worktree/feature-b',
      branchName: 'feature-b',
      worktreeInclude: {
        copiedPaths: ['.env.local', 'apps/web/.env.local'],
        skippedPaths: ['tracked.txt'],
        refusedPaths: [
          { path: '../secret.env', reason: 'path_traversal' },
          { path: '/etc/passwd', reason: 'outside_repo_root' },
          { path: 'link.env', reason: 'symlink' },
          { path: '.', reason: 'invalid_path' },
          { path: 'dir-entry', reason: 'not_regular_file' },
        ],
      },
    });
    expect(withInclude.success).toBe(true);
    if (withInclude.success) {
      expect(withInclude.worktreeInclude).toEqual({
        copiedPaths: ['.env.local', 'apps/web/.env.local'],
        skippedPaths: ['tracked.txt'],
        refusedPaths: [
          { path: '../secret.env', reason: 'path_traversal' },
          { path: '/etc/passwd', reason: 'outside_repo_root' },
          { path: 'link.env', reason: 'symlink' },
          { path: '.', reason: 'invalid_path' },
          { path: 'dir-entry', reason: 'not_regular_file' },
        ],
      });
    }

    expect(ScmWorktreeCreateResponseSchema.safeParse({
      success: true,
      reused: false,
      worktreePath: '/repo/.dev/worktree/feature-c',
      branchName: 'feature-c',
      worktreeInclude: {
        copiedPaths: [],
        skippedPaths: [],
        refusedPaths: [{ path: 'bad', reason: 'unknown_reason' }],
      },
    }).success).toBe(false);
  });
  it('accepts a cwd-only prune request', () => {
    const parsed = ScmWorktreePruneRequestSchema.parse({
      cwd: '/repo',
    });

    expect(parsed.cwd).toBe('/repo');
  });

  it('accepts optional create-worktree displayName, baseRef, and branchMode fields', () => {
    const parsed = ScmWorktreeCreateRequestSchema.parse({
      cwd: '/repo/packages/app',
      displayName: 'feature/auth',
      baseRef: 'origin/main',
      branchMode: 'existing',
    });

    expect(parsed).toMatchObject({
      cwd: '/repo/packages/app',
      displayName: 'feature/auth',
      baseRef: 'origin/main',
      branchMode: 'existing',
    });
  });

  it('requires explicit authorization for remove requests', () => {
    expect(() => ScmWorktreeRemoveRequestSchema.parse({
      cwd: '/repo',
      worktreePath: '/repo/.dev/worktree/feature-auth',
    })).toThrow();

    const parsed = ScmWorktreeRemoveRequestSchema.parse({
      cwd: '/repo',
      worktreePath: '/repo/.dev/worktree/feature-auth',
      confirmed: true,
      authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN,
    });

    expect(parsed.worktreePath).toBe('/repo/.dev/worktree/feature-auth');
    expect(parsed.confirmed).toBe(true);
    expect(parsed.authorizationToken).toBe(SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN);
  });
});
