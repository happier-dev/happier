import { execFileSync } from 'node:child_process';

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    computeWorkspaceSyncPolicyDigest,
    readNonAuthoritativeLinkedExternalSessionV1FromMetadata,
    SessionHandoffActionResultV1Schema,
    type SessionHandoffActionResultV1,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { buildTestAccountCliAuthCredentials, readTestHomeServerIdentityId, seedCliTokenOnlyAuthForServer } from '../../src/testkit/cliAuth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { enrollProjectDaemonHome } from '../../src/testkit/daemon/projectDaemonEnrollment';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import {
    fetchSessionMetadataV2,
} from '../../src/testkit/sessionHandoffMetadata';
import { createTestAccountMachineRpcClient, unwrapDataKeyRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';
import { resolveClaudeProjectId } from '../../src/testkit/claudeProjectId.cjs';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';

const run = createRunDirs({ runLabel: 'core' });
const currentContentHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
);
const workspaceContentPolicyBase = {
    v: 1,
    selection: 'git_worktree',
    extraIgnorePatterns: [],
    extraIncludePatterns: [],
} as const;
const workspaceContentPolicy = {
    ...workspaceContentPolicyBase,
    policyDigest: computeWorkspaceSyncPolicyDigest(workspaceContentPolicyBase),
};
const twoWayWorkspaceAction = {
    kind: 'create_relationship',
    mode: 'keep_both_in_sync',
    contentPolicy: workspaceContentPolicy,
    flushBeforeCommit: true,
} as const;

async function executeSessionHandoffAction(params: Readonly<{
    machineRpc: ReturnType<typeof createTestAccountMachineRpcClient>;
    sourceMachineId: string;
    input: Record<string, unknown> & Readonly<{ accountServerId: string }>;
    context: string;
}>): Promise<SessionHandoffActionResultV1> {
    const raw = unwrapDataKeyRpcResult(
        await params.machineRpc.call(
            `${params.sourceMachineId}:${RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3}`,
            params.input,
            // The call may last as long as the suite allows a case; a move has no time limit of its own.
            1_800_000,
        ),
        params.context,
    );
    const parsed = SessionHandoffActionResultV1Schema.safeParse(raw);
    if (!parsed.success) {
        throw new Error(`Expected current terminal session handoff Action result for ${params.context}: ${JSON.stringify(raw).slice(0, 2_000)}`);
    }
    return parsed.data;
}

/** Its own repository: without one the move takes the checkout around the test's folder along. */
function createSourceRepository(directory: string): void {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=QA', '-c', 'user.email=qa@example.test', ...args], { cwd: directory });
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'start');
}

function requireAbsoluteWorkspaceRoot(value: unknown, context: string): string {
    if (typeof value !== 'string') {
        throw new Error(`Expected absolute workspace root string for ${context}`);
    }
    const trimmed = value.trim();
    if (!isAbsolute(trimmed)) {
        throw new Error(`Expected absolute workspace root for ${context}`);
    }
    return trimmed;
}

type SessionSnapshotRow = Readonly<{
    session?: Readonly<{
        id?: string;
        active?: boolean;
    }>;
}>;

/** Computers that are online; the Home lists one a few seconds earlier and refuses calls to it until then. */
async function listMachineIds(params: Readonly<{
    baseUrl: string;
    token: string;
}>): Promise<string[]> {
    const response = await fetchJson<Array<{ id?: unknown; active?: unknown }>>(`${params.baseUrl}/v1/machines`, {
        headers: {
            Authorization: `Bearer ${params.token}`,
            ...currentContentHeaders,
        },
        timeoutMs: 5_000,
    }).catch(() => null);
    if (!response || response.status !== 200 || !Array.isArray(response.data)) return [];
    return response.data
        .map((entry) => (entry?.active === true && typeof entry.id === 'string' ? entry.id.trim() : ''))
        .filter((value) => value.length > 0);
}

async function waitForMachineIds(params: Readonly<{
    baseUrl: string;
    token: string;
    count: number;
    timeoutMs?: number;
}>): Promise<string[]> {
    let machineIds: string[] = [];
    await waitFor(async () => {
        machineIds = await listMachineIds({
            baseUrl: params.baseUrl,
            token: params.token,
        });
        return machineIds.length >= params.count;
    }, {
        timeoutMs: params.timeoutMs ?? 120_000,
        intervalMs: 250,
        context: `machine count >= ${params.count}`,
    });
    return machineIds;
}

