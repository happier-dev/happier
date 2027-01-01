import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { appendFile, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterAll, afterEach, expect, it, vi } from 'vitest';

import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol';
import { EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID as actionId } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';
import { ExternalSessionTranscriptReadAfterResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';

import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createHostExternalSessionActionAdapter } from '@/session/actions/externalSessions/hostExternalSessionActionTransport';
import { executeExternalSessionTranscriptPageAction, executeExternalSessionTranscriptReadAfterAction } from '@/session/actions/externalSessions/transcriptActions';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';

import { cmdSessionActionsExecute } from './execute';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});
afterAll(() => pluginReloadController.shutdown());

it.each(['owner', 'owner-terminal', 'other-person', 'matching-native-record', 'different-native-record', 'browse-to-linked-claude'])('scopes readAfter to the selected linked Session (%s)', async scenario => {
    const home = 'https://external-read-after.test';
    await withConfiguredDaemonTestHome({ prefix: 'external-read-after-', env: { HAPPIER_SERVER_URL: home } }, async ({ homeDir }) => {
        const accountId = scenario === 'other-person' ? 'other-person' : 'owner';
        const machineId = 'source-machine';
        const sessionId = 'c123456789012345678901234';
        const serverIdentityId = 'srv_home';
        const kind = scenario === 'owner-terminal' ? 'terminal' : 'account';
        const authority = AUTH_TOKEN_KIND_AUTHORITIES[kind];
        const authentication = { kind, tokenEpoch: 4 } as const;
        const ownerSecret = new Uint8Array(32).fill(17);
        const secret = accountId === 'owner' ? ownerSecret : new Uint8Array(32).fill(18);
        const token = 'fixture.' + Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 4,
            provenance: { v: 1, kind, authority } })).toString('base64url') + '.signature';
        const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: { type: 'legacy' as const, secret } };
        const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
        const material = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
        const claude = scenario === 'browse-to-linked-claude';
        const configDir = join(await realpath(homeDir), 'claude');
        const projectId = '-workspace';
        const browseSource = { kind: 'claudeConfig', configDir };
        const source = claude ? { machineId, agentId: 'claude', remoteSessionId: '33333333-3333-3333-3333-333333333333',
            source: { ...browseSource, projectId } } : { machineId, agentId: 'codex', remoteSessionId: 'native-session',
            source: { kind: 'codexHome', home: 'user' } };
        let operand = { ...source, cursor: 'last-seen' };
        const session = createSessionRecordFixture({
            id: sessionId, currentStorageState: 'machine_only', encryptionMode: 'e2ee', share: null,
            metadata: encryptSessionPayload({ ctx: { encryptionKey: ownerSecret, encryptionVariant: 'legacy' },
                payload: { machineId, path: '/workspace', flavor: source.agentId,
                    externalSessionV1: { v: 1, ...source, linkedAtMs: 1, ...(claude ? { linkData: { projectId } } : {}) } } }),
        });
        const delta = ExternalSessionTranscriptReadAfterResponseSchema.parse({
            ok: true, items: [], nextCursor: 'advanced', truncated: false,
        });

        vi.stubGlobal('fetch', async (url: string | URL | Request) => {
            if (String(url) === `${home}/v1/features/authenticated`) {
                return Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId } } });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });
        vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
            expect(config?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
            const path = new URL(url).pathname;
            if (path === `/v2/sessions/${sessionId}`) return accountId === 'owner'
                ? { status: 200, data: { session } }
                : { status: 404, data: { error: 'session-not-found' } };
            if (path === '/v1/account/encryption/currentness') return await readCurrentness();
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            if (path === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
            if (/^\/v2\/sessions(?:\/archived)?$/.test(path)) {
                return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
            }
            throw new Error(`Unexpected Home read: ${path}`);
        });
        const runtime = claude || scenario === 'owner' || scenario === 'owner-terminal' || scenario === 'matching-native-record'
            ? await createAdmittedPluginRuntimeFixture({ happyHomeDir: homeDir,
                controller: pluginReloadController, runtimeOptions: { pluginIds: [claude ? 'happier.agent.claude' : 'happier.agent.codex'] } })
            : null;
        const readSource = vi.fn(async ({ input }: { input: unknown }) => ({ ok: true as const,
            result: claude ? await executeExternalSessionTranscriptReadAfterAction(input) : delta }));
        const runExternalSessionAction = createHostExternalSessionActionAdapter({ credentials, execute: readSource });
        if (scenario === 'matching-native-record') {
            try {
                await expect(runExternalSessionAction({ actionId, input: operand,
                    context: { externalActionTarget: { kind: 'session', sessionId } },
                })).resolves.toEqual({ ok: true, result: delta });
                expect(readSource).toHaveBeenCalledWith(expect.objectContaining({ input: operand, sessionId }));
            } finally {
                await runtime?.dispose();
            }
            return;
        }
        if (scenario === 'different-native-record') {
            const result = await runExternalSessionAction({
                actionId,
                input: { ...operand, remoteSessionId: 'unrelated-native-record' },
                context: { externalActionTarget: { kind: 'session', sessionId } },
            });
            expect(result).toMatchObject({ ok: false, errorCode: 'invalid_request', error: 'linked_session_identity_mismatch' });
            expect(readSource).not.toHaveBeenCalled();
            return;
        }
        const resolveTarget = createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: home });
        const deliveries: unknown[] = [];
        const installationId = 'installed-source-machine';
        const installation = nacl.sign.keyPair();
        const target = { kind: 'session' as const, sessionId };
        let boundaryError: unknown;
        const relay = async (...[url, raw, config]: Parameters<typeof axios.post>) => {
            expect(url).toBe(`${home}/v1/actions/${actionId}`);
            expect(config?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
            const carrier = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
            const { envelope } = carrier;
            expect(envelope.v).toBe(2);
            expect(envelope.target).toEqual(target);
            deliveries.push({ machineId: carrier.machineId, target: envelope.target });
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: 'fixture-home-authorization', binding: {
                    serverIdentityId, accountId, authentication, machineId: carrier.machineId,
                    custodianAccountId: 'owner', installationId, accountEncryptionMode: 'e2ee', actionId,
                    requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target,
                },
            });
            // The fixture Home relays its exact admitted carrier. The real
            // daemon opens it, resolves Session locality and invokes the effect.
            const result = await executeExternalAction({
                receivingCustody: testAccountActionCustody,
                actionId, envelope, currentMachineId: machineId, currentAccountId: 'owner',
                currentInstallationId: installationId, currentServerId: serverIdentityId,
                principal: kind === 'terminal'
                    ? { accountId, authentication: { ...authentication, kind }, authority: 'account_automation' }
                    : { accountId, authentication: { ...authentication, kind }, authority: 'present_user' },
                executionAuthorization: authorization, externalActionMachineRequestPrivateKey: installation.secretKey,
                verifyExecutionAuthorization: async request => {
                    expect(request).toMatchObject({ authorization, effectActionId: actionId, target });
                    return true;
                },
                surface: 'cli', resolveTarget,
                resolveEncryption: async () => ({ serverIdentityId, material }),
                executor: { execute: async (id, input, context) => {
                    if (id !== actionId || !context) throw new Error('Expected the readAfter effect');
                    expect(input).toEqual(operand);
                    return runExternalSessionAction({ actionId, input, context });
                } },
            });
            if (result.kind !== 'response') throw new Error(result.errorCode);
            return { status: 200, data: result.response };
        };
        vi.spyOn(axios, 'post').mockImplementation(async (...args) => {
            if (args[0].endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
            try {
                return await relay(...args);
            } catch (error) {
                boundaryError = error;
                throw error;
            }
        });

        const output = captureStdoutJsonOutput();
        try {
            if (claude) {
                // The computer's configured root for conversations begun outside Happier.
                vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
                vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
                const directory = join(configDir, 'projects', projectId);
                const transcript = join(directory, `${source.remoteSessionId}.jsonl`);
                await mkdir(directory, { recursive: true });
                const appendPrompt = async (uuid: string, parentUuid: string | null, content: string) => {
                    await appendFile(transcript, JSON.stringify({ type: 'user', uuid, parentUuid,
                        sessionId: source.remoteSessionId, timestamp: new Date().toISOString(),
                        cwd: '/workspace', message: { role: 'user', content } }) + '\n');
                };
                await appendPrompt('initial', null, 'Initial prompt');
                const page = await executeExternalSessionTranscriptPageAction({ ...source, source: browseSource,
                    direction: 'older', maxItems: 10 });
                expect(page, JSON.stringify(page)).toMatchObject({ ok: true, items: [expect.any(Object)], tailCursor: expect.any(String) });
                if (!page.ok || !page.tailCursor) throw new Error('Claude browse did not establish a tail cursor');
                operand = { ...source, cursor: page.tailCursor };
                await appendPrompt('later', 'initial', 'Appended prompt');
                await expect(executeExternalSessionTranscriptReadAfterAction({ ...operand, source: browseSource }))
                    .resolves.toMatchObject({ ok: true, items: [expect.any(Object)] });
                await expect(executeExternalSessionTranscriptReadAfterAction({
                    ...operand, source: { ...browseSource, projectId: '-different-project' },
                })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
            }
            await cmdSessionActionsExecute(['actions', 'execute', sessionId, actionId,
                '--input-json', JSON.stringify(operand), '--json'], { readCredentialsFn: async () => credentials });
            if (boundaryError) throw boundaryError;
            const response = output.json();
            if (accountId === 'owner') {
                const result = claude ? { ok: true, items: [{ raw: { role: 'user', content: { type: 'text', text: 'Appended prompt' } } }],
                    nextCursor: expect.any(String), truncated: false } : delta;
                expect(response, JSON.stringify(response)).toMatchObject({ ok: true, data: { sessionId, actionId, result } });
                expect(deliveries).toEqual([{ machineId, target }]);
            } else {
                expect(response).toMatchObject({ ok: false, error: { code: 'session_not_found' } });
                expect(deliveries).toEqual([]);
                expect(readSource).not.toHaveBeenCalled();
            }
        } finally {
            output.restore();
            vi.unstubAllEnvs();
            await runtime?.dispose();
        }
    });
});
