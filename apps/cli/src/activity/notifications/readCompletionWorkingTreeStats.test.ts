import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolveScmSelection = vi.fn();

vi.mock('@/scm/resolveScmSelection', () => ({ resolveScmSelection }));
vi.mock('@/scm/defaultRegistry', () => ({ defaultScmBackendRegistry: {} }));

describe('readCompletionWorkingTreeStats', () => {
  beforeEach(() => {
    resolveScmSelection.mockReset();
  });

  it('projects working-tree totals into notification-friendly counts', async () => {
    resolveScmSelection.mockResolvedValue({
      selection: {
        backend: {
          statusSnapshot: vi.fn(async () => ({
            success: true,
            snapshot: {
              totals: {
                includedFiles: 2,
                pendingFiles: 1,
                untrackedFiles: 1,
                includedAdded: 40,
                includedRemoved: 10,
                pendingAdded: 5,
                pendingRemoved: 3,
              },
            },
          })),
        },
        detection: { isRepo: true, rootPath: '/repo', mode: '.git' },
        backendId: 'git',
      },
      context: { cwd: '/repo', projectKey: '/repo:/repo', detection: { isRepo: true, rootPath: '/repo', mode: '.git' } },
    });

    const { readCompletionWorkingTreeStats } = await import('./readCompletionWorkingTreeStats');
    await expect(readCompletionWorkingTreeStats('/repo')).resolves.toEqual({
      filesChanged: 4,
      linesAdded: 45,
      linesRemoved: 13,
    });
  });

  it('returns null outside a repository or when the backend cannot describe it', async () => {
    resolveScmSelection.mockResolvedValue(null);
    const { readCompletionWorkingTreeStats } = await import('./readCompletionWorkingTreeStats');
    await expect(readCompletionWorkingTreeStats('/tmp')).resolves.toBeNull();

    resolveScmSelection.mockResolvedValue({
      selection: {
        backend: { statusSnapshot: vi.fn(async () => ({ success: false })) },
        detection: { isRepo: true, rootPath: '/repo', mode: '.git' },
        backendId: 'git',
      },
      context: { cwd: '/repo', projectKey: '/repo:/repo', detection: { isRepo: true, rootPath: '/repo', mode: '.git' } },
    });
    await expect(readCompletionWorkingTreeStats('/repo')).resolves.toBeNull();
  });
});
