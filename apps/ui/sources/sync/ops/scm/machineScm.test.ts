import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@/sync/domains/settings/settings';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

import { SCM_OPERATION_ERROR_CODES, SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN } from '@happier-dev/protocol/scm';
import { SCM_WORKTREE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scmActionIdsV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutor';
import { answerScmRunMachineCustodyForTests } from '@/dev/testkit/harness/scmActionTransport';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpc';
import { createHash } from 'node:crypto';
import { z } from 'zod/mini';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { ScmComparisonCaptureInputSchema, ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm';

const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { storage } = await import('@/sync/domains/state/storage');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
let serverId: string;
function setScmSettings(fixture: Readonly<{ settings: Partial<Settings> }>) {
    storage.setState({ settings: { ...storage.getState().settings, ...fixture.settings } });
}

function answerWorktreeRemoval(worktreePath: string, execution: ActionExecuteResult) {
    const actionId = SCM_WORKTREE_REMOVE_ACTION_ID_V1;
    answerScmRunMachineCustodyForTests(harness, serverId, actionId, {
        homeId: 'srv_scm', accountId: 'account-b', machineId: 'machine-1', installationId: 'installation',
    });
    const path = `/v1/actions/${actionId}`;
    harness.answer(serverId, path, { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        if (envelope.v !== 1) throw new Error('Expected the plain Account Action envelope');
        expect(envelope.target).toEqual({ kind: 'machine', machineId: 'machine-1' });
        expect(envelope.input).toEqual({
            cwd: '/repo', worktreePath, confirmed: true, authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN,
        });
        return { body: { v: 1, actionId, requestId: envelope.requestId, execution } };
    } });
    return path;
}

type MachineScmTestCall = (machineId: string, request: Record<string, unknown>) => Promise<unknown>;

// The in-place confirmation is the only mocked boundary; the Action executor and policy stay real.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcWithServerScopeMock,
}));

// Collect the real Action graph before measuring any receiver behavior.
const { machineScmWorktreeRemove } = await import('./machineScm');

