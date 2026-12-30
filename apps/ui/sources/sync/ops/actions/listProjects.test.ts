import { beforeEach, describe, expect, it } from 'vitest';
import { storage } from '@/sync/domains/state/storage';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import { createScmCapabilities, ScmWorkingSnapshotSchema, type ScmHostingProviderRef } from '@happier-dev/protocol/scm';
import { mapProtocolSnapshotToUiSnapshot } from '@/scm/core/snapshotMappers';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';

const { listProjectsForActions } = await import('./listProjects');

function workspaceRef(overrides: Partial<WorkspaceRefV1> = {}): WorkspaceRefV1 {
    return {
        id: 'workspace_1',
        serverId: 'server-1',
        machineId: 'machine-1',
        rootPath: '/repos/web',
        label: 'web',
        createdAtMs: 1,
        lastOpenedAtMs: 2,
        ...overrides,
    };
}

function stateWith(input: Readonly<{
    refs: WorkspaceRefV1[];
    snapshotByRoot: Readonly<Record<string, { hostingProvider: ScmHostingProviderRef | null; repo: object;
        repositoryIdentificationFailures?: readonly unknown[] }>>;
}>) {
    applyProjectAccountRowsFixture(storage, { workspaceRefs: input.refs });
    for (const [rootPath, { hostingProvider, repo, repositoryIdentificationFailures }] of Object.entries(input.snapshotByRoot)) {
        const snapshot = ScmWorkingSnapshotSchema.parse({
            projectKey: `machine-1:${rootPath}`, fetchedAt: 1,
            repo: { isRepo: true, rootPath, backendId: 'git', mode: '.git', ...repo },
            capabilities: createScmCapabilities(),
            branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
            hasConflicts: false, entries: [],
            ...(repositoryIdentificationFailures === undefined ? {} : { repositoryIdentificationFailures }),
            totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0,
                includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
        });
        storage.getState().updateWorkspaceScmSnapshot({ serverId: 'server-1', machineId: 'machine-1', rootPath },
            { ...mapProtocolSnapshotToUiSnapshot(snapshot, snapshot.projectKey), hostingProvider });
    }
}

function hostingProvider(overrides: Partial<ScmHostingProviderRef> = {}): ScmHostingProviderRef {
    return {
        id: 'happier.scm.forge.azure-devops/azure-devops',
        kind: 'azure-devops',
        displayName: 'Azure DevOps',
        baseUrl: 'https://tfs-a.example.com/DefaultCollection',
        nameWithOwner: 'DefaultCollection/api/web',
        urlSafety: { allowedSchemes: ['https:'] },
        ...overrides,
    };
}

