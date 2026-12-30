import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
    EXECUTION_RUN_BRIDGE_LIFECYCLE_HOOK_EVENT_IDS_V1,
    ExecutionRunStartResponseSchema,
} from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { openSessionForRead } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { callSessionRpc } from '../../../../apps/cli/src/session/transport/rpc/sessionRpc';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { waitFor } from '../../src/testkit/timing';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import {
    createLocalExtensionPackageManifest,
    writeEnabledLocalPathPluginState,
    writeLocalPathPluginFixture,
} from '../../src/testkit/plugins/localPathPluginFixture';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: bridge lifecycle hook dispatch', () => {
    let server: StartedServer | null = null;
    let daemon: StartedDaemon | null = null;

    afterAll(async () => {
        await daemon?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    }, 60_000);

    it('executes plugin hook logic after a real execution-run bridge start event', async () => {
        const testDir = run.testDir(`bridge-lifecycle-hook-dispatch-${randomUUID()}`);
        const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
        const workspaceDir = resolve(join(testDir, 'workspace'));
        const pluginRoot = resolve(join(testDir, 'plugin-root'));
        const markerPath = resolve(join(testDir, 'bridge-lifecycle-hook-fired.json'));

        await Promise.all([
            mkdir(daemonHomeDir, { recursive: true }),
            mkdir(workspaceDir, { recursive: true }),
            mkdir(pluginRoot, { recursive: true }),
        ]);

        server = await startServerLight({ testDir });
        const serverBaseUrl = server.baseUrl;
        const auth = await createTestAuth(serverBaseUrl);

        await seedCliAuthForTestAccount({
            cliHome: daemonHomeDir,
            serverUrl: serverBaseUrl,
            auth,
            mode: 'legacy',
        });

        await writeLocalPathPluginFixture({
            pluginRoot,
            daemonModuleContents: [
                'import { writeFile } from "node:fs/promises";',
                '',
                `const markerPath = ${JSON.stringify(markerPath)};`,
                'export async function activate(api) {',
                '  api.hooks.register("bridge-start", recordBridgeLifecycleInvocation);',
                '}',
                'async function recordBridgeLifecycleInvocation(payload) {',
                '  await writeFile(markerPath, JSON.stringify(payload), "utf8");',
                '}',
                '',
            ].join('\n'),
            manifest: createLocalExtensionPackageManifest({
                pluginId: 'acme.bridge.lifecycle.fixture',
                displayName: 'Bridge Lifecycle Fixture',
                description: 'Exercises bridge-owned lifecycle hook execution through a real execution-run host event',
                contributes: {
                    hooks: [
                        {
                            id: 'bridge-start',
                            on: EXECUTION_RUN_BRIDGE_LIFECYCLE_HOOK_EVENT_IDS_V1[0],
                        },
                    ],
                },
            }),
        });

        await writeEnabledLocalPathPluginState({
            happyHomeDir: daemonHomeDir,
            pluginRoot,
            pluginId: 'acme.bridge.lifecycle.fixture',
        });

        const fakeClaudePath = fakeClaudeFixturePath();
        const fakeClaudeLog = resolve(join(testDir, 'fake-claude.jsonl'));
        daemon = await startTestDaemon({
            testDir,
            happyHomeDir: daemonHomeDir,
            env: {
                ...process.env,
                CI: '1',
                HAPPIER_VARIANT: 'dev',
                HAPPIER_DISABLE_CAFFEINATE: '1',
                HAPPIER_HOME_DIR: daemonHomeDir,
                HAPPIER_SERVER_URL: serverBaseUrl,
                HAPPIER_WEBAPP_URL: serverBaseUrl,
                HAPPIER_CLAUDE_PATH: fakeClaudePath,
                HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLog,
                HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'plan-json',
            },
        });
        const controlToken = (
            daemon.state as Readonly<{
                controlToken?: string | null;
            }>
        ).controlToken ?? undefined;

        const spawnRes = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
            port: daemon.state.httpPort,
            path: '/spawn-session',
            controlToken,
            body: {
                directory: workspaceDir,
                terminal: { mode: 'plain' },
                environmentVariables: {
                    HAPPIER_HOME_DIR: daemonHomeDir,
                    HAPPIER_SERVER_URL: serverBaseUrl,
                    HAPPIER_WEBAPP_URL: serverBaseUrl,
                    HAPPIER_VARIANT: 'dev',
                    HAPPIER_DISABLE_CAFFEINATE: '1',
                    HAPPIER_CLAUDE_PATH: fakeClaudePath,
                    HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLog,
                    HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'plan-json',
                },
            },
            timeoutMs: 90_000,
        });

        expect(spawnRes.status, JSON.stringify(spawnRes.data, null, 2)).toBe(200);
        expect(spawnRes.data.success).toBe(true);
        const sessionId = spawnRes.data.sessionId;
        expect(typeof sessionId).toBe('string');
        if (typeof sessionId !== 'string' || sessionId.length === 0) {
            throw new Error('Missing sessionId from daemon spawn-session');
        }

        const { crypto } = await openSessionForRead({
            rawSession: await fetchSessionV2(serverBaseUrl, auth.token, sessionId),
            accountEncryptionMode: 'e2ee',
            credentials: { token: auth.token, encryption: { type: 'legacy', secret: auth.accountSigningSeed } },
        });
        if (crypto?.mode !== 'e2ee') throw new Error('Expected the bridge Session to be encrypted');

        let started: ReturnType<typeof ExecutionRunStartResponseSchema.parse> | undefined;
        await waitFor(async () => {
            const result = await runWithServerHttpBaseUrl(serverBaseUrl, () => callSessionRpc({
                token: auth.token,
                sessionId,
                method: SESSION_RPC_METHODS.EXECUTION_RUN_START,
                request: {
                    intent: 'plan',
                    backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                    instructions: 'Generate a plan for bridge lifecycle hook proof validation.',
                    permissionMode: 'read_only',
                    retentionPolicy: 'ephemeral',
                    runClass: 'bounded',
                    ioMode: 'request_response',
                },
                ctx: crypto.ctx,
                timeoutMs: 40_000,
            }));
            started = ExecutionRunStartResponseSchema.parse(result);
            return true;
        }, {
            timeoutMs: 40_000,
            shouldRetryOnError: error => readRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });
        if (!started) throw new Error('The bridge did not start a Run');

        // A plugin's hook receives the event's validated payload.
        let payload: unknown;
        await waitFor(async () => {
            const marker = await readFile(markerPath, 'utf8').catch(() => '');
            if (!marker) return false;
            payload = JSON.parse(marker);
            return true;
        }, {
            timeoutMs: 60_000,
            intervalMs: 250,
            context: `bridge lifecycle hook marker for ${EXECUTION_RUN_BRIDGE_LIFECYCLE_HOOK_EVENT_IDS_V1[0]}`,
        });
        expect(payload).toMatchObject({ sessionId, runId: started.runId, intent: 'plan' });
    }, 240_000);
});
