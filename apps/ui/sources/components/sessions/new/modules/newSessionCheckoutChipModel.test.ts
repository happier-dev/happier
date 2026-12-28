import { describe, expect, it } from 'vitest';

import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';

import { resolveNewSessionCheckoutChipModel, resolvePromptLinkCheckoutHint } from './newSessionCheckoutChipModel';
import { buildWorktreeCheckoutOptionId } from './worktreeCheckoutOptionId';

function makeRepoSnapshot(partial?: Partial<ScmWorkingSnapshot>): ScmWorkingSnapshot {
    return {
        projectKey: 'machine-1:/repo/payments',
        fetchedAt: 123,
        repo: {
            isRepo: true,
            rootPath: '/repo/payments',
            backendId: 'git',
            mode: '.git',
            worktrees: [
                { path: '/repo/payments', branch: 'main', isCurrent: true },
                { path: '/repo/payments-feature-auth', branch: 'feature/auth', isCurrent: false },
                { path: '/repo/payments-release', branch: 'release', isCurrent: false },
            ],
        },
        capabilities: {
            readStatus: true,
            readDiffFile: true,
            readDiffCommit: true,
            readLog: true,
            writeInclude: true,
            writeExclude: true,
            writeCommit: true,
            writeCommitPathSelection: true,
            writeCommitLineSelection: true,
            writeBackout: true,
            writeRemoteFetch: true,
            writeRemotePull: true,
            writeRemotePush: true,
            writeRemotePublish: true,
            readBranches: true,
            writeBranchCreate: true,
            writeBranchCheckout: true,
            readStash: true,
            writeStash: true,
            worktreeCreate: true,
            changeSetModel: 'index',
            supportedDiffAreas: ['included', 'pending', 'both'],
        },
        branch: { head: 'main', upstream: 'origin/main', ahead: 0, behind: 0, detached: false },
        stashCount: 0,
        hasConflicts: false,
        entries: [],
        totals: {
            includedFiles: 0,
            pendingFiles: 0,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
        ...partial,
    };
}

describe('resolveNewSessionCheckoutChipModel', () => {
    it('does not highlight a sibling as the linked worktree of a literal native folder', () => {
        const model = resolveNewSessionCheckoutChipModel({
            selectedPath: '/repo/payments-release\\',
            machinePlatform: 'linux',
            checkoutCreationDraft: null,
            repoSnapshot: makeRepoSnapshot(),
        });
        expect(model.selectedOptionId).toBe('current_path');
    });

    it('reviews the exact pull request against another saved project on the selected Home', () => {
        const payments = {
            id: 'payments', serverId: 'home', machineId: 'machine-2', rootPath: '/repo/payments', createdAtMs: 1,
            repositoryIdentity: { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/payments' },
        };
        const selected = makeRepoSnapshot({ hostingProvider: {
            id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com',
            nameWithOwner: 'acme/notifications', urlSafety: { allowedSchemes: ['https:'] },
        } });
        const request = 'https://github.com/acme/payments/pull/42';
        expect(resolvePromptLinkCheckoutHint({ project: 'acme/payments', pr: request }, selected, {
            serverId: 'home',
            workspaces: [{ ...payments, id: 'notifications', repositoryIdentity: {
                ...payments.repositoryIdentity, repository: 'acme/notifications',
            } }, { ...payments, id: 'other-home', serverId: 'elsewhere' }, payments],
        })).toMatchObject({
            projectMatches: true,
            pullRequest: 'checkout',
            workspace: payments,
            reference: { url: request },
        });
    });

    it.each(['https://dev.azure.com/acme', 'https://acme.visualstudio.com'])(
        'matches the current and saved Azure checkout under %s',
        (deployment) => {
            const repositoryIdentity = { kind: 'azure-devops' as const, deployment, repository: 'acme/Stores/Payments' };
            const workspace = {
                id: 'payments', serverId: 'home', machineId: 'machine-2', rootPath: '/repo/payments', createdAtMs: 1,
                repositoryIdentity,
            };
            const current = makeRepoSnapshot({ hostingProvider: {
                id: 'azure', kind: repositoryIdentity.kind, displayName: 'Azure DevOps', baseUrl: deployment,
                nameWithOwner: repositoryIdentity.repository, urlSafety: { allowedSchemes: ['https:'] },
            } });
            const project = `${deployment}/Stores/_git/Payments`;
            const request = `${project}/pullrequest/42`;
            expect(resolvePromptLinkCheckoutHint({ project, pr: request }, current)).toEqual({
                projectMatches: true, pullRequest: 'checkout', reference: { url: request },
            });
            const home = { serverId: 'home', workspaces: [
                { ...workspace, id: 'other-home', serverId: 'other-home' },
                { ...workspace, id: 'other-deployment', repositoryIdentity: {
                    ...repositoryIdentity, deployment: 'https://dev.azure.com/another',
                } },
                { ...workspace, id: 'sibling-repo', repositoryIdentity: { ...repositoryIdentity, repository: 'acme/Stores/Billing' } },
                workspace,
            ] };
            expect(resolvePromptLinkCheckoutHint({ project, pr: request }, null, home)).toEqual({
                projectMatches: true, pullRequest: 'checkout', reference: { url: request }, workspace,
            });
            expect(resolvePromptLinkCheckoutHint({ pr: `${deployment}/Other/_git/Payments/pullrequest/42` }, current, home))
                .toEqual({ projectMatches: false, pullRequest: 'folder' });
            expect(resolvePromptLinkCheckoutHint({ pr: 'https://dev.azure.com/acme-other/Stores/_git/Payments/pullrequest/42' }, current, home))
                .toEqual({ projectMatches: false, pullRequest: 'folder' });
        },
    );

    it('only offers a checkout for a valid reference on the selected forge repository', () => {
        const snapshot = makeRepoSnapshot({
            hostingProvider: {
                id: 'forge', kind: 'gitlab', displayName: 'GitLab', baseUrl: 'https://code.example.test:8443/git',
                nameWithOwner: 'Acme/Payments', urlSafety: { allowedSchemes: ['https:'] },
            },
        });
        expect(resolvePromptLinkCheckoutHint({ project: 'ACME/Payments', pr: '#42' }, snapshot))
            .toEqual({ projectMatches: true, pullRequest: 'checkout', reference: { number: 42 } });
        expect(resolvePromptLinkCheckoutHint({ project: 'https://code.example.test:8443/git/acme/payments.git', pr: '#42' }, snapshot))
            .toEqual({ projectMatches: true, pullRequest: 'checkout', reference: { number: 42 } });
        expect(resolvePromptLinkCheckoutHint({ project: 'https://code.example.test/git/acme/payments', pr: '#42' }, snapshot))
            .toEqual({ projectMatches: false, pullRequest: 'folder' });
        expect(resolvePromptLinkCheckoutHint({ pr: 'https://code.example.test:8443/git/another/payments/-/merge_requests/42' }, snapshot))
            .toEqual({ projectMatches: false, pullRequest: 'folder' });
        expect(resolvePromptLinkCheckoutHint({ pr: '#0' }, snapshot))
            .toEqual({ projectMatches: false, pullRequest: 'invalid' });
        expect(resolvePromptLinkCheckoutHint({ pr: '#42' }, null))
            .toEqual({ projectMatches: false, pullRequest: 'folder' });
    });
    it('returns only the no-worktree option when the selected path is not a git repo', () => {
        expect(
            resolveNewSessionCheckoutChipModel({
                selectedPath: '/tmp/random',
                checkoutCreationDraft: null,
                repoSnapshot: null,
            }),
        ).toEqual({
            selectedOptionId: 'current_path',
            options: [
                {
                    id: 'current_path',
                    kind: 'current_path',
                    path: '/tmp/random',
                },
            ],
        });
    });

    it('surfaces repo-native worktree options from the SCM snapshot instead of workspace checkouts', () => {
        expect(
            resolveNewSessionCheckoutChipModel({
                selectedPath: '/repo/payments',
                checkoutCreationDraft: null,
                repoSnapshot: makeRepoSnapshot(),
            }),
        ).toEqual({
            selectedOptionId: 'current_path',
            options: [
                {
                    id: 'current_path',
                    kind: 'current_path',
                    path: '/repo/payments',
                },
                {
                    id: 'create_git_worktree',
                    kind: 'create_git_worktree',
                },
                {
                    id: 'checkout:/repo/payments-feature-auth',
                    kind: 'linked_checkout',
                    path: '/repo/payments-feature-auth',
                    displayName: 'feature/auth',
                    checkoutKind: 'git_worktree',
                    gitBranch: 'feature/auth',
                },
                {
                    id: 'checkout:/repo/payments-release',
                    kind: 'linked_checkout',
                    path: '/repo/payments-release',
                    displayName: 'release',
                    checkoutKind: 'git_worktree',
                    gitBranch: 'release',
                },
            ],
        });
    });

    it('recognizes the canonical qualified first-party Git backend identity', () => {
        const model = resolveNewSessionCheckoutChipModel({
            selectedPath: '/repo/payments',
            checkoutCreationDraft: null,
            repoSnapshot: makeRepoSnapshot({
                repo: {
                    ...makeRepoSnapshot().repo,
                    backendId: 'happier.scm.backend.git/git',
                },
            }),
        });

        expect(model.options.map((option) => option.id)).toContain('create_git_worktree');
    });

    it('does not offer Git worktrees for another plugin that reuses the git local id', () => {
        const model = resolveNewSessionCheckoutChipModel({
            selectedPath: '/repo/payments',
            checkoutCreationDraft: null,
            repoSnapshot: makeRepoSnapshot({
                repo: {
                    ...makeRepoSnapshot().repo,
                    backendId: 'acme.scm/git',
                },
            }),
        });

        expect(model.options.map((option) => option.id)).toEqual(['current_path']);
    });

    it('selects the existing repo worktree when the selected path is already inside it', () => {
        expect(
            resolveNewSessionCheckoutChipModel({
                selectedPath: '/repo/payments-feature-auth/src/components',
                checkoutCreationDraft: null,
                repoSnapshot: makeRepoSnapshot(),
            }).selectedOptionId,
        ).toBe('checkout:/repo/payments-feature-auth');
    });

    it('selects a macOS worktree when the selected path uses a private temp alias', () => {
        const model = resolveNewSessionCheckoutChipModel({
            selectedPath: '/private/tmp/payments-feature-auth/src/components',
            machinePlatform: 'darwin',
            machineHomeDir: null,
            checkoutCreationDraft: null,
            repoSnapshot: makeRepoSnapshot({
                repo: {
                    isRepo: true,
                    rootPath: '/tmp/payments-feature-auth',
                    backendId: 'git',
                    mode: '.git',
                    worktrees: [
                        { path: '/tmp/payments', branch: 'main', isCurrent: false, isMain: true },
                        { path: '/tmp/payments-feature-auth', branch: 'feature/auth', isCurrent: true, isMain: false },
                    ],
                },
            }),
        });

        expect(model.selectedOptionId).toBe('checkout:/tmp/payments-feature-auth');
    });

    it('keeps an existing worktree selected when the scm snapshot root follows that linked worktree', () => {
        const model = resolveNewSessionCheckoutChipModel({
            selectedPath: '/repo/payments-feature-auth',
            checkoutCreationDraft: null,
            repoSnapshot: makeRepoSnapshot({
                repo: {
                    isRepo: true,
                    rootPath: '/repo/payments-feature-auth',
                    backendId: 'git',
                    mode: '.git',
                    worktrees: [
                        { path: '/repo/payments', branch: 'main', isCurrent: false, isMain: true },
                        { path: '/repo/payments-feature-auth', branch: 'feature/auth', isCurrent: true, isMain: false },
                        { path: '/repo/payments-release', branch: 'release', isCurrent: false, isMain: false },
                    ],
                },
            }),
        });

        expect(model.selectedOptionId).toBe('checkout:/repo/payments-feature-auth');
        expect(model.options.map((option) => option.id)).toEqual([
            'current_path',
            'create_git_worktree',
            'checkout:/repo/payments-feature-auth',
            'checkout:/repo/payments-release',
        ]);
        expect(model.options[0]).toEqual({
            id: 'current_path',
            kind: 'current_path',
            path: '/repo/payments',
        });
    });

    it('derives the existing-worktree option id + selection through the shared canonical owner', () => {
        // (b) A worktree path reported with a trailing slash must still produce
        // the SAME canonical `checkout:` id the worktree-picker rows emit (both
        // route through `buildWorktreeCheckoutOptionId`), so the current
        // selection highlights / scrolls into view on reopen. Previously the chip
        // model used the raw path while the picker rows used the normalized one,
        // so they silently diverged for non-canonical paths.
        const model = resolveNewSessionCheckoutChipModel({
            selectedPath: '/repo/payments-feature-auth/',
            checkoutCreationDraft: null,
            repoSnapshot: makeRepoSnapshot({
                repo: {
                    isRepo: true,
                    rootPath: '/repo/payments',
                    backendId: 'git',
                    mode: '.git',
                    worktrees: [
                        { path: '/repo/payments', branch: 'main', isCurrent: true, isMain: true },
                        { path: '/repo/payments-feature-auth/', branch: 'feature/auth', isCurrent: false },
                    ],
                },
            }),
        });
        const expectedId = buildWorktreeCheckoutOptionId('/repo/payments-feature-auth/');
        expect(expectedId).toBe('checkout:/repo/payments-feature-auth');
        expect(model.options.map((option) => option.id)).toContain(expectedId);
        expect(model.selectedOptionId).toBe(expectedId);
    });

    it('keeps the worktree creation option selected when an in-memory draft exists', () => {
        expect(
            resolveNewSessionCheckoutChipModel({
                selectedPath: '/repo/payments',
                checkoutCreationDraft: {
                    kind: 'git_worktree',
                    displayName: 'feature/payment-sync',
                    baseRef: 'main',
                },
                repoSnapshot: makeRepoSnapshot(),
            }).selectedOptionId,
        ).toBe('create_git_worktree');
    });

});