describe('machineScm', () => {
    it('preserves the Project teardown refusal and recovery facts after a worktree removal Action', async () => {
        const details = { kind: 'finiteCommand', phase: 'teardown', step: 1, exitCode: 7, signal: null };
        const path = answerWorktreeRemoval('/repo/feature', { ok: false, errorCode: 'project_setup_step_failed',
            error: 'Cleanup failed', details });
        expect(await machineScmWorktreeRemove('machine-1', { cwd: '/repo', worktreePath: '/repo/feature',
            confirmed: true, authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN }, { serverId }))
            .toMatchObject({ success: false, actionErrorCode: 'project_setup_step_failed', details });
        expect(harness.requestsFor(path)).toHaveLength(1);
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
    });

    beforeEach(async () => {
        await harness.reset();
        setScmSettings({ settings: { scmGitIdentity: null } });
        serverId = await harness.addHome({ name: 'SCM Home', serverUrl: 'https://scm.example', accountId: 'account-b',
            serverIdentityId: 'srv_scm', currentAccount: true });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-b' };
        storage.setState({ settingsScope: scope, profileScope: scope });
        // Ordinary no-explicit-Home facades consume the applied Account runtime,
        // not merely the device's persisted Home selection.
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    });
    afterEach(() => {
        machineRpcWithServerScopeMock.mockReset();
        standardCleanup();
    });

    it('updates a retained commit identity after an Account settings push without status reads', async () => {
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { renderHook, act } = await import('@/dev/testkit/hooks/renderHook');
        const { useSessionScmGitIdentity } = await import('@/hooks/session/sourceControl/useSessionScmGitIdentity');
        const { ScmBackendDescribeResponseSchema } = await import('@happier-dev/protocol/scm');
        const session = createSessionFixture({ id: 'identity-session', metadata: {
            path: '/repo', host: 'test', homeDir: '/home/test', machineId: 'machine-1',
        } });
        storage.setState({ sessions: { [session.id]: session },
            machines: { 'machine-1': createMachineFixture({ id: 'machine-1', active: true }) } });
        machineRpcWithServerScopeMock.mockImplementation(async ({ payload }) => ScmBackendDescribeResponseSchema.parse({
            success: true, gitIdentityResolution: payload.gitIdentity
                ? { source: 'person', identity: payload.gitIdentity } : { source: 'none', identity: null },
        }));
        const hook = await renderHook(useSessionScmGitIdentity, { initialProps: {
            sessionId: session.id, sessionPath: '/repo', enabled: true,
        } });
        expect(hook.getCurrent().resolution).toEqual({ source: 'none', identity: null });
        const reads = () => machineRpcWithServerScopeMock.mock.calls.filter(([call]) => call.method === RPC_METHODS.SCM_BACKEND_DESCRIBE).length;
        const openedReads = reads();
        await act(async () => { setScmSettings({ settings: { scmGitRepoPreferredBackend: 'sapling' } }); });
        expect(reads()).toBe(openedReads);
        await act(async () => { setScmSettings({ settings: { scmGitRepoPreferredBackend: 'git' } }); });
        const identity = { name: 'Saved Person', email: 'saved@example.test' };
        await act(async () => { setScmSettings({ settings: { scmGitIdentity: identity } }); });
        expect(hook.getCurrent().resolution).toEqual({ source: 'person', identity });
        expect(reads()).toBe(openedReads + 1);
        await hook.unmount();
    });

    it('keeps a saved Git identity out of the strict captured comparison reader input', async () => {
        const { runMachineScmRpc } = await import('./machineScm');
        setScmSettings({ settings: { scmGitIdentity: { name: 'Saved Person', email: 'saved@example.test' } } });
        machineRpcWithServerScopeMock.mockImplementation(async ({ payload }) => {
            const parsed = ScmComparisonCaptureInputSchema.safeParse(payload);
            return parsed.success ? ScmComparisonCaptureOutputSchema.parse({ success: true,
                comparison: { id: 'a'.repeat(64), source: parsed.data.source, repository: { rootPath: '/repo' },
                    endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] } },
                metadata: { source: parsed.data.source, sourceKey: 'a'.repeat(64) } })
                : { success: false, error: 'invalid_parameters', errorCode: 'invalid_parameters' };
        });
        expect(await runMachineScmRpc('machine-1', RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE,
            { cwd: '/repo', source: { kind: 'session', sessionId: 'identity-session' } }, { serverId }))
            .toMatchObject({ success: true });
    });

    it('carries the requester Account Git identity as ordinary non-secret text', async () => {
        const { runMachineScmRpc } = await import('./machineScm');
        const identity = { name: 'Person Name', email: 'person@example.test' };
        setScmSettings({ settings: { scmGitIdentity: identity } });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true });
        await runMachineScmRpc('machine-1', RPC_METHODS.SCM_BACKEND_DESCRIBE, { cwd: '/repo' }, { serverId });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({ gitIdentity: identity }),
        }));
    });

    it('uses the addressed Account identity instead of the focused Account identity', async () => {
        const { runMachineScmRpc } = await import('./machineScm');
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const identity = { name: 'Addressed Person', email: 'addressed@example.test' };
        setScmSettings({ settings: { scmGitIdentity: { name: 'Focused Person', email: 'focused@example.test' } } });
        saveAccountSettings({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'addressed-account' },
            { ...storage.getState().settings, scmGitIdentity: identity }, 1);
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true });
        await runMachineScmRpc('machine-1', RPC_METHODS.SCM_BACKEND_DESCRIBE, { cwd: '/repo' },
            { serverId, accountId: 'addressed-account' });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({ gitIdentity: identity }),
        }));
    });

    it('loads captured Review from an older daemon in one legacy-shaped index request', async () => {
        const { runMachineScmRpc } = await import('./machineScm');
        // Exact projection reader before 2867466524, also observed in VALIDATE92's
        // runtime-ed46ff64 fixture. It accepts cursor/path, but rejects limit.
        const legacyProjection = z.strictObject({ kind: z.literal('index'),
            cursor: z.optional(z.number().check(z.int(), z.nonnegative())),
            path: z.optional(z.string().check(z.minLength(1))) });
        const comparison = { id: 'a'.repeat(64), source: { kind: 'workingTree' as const },
            repository: { rootPath: '/repo' }, endpoints: {},
            inventory: { state: 'complete' as const, files: [], reasons: [] } };
        const output = { success: true, comparison, metadata: { source: comparison.source, sourceKey: comparison.id },
            page: { totalFiles: 0, nextCursor: null } };
        machineRpcWithServerScopeMock.mockImplementation(async ({ payload }: { payload: unknown }) => {
            const request = ScmComparisonCaptureInputSchema.parse(payload);
            return legacyProjection.safeParse(request.projection).success ? output
                : { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        });
        const input = { cwd: '/repo', source: comparison.source, comparisonId: comparison.id,
            projection: { kind: 'index' as const, cursor: 2, path: 'src/file.ts', limit: 23 } };
        const result = await runMachineScmRpc('older-machine', RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, input, { serverId });
        expect(ScmComparisonCaptureOutputSchema.parse(result)).toMatchObject({ success: true, comparison });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({ payload: {
            ...input, projection: { kind: 'index', cursor: 2, path: 'src/file.ts' },
        } }));
    });

    it('keeps viewport demand only for the addressed Home Machine advertising index paging', async () => {
        const { runMachineScmRpc } = await import('./machineScm');
        const machine = createMachineFixture({ id: 'paged-machine',
            operationProtocolCapabilities: { scmComparisonIndexPaging: { protocolVersions: [1] } } });
        storage.setState({ machines: { [machine.id]: machine },
            machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true });
        const input = { cwd: '/repo', source: { kind: 'workingTree' as const }, projection: { kind: 'index' as const, limit: 19 } };
        await runMachineScmRpc(machine.id, RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, input, { serverId });
        expect(machineRpcWithServerScopeMock).toHaveBeenLastCalledWith(expect.objectContaining({ payload: input }));
        const otherHome = await harness.addHome({ name: 'Older Home', serverUrl: 'https://older-scm.example', accountId: 'account-b', active: false });
        storage.setState({ machineListByServerId: { [serverId]: [machine],
            [otherHome]: [createMachineFixture({ id: machine.id })] },
            machineListStatusByServerId: { [serverId]: 'idle', [otherHome]: 'idle' } });
        await runMachineScmRpc(machine.id, RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, input, { serverId: otherHome });
        expect(machineRpcWithServerScopeMock).toHaveBeenLastCalledWith(expect.objectContaining({
            payload: { ...input, projection: { kind: 'index' } },
        }));
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(2);
    });

    it('negotiates status pages once for the addressed Home and preserves the other status operands', async () => {
        const { machineScmStatusSnapshot } = await import('./machineScm');
        const machine = createMachineFixture({ id: 'status-machine',
            operationProtocolCapabilities: { scmStatusSnapshotPaging: { protocolVersions: [1] } } });
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] },
            machineListStatusByServerId: { [serverId]: 'idle' } });
        const input = { cwd: '/repo', includeWorktreeStatus: true, entriesPage: { limit: 19, cursor: 38, path: 'late.ts' },
            backendPreference: { kind: 'prefer' as const, backendId: 'sapling' } };
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true });
        await machineScmStatusSnapshot(machine.id, input, { serverId });
        const expected = { ...input, outcomeVersion: 1, operationStateVersion: 1 };
        expect(machineRpcWithServerScopeMock).toHaveBeenLastCalledWith(expect.objectContaining({ payload: expected }));

        const otherHome = await harness.addHome({ name: 'Older status Home', serverUrl: 'https://older-status.example', accountId: 'account-b', active: false });
        storage.setState({ machineListByServerId: { [serverId]: [machine], [otherHome]: [createMachineFixture({ id: machine.id })] },
            machineListStatusByServerId: { [serverId]: 'idle', [otherHome]: 'idle' } });
        // Pre-paging request fields from Protocol scm/index.ts + requestBase.ts at
        // 7189fd0b6ed10b7186a3b9f8fa2fbaebd334c87a, with a strict daemon boundary.
        const legacy = z.strictObject({ cwd: z.string(), includeWorktreeStatus: z.boolean(), outcomeVersion: z.literal(1),
            operationStateVersion: z.literal(1), backendPreference: z.strictObject({ kind: z.literal('prefer'), backendId: z.string() }) });
        machineRpcWithServerScopeMock.mockImplementation(async ({ payload }: { payload: unknown }) =>
            legacy.safeParse(payload).success ? { success: true } : { success: false, errorCode: 'INVALID_REQUEST' });
        expect(await machineScmStatusSnapshot(machine.id, input, { serverId: otherHome })).toMatchObject({ success: true });
        const { entriesPage: _entriesPage, ...legacyExpected } = expected;
        expect(machineRpcWithServerScopeMock).toHaveBeenLastCalledWith(expect.objectContaining({ payload: legacyExpected }));
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(2);
    });

    it('keeps blame alignment failures and validates commit indexes at the Machine transport boundary', async () => {
        const { machineScmBlameFile } = await import('../machineScmBlame');
        const request = { cwd: '/repo', path: 'file', expectedHash: '1'.repeat(64) };
        machineRpcWithServerScopeMock.mockResolvedValue({ success: false, errorCode: 'stale_file' });
        expect(await machineScmBlameFile('machine', request)).toEqual({ success: false, errorCode: 'stale_file' });
        expect(machineRpcWithServerScopeMock).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'machine', method: 'scm.blame.file', payload: { ...request, outcomeVersion: 1 },
        }));
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, ranges: [{ startLine: 1, lineCount: 1, commitIndex: 0 }], commits: [] });
        expect(await machineScmBlameFile('machine', request)).toMatchObject({
            success: false, errorCode: 'COMMAND_FAILED', actionErrorCode: 'invalid_action_output',
        });
    });

    it('delivers exact revision bytes through the scoped SCM read and rejects altered content', async () => {
        const { fetchWorkspaceFileAtRevision } = await import('@/scm/files/fetchWorkspaceFileAtRevision');
        const bytes = Buffer.from([0, 255, 128, 13, 10]);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const response = { success: true, contentBase64: bytes.toString('base64'), sizeBytes: bytes.length, sha256 };
        machineRpcWithServerScopeMock.mockResolvedValue(response);
        const request = { scope: { serverId, machineId: 'machine-1', rootPath: '/repo' }, path: 'picture.png',
            selector: { blobId: 'a'.repeat(40) }, maxBytes: 16 * 1024 * 1024 };
        const read = await fetchWorkspaceFileAtRevision(request);
        expect(read).toEqual({ success: true, bytes: new Uint8Array(bytes), sizeBytes: bytes.length, sha256 });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1', serverId, method: RPC_METHODS.SCM_FILE_READ,
            payload: expect.objectContaining({ cwd: '/repo', path: request.path, selector: request.selector, maxBytes: request.maxBytes }),
        }));
        machineRpcWithServerScopeMock.mockResolvedValue({ ...response, contentBase64: Buffer.from([0, 254, 128, 13, 10]).toString('base64') });
        expect(await fetchWorkspaceFileAtRevision(request)).toMatchObject({ success: false, errorCode: 'blob_unavailable' });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: false, errorCode: 'not_found' });
        expect(await fetchWorkspaceFileAtRevision(request)).toEqual({ success: false, errorCode: 'not_found' });
    });

    it('turns a revision read into the shared preview source and clears it when the selection changes', async () => {
        const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        // Load the real CLI fixture under Vitest's importer-aware aliases, without
        // rooting the CLI program in the UI TypeScript compiler's alias space.
        const scmHarnessSource = '../../../../../cli/src/scm/rpc/__tests__/testRpcHarness';
        const { createTestGitRpcManager, runGit } = await vi.importActual<{
            createTestGitRpcManager(input: Readonly<{ workingDirectory: string }>): {
                call(method: string, request: unknown): Promise<unknown>;
            };
            runGit(cwd: string, args: string[]): string;
        }>(scmHarnessSource);
        const { Platform } = await import('react-native');
        const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
        const { flushHookEffects } = await import('@/dev/testkit/hooks/flushHookEffects');
        const { useFileAtRevisionPreview } = await import('@/components/ui/media/useFileAtRevisionPreview');
        const previousPlatform = Platform.OS;
        const bytes = Buffer.from([0, 255, 128, 13, 10]);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const root = await mkdtemp(join(tmpdir(), 'happier-revision-preview-'));
        try {
            runGit(root, ['init']);
            runGit(root, ['config', 'user.name', 'Revision Preview']);
            runGit(root, ['config', 'user.email', 'revision-preview@example.test']);
            await writeFile(join(root, 'committed.png'), bytes);
            await writeFile(join(root, 'archive.zip'), bytes);
            runGit(root, ['add', '--', 'committed.png', 'archive.zip']);
            runGit(root, ['commit', '-m', 'preview']);
            const blobId = runGit(root, ['rev-parse', 'HEAD:committed.png']);
            await writeFile(join(root, 'committed.png'), Buffer.from([1, 2, 3]));
            const rpc = createTestGitRpcManager({ workingDirectory: root });
            // Replace only the encrypted network transport, not the Action/backend/preview owners.
            machineRpcWithServerScopeMock.mockImplementation(({ method, payload }) => rpc.call(method, payload));
            setScmSettings({ settings: { filesImagePreviewMaxBytes: 1024, filesImagePreviewCacheMaxEntries: 0 } });
            const input: Parameters<typeof useFileAtRevisionPreview>[0] = {
                enabled: true, scope: { serverId, machineId: 'machine-preview', rootPath: root },
                path: 'committed.png', selector: { blobId }, mimeType: 'image/png',
            };
            Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
            const hook = await renderHook(props => useFileAtRevisionPreview(props), { initialProps: input });
            try {
                await vi.waitFor(async () => {
                    await flushHookEffects();
                    expect(hook.getCurrent().status).toBe('loaded');
                });
                const loaded = hook.getCurrent();
                if (loaded.status !== 'loaded') throw new Error('Expected committed preview');
                expect(loaded.sha256).toBe(sha256);
                expect(new Uint8Array(await (await fetch(loaded.uri)).arrayBuffer())).toEqual(new Uint8Array(bytes));
                await hook.rerender({ ...input, path: 'removed.png', selector: { side: 'before', area: 'both' } });
                await vi.waitFor(async () => {
                    await flushHookEffects();
                    expect(hook.getCurrent()).toMatchObject({ status: 'error', uri: null, errorCode: 'not_found' });
                });
                // A successful revision read must not erase the materializer's unsupported verdict.
                await hook.rerender({ ...input, path: 'archive.zip', mimeType: 'application/zip' });
                await vi.waitFor(async () => {
                    await flushHookEffects();
                    expect(hook.getCurrent()).toMatchObject({ status: 'error', uri: null, errorCode: 'unsupported' });
                });
            } finally {
                await hook.unmount();
            }
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: previousPlatform });
            await rm(root, { recursive: true, force: true });
        }
    });

    it('runs SCM status snapshot through server-scoped machine RPC with the requested cwd and backend preference', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'sapling',
            },
        });
        machineRpcWithServerScopeMock.mockResolvedValue({
            success: true,
            snapshot: undefined,
        });

        const { machineScmStatusSnapshot } = await import('./machineScm');
        const response = await machineScmStatusSnapshot('machine-1', {
            cwd: '/repo',
        });

        expect(response.success, JSON.stringify(response)).toBe(true);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            method: RPC_METHODS.SCM_STATUS_SNAPSHOT,
            payload: {
                cwd: '/repo',
                outcomeVersion: 1,
                operationStateVersion: 1,
                backendPreference: {
                    kind: 'prefer',
                    backendId: 'sapling',
                },
            },
            timeoutMs: undefined,
        }));
    });

    it('keeps an internal read failure distinct from an unavailable RPC method and display copy', async () => {
        setScmSettings({ settings: {} });
        machineRpcWithServerScopeMock.mockRejectedValue(
            new TypeError("Cannot read properties of undefined (reading 'emit')"),
        );

        const { machineScmStatusSnapshot } = await import('./machineScm');
        const response = await machineScmStatusSnapshot('machine-1', { cwd: '/repo' });

        expect(response).toEqual({
            success: false,
            error: 'Source control command failed. Refresh repository status and try again.',
            errorCode: SCM_OPERATION_ERROR_CODES.REPOSITORY_REFRESH_FAILED,
            diagnosticDetail: "TypeError: Cannot read properties of undefined (reading 'emit')",
        });
        expect(response.error).not.toContain('emit');
    });

    it('forwards a projected packed backend preference through the canonical SCM request', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
                scmGitRepoPreferredBackendQualifiedId: 'acme.scm/stacked',
            },
        });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, snapshot: undefined });

        const { machineScmStatusSnapshot } = await import('./machineScm');
        await machineScmStatusSnapshot('machine-1', { cwd: '/repo' });

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            payload: {
                cwd: '/repo',
                outcomeVersion: 1,
                operationStateVersion: 1,
                backendPreference: {
                    kind: 'prefer',
                    backendId: 'acme.scm/stacked',
                },
            },
        }));
    });

    it('keeps qualified first-party preferences compatible with legacy CLI backend ids', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'sapling',
                scmGitRepoPreferredBackendQualifiedId: 'happier.scm.backend.git/git',
            },
        });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, snapshot: undefined });

        const { machineScmStatusSnapshot } = await import('./machineScm');
        await machineScmStatusSnapshot('machine-1', { cwd: '/repo' });

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            payload: { cwd: '/repo', outcomeVersion: 1, operationStateVersion: 1 },
        }));
    });

    it('threads a caller AbortSignal through machineScmLogList into the machine RPC', async () => {
        setScmSettings({ settings: {} });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, entries: [] });
        const controller = new AbortController();

        const { machineScmLogList } = await import('./machineScm');
        const response = await machineScmLogList(
            'machine-1',
            { cwd: '/repo', limit: 20, query: 'fix login' },
            { serverId: serverId, accountId: 'account-b', signal: controller.signal },
        );

        expect(response.success, JSON.stringify(response)).toBe(true);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            method: RPC_METHODS.SCM_LOG_LIST,
            serverId: serverId,
            accountId: 'account-b',
            signal: controller.signal,
            payload: expect.objectContaining({ cwd: '/repo', query: 'fix login' }),
        }));
    });

    it.each([RPC_ERROR_CODES.FORBIDDEN, RPC_ERROR_CODES.METHOD_NOT_AVAILABLE])(
        'preserves %s refusals through strict SCM read facades without retrying', async (code) => {
            const { machineScmHistoryEntries, machineScmLogList } = await import('./machineScm');
            const reads = [
                () => machineScmHistoryEntries('machine-1', { cwd: '/repo', folder: '', paths: ['file.ts'] }),
                () => machineScmLogList('machine-1', { cwd: '/repo', limit: 20 }),
            ];
            for (const read of reads) {
                // The scoped RPC boundary rejects a reserved-code ACK; also exercise
                // Action refusal ACKs, which carry their code in a resolved envelope.
                for (const rejectedAck of [true, false]) {
                    machineRpcWithServerScopeMock.mockReset();
                    if (rejectedAck) {
                        machineRpcWithServerScopeMock.mockRejectedValue(Object.assign(new Error('Read refused'), { rpcErrorCode: code }));
                    } else {
                        machineRpcWithServerScopeMock.mockResolvedValue({ ok: false, errorCode: code, error: 'Read refused' });
                    }
                    const result = await read();
                    expect(result).toMatchObject({ success: false, actionErrorCode: code,
                        errorCode: rejectedAck ? SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE : SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED });
                    if (rejectedAck) expect(result).toHaveProperty('diagnosticDetail', 'Error: Read refused');
                    expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
                }
            }
        },
    );

    it('parses scm.log.list through the canonical closed response schema', async () => {
        setScmSettings({ settings: {} });
        machineRpcWithServerScopeMock.mockResolvedValue({
            success: true,
            entries: [],
            queryApplied: true,
            authoritativeScope: 'all-refs',
        });

        const { machineScmLogList } = await import('./machineScm');
        await expect(machineScmLogList(
            'machine-1',
            { cwd: '/repo', query: 'fix login' },
        )).rejects.toMatchObject({
            issues: [expect.objectContaining({ code: 'unrecognized_keys', keys: ['authoritativeScope'] })],
        });
    });

    it('rethrows transport failure as cancellation instead of backend-unavailable when the caller aborted', async () => {
        // A cancelled commit search must reach the search adapter as an abort so the section can
        // discard it silently — not as BACKEND_UNAVAILABLE, which would render offline truth for
        // a query the user simply left.
        setScmSettings({ settings: {} });
        const controller = new AbortController();
        const transportError = new Error('socket closed');
        machineRpcWithServerScopeMock.mockImplementation(async () => {
            controller.abort();
            throw transportError;
        });

        const { machineScmLogList } = await import('./machineScm');
        await expect(machineScmLogList(
            'machine-1',
            { cwd: '/repo', query: 'fix login' },
            { serverId: serverId, signal: controller.signal },
        )).rejects.toBe(transportError);
    });

    it('returns backend unavailable from a Home Machine refusal during a status read', async () => {
        const { machineScmStatusSnapshot } = await import('./machineScm');
        const { socketRpcCodec } = await import('@happier-dev/sync-client');
        const refusal = { ok: false as const, error: 'RPC target unavailable', errorCode: 'target_unavailable',
            effectAttempted: false,
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: null },
            machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } };
        machineRpcWithServerScopeMock.mockImplementation(() => socketRpcCodec.decodeResult({ mode: 'plain' }, refusal, 'status'));
        await expect(machineScmStatusSnapshot('machine-1', { cwd: '/repo' }, { serverId })).resolves.toMatchObject({
            success: false, errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE,
            actionErrorCode: 'target_unavailable', effectAttempted: false,
        });
    });

    it('maps unavailable machine-rpc failures to the standard backend unavailable SCM response', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock.mockRejectedValue(
            Object.assign(new Error(RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE), {
                rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            }),
        );

        const { machineScmBranchList } = await import('./machineScm');
        const response = await machineScmBranchList('machine-1', {
            cwd: '/repo',
            includeRemotes: true,
        });

        expect(response.success).toBe(false);
        expect(response.errorCode).toBe(SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE);
        expect(response.error).toBe(RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE);
    });

    it('routes worktree creation and pruning through Machine RPC and removal through the requester Action', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, stdout: '', stderr: '', reused: false, worktreePath: '/repo/.dev/worktree/feature-auth', branchName: 'feature-auth' });

        const { machineScmWorktreeCreate, machineScmWorktreePrune, machineScmWorktreeRemove } = await import('./machineScm');
        const createResponse = await machineScmWorktreeCreate('machine-1', {
            cwd: '/repo',
            displayName: 'feature-auth',
            baseRef: 'main',
        });
        const removalPath = answerWorktreeRemoval('/repo/.dev/worktree/feature-auth', {
            ok: true, result: { success: true, stdout: '', stderr: '' },
        });
        const removeResponse = await machineScmWorktreeRemove('machine-1', {
            cwd: '/repo',
            worktreePath: '/repo/.dev/worktree/feature-auth',
            confirmed: true,
            authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN,
        });
        const pruneResponse = await machineScmWorktreePrune('machine-1', {
            cwd: '/repo',
        });

        expect(createResponse.success, JSON.stringify(createResponse)).toBe(true);
        expect(removeResponse.success, JSON.stringify(removeResponse)).toBe(true);
        expect(pruneResponse.success, JSON.stringify(pruneResponse)).toBe(true);
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                machineId: 'machine-1',
               method: RPC_METHODS.SCM_WORKTREE_CREATE,
               payload: {
                    outcomeVersion: 1,
                    cwd: '/repo',
                    displayName: 'feature-auth',
                    baseRef: 'main',
                },
                timeoutMs: undefined,
            }),
        );
        expect(harness.requestsFor(removalPath)).toHaveLength(1);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(2);
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                machineId: 'machine-1',
               method: RPC_METHODS.SCM_WORKTREE_PRUNE,
               payload: {
                    outcomeVersion: 1,
                    cwd: '/repo',
                },
                timeoutMs: undefined,
            }),
        );
    });

    it('passes the requested server scope through worktree creation RPCs', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, stdout: '', stderr: '', reused: false, worktreePath: '/repo/.dev/worktree/feature-auth', branchName: 'feature-auth' });

        const { machineScmWorktreeCreate } = await import('./machineScm');
        const response = await machineScmWorktreeCreate(
            'machine-1',
            {
                cwd: '/repo',
                displayName: 'feature-auth',
            },
            { serverId: serverId },
        );

        expect(response.success, JSON.stringify(response)).toBe(true);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            method: RPC_METHODS.SCM_WORKTREE_CREATE,
            serverId: resolveServerProfileScopeIdForIdentifier(serverId),
            payload: expect.objectContaining({
                cwd: '/repo',
                displayName: 'feature-auth',
            }),
        }));
    });

    it('passes the requested server scope through non-worktree machine SCM RPCs', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, stdout: '', stderr: '', reused: false, worktreePath: '/repo/.dev/worktree/feature-auth', branchName: 'feature-auth' });

        const { machineScmBranchCreate } = await import('./machineScm');
        const response = await machineScmBranchCreate(
            'machine-1',
            {
                cwd: '/repo',
                name: 'feature/auth',
                checkout: true,
            },
            { serverId: serverId },
        );

        expect(response.success, JSON.stringify(response)).toBe(true);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            method: RPC_METHODS.SCM_BRANCH_CREATE,
            serverId: resolveServerProfileScopeIdForIdentifier(serverId),
            payload: expect.objectContaining({
                cwd: '/repo',
                name: 'feature/auth',
                checkout: true,
            }),
        }));
    });

    it('routes remote management and branch integration through canonical machine SCM RPCs', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock.mockResolvedValue({ success: true, stdout: '', stderr: '', reused: false, worktreePath: '/repo/.dev/worktree/feature-auth', branchName: 'feature-auth' });

        const module = await import('./machineScm');
        const machineScmRemoteAdd = (module as unknown as {
            machineScmRemoteAdd: MachineScmTestCall;
        }).machineScmRemoteAdd;
        const machineScmRemoteSetUrl = (module as unknown as {
            machineScmRemoteSetUrl: MachineScmTestCall;
        }).machineScmRemoteSetUrl;
        const machineScmBranchMerge = (module as unknown as {
            machineScmBranchMerge: MachineScmTestCall;
        }).machineScmBranchMerge;
        const machineScmBranchOperationAbort = (module as unknown as {
            machineScmBranchOperationAbort: MachineScmTestCall;
        }).machineScmBranchOperationAbort;

        await machineScmRemoteAdd('machine-1', {
            cwd: '/repo',
            name: 'origin',
            fetchUrl: '/tmp/remote.git',
        });
        await machineScmRemoteSetUrl('machine-1', {
            cwd: '/repo',
            name: 'origin',
            pushUrl: null,
        });
        await machineScmBranchMerge('machine-1', {
            cwd: '/repo',
            sourceRef: 'feature',
        });
        await machineScmBranchOperationAbort('machine-1', {
            cwd: '/repo',
            operation: 'merge',
        });

        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                machineId: 'machine-1',
               method: RPC_METHODS.SCM_REMOTE_ADD,
               payload: {
                    outcomeVersion: 1,
                    cwd: '/repo',
                    name: 'origin',
                    fetchUrl: '/tmp/remote.git',
                },
                timeoutMs: undefined,
            }),
        );
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                machineId: 'machine-1',
               method: RPC_METHODS.SCM_REMOTE_SET_URL,
               payload: {
                    outcomeVersion: 1,
                    cwd: '/repo',
                    name: 'origin',
                    pushUrl: null,
                },
                timeoutMs: undefined,
            }),
        );
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(
            3,
            expect.objectContaining({
                machineId: 'machine-1',
               method: RPC_METHODS.SCM_BRANCH_MERGE,
               payload: {
                    outcomeVersion: 1,
                    cwd: '/repo',
                    sourceRef: 'feature',
                },
                timeoutMs: undefined,
            }),
        );
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(
            4,
            expect.objectContaining({
                machineId: 'machine-1',
               method: RPC_METHODS.SCM_BRANCH_OPERATION_ABORT,
               payload: {
                    outcomeVersion: 1,
                    cwd: '/repo',
                    operation: 'merge',
                },
                timeoutMs: undefined,
            }),
        );
    });

    it('passes the SCM diff-commit timeout through the canonical machine RPC wrapper', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock.mockResolvedValue({
            success: true,
            diff: '',
        });

        const { machineScmDiffCommit } = await import('./machineScm');
        await machineScmDiffCommit('machine-1', {
            cwd: '/repo',
            commit: 'abc123',
        });

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
           method: RPC_METHODS.SCM_DIFF_COMMIT,
           payload: {
                outcomeVersion: 1,
                cwd: '/repo',
                commit: 'abc123',
            },
            timeoutMs: 120_000,
        }));
    });

    it('routes remove index-lock through the canonical machine SCM RPC', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock.mockResolvedValue({
            success: true,
            removed: true,
            reason: 'removed',
            lockPath: '/repo/.git/index.lock',
        });

        const { machineScmRepositoryRemoveIndexLock } = await import('./machineScm');
        const response = await machineScmRepositoryRemoveIndexLock('machine-1', {
            cwd: '/repo',
            confirmed: true,
            confirmationToken: 'remove-stale-index-lock',
        });

        expect(response).toMatchObject({
            success: true,
            removed: true,
            reason: 'removed',
        });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
           method: RPC_METHODS.SCM_REPOSITORY_REMOVE_INDEX_LOCK,
           payload: {
                outcomeVersion: 1,
                cwd: '/repo',
                confirmed: true,
                confirmationToken: 'remove-stale-index-lock',
            },
            timeoutMs: undefined,
        }));
    });

    it('maps remove index-lock missing machine RPC to feature unsupported response', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock.mockRejectedValue(
            Object.assign(new Error(RPC_ERROR_MESSAGES.METHOD_NOT_FOUND), {
                rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND,
            }),
        );

        const { machineScmRepositoryRemoveIndexLock } = await import('./machineScm');
        const response = await machineScmRepositoryRemoveIndexLock('machine-1', {
            cwd: '/repo',
            confirmed: true,
            confirmationToken: 'remove-stale-index-lock',
        });

        expect(response.success).toBe(false);
        expect(response.errorCode).toBe(SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED);
        expect(response.error).toBe(RPC_ERROR_MESSAGES.METHOD_NOT_FOUND);
    });

    it('routes pull-request read and compose operations through canonical machine SCM RPCs', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, pullRequests: [] })
            .mockResolvedValueOnce({ success: true, pullRequest: null })
            .mockResolvedValueOnce({ success: true, nextAction: { kind: 'none' } });

        const module = await import('./machineScm');
        await module.machineScmPullRequestList('machine-1', {
            cwd: '/repo',
            base: 'main',
            head: 'feature/pr-cache',
            state: 'open',
        });
        await module.machineScmPullRequestGet('machine-1', {
            cwd: '/repo',
            prReference: { number: 42 },
        });
        await module.machineScmPullRequestOpenCompose('machine-1', {
            cwd: '/repo',
            base: 'main',
            head: 'feature/pr-cache',
        });

        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
            machineId: 'machine-1',
           method: RPC_METHODS.SCM_PULL_REQUEST_LIST,
           payload: {
                outcomeVersion: 1,
                cwd: '/repo',
                base: 'main',
                head: 'feature/pr-cache',
                state: 'open',
            },
            timeoutMs: undefined,
        }));
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
            machineId: 'machine-1',
           method: RPC_METHODS.SCM_PULL_REQUEST_GET,
           payload: {
                outcomeVersion: 1,
                cwd: '/repo',
                prReference: { number: 42 },
            },
            timeoutMs: undefined,
        }));
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(3, expect.objectContaining({
            machineId: 'machine-1',
           method: RPC_METHODS.SCM_PULL_REQUEST_OPEN_COMPOSE,
           payload: {
                outcomeVersion: 1,
                cwd: '/repo',
                base: 'main',
                head: 'feature/pr-cache',
            },
            timeoutMs: undefined,
        }));
    });

    it('routes pull-request open-or-reuse and repository provisioning through canonical machine SCM RPCs', async () => {
        setScmSettings({
            settings: {
                scmGitRepoPreferredBackend: 'git',
            },
        });
        machineRpcWithServerScopeMock
            .mockResolvedValueOnce({ success: true, reused: true, nextAction: { kind: 'none' } })
            .mockResolvedValueOnce({ success: true, alreadyInitialized: false })
            .mockResolvedValueOnce({ success: true, auth: { state: 'authenticated', profileKind: 'provider_cli' }, defaultRepositoryName: 'repo', targets: [] })
            .mockResolvedValueOnce({ success: true, pushed: true,
                repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    nameWithOwner: 'acme/repo', webUrl: 'https://github.com/acme/repo', visibility: 'private' },
                remote: { name: 'origin', fetchUrl: 'https://github.com/acme/repo.git', pushUrl: 'https://github.com/acme/repo.git' },
            });

        const module = await import('./machineScm');
        expect(module.machineScmPullRequestOpenOrReuse).toBeTypeOf('function');
        expect(module.machineScmRepositoryInit).toBeTypeOf('function');
        expect(module.machineScmHostingRepositoryDescribePublishTargets).toBeTypeOf('function');
        expect(module.machineScmHostingRepositoryPublish).toBeTypeOf('function');

        await module.machineScmPullRequestOpenOrReuse('machine-1', {
            cwd: '/repo',
            base: 'trunk',
            head: 'feature/pr-cache',
        });
        await module.machineScmRepositoryInit('machine-1', {
            cwd: '/repo',
        });
        await module.machineScmHostingRepositoryDescribePublishTargets('machine-1', {
            cwd: '/repo',
            providerKind: 'github',
        });
        await module.machineScmHostingRepositoryPublish('machine-1', {
            cwd: '/repo',
            providerKind: 'github',
            owner: 'acme',
            repositoryName: 'repo',
            visibility: 'private',
            remoteName: 'origin',
        });

        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
            machineId: 'machine-1',
           method: RPC_METHODS.SCM_PULL_REQUEST_OPEN_OR_REUSE,
           payload: {
                outcomeVersion: 1,
                cwd: '/repo',
                base: 'trunk',
                head: 'feature/pr-cache',
            },
            timeoutMs: undefined,
        }));
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
            machineId: 'machine-1',
           method: RPC_METHODS.SCM_REPOSITORY_INIT,
           payload: {
                outcomeVersion: 1,
                cwd: '/repo',
            },
            timeoutMs: undefined,
        }));
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(3, expect.objectContaining({
            machineId: 'machine-1',
           method: RPC_METHODS.SCM_HOSTING_REPOSITORY_DESCRIBE_PUBLISH_TARGETS,
           payload: {
                outcomeVersion: 1,
                cwd: '/repo',
                providerKind: 'github',
            },
            timeoutMs: undefined,
        }));
        expect(machineRpcWithServerScopeMock).toHaveBeenNthCalledWith(4, expect.objectContaining({
            machineId: 'machine-1',
           method: RPC_METHODS.SCM_HOSTING_REPOSITORY_PUBLISH,
           payload: {
                outcomeVersion: 1,
                cwd: '/repo',
                providerKind: 'github',
                owner: 'acme',
                repositoryName: 'repo',
                visibility: 'private',
                remoteName: 'origin',
            },
            timeoutMs: undefined,
        }));
    });
});