describe('projects.list forge identity', () => {
    beforeEach(() => {
        projectManager.clear();
        storage.setState(storage.getInitialState(), true);
        storage.getState().activateProfileScope({ serverId: 'server-1', accountId: 'account-1' });
    });
    it('does not report a managed checkout reachable based on its controller being online', async () => {
        const direct = workspaceRef();
        const controller = createMachineFixture({ activeAt: Date.now(), presenceProtocolVersion: 1 });
        await publishMachineInventoryForTest({ serverId: direct.serverId, accountId: 'account-1' }, [controller]);
        const guest = {
            v: 2,
            kind: 'managed',
            id: 'guest-workspace',
            serverId: direct.serverId,
            managedId: 'guest',
            controller: { machineId: controller.id, installationId: 'installation' },
            rootPath: direct.rootPath,
            createdAtMs: 1,
            lastOpenedAtMs: 2,
        } satisfies WorkspaceRefV1;
        stateWith({ refs: [direct, guest], snapshotByRoot: {} });

        const result = await listProjectsForActions({});

        expect(result.items.find((item) => item.projectKey.id === direct.id)).toMatchObject({
            workspaceAddress: { machineId: controller.id }, reachable: true,
        });
        expect(result.items.find((item) => item.projectKey.id === guest.id)).toMatchObject({
            workspaceAddress: { kind: 'managed' }, reachable: null,
        });
    });
    it('reports an observed linked worktree after a workspace snapshot arrives', async () => {
        const checkout = workspaceRef();
        stateWith({ refs: [checkout], snapshotByRoot: {} });
        expect((await listProjectsForActions({})).items[0]).toHaveProperty('worktrees', null);
        stateWith({ refs: [checkout], snapshotByRoot: {
            [checkout.rootPath]: { hostingProvider: null, repo: { worktrees: [] } },
        } });
        expect((await listProjectsForActions({})).items[0]).toHaveProperty('worktrees', null);
        const linked = { path: '/repos/web-topic', branch: 'topic', isMain: false, isCurrent: false };
        stateWith({ refs: [checkout], snapshotByRoot: {
            [checkout.rootPath]: { hostingProvider: null, repo: { worktrees: [linked] } },
        } });
        expect((await listProjectsForActions({})).items[0]).toHaveProperty('worktrees', [linked]);
    });

    it('reports incomplete coverage instead of claiming an unavailable census is an empty complete registry', async () => {
        storage.setState({ projectAccountRows: null });
        expect(await listProjectsForActions({})).toEqual({ items: [], truncated: true, coverage: 'unknown' });
    });
    /**
     * The identity a launch joins on must carry the DEPLOYMENT. `id` is one
     * constant per forge plugin, so without it two Azure DevOps Server
     * deployments that both hold `DefaultCollection/api/web` are one identity
     * and a one-click launch lands in the wrong company's checkout.
     */
    it('forwards a checkout identification refusal and drops it after the Project reopens with a resolved repository', async () => {
        const checkout = workspaceRef();
        const service = { pluginId: 'happier.scm.forge.gitlab', localId: 'gitlab-account' };
        const failure = { providerKind: 'gitlab', code: 'plugin_host_access_resource_not_selected',
            hostingSignIn: { service, purpose: { consumer: { pluginId: service.pluginId, localId: 'gitlab' },
                purpose: 'authentication' } },
        };
        stateWith({ refs: [checkout], snapshotByRoot: {
            [checkout.rootPath]: { hostingProvider: null, repo: {}, repositoryIdentificationFailures: [failure] },
        } });
        const before = await listProjectsForActions({ includeUnlisted: true });
        expect(before.items[0]?.forge).toBeUndefined();
        expect(before).toMatchObject({ repositoryIdentificationFailures: [failure] });
        const deployment = 'https://gitlab.example.test:39763';
        stateWith({ refs: [checkout], snapshotByRoot: {
            [checkout.rootPath]: { hostingProvider: hostingProvider({ id: 'happier.scm.forge.gitlab/gitlab',
                kind: 'gitlab', displayName: 'GitLab', baseUrl: deployment, nameWithOwner: 'qa/fixture',
            }), repo: {} },
        } });
        const after = await listProjectsForActions({ includeUnlisted: true });
        expect(after).not.toHaveProperty('repositoryIdentificationFailures');
        expect(after.items[0]?.forge).toEqual({ kind: 'gitlab', deployment, repository: 'qa/fixture' });
    });

    it('reports the canonical deployment beside the provider id and repository', async () => {
        stateWith({
            refs: [workspaceRef()],
            snapshotByRoot: { '/repos/web': { hostingProvider: hostingProvider(), repo: {} } },
        });

        const result = await listProjectsForActions({});

        expect(result.items[0]?.forge).toEqual({
            kind: 'azure-devops',
            deployment: 'https://tfs-a.example.com/DefaultCollection',
            repository: 'DefaultCollection/api/web',
        });
    });

    /**
     * Canonicalization is the incumbent owner's, not a second spelling rule:
     * the host and scheme fold, a trailing slash goes, and the base path — which
     * IS case-significant — survives verbatim.
     */
    it('canonicalizes the deployment through the incumbent SCM identity owner', async () => {
        stateWith({
            refs: [workspaceRef()],
            snapshotByRoot: {
                '/repos/web': {
                    hostingProvider: hostingProvider({
                        baseUrl: 'https://TFS-A.Example.com/DefaultCollection/',
                    }),
                    repo: {},
                },
            },
        });

        const result = await listProjectsForActions({});

        expect(result.items[0]?.forge?.deployment).toBe('https://tfs-a.example.com/DefaultCollection');
    });

    /** A provider that resolved no repository is no identity, not a deployment-wide one. */
    it('reports no forge when the snapshot resolved no repository name', async () => {
        stateWith({
            refs: [workspaceRef()],
            snapshotByRoot: {
                '/repos/web': {
                    hostingProvider: hostingProvider({ nameWithOwner: undefined }),
                    repo: {},
                },
            },
        });

        const result = await listProjectsForActions({});

        expect(result.items[0]?.forge).toBeUndefined();
    });

    it('does not revive retained identity disproven by an authoritative checkout observation', async () => {
        stateWith({ refs: [workspaceRef({ repositoryIdentity: { kind: 'github', deployment: 'https://github.com', repository: 'old/repo' } })],
            snapshotByRoot: { '/repos/web': { hostingProvider: hostingProvider({ nameWithOwner: undefined }), repo: {} } } });
        expect((await listProjectsForActions({})).items[0]?.forge).toBeUndefined();
    });

    it('uses retained identity when the addressed checkout has never been observed', async () => {
        const repositoryIdentity = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/repo' };
        stateWith({ refs: [workspaceRef({ repositoryIdentity })], snapshotByRoot: {} });
        expect((await listProjectsForActions({})).items[0]?.forge).toEqual(repositoryIdentity);
    });

    /** An unusable base URL cannot produce a deployment, so it produces no identity. */
    it('reports no forge when the provider base URL cannot be read', async () => {
        stateWith({
            refs: [workspaceRef()],
            snapshotByRoot: {
                '/repos/web': {
                    hostingProvider: hostingProvider({ baseUrl: 'not a url' }),
                    repo: {},
                },
            },
        });

        const result = await listProjectsForActions({});

        expect(result.items[0]?.forge).toBeUndefined();
    });
});