async function listDaemonSessions(daemon: StartedDaemon): Promise<string[]> {
    const response = await daemonControlPostJson<{ children?: Array<{ happySessionId?: string }> }>({
        port: daemon.state.httpPort,
        path: '/list',
        controlToken: daemon.state.controlToken,
    });
    if (response.status !== 200 || !Array.isArray(response.data.children)) {
        throw new Error(`Failed to list daemon sessions on port ${daemon.state.httpPort}`);
    }
    return response.data.children
        .map((child) => (typeof child?.happySessionId === 'string' ? child.happySessionId.trim() : ''))
        .filter((value) => value.length > 0);
}

async function fetchSessionSnapshot(params: Readonly<{
    baseUrl: string;
    token: string;
    sessionId: string;
}>): Promise<SessionSnapshotRow> {
    const response = await fetchJson<SessionSnapshotRow>(`${params.baseUrl}/v2/sessions/${encodeURIComponent(params.sessionId)}`, {
        headers: {
            Authorization: `Bearer ${params.token}`,
            ...currentContentHeaders,
        },
        timeoutMs: 5_000,
    });
    if (response.status !== 200 || !response.data || typeof response.data !== 'object') {
        throw new Error(`Failed to fetch session snapshot ${params.sessionId}`);
    }
    return response.data;
}

function buildBulkFixturePayload(index: number): string {
    return `bulk fixture ${index}\n${'x'.repeat(4096)}\n`;
}

describe('core e2e: session handoff without keys and with an approval', () => {
    let server: StartedServer | null = null;
    let sourceDaemon: StartedDaemon | null = null;
    let targetDaemon: StartedDaemon | null = null;

    afterEach(async () => {
        await targetDaemon?.stop().catch(() => {});
        targetDaemon = null;
        await sourceDaemon?.stop().catch(() => {});
        sourceDaemon = null;
        await server?.stop().catch(() => {});
        server = null;
    }, 60_000);

    afterAll(async () => {
        await targetDaemon?.stop().catch(() => {});
        await sourceDaemon?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    });

    it('hands off a linked Claude direct session of an Account without keys, there and back', async () => {
        const testDir = run.testDir('session-handoff-claude-keyless');
        const sourceDaemonDir = resolve(join(testDir, 'daemon-source'));
        const targetDaemonDir = resolve(join(testDir, 'daemon-target'));
        const sourceHomeDir = resolve(join(testDir, 'source-home'));
        const targetHomeDir = resolve(join(testDir, 'target-home'));
        const sourceWorkspaceDir = resolve(join(testDir, 'workspace-source'));
        const targetWorkspaceDir = resolve(join(testDir, 'workspace-target'));
        const sourceClaudeConfigDir = resolve(join(testDir, 'source-claude-config'));
        const sourceClaudeProjectDir = resolve(join(sourceClaudeConfigDir, 'projects', 'proj-handoff'));
        const sourceClaudeSessionFile = resolve(join(sourceClaudeProjectDir, 'sess-handoff.jsonl'));
        const targetClaudeConfigDir = resolve(join(targetHomeDir, '.claude'));
        const targetFakeClaudeLog = resolve(join(testDir, 'fake-claude-target.jsonl'));
        const fakeClaudePath = fakeClaudeFixturePath();
        await mkdir(sourceHomeDir, { recursive: true });
        await mkdir(targetHomeDir, { recursive: true });
        await mkdir(sourceWorkspaceDir, { recursive: true });
        await mkdir(targetWorkspaceDir, { recursive: true });
        await mkdir(resolve(join(sourceWorkspaceDir, 'bulk')), { recursive: true });
        await mkdir(sourceClaudeProjectDir, { recursive: true });
        await mkdir(targetClaudeConfigDir, { recursive: true });
        await mkdir(sourceDaemonDir, { recursive: true });
        await mkdir(targetDaemonDir, { recursive: true });
        await writeFile(resolve(join(sourceWorkspaceDir, 'README.md')), 'session handoff test\n', 'utf8');
        await writeFile(resolve(join(sourceWorkspaceDir, 'deleted-after-first-handoff.txt')), 'delete me after first handoff\n', 'utf8');
        createSourceRepository(sourceWorkspaceDir);
        await Promise.all(
            Array.from({ length: 12 }, async (_, index) => {
                const fileName = `fixture-${String(index).padStart(2, '0')}.txt`;
                await writeFile(
                    resolve(join(sourceWorkspaceDir, 'bulk', fileName)),
                    buildBulkFixturePayload(index),
                    'utf8',
                );
            }),
        );
        await writeFile(
            sourceClaudeSessionFile,
            [
                JSON.stringify({
                    type: 'user',
                    uuid: 'handoff-u1',
                    cwd: sourceWorkspaceDir,
                    message: { content: 'hello from source session' },
                }),
                JSON.stringify({
                    type: 'assistant',
                    uuid: 'handoff-a1',
                    cwd: sourceWorkspaceDir,
                    message: {
                        model: 'claude-test',
                        content: [{ type: 'text', text: 'source reply' }],
                    },
                }),
            ].join('\n') + '\n',
            'utf8',
        );

        server = await startServerLight({
            testDir,
            dbProvider: 'sqlite',
            extraEnv: {
                HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
            },
        });
        const account = await createTestAuth(server.baseUrl);
        const auth = await createTestTerminalAuth(server.baseUrl, account);
        const targetAuth = await createTestTerminalAuth(server.baseUrl, account);

        const sourceSeed = await seedCliTokenOnlyAuthForServer({ cliHome: sourceHomeDir, serverUrl: server.baseUrl, token: auth.token });
        const targetSeed = await seedCliTokenOnlyAuthForServer({ cliHome: targetHomeDir, serverUrl: server.baseUrl, token: targetAuth.token });

        sourceDaemon = await startTestDaemon({
            testDir: sourceDaemonDir,
            happyHomeDir: sourceHomeDir,
            startupTimeoutMs: 90_000,
            env: {
                ...process.env,
                HOME: sourceHomeDir,
                CI: '1',
                HAPPIER_HOME_DIR: sourceHomeDir,
                HAPPIER_SERVER_URL: server.baseUrl,
                HAPPIER_WEBAPP_URL: server.baseUrl,
                HAPPIER_DISABLE_CAFFEINATE: '1',
                HAPPIER_VARIANT: 'dev',
                HAPPIER_CLAUDE_PATH: fakeClaudePath,
                HAPPIER_CLAUDE_CONFIG_DIR: sourceClaudeConfigDir,
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            },
        });
        targetDaemon = await startTestDaemon({
            testDir: targetDaemonDir,
            happyHomeDir: targetHomeDir,
            startupTimeoutMs: 90_000,
            env: {
                ...process.env,
                HOME: targetHomeDir,
                CI: '1',
                HAPPIER_HOME_DIR: targetHomeDir,
                HAPPIER_SERVER_URL: server.baseUrl,
                HAPPIER_WEBAPP_URL: server.baseUrl,
                HAPPIER_DISABLE_CAFFEINATE: '1',
                HAPPIER_VARIANT: 'dev',
                HAPPIER_CLAUDE_PATH: fakeClaudePath,
                HAPPIER_CLAUDE_CONFIG_DIR: targetClaudeConfigDir,
                HAPPIER_E2E_FAKE_CLAUDE_LOG: targetFakeClaudeLog,
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            },
        });

        const sourceMachineRpc = createTestAccountMachineRpcClient({ token: auth.token, serverUrl: server.baseUrl });
        const targetMachineRpc = createTestAccountMachineRpcClient({ token: targetAuth.token, serverUrl: server.baseUrl });

        const machineIds = await waitForMachineIds({
            baseUrl: server.baseUrl,
            token: auth.token,
            count: 2,
            timeoutMs: 120_000,
        });
        expect(machineIds).toEqual(expect.arrayContaining([sourceSeed.machineId, targetSeed.machineId]));

        const linked = unwrapDataKeyRpcResult(
            await sourceMachineRpc.call(`${sourceSeed.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`, {
                machineId: sourceSeed.machineId,
                providerId: 'claude',
                remoteSessionId: 'sess-handoff',
                directoryHint: sourceWorkspaceDir,
                titleHint: 'handoff session',
                source: {
                    kind: 'claudeConfig',
                    configDir: sourceClaudeConfigDir,
                    projectId: 'proj-handoff',
                },
            }),
            'source direct session link for handoff',
        ) as Readonly<{ ok: true; sessionId: string }>;
        const sessionId = linked.sessionId;
        if (typeof sessionId !== 'string' || sessionId.length === 0) {
            throw new Error('Missing linked session id from direct session source');
        }

        const started = await executeSessionHandoffAction({
            machineRpc: sourceMachineRpc,
            sourceMachineId: sourceSeed.machineId,
            input: {
                sessionId,
                sourceMachineId: sourceSeed.machineId,
                targetMachineId: targetSeed.machineId,
                sessionStorageMode: 'direct',
                targetPath: targetWorkspaceDir,
                workspaceAction: twoWayWorkspaceAction,
                accountServerId: await readTestHomeServerIdentityId(server.baseUrl),
            },
            context: 'source session handoff Action',
        });
        expect(started.status).toEqual(expect.objectContaining({
            status: 'completed',
            transportStrategy: 'direct_peer',
        }));
        expect(started.workspace).toEqual(expect.objectContaining({
            kind: 'relationship',
            relationshipId: expect.any(String),
            created: true,
        }));
        if (started.workspace.kind !== 'relationship') {
            throw new Error('Expected handoff to create a workspace relationship');
        }

        const targetMetadata = await fetchSessionMetadataV2({
            baseUrl: server.baseUrl,
            token: targetAuth.token,
            sessionId,
            accountEncryptionMode: 'plain',
        });
        const targetWorkspaceRootPath = requireAbsoluteWorkspaceRoot(targetMetadata.path, 'target Session metadata path');
        expect(targetWorkspaceRootPath).toBe(targetWorkspaceDir);
        const targetProjectId = resolveClaudeProjectId(targetWorkspaceRootPath);
        const targetImportedTranscriptPath = resolve(
            join(targetClaudeConfigDir, 'projects', targetProjectId, 'sess-handoff.jsonl'),
        );
        await expect(readFile(targetImportedTranscriptPath, 'utf8')).resolves.toContain('source reply');
        await expect(readFile(resolve(join(targetWorkspaceRootPath, 'README.md')), 'utf8')).resolves.toBe('session handoff test\n');
        await expect(readFile(resolve(join(targetWorkspaceRootPath, 'deleted-after-first-handoff.txt')), 'utf8')).resolves.toBe(
            'delete me after first handoff\n',
        );
        await waitFor(async () => (await listDaemonSessions(sourceDaemon!)).includes(sessionId) === false, {
            timeoutMs: 30_000,
            intervalMs: 100,
            context: 'source daemon session removed after handoff cutover',
        });
        await waitFor(async () => (await listDaemonSessions(targetDaemon!)).includes(sessionId) === true, {
            timeoutMs: 30_000,
            intervalMs: 100,
            context: 'target daemon session active after handoff resume',
        });
        await waitFor(async () => {
            const snapshot = await fetchSessionSnapshot({
                baseUrl: server!.baseUrl,
                token: auth.token,
                sessionId,
            });
            return snapshot.session?.active === true;
        }, {
            timeoutMs: 30_000,
            intervalMs: 250,
            context: 'server session active after handoff',
        });
        expect(targetMetadata).toEqual(expect.objectContaining({
            machineId: targetSeed.machineId,
            path: targetWorkspaceRootPath,
            flavor: 'claude',
            claudeSessionId: expect.any(String),
        }));
        expect(targetMetadata.claudeTranscriptPath).toBeUndefined();
        expect(targetMetadata.externalHistoryImportV1).toBeUndefined();
        expect(readNonAuthoritativeLinkedExternalSessionV1FromMetadata(targetMetadata)).toMatchObject({
            agentId: 'claude', machineId: targetSeed.machineId, remoteSessionId: targetMetadata.claudeSessionId });
        await writeFile(resolve(join(targetWorkspaceRootPath, 'README.md')), 'session handoff after second pass\n', 'utf8');
        await writeFile(resolve(join(targetWorkspaceRootPath, 'added-after-first-handoff.txt')), 'added after first handoff\n', 'utf8');
        await rm(resolve(join(targetWorkspaceRootPath, 'deleted-after-first-handoff.txt')));
        await waitFor(async () => (await listDaemonSessions(targetDaemon!)).includes(sessionId) === true, {
            timeoutMs: 30_000,
            intervalMs: 100,
            context: 'target daemon session active after handoff-back cutover',
        });

        const secondStarted = await executeSessionHandoffAction({
            machineRpc: targetMachineRpc,
            sourceMachineId: targetSeed.machineId,
            input: {
                sessionId,
                sourceMachineId: targetSeed.machineId,
                targetMachineId: sourceSeed.machineId,
                sessionStorageMode: 'direct',
                targetPath: sourceWorkspaceDir,
                workspaceAction: {
                    kind: 'relationship',
                    relationshipId: started.workspace.relationshipId,
                    flushBeforeCommit: true,
                },
                accountServerId: await readTestHomeServerIdentityId(server.baseUrl),
            },
            context: 'target session handoff-back Action',
        });
        expect(secondStarted.handoffId).not.toBe(started.handoffId);
        expect(secondStarted.status).toEqual(expect.objectContaining({
            status: 'completed',
            transportStrategy: 'direct_peer',
        }));
        expect(secondStarted.workspace).toEqual(expect.objectContaining({
            kind: 'relationship',
            relationshipId: started.workspace.relationshipId,
            created: false,
        }));

        await waitFor(async () => (await listDaemonSessions(targetDaemon!)).includes(sessionId) === false, {
            timeoutMs: 30_000,
            intervalMs: 100,
            context: 'target daemon session removed after handoff-back cutover',
        });
        await waitFor(async () => (await listDaemonSessions(sourceDaemon!)).includes(sessionId) === true, {
            timeoutMs: 30_000,
            intervalMs: 100,
            context: 'source daemon session active after handoff-back resume',
        });
        await expect(readFile(resolve(join(sourceWorkspaceDir, 'README.md')), 'utf8')).resolves.toBe(
            'session handoff after second pass\n',
        );
        await expect(readFile(resolve(join(sourceWorkspaceDir, 'added-after-first-handoff.txt')), 'utf8')).resolves.toBe(
            'added after first handoff\n',
        );
        await expect(readFile(resolve(join(sourceWorkspaceDir, 'bulk', 'fixture-11.txt')), 'utf8')).resolves.toContain(
            'bulk fixture 11',
        );
        await expect(readFile(resolve(join(sourceWorkspaceDir, 'deleted-after-first-handoff.txt')), 'utf8')).rejects.toThrow();
    });

    it('uses the persisted Action approval receipt before replacing a non-empty target', async () => {
        const testDir = run.testDir('session-handoff-approval');
        const sourceDaemonDir = resolve(join(testDir, 'daemon-source'));
        const targetDaemonDir = resolve(join(testDir, 'daemon-target'));
        const sourceHomeDir = resolve(join(testDir, 'source-home'));
        const targetHomeDir = resolve(join(testDir, 'target-home'));
        const sourceWorkspaceDir = resolve(join(testDir, 'workspace-source'));
        const targetWorkspaceDir = resolve(join(testDir, 'workspace-target'));
        const sourceClaudeConfigDir = resolve(join(testDir, 'source-claude-config'));
        const sourceClaudeProjectDir = resolve(join(sourceClaudeConfigDir, 'projects', 'proj-handoff-approval'));
        const sourceClaudeSessionFile = resolve(join(sourceClaudeProjectDir, 'sess-handoff-approval.jsonl'));
        const targetClaudeConfigDir = resolve(join(testDir, 'target-claude-config'));
        const sourceFakeClaudeLog = resolve(join(testDir, 'fake-claude-source.jsonl'));
        const fakeClaudePath = fakeClaudeFixturePath();

        await mkdir(sourceHomeDir, { recursive: true });
        await mkdir(targetHomeDir, { recursive: true });
        await mkdir(sourceWorkspaceDir, { recursive: true });
        await mkdir(targetWorkspaceDir, { recursive: true });
        await mkdir(resolve(join(sourceWorkspaceDir, 'bulk')), { recursive: true });
        await mkdir(sourceClaudeProjectDir, { recursive: true });
        await mkdir(targetClaudeConfigDir, { recursive: true });
        await mkdir(sourceDaemonDir, { recursive: true });
        await mkdir(targetDaemonDir, { recursive: true });

        await writeFile(resolve(join(sourceWorkspaceDir, 'README.md')), 'approved source\n', 'utf8');
        createSourceRepository(sourceWorkspaceDir);
        await writeFile(resolve(join(sourceWorkspaceDir, 'added-after-approval.txt')), 'approved transfer\n', 'utf8');
        await Promise.all(
            Array.from({ length: 24 }, async (_, index) => {
                const fileName = `fixture-${String(index).padStart(2, '0')}.txt`;
                await writeFile(
                    resolve(join(sourceWorkspaceDir, 'bulk', fileName)),
                    buildBulkFixturePayload(index),
                    'utf8',
                );
            }),
        );
        await writeFile(resolve(join(targetWorkspaceDir, 'README.md')), 'target stays old\n', 'utf8');
        await writeFile(resolve(join(targetWorkspaceDir, 'keep.txt')), 'keep me\n', 'utf8');
        await writeFile(
            sourceClaudeSessionFile,
            [
                JSON.stringify({
                    type: 'user',
                    uuid: 'handoff-approval-u1',
                    cwd: sourceWorkspaceDir,
                    message: { content: 'hello from source approval session' },
                }),
                JSON.stringify({
                    type: 'assistant',
                    uuid: 'handoff-approval-a1',
                    cwd: sourceWorkspaceDir,
                    message: {
                        model: 'claude-test',
                        content: [{ type: 'text', text: 'source approval reply' }],
                    },
                }),
            ].join('\n') + '\n',
            'utf8',
        );

        const port = await reserveAvailablePort();
        server = await startServerLight({
            testDir,
            port,
            dbProvider: 'sqlite',
            extraEnv: {
                HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
                HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
            },
        });
        // Asking for an approval stores it encrypted, which needs the Account's signed key at the Home.
        const homeId = await readTestHomeServerIdentityId(server.baseUrl);
        const enrolled = await createPqEnrolledTestAccount(server.baseUrl, homeId);
        // Enrollment retires the earlier sign-in proof.
        const auth = await createTestAccountRecoveryAuth(server.baseUrl, enrolled.auth, 'ml-dsa-65');
        // Such an Account's computers are paired: only pairing confirms their key, and a Session needs that.
        const pair = (name: string, homeDir: string) => enrollProjectDaemonHome({
            testDir: resolve(join(testDir, name)),
            homeDir,
            serverUrl: server!.baseUrl,
            serverId: homeId,
            sourceOptions: ['--import', pathToFileURL(join(repoRootDir(), 'packages/cli-common/registerSourceRuntime.mjs')).href].join(' '),
            account: { auth, uiCredentials: buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }) },
        });
        const sourceSeed = await pair('pair-source', sourceHomeDir);
        const targetSeed = await pair('pair-target', targetHomeDir);

        sourceDaemon = await startTestDaemon({
            testDir: sourceDaemonDir,
            happyHomeDir: sourceHomeDir,
            startupTimeoutMs: 90_000,
            env: {
                ...process.env,
                HOME: sourceHomeDir,
                CI: '1',
                HAPPIER_HOME_DIR: sourceHomeDir,
                HAPPIER_SERVER_URL: server.baseUrl,
                HAPPIER_WEBAPP_URL: server.baseUrl,
                HAPPIER_DISABLE_CAFFEINATE: '1',
                HAPPIER_VARIANT: 'dev',
                HAPPIER_CLAUDE_PATH: fakeClaudePath,
                HAPPIER_CLAUDE_CONFIG_DIR: sourceClaudeConfigDir,
                HAPPIER_E2E_FAKE_CLAUDE_LOG: sourceFakeClaudeLog,
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            },
        });
        targetDaemon = await startTestDaemon({
            testDir: targetDaemonDir,
            happyHomeDir: targetHomeDir,
            startupTimeoutMs: 90_000,
            env: {
                ...process.env,
                HOME: targetHomeDir,
                CI: '1',
                HAPPIER_HOME_DIR: targetHomeDir,
                HAPPIER_SERVER_URL: server.baseUrl,
                HAPPIER_WEBAPP_URL: server.baseUrl,
                HAPPIER_DISABLE_CAFFEINATE: '1',
                HAPPIER_VARIANT: 'dev',
                HAPPIER_CLAUDE_PATH: fakeClaudePath,
                HAPPIER_CLAUDE_CONFIG_DIR: targetClaudeConfigDir,
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            },
        });

        const sourceMachineRpc = createTestAccountMachineRpcClient({ auth, token: auth.token, serverUrl: server.baseUrl });
        const machineIds = await waitForMachineIds({
            baseUrl: server.baseUrl,
            token: auth.token,
            count: 2,
            timeoutMs: 120_000,
        });
        expect(machineIds).toEqual(expect.arrayContaining([sourceSeed.machineId, targetSeed.machineId]));

        const linked = unwrapDataKeyRpcResult(
            await sourceMachineRpc.call(`${sourceSeed.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`, {
                machineId: sourceSeed.machineId,
                providerId: 'claude',
                remoteSessionId: 'sess-handoff-approval',
                directoryHint: sourceWorkspaceDir,
                titleHint: 'handoff approval session',
                source: {
                    kind: 'claudeConfig',
                    configDir: sourceClaudeConfigDir,
                    projectId: 'proj-handoff-approval',
                },
            }),
            'source direct session link for handoff approval',
        ) as Readonly<{ ok: true; sessionId: string }>;
        if (typeof linked.sessionId !== 'string') throw new Error(`Linking failed: ${JSON.stringify(linked)}`);
        const sessionId = linked.sessionId;

        const actionExecutor = createCliActionExecutorFromCredentials({
            credentials: {
                token: auth.token,
                encryption: {
                    type: 'dataKey',
                    machineKey: auth.accountMachineKey,
                    contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed),
                    publicKey: Uint8Array.from(
                        tweetnacl.box.keyPair.fromSecretKey(auth.accountMachineKey).publicKey,
                    ),
                },
                credentialProvenance: 'stored_session',
            },
            machineId: sourceSeed.machineId,
            serverId: homeId,
            serverIdentityId: homeId,
            serverApiUrl: server.baseUrl,
        });
        const approvalAdmission = await actionExecutor.execute(
            'session.handoff',
            {
                sessionId,
                targetMachineId: targetSeed.machineId,
                targetPath: targetWorkspaceDir,
                workspaceAction: twoWayWorkspaceAction,
            },
            {
                surface: 'ui',
                authority: 'present_user',
                actionCaller: { kind: 'host' },
                serverId: homeId,
                actionRequestId: 'target-replacement-approval',
            },
        );
        if (!approvalAdmission.ok) {
            throw new Error(`Expected canonical session.handoff Action admission: ${JSON.stringify(approvalAdmission)}`);
        }
        const approvalRequest = approvalAdmission.result as Readonly<{
            kind?: unknown;
            artifactId?: unknown;
            actionId?: unknown;
        }>;
        expect(approvalRequest).toEqual({
            kind: 'approval_request_created',
            artifactId: expect.any(String),
            actionId: 'session.handoff',
        });
        if (typeof approvalRequest.artifactId !== 'string') {
            throw new Error('Expected persisted target-replacement approval artifact');
        }

        const approved = unwrapDataKeyRpcResult(
            await sourceMachineRpc.call(`${sourceSeed.machineId}:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`, {
                artifactId: approvalRequest.artifactId,
                decision: 'approve',
            }),
            'approve target-replacement approval',
        ) as Readonly<{
            ok?: unknown;
            status?: unknown;
            execution?: Readonly<{ ok?: unknown; result?: unknown }>;
        }>;
        expect(approved).toEqual(expect.objectContaining({
            ok: true,
            status: 'executed',
            execution: expect.objectContaining({ ok: true }),
        }));
        const completed = SessionHandoffActionResultV1Schema.safeParse(approved.execution?.result);
        expect(completed.success).toBe(true);
        if (!completed.success) {
            throw new Error('Expected approved target-replacement execution to return the terminal handoff result');
        }
        expect(completed.data).toEqual(expect.objectContaining({
            status: expect.objectContaining({
                status: 'completed',
                transportStrategy: 'direct_peer',
            }),
            workspace: expect.objectContaining({ kind: 'relationship', created: true }),
        }));

        await expect(readFile(resolve(join(targetWorkspaceDir, 'README.md')), 'utf8')).resolves.toBe('approved source\n');
        await expect(readFile(resolve(join(targetWorkspaceDir, 'added-after-approval.txt')), 'utf8')).resolves.toBe('approved transfer\n');
        await expect(readFile(resolve(join(targetWorkspaceDir, 'keep.txt')), 'utf8')).resolves.toBe('keep me\n');
        await waitFor(async () => (await listDaemonSessions(sourceDaemon!)).includes(sessionId) === false, {
            timeoutMs: 30_000,
            intervalMs: 100,
            context: 'source stopped after approved target-replacement handoff',
        });
    });
});
