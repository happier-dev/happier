import { randomBytes, randomUUID } from 'node:crypto';

import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { Server, type Socket } from 'socket.io';

import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { SharedHostedCredentialListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_PENDING_SEND_NOW_ACTION_ID_V1, SESSION_MODEL_SET_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { SessionMessageSendAuthoredInput } from '@happier-dev/protocol/actions/specs/session/messages';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { CONNECTED_SERVICES_SAVE_CREDENTIALS_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { withSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { buildExistingSessionConfigOptionActionInput, buildExistingSessionModelActionInput } from '@happier-dev/protocol/sessions/authoring/existingSessionActionInputs';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SESSION_MODEL_CHOICE_BY_OWNER_V1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { SessionSpawnNewHomeActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { withdrawHomeCloudCredentialCopiesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { inTx } from '@/storage/inTx';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerPrivateLabelRecipientCensusRoute } from '@/app/api/routes/account/registerPrivateLabelRecipientCensusRoute';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { registerHomeSessionInputPictureRoutes } from '@/app/api/routes/session/registerHomeSessionInputPictureRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionPatchRoute } from '@/app/api/routes/session/registerSessionPatchRoute';
import { registerSessionReadBatchRoute } from '@/app/api/routes/session/registerSessionReadBatchRoute';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { createAuthenticatedFakeSocket, triggerSocketHandler } from '@/app/api/testkit/socketHarness';
import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { retireSessionConsumptionAfterAccessChange } from '@/app/api/socket/sessionConsumption';
import { eventRouter } from '@/app/events/eventRouter';
import { readStoredCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';
import * as pendingMaterialization from '@/app/session/pending/materializeNextPendingMessage';
import * as pendingAdmission from '@/app/session/pending/pendingMessageService';
import { readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import * as nativeCloudSession from './openHomeCloudNativeSession';

import { createHomeCloudTranscriptPort } from './homeCloudTranscriptPort';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { startHomeCloudPublisherHost } from '@/app/session/cloud/startHomeCloudPublisherHost';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import * as logging from '@/utils/logging/log';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async original =>
    (await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

const providers = [
    { agent: 'cursor', service: 'cursor-account', environment: 'fixture', origin: 'https://api.cursor.com', post: '/v1/agents' },
    { agent: 'devin', service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai', post: '/v3/organizations/org-fixture/sessions' },
    { agent: 'droid', service: 'factory-cloud', environment: 'environment:env-one', origin: 'https://api.factory.ai', post: '/api/v0/droid/execute' },
] as const;

it.each([
    ...providers.flatMap(provider => (['empty', 'text', 'pull-request', 'stop'] as const).map(ending => ({
        ...provider, accountMode: 'plain' as const, retry: null, replaceKey: false, ending,
    }))),
    { ...providers[0], accountMode: 'plain' as const, retry: null, replaceKey: false, ending: 'accepted-stop' as const },
    { ...providers[1], accountMode: 'plain' as const, retry: null, replaceKey: false, ending: 'fast-stop' as const },
    { ...providers[1], accountMode: 'plain' as const, retry: null, replaceKey: false, ending: 'restart' as const },
    ...providers.map(provider => ({ ...provider, accountMode: 'e2ee' as const, retry: null, replaceKey: false })),
    { ...providers[0], accountMode: 'e2ee' as const, retry: 'restarted', replaceKey: false },
    { ...providers[0], accountMode: 'e2ee' as const, retry: 'restarted', replaceKey: true },
    { ...providers[0], accountMode: 'plain' as const, retry: 'restarted', replaceKey: false },
    { ...providers[0], accountMode: 'e2ee' as const, retry: 'active', replaceKey: false },
    { ...providers[0], accountMode: 'e2ee' as const, retry: 'racing-wake', replaceKey: false },
    { ...providers[0], accountMode: 'e2ee' as const, retry: 'allow', replaceKey: false },
    { ...providers[0], accountMode: 'e2ee' as const, retry: 'level-default', replaceKey: false },
    ...(['level-default', 'level-model-change', 'level-explicit-model', 'model-default-recovery', 'model-picker-recovery', 'model-send-now'] as const).map(retry => ({
        ...providers[0], accountMode: 'plain' as const, retry, replaceKey: false,
    })),
    ...([
        { accountMode: 'plain', guestMode: 'plain' },
        { accountMode: 'plain', guestMode: 'e2ee' },
        { accountMode: 'e2ee', guestMode: null },
    ] as const).map(modes => ({ ...providers[0], ...modes, retry: 'models' as const, replaceKey: false })),
    ...(['plain', 'e2ee'] as const).flatMap(accountMode =>
        (['materialization', 'admission', 'runtime-config', 'before-prompt'] as const).map(stopAt => ({
            ...providers[0], accountMode, retry: 'models' as const, replaceKey: false, stopAt,
        }))),
    { ...providers[0], accountMode: 'e2ee' as const, retry: null, replaceKey: false, deferred: true },
    { ...providers[0], accountMode: 'e2ee' as const, retry: null, replaceKey: false, deferred: true, homeDefaultsUnavailable: true },
    { ...providers[0], accountMode: 'plain' as const, retry: null, replaceKey: false, deferred: true, memberDefaultsUnavailable: true },
    { ...providers[0], accountMode: 'plain' as const, retry: null, replaceKey: false, triggered: true },
].map(provider => ({ guestMode: null, deferred: false, triggered: false, ending: null, homeDefaultsUnavailable: false, memberDefaultsUnavailable: false, stopAt: null, ...provider })))(
    'starts $agent on Home ($accountMode, retry: $retry, replaced key: $replaceKey, guest: $guestMode, deferred: $deferred, Task with triggers: $triggered, ending: $ending, unavailable Home defaults: $homeDefaultsUnavailable, unavailable member defaults: $memberDefaultsUnavailable, stop before dispatch at: $stopAt)', async provider => {
    const homeOrigin = 'https://cloud-home.example.test';
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, initFiles: provider.deferred, tempDirPrefix: 'home-cloud-saved-key-', env: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        ...(provider.deferred ? { HAPPIER_FEATURE_ATTACHMENTS_UPLOADS__ENABLED: '1' } : {}),
        HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
        HAPPIER_CANONICAL_SERVER_URL: homeOrigin,
    } });
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const key = `synthetic-${provider.agent}-vendor-key`;
    let authorization = provider.agent === 'cursor' ? `Basic ${Buffer.from(`${key}:`).toString('base64')}` : `Bearer ${key}`;
    const requests: { method: string; path: string; authenticated: boolean }[] = [];
    const reply = 'Reply from the test vendor';
    const opening = 'I will inspect the failing test.';
    const keyPrefix = key.slice(0, -4);
    const ordinaryTail = keyPrefix[0];
    const chunk = 'The cloud answer continues after the first sentence. '.repeat(2);
    const chunkCount = 1024;
    const burst = Promise.withResolvers<void>();
    const livePublications = vi.spyOn(eventRouter, 'emitEphemeral');
    const terminal = Promise.withResolvers<void>();
    const vendorId = 'bc-00000000-0000-0000-0000-000000000001';
    const pullRequest = 'https://github.com/example/project/pull/42';
    const agentLink = 'https://cursor.com/agents/fixture-agent';
    const emptyAnswer = 'The agent finished without returning an answer.';
    let vendorState: 'running' | 'finished' | 'stopped' = 'running';
    let vendorText: string | undefined;
    let historyAvailable = provider.ending !== 'fast-stop';
    let devinFollowup = false;
    let devinFollowupAnswer = false;
    const vendorSecond = Math.floor(Date.now() / 1000);
    const followupPath = `/v1/agents/${vendorId}/runs`;
    const levelJourney = provider.retry === 'level-default' || provider.retry === 'level-model-change'
        || provider.retry === 'level-explicit-model';
    const recoveryJourney = provider.retry === 'model-picker-recovery' || provider.retry === 'model-send-now'
        || provider.retry === 'model-default-recovery';
    const modelJourney = provider.retry === 'models' || levelJourney || recoveryJourney;
    const chosenModel = 'standin-cloud';
    const nextModel = 'another-cloud-model';
    const unavailableModel = 'temporarily-unavailable-model';
    let vendorOffersUnavailableModel = false;
    const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==';
    const picturePrompts: unknown[] = [];
    const sentModels: (string | null)[] = [];
    const vendorPrompts: unknown[] = [];
    const vendorParameters: unknown[] = [];
    const vendorModels: unknown[] = [];
    let refuseFollowup = true;
    let holdFollowupResponse: (() => Promise<void>) | undefined;
    let pauseInput: ((boundary: typeof provider.stopAt) => Promise<void>) | undefined;
    // Pause the real operation's reply so Stop can run while the drain is waiting.
    const materialization = provider.stopAt === 'materialization' ? (() => {
        const run = pendingMaterialization.materializeNextPendingMessage;
        return vi.spyOn(pendingMaterialization, 'materializeNextPendingMessage').mockImplementation(async input => {
            const result = await run(input);
            if (result.ok && result.didMaterialize) await pauseInput?.('materialization');
            return result;
        });
    })() : undefined;
    const admission = provider.stopAt === 'admission' ? (() => {
        const run = pendingAdmission.settlePendingInputAdmission;
        return vi.spyOn(pendingAdmission, 'settlePendingInputAdmission').mockImplementation(async input => {
            const result = await run(input);
            if (result.ok) await pauseInput?.('admission');
            return result;
        });
    })() : undefined;
    const nativeSession = provider.stopAt === 'before-prompt' ? (() => {
        const open = nativeCloudSession.openHomeCloudNativeSession;
        return vi.spyOn(nativeCloudSession, 'openHomeCloudNativeSession').mockImplementation(async input => {
            const result = await open(input);
            return { ...result, runtime: {
                ...result.runtime,
                async updateSessionRuntimeConfig(selection) {
                    const configured = await result.runtime.updateSessionRuntimeConfig(selection);
                    await pauseInput?.('before-prompt');
                    return configured;
                },
            } };
        });
    })() : undefined;
    const fetchVendor = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const method = input instanceof Request ? input.method : init?.method ?? 'GET';
        const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin !== provider.origin) throw new Error('Unexpected request outside the fixture vendor');
        requests.push({ method, path: url.pathname, authenticated: headers.get('authorization') === authorization });
        if (modelJourney && method === 'POST') {
            const body = input instanceof Request ? await input.json() : await new Response(init?.body).json();
            const model = isRecord(body) ? body.model : undefined;
            vendorModels.push(model);
            sentModels.push(isRecord(model) && typeof model.id === 'string' ? model.id : null);
            vendorParameters.push(isRecord(model) ? model.params : undefined);
            const prompt = isRecord(body) ? body.prompt : undefined;
            vendorPrompts.push(isRecord(prompt) ? prompt.text : undefined);
        }
        if (provider.agent === 'cursor' && url.pathname === '/v1/models') {
            await pauseInput?.('runtime-config');
            return Response.json({ items: [
                { id: chosenModel, parameters: [{ id: 'thinking', displayName: 'Thinking',
                    values: [{ value: 'high', displayName: 'High' }] }],
                    variants: [{ params: [], isDefault: true }, { params: [{ id: 'thinking', value: 'high' }] }] },
                { id: nextModel },
                ...(vendorOffersUnavailableModel ? [{ id: unavailableModel }] : []),
            ] });
        }
        if (method === 'POST' && url.pathname === provider.post) {
            if (provider.deferred) {
                const body = input instanceof Request ? await input.json() : await new Response(init?.body).json();
                picturePrompts.push(isRecord(body) ? body.prompt : undefined);
            }
            if (provider.agent === 'cursor') return Response.json({
                agent: { id: vendorId, ...(provider.ending ? { url: agentLink } : {}) }, run: { id: 'run-1', agentId: vendorId, status: 'CREATING' },
            });
            if (provider.agent === 'droid') return Response.json({ sessionId: vendorId, computerId: 'fixture-computer', messageId: 'prompt-1' }, { status: 202 });
            return Response.json({ session_id: vendorId, org_id: 'org-fixture', url: `https://app.devin.ai/sessions/${vendorId}`,
                status: provider.ending === 'fast-stop' ? 'exit' : 'running',
                tags: [], acus_consumed: 0, pull_requests: [], created_at: 1700000000, updated_at: 1700000010 });
        }
        if (provider.ending) {
            const stopped = vendorState === 'stopped';
            const finished = vendorState === 'finished';
            const hasPullRequest = finished && provider.ending === 'pull-request';
            if (provider.agent === 'devin') {
                const sessionPath = `${provider.post}/${vendorId}`;
                const session = () => ({
                    session_id: vendorId, org_id: 'org-fixture', url: `https://app.devin.ai/sessions/${vendorId}`,
                    status: vendorState === 'stopped' ? 'suspended' : 'running',
                    ...(vendorState === 'finished' ? { status_detail: 'finished' } : {}),
                    acus_consumed: 1, updated_at: vendorSecond + 1,
                    pull_requests: hasPullRequest ? [{ pr_url: pullRequest }] : [],
                });
                if (method === 'POST' && url.pathname === sessionPath + '/sleep') {
                    vendorState = 'stopped';
                    return Response.json(session());
                }
                if (provider.ending === 'fast-stop' && method === 'POST' && url.pathname === sessionPath + '/messages') {
                    devinFollowup = true;
                    vendorState = 'running';
                    return Response.json(session());
                }
                if (url.pathname === sessionPath) return Response.json(session());
                if (url.pathname === sessionPath + '/messages') {
                    if (!historyAvailable) return new Response(null, { status: 503 });
                    return Response.json({
                        items: [
                            { event_id: 'prompt-1', source: 'user', origin: 'api', message: 'Start on this Home', created_at: vendorSecond },
                            ...(vendorText ? [{ event_id: 'answer-1', source: 'devin', message: vendorText, created_at: vendorSecond + 1 }] : []),
                            ...(devinFollowup ? [{ event_id: 'prompt-2', source: 'user', origin: 'api', message: 'Go on', created_at: vendorSecond + 2 }] : []),
                            ...(devinFollowupAnswer ? [{ event_id: 'answer-2', source: 'devin', message: 'Recovered reply', created_at: vendorSecond + 3 }] : []),
                        ],
                        has_next_page: false, end_cursor: null,
                    });
                }
            }
            if (provider.agent === 'droid') {
                const sessionPath = `/api/v0/sessions/${vendorId}`;
                if (method === 'POST' && url.pathname === sessionPath + '/interrupt') {
                    vendorState = 'stopped';
                    return Response.json({ sessionId: vendorId, status: 'idle' });
                }
                if (url.pathname === sessionPath) return Response.json({
                    sessionId: vendorId, computerId: 'fixture-computer', status: finished || stopped ? 'idle' : 'running',
                    artifacts: hasPullRequest ? [{ kind: 'pull_request', id: 'review-1', url: pullRequest }] : [],
                });
                if (url.pathname === sessionPath + '/messages') return Response.json({
                    messages: [
                        { id: 'prompt-1', role: 'user', createdAt: 10, content: [{ type: 'text', text: 'Start on this Home' }] },
                        ...(vendorText ? [{ id: 'answer-1', role: 'assistant', createdAt: 11, content: [{ type: 'text', text: vendorText }] }] : []),
                        ...(finished && !vendorText ? [{ id: 'end-1', role: 'user', visibility: 'llm_only', createdAt: 11,
                            content: [{ type: 'text', text: 'Request interrupted by user' }] }] : []),
                    ],
                    pagination: { hasMore: false, nextCursor: null },
                });
                if (url.pathname === sessionPath + '/elicitations') return Response.json({ elicitations: [] });
            }
            if (provider.agent === 'cursor') {
                const runPath = followupPath + '/run-1';
                if (method === 'POST' && url.pathname === runPath + '/cancel') {
                    if (provider.ending !== 'accepted-stop') {
                        vendorState = 'stopped';
                        terminal.resolve();
                    }
                    return Response.json({ id: 'run-1' });
                }
                if (url.pathname === runPath) return Response.json({
                    id: 'run-1', agentId: vendorId, status: stopped ? 'CANCELLED' : finished ? 'FINISHED' : 'RUNNING',
                });
                if (url.pathname === runPath + '/stream') {
                    await terminal.promise;
                    const frame = JSON.stringify({
                        runId: 'run-1', status: vendorState === 'stopped' ? 'CANCELLED' : 'FINISHED',
                        text: vendorText,
                        git: provider.ending === 'pull-request' ? { branches: [{ prUrl: pullRequest }] } : undefined,
                    });
                    const tool = JSON.stringify({ callId: 'inspect', name: 'read_file', status: 'completed', args: { path: 'tool-only-sentinel.txt' }, result: {} });
                    const toolFrame = provider.ending === 'empty' ? `event: tool_call\ndata: ${tool}\n\n` : '';
                    return new Response(`${toolFrame}event: result\ndata: ${frame}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
                }
            }
        }
        if (provider.agent === 'cursor' && method === 'POST' && url.pathname === followupPath) {
            if (refuseFollowup || headers.get('authorization') !== authorization) return new Response(null, { status: 401 });
            const runId = modelJourney ? `run-${sentModels.length}` : 'run-2';
            await holdFollowupResponse?.();
            return Response.json({ run: { id: runId, agentId: vendorId, status: 'CREATING' } });
        }
        const followupRunId = url.pathname.startsWith(followupPath) ? url.pathname.split('/').at(-2) : undefined;
        if (provider.agent === 'cursor' && followupRunId?.startsWith('run-')
            && followupRunId !== 'run-1' && url.pathname === `${followupPath}/${followupRunId}/stream`) {
            const frame = JSON.stringify({ runId: followupRunId, status: 'FINISHED', text: 'Recovered reply' });
            return new Response(`event: result\ndata: ${frame}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
        }
        if (provider.agent === 'cursor' && url.pathname === '/v1/environments/fixture') {
            return Response.json({ id: 'fixture', name: 'Selected environment' });
        }
        if (provider.agent === 'cursor' && url.pathname === `/v1/agents/${vendorId}/runs/run-1/stream`) {
            const encoder = new TextEncoder();
            const frame = (type: string, value: unknown) => encoder.encode(`event: ${type}\ndata: ${JSON.stringify(value)}\n\n`);
            const stream = new ReadableStream<Uint8Array>({
                async start(controller) {
                    controller.enqueue(frame('assistant', { text: `${opening} ${ordinaryTail}` }));
                    await burst.promise;
                    controller.enqueue(frame('assistant', { text: ` changed. ${keyPrefix}` }));
                    controller.enqueue(frame('assistant', { text: `${key.slice(keyPrefix.length)}\n` }));
                    for (let index = 0; index < chunkCount; index += 1) {
                        controller.enqueue(frame('assistant', { text: chunk }));
                    }
                    await terminal.promise;
                    controller.enqueue(frame('result', { runId: 'run-1', status: 'FINISHED', text: `${reply} ${key}` }));
                    controller.close();
                },
            });
            return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
        }
        return new Response(null, { status: 404 });
    });
    const debug = vi.spyOn(logging, 'debug');
    const warn = vi.spyOn(logging, 'warn');
    const log = vi.spyOn(logging, 'log');
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const publisherPresence = createSessionPublisherPresence();
    let publisher = startHomeCloudPublisherHost(app, publisherPresence);
    let device: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    try {
        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Expected to start on the Home'); } });
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        registerSavedSecretResourceRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerPrivateLabelRecipientCensusRoute(app);
        sessionPendingRoutes(app);
        if (provider.deferred) registerHomeSessionInputPictureRoutes(app);
        registerSessionListingRoutes(app);
        registerSessionReadBatchRoute(app);
        if (modelJourney) registerSessionPatchRoute(app);
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected a Home identity');
        const secret = randomBytes(32);
        const contentKey = resolveAccountContentSecretKey({ type: 'legacy', secret });
        const { id: accountId } = await db.account.create({ data: {
            encryptionMode: provider.accountMode,
            ...(provider.accountMode === 'plain' ? { settings: JSON.stringify({
                t: 'plain', v: { sessionMessageCollect: { afterMinutes: 7 } },
            }) } : {}),
            ...(provider.accountMode === 'e2ee' ? createSignedAccountContentBinding(
                nacl.box.keyPair.fromSecretKey(contentKey).publicKey, nacl.sign.keyPair.fromSeed(secret)) : {}),
        } });
        if (provider.accountMode === 'e2ee') await enrollE2eeFixtureAccount(accountId, secret);
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const credentials = provider.accountMode === 'e2ee' ? { token, secret: encodeBase64(secret, 'base64url') } : { token };
        const headers = { authorization: `Bearer ${token}` };
        await homes.addHome({ name: 'Cloud Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId, credentials, accountEncryptionMode: provider.accountMode });
        const refusals: string[] = [];
        let startRequests = 0;
        const restoreDevice = (actorAccountId: string, actorCredentials: typeof credentials) => restoreServerAccountForTest({
            serverUrl: homeOrigin, serverIdentityId: homeId, accountId: actorAccountId, credentials: actorCredentials,
            configureSocket: configureConnectedServerSocketBoundary,
            async request(input, init) {
                const url = new URL(String(input));
                if (!url.pathname.startsWith('/v1/actions/') && !url.pathname.startsWith('/v4/connect/qualified/') && !url.pathname.startsWith('/v1/account/saved-secrets/')
                    && !url.pathname.startsWith('/v2/sessions/') && url.pathname !== '/v2/sessions'
                    && url.pathname !== '/v1/account/encryption/currentness'
                    && url.pathname !== PRIVATE_LABEL_RECIPIENT_CENSUS_PATH) {
                    return homes.request(input, init);
                }
                if (url.pathname === `/v1/actions/${SESSION_SPAWN_NEW_ACTION_ID_V1}`) startRequests++;
                const response = await app.inject({
                    method: (init?.method ?? 'GET') as 'GET' | 'POST' | 'PATCH',
                    url: url.pathname + url.search,
                    headers: Object.fromEntries(new Headers(init?.headers)),
                    ...(init?.body ? { payload: String(init.body) } : {}),
                });
                if (response.statusCode >= 400) {
                    const code = response.json().error;
                    expect(response.body.includes(key) || response.body.includes(authorization)).toBe(false);
                    refusals.push(`${url.pathname} ${response.statusCode} ${typeof code === 'string' && /^[a-z_]+$/.test(code) ? code : ''}`);
                }
                return new Response(response.statusCode === 304 ? null : response.body, { status: response.statusCode,
                    headers: Object.fromEntries(Object.entries(response.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) });
            },
        });
        device = await restoreDevice(accountId, credentials);
        const [{ captureLazyActionAccountContext }, { createUiConnectedServiceAction }, { createUiConnectedAccountCredentialPersistence },
            { prepareHomeCloudConsentCredentialCopy }, { createSavedSecretResource, allocateSavedSecretResourceIdInContext },
            { executeAccountHomeCloudAction }, { createHomeDomainActionExecutorForScope, homeDomainFailureFromActionFailure }] = await Promise.all([
            import('../../../../../ui/sources/sync/ops/actions/actionAccountContext'),
            import('../../../../../ui/sources/sync/ops/actions/connectedServiceActionDeps'),
            import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountCredentialPersistence'),
            import('../../../../../ui/sources/sync/ops/connectedAccounts/prepareHomeCloudConsentCredentialCopy'),
            import('../../../../../ui/sources/sync/ops/settings/savedSecretResourceOperations'),
            import('../../../../../ui/sources/sync/api/externalActionAccountTransport'),
            import('../../../../../ui/sources/sync/api/home/homeDomainActions'),
        ]);
        const account = await captureLazyActionAccountContext(device.serverId);
        expect(account.accountId).toBe(accountId);
        const scope = { serverId: account.serverId, accountId };
        const ref = { service: { pluginId: `happier.agent.${provider.agent}`, localId: provider.service }, accountId: randomUUID() };
        try {
            const persistence = createUiConnectedAccountCredentialPersistence(account);
            if (provider.agent === 'cursor') {
                const saved = await createUiConnectedServiceAction(account)({
                    actionId: CONNECTED_SERVICES_SAVE_CREDENTIALS_ACTION_ID_V1,
                    input: { account: ref, modeId: 'api-key', fields: { token: key } },
                    context: { surface: 'ui', authority: 'present_user' },
                });
                expect(saved, refusals.join(', ')).toMatchObject({ account: ref });
            } else {
                const settled = await persistence.settlement.settle({
                    intent: 'connect', service: ref.service, accountId: ref.accountId, authenticationModeId: 'token', credentialKind: 'token',
                    expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
                    sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-1', installSource: 'archive' },
                    stagedCredentials: { token: key, ...(provider.agent === 'devin' ? { organizationId: 'org-fixture' } : {}) },
                    credentialSecretResources: { token: { resourceId: await allocateSavedSecretResourceIdInContext(account), displayName: 'Cloud key' } },
                    displayName: 'Cloud account', scopes: [],
                });
                expect(settled, JSON.stringify({ status: settled.status, code: 'code' in settled ? settled.code : undefined, cause: 'diagnostic' in settled ? settled.diagnostic?.details : undefined, refusals })).toMatchObject({ status: 'connected', account: ref });
            }
            const snapshot = await persistence.readCredential(ref);
            if (!snapshot) throw new Error('Expected the App to persist the credential');
            const plaintext = await persistence.content.open('credential', provider.accountMode, snapshot.content);
            const field = provider.agent === 'cursor' ? 'apiKey' : 'token';
            expect(JSON.stringify(plaintext).includes(key)).toBe(false);
            expect(plaintext).toMatchObject({ secretRefs: { [field]: expect.any(String) } });

            const input = SessionSpawnNewHomeActionInputV2Schema.parse({
                agentTarget: { kind: 'agent', identity: { pluginId: ref.service.pluginId, localId: provider.agent } },
                directory: { kind: 'managed' }, sessionPlacement: { kind: 'home' },
                configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: modelJourney ? chosenModel : null, updatedAtMs: 1 },
                    permissionIntent: { value: 'yolo', updatedAtMs: 1 }, options: {},
                    providerEnvironment: { selection: { savedEnvironmentId: provider.environment } } },
                connectedServices: { v: 2, bindingsByServiceId: {
                    [buildQualifiedPluginContributionKey(ref.service)]: { source: 'connected', selection: 'profile', profileId: ref.accountId },
                } },
                initialInput: { text: 'Start on this Home' },
            });
            const creationKey = randomUUID();
            const { initialInput: _firstInput, ...inputWithoutFirstTurn } = input;
            const start = () => executeAccountHomeCloudAction({
                account, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId: `new-session-attempt-${randomUUID()}`,
                input: provider.deferred ? { ...inputWithoutFirstTurn, deferInitialInput: true, creationKey } : input,
                context: { surface: 'ui', authority: 'present_user' },
            });
            const executeHomeAction = createHomeDomainActionExecutorForScope(scope, undefined, undefined, account);
            let cloudSessionCredential;
            if (provider.accountMode === 'e2ee') {
                const withoutAllow = await start();
                expect(JSON.stringify(withoutAllow).includes(key)).toBe(false);
                expect(withoutAllow).toMatchObject({ ok: false, errorCode: 'cloud_credential_missing', effectAttempted: false });
                expect(requests).toEqual([]);

                const copy = await prepareHomeCloudConsentCredentialCopy({ scope, ref });
                if (!copy.ok) throw new Error(copy.code);
                expect(copy.credentialCopy.values[field] === key).toBe(true);
                expect(copy.credentialCopy.credentialRevision).toBe(snapshot.credentialRevision);
                cloudSessionCredential = copy.credentialCopy;
            }
            const allow = () => createSavedSecretResource({
                scope, name: 'Allow Cloud Session', kind: 'token', source: { kind: 'qualified-connected-account', ref },
                accountGrants: [], teamGrants: [], groupGrants: [], hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
                createdForCloudSession: true, cloudSessionCredential,
                termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                executeAdmittedMutation: async ({ actionId, input, parse }) => {
                    const result = await executeHomeAction({ actionId, input, context: { surface: 'ui', authority: 'present_user' } });
                    const failure = ActionExecuteFailureSchema.safeParse(result);
                    return failure.success
                        ? { kind: 'failed', failure: homeDomainFailureFromActionFailure(failure.data, actionId) }
                        : { kind: 'succeeded', value: parse(result) };
                },
            });
            const allowed = await allow();
            expect(allowed.ok, JSON.stringify({ code: allowed.ok ? undefined : allowed.failure?.code, refusals })).toBe(true);
            if (provider.triggered) {
                const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' } });
                const automationId = randomUUID();
                const preparedFinalSessionId = randomUUID();
                const launch = SessionSpawnNewHomeActionInputV2Schema.parse({ ...input, creationKey, initialTriggers: {
                    preparedFinalSessionId,
                    definitions: [{
                        automationId, name: 'Prepare workspace', enabled: true,
                        assignments: [{ machineId: machine.id, enabled: true, priority: 0 }],
                        executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                            workflow: { t: 'plain', v: { workspace: { directory: '/repo' },
                                executionTarget: { kind: 'session' }, inlineDefinition: {
                                    version: 1, inputs: [], defaults: { agentTarget: input.agentTarget },
                                    blocks: [{ kind: 'step', id: 'prepare', document: { text: 'Prepare', references: [], attachments: [] },
                                        input: [], result: { kind: 'text' } }],
                                } } } },
                        triggers: [{ triggerId: `${automationId}-start`,
                            trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'everyMatch' } } }],
                    }],
                } });
                let heldFor: string | undefined;
                const startForTask = (taskAvailable: boolean, launchInput = launch) => executeAccountHomeCloudAction({
                    account, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId: randomUUID(), input: launchInput,
                    context: { surface: 'ui', authority: 'present_user' },
                    startPrerequisite: {
                        take: async sessionId => {
                            if (!taskAvailable) throw createActionExecuteFailureError({
                                ok: false, errorCode: 'currentness_conflict', error: 'Task was taken',
                            });
                            heldFor = sessionId;
                        },
                        retain: async () => {},
                        releaseAfterRefusal: async () => { heldFor = undefined; },
                    },
                });
                const refused = await startForTask(false);
                expect(startRequests).toBe(0);
                expect(refused).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
                expect(await db.session.count({ where: { accountId } })).toBe(0);
                expect(await db.automationRun.count({ where: { automationId } })).toBe(0);

                // A definite admission failure releases the address the Task was held for.
                const badStart = await startForTask(true, { ...launch, configuration: {
                    ...launch.configuration, permissionIntent: { value: 'read-only', updatedAtMs: 1 },
                } });
                expect(badStart).toMatchObject({ ok: false, effectAttempted: false });
                expect(heldFor).toBeUndefined();
                expect(await db.session.count({ where: { accountId } })).toBe(0);
                expect(await db.automationRun.count({ where: { automationId } })).toBe(0);

                const accepted = await startForTask(true);
                expect(accepted, JSON.stringify({ accepted, refusals })).toMatchObject({
                    ok: true, result: { sessionId: preparedFinalSessionId, initialInput: { status: 'notRequested' } },
                });
                expect(heldFor).toBe(preparedFinalSessionId);
                expect(await db.automationRun.count({ where: { automationId } })).toBe(1);
                expect(requests).toEqual([]);
                return;
            }
            if (provider.memberDefaultsUnavailable) {
                await db.account.update({ where: { id: accountId }, data: { settings: '' } });
            }
            const homeRead = provider.homeDefaultsUnavailable
                ? vi.spyOn(db.homeGovernancePolicy, 'findUnique').mockRejectedValueOnce(new Error('Home defaults read failed'))
                : undefined;
            const started = await start().finally(() => homeRead?.mockRestore());
            expect(JSON.stringify(started).includes(key)).toBe(false);
            expect(started, JSON.stringify({ code: started.ok ? undefined : started.errorCode, refusals }))
                .toMatchObject({ ok: true, result: { sessionId: expect.any(String) } });
            if (!started.ok) throw new Error(started.errorCode);
            const { sessionId } = started.result as { sessionId: string };
            const retained = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: accountId });
            const defaultsUnavailable = provider.homeDefaultsUnavailable || provider.memberDefaultsUnavailable;
            expect(retained.ownerEnvelope.v.runtime).toHaveProperty('sessionMessageCollect', {
                afterMinutes: defaultsUnavailable ? null : provider.accountMode === 'plain' ? 7 : 2,
            });
            if (defaultsUnavailable) {
                expect(started.result).toMatchObject({ initialInput: { status: 'notRequested' } });
                return;
            }
            if (provider.deferred) {
                expect(sessionId).not.toMatch(/^cloud-start-/);
                expect(started.result).toMatchObject({ initialInput: { status: 'notRequested' } });
                expect(await start()).toMatchObject({ ok: true, result: { sessionId, initialInput: { status: 'notRequested' } } });
                expect(await db.sessionMessage.count({ where: { sessionId } })).toBe(0);
                expect(requests).toEqual([]);

                const picture = await app.inject({
                    method: 'POST', url: '/v1/session-input-pictures?' + new URLSearchParams({ sessionId }),
                    headers: { ...headers, 'content-type': 'application/octet-stream' },
                    payload: Buffer.from(imageData, 'base64'),
                });
                expect(picture.statusCode, picture.body).toBe(200);
                const { uploadId } = picture.json<{ uploadId: string }>();
                const firstInput = {
                    sessionId, localId: 'deferred-first-turn', message: 'Start on this Home',
                    requestedAction: { v: 1, kind: 'send_now' }, homePictureUploadIds: [uploadId],
                } as const;
                const first = await executeAccountHomeCloudAction({
                    account, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, requestId: firstInput.localId,
                    sessionEncryptionMode: 'plain', input: firstInput,
                    context: { surface: 'ui', authority: 'present_user' },
                });
                expect(first, JSON.stringify({ first, refusals })).toMatchObject({
                    ok: true, result: { status: 'accepted', localId: firstInput.localId },
                });
            }
            const stopForeground = async () => {
                const compatibility = evaluateAccountStoredContentSocketCompatibility(
                    buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                ).evaluation;
                const socket = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                    clientType: 'user-scoped', accountStoredContentCompatibility: compatibility,
                } }), { handshake: { auth: { token } } });
                registerSocketRpcHandlers({
                    userId: accountId, socket: socket as unknown as Socket, io: new Server(),
                    sessionPublisherPresence: publisherPresence, cancelHomeCloudTurn: publisher.cancelAdmittedTurn,
                });
                const acknowledge = vi.fn();
                await triggerSocketHandler(socket, SOCKET_RPC_EVENTS.CALL, { method: `${sessionId}:abort`, params: {} }, acknowledge);
                expect(acknowledge).toHaveBeenCalledExactlyOnceWith({ ok: true, result: { requested: true } });
            };
            if (provider.ending) {
                const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
                const placement = readStoredCommittedSessionInputMachineTarget(session);
                if (!placement || !('kind' in placement) || placement.kind !== 'home') throw new Error('Expected Home placement');
                const requester = { accountId, requestId: randomUUID(), authentication: {
                    env: process.env, authority: 'present_user' as const, authenticationEvidence: undefined,
                } };
                const readTranscript = async () => JSON.stringify(await db.sessionMessage.findMany({
                    where: { sessionId }, select: { localId: true, content: true }, orderBy: { seq: 'asc' },
                }));
                const observe = () => publisher.observeAdmittedTranscript({ placement, requester });
                if (provider.agent !== 'cursor') await observe();
                if (provider.ending === 'restart') {
                    vendorText = reply;
                    await vi.waitFor(async () => {
                        await observe();
                        expect(await readTranscript()).toContain(reply);
                    }, { timeout: 5000 });
                    await publisher.close();
                    vendorText = undefined;
                    publisher = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
                    await vi.waitFor(async () => expect(await observe()).toMatchObject({ status: 'observed' }), { timeout: 5000 });
                }
                const foregroundStop = provider.ending === 'accepted-stop' || provider.ending === 'fast-stop';
                if (foregroundStop) {
                    const readFirstTurn = () => db.sessionTurn.findFirstOrThrow({ where: { sessionId } });
                    await vi.waitFor(async () => expect((await readFirstTurn()).status).toBe('in_progress'), { timeout: 5000 });
                    if (provider.ending === 'fast-stop') await observe();
                    await stopForeground();
                    if (provider.ending === 'accepted-stop') {
                        await vi.waitFor(() => expect(requests).toContainEqual({
                            method: 'POST', path: followupPath + '/run-1/cancel', authenticated: true,
                        }));
                    } else {
                        expect(requests).toContainEqual({ method: 'GET', path: provider.post + '/' + vendorId + '/messages', authenticated: true });
                        expect(requests.some(request => request.path.endsWith('/sleep'))).toBe(false);
                    }
                    expect((await readFirstTurn()).status).toBe('in_progress');
                    historyAvailable = true;
                }
                if (provider.ending === 'stop') {
                    const stopped = await executeAccountHomeCloudAction({
                        account, actionId: SESSION_STOP_ACTION_ID_V1, requestId: randomUUID(), sessionEncryptionMode: 'plain',
                        input: { sessionId }, context: { surface: 'ui', authority: 'present_user' },
                    });
                    expect(stopped).toMatchObject({ ok: true });
                } else {
                    vendorText = provider.ending === 'text' || foregroundStop ? reply : undefined;
                    vendorState = 'finished';
                    terminal.resolve();
                }
                await vi.waitFor(async () => {
                    if (provider.agent !== 'cursor') await observe();
                    const turn = await db.sessionTurn.findFirstOrThrow({ where: { sessionId } });
                    expect(turn.status).toBe(provider.ending === 'stop' ? 'cancelled'
                        : provider.ending === 'empty' ? 'failed' : 'completed');
                    const transcript = await readTranscript();
                    if (provider.ending === 'empty') {
                        expect(transcript.split(emptyAnswer)).toHaveLength(2);
                        expect(JSON.parse(turn.lastRuntimeIssueJson ?? '{}')).toMatchObject({ code: 'empty_provider_response' });
                        expect(transcript).not.toContain(`ready:${turn.turnId}`);
                        if (provider.agent === 'cursor') {
                            expect(transcript).toContain(agentLink);
                            expect(transcript).toContain('tool-only-sentinel.txt');
                        }
                    } else {
                        expect(transcript).not.toContain(emptyAnswer);
                    }
                    if (provider.ending === 'text' || provider.ending === 'restart') expect(transcript).toContain(reply);
                    if (provider.ending === 'pull-request') expect(transcript).toContain(pullRequest);
                }, { timeout: 6000 });
                if (foregroundStop) {
                    expect((await readTranscript()).split(reply)).toHaveLength(2);
                    refuseFollowup = false;
                    const localId = 'message-after-stop';
                    const next = await executeAccountHomeCloudAction({
                        account, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, requestId: localId, sessionEncryptionMode: 'plain',
                        input: { sessionId, localId, message: 'Go on', requestedAction: { v: 1, kind: 'send_now' } },
                        context: { surface: 'ui', authority: 'present_user' },
                    });
                    expect(next).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
                    if (provider.agent === 'devin') {
                        await vi.waitFor(() => expect(devinFollowup).toBe(true));
                        devinFollowupAnswer = true;
                        vendorState = 'finished';
                    }
                    await vi.waitFor(async () => {
                        if (provider.agent === 'devin') await observe();
                        expect(await db.sessionTurn.count({ where: { sessionId, status: 'completed' } })).toBe(2);
                        const transcript = await readTranscript();
                        expect(transcript.split(reply)).toHaveLength(2);
                        expect(transcript.split('Recovered reply')).toHaveLength(2);
                    }, { timeout: 6000 });
                }
                return;
            }
            if (provider.agent === 'cursor' && !provider.retry) {
                await vi.waitFor(() => {
                    expect(livePublications).toHaveBeenCalledWith(expect.objectContaining({
                        userId: accountId,
                        payload: expect.objectContaining({
                            type: 'transcript-stream-segment',
                            sessionId,
                            message: expect.objectContaining({
                                content: expect.objectContaining({ t: 'plain', v: expect.objectContaining({
                                    content: expect.objectContaining({
                                        data: expect.objectContaining({ message: `${opening} ` }),
                                    }),
                                }) }),
                            }),
                        }),
                    }));
                }, { timeout: 5000 });
                const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
                const placement = readStoredCommittedSessionInputMachineTarget(session);
                if (!placement || !('kind' in placement)) throw new Error('Expected Home publisher placement');
                const earlier = new AbortController();
                const current = new AbortController();
                const port = (publisherGeneration: bigint, signal: AbortSignal) => createHomeCloudTranscriptPort({
                    publisher: { ...placement, publisherGeneration }, signal,
                    protectProviderContent: value => value,
                    write() { throw new Error('Live test does not write rows'); },
                });
                const old = port(session.publisherGeneration - 1n, earlier.signal);
                const next = port(session.publisherGeneration, current.signal);
                const emit = (source: typeof next, message: string, tick: number) => source.sendAgentMessageEphemeral?.(
                    'cursor', { type: 'message', message }, { localId: message, createdAt: Date.now(), tick },
                );
                try {
                    // The running publisher already holds a decision. A late old revision cannot borrow it.
                    await expect(emit(old, 'stale-revision', 2)).resolves.toMatchObject({ accepted: false });
                    const successor = emit(next, 'successor-revision', 1);
                    earlier.abort();
                    old.dispose();
                    await expect(successor).resolves.toMatchObject({ accepted: true });
                    retireSessionConsumptionAfterAccessChange([], sessionId);
                    await expect(emit(next, 'access-change-revision', 2)).resolves.toMatchObject({ accepted: true });
                    expect(JSON.stringify(livePublications.mock.calls)).not.toContain('stale-revision');
                } finally {
                    earlier.abort();
                    old.dispose();
                    current.abort();
                    next.dispose();
                }
                await vi.waitFor(async () => {
                    const stored = await db.sessionMessage.findMany({ where: { sessionId, messageRole: 'agent' }, select: { content: true } });
                    expect(JSON.stringify(stored)).toContain(`${opening} ${ordinaryTail}"`);
                }, { timeout: 5000 });
                burst.resolve();
                await vi.waitFor(() => {
                    const revisions = livePublications.mock.calls.filter(([publication]) =>
                        publication.payload.type === 'transcript-stream-segment' && publication.payload.sessionId === sessionId);
                    expect(revisions.some(([publication]) => JSON.stringify(publication.payload).includes(chunk.repeat(chunkCount)))).toBe(true);
                    expect(JSON.stringify(revisions)).not.toContain(keyPrefix);
                }, { timeout: 5000 });
            }
            burst.resolve();
            terminal.resolve();
            await vi.waitFor(async () => {
                const response = await app.inject({ method: 'GET', url: `/v2/sessions/${sessionId}/pending`, headers });
                expect(response.statusCode).toBe(200);
                expect(response.body.includes(key) || response.body.includes(authorization)).toBe(false);
                expect(requests.filter(({ method }) => method === 'POST'),
                    JSON.stringify(response.json().pending?.map((row: { deliveryStatus?: unknown }) => row.deliveryStatus)))
                    .toEqual([{ method: 'POST', path: provider.post, authenticated: true }]);
                const messages = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                if (modelJourney) return;
                const transcript = JSON.stringify(messages);
                expect(transcript.includes(key) || transcript.includes(authorization)).toBe(false);
                if (provider.agent === 'cursor') {
                    const answer = messages.filter(row => JSON.stringify(row).includes(reply));
                    expect(answer).toHaveLength(1);
                    expect(JSON.stringify(answer[0])).toContain(opening);
                    expect(JSON.stringify(answer[0])).toContain(chunk.repeat(chunkCount));
                }
                expect(transcript.includes(provider.agent === 'cursor' ? reply : 'Start on this Home'),
                    JSON.stringify({ paths: requests.map(({ path }) => path), messageCount: messages.length })).toBe(true);
            }, { timeout: 10_000 });
            if (provider.deferred) {
                expect(picturePrompts).toEqual([{ text: 'Start on this Home', images: [{ data: imageData, mimeType: 'image/png' }] }]);
            }
            expect(requests.every(({ authenticated }) => authenticated)).toBe(true);
            if (provider.agent === 'cursor' && !provider.retry) {
                const stored = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                const answerRows = stored.filter(row => JSON.stringify(row).includes(reply)).length;
                const streamRequests = requests.filter(({ path }) => path.endsWith('/stream')).length;
                expect(answerRows).toBe(1);
                expect(streamRequests).toBe(1);
                console.info('Cursor Cloud streaming counts', { chunkCount, streamedCharacters: chunkCount * chunk.length,
                    answerRows, vendorRequests: requests.length, streamRequests });
            }
            const logs = JSON.stringify([debug.mock.calls, warn.mock.calls, log.mock.calls], (_name, value) =>
                value instanceof Error ? { name: value.name, message: value.message } : value);
            expect(logs.includes(key) || logs.includes(authorization)).toBe(false);
            if (modelJourney) {
                expect(sentModels).toEqual([chosenModel]);
                const [{ submitUiSessionMessage }, { createSyncBackedSubmitPort },
                    { readMachineControlTargetForSessionAuthority }, { runWithServerRequestAuthorityForServerAccountScope },
                    { createFrontDoorActionExecute }, { storage }] = await Promise.all([
                    import('../../../../../ui/sources/sync/ops/actions/submitSessionMessage'),
                    import('../../../../../ui/sources/sync/domains/session/input/syncBackedSubmitPort'),
                    import('../../../../../ui/sources/sync/ops/sessionMachineTarget'),
                    import('../../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope'),
                    import('../../../../../ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor'),
                    import('../../../../../ui/sources/sync/domains/state/storage'),
                ]);
                const readSession = async (viewer = account) => (await runWithServerRequestAuthorityForServerAccountScope({
                    scope: viewer.accountLifetime.scope, activeRequest: viewer.request,
                }, authority => readMachineControlTargetForSessionAuthority({
                    authority, sessionId, signal: undefined, isCurrent: viewer.accountLifetime.isCurrent,
                }))).session;
                const selectModel = async (modelId: string) => {
                    const session = await readSession();
                    if (!session) throw new Error('Expected the Home Session in the App');
                    storage.getState().applySessions([session]);
                    const selected = await createFrontDoorActionExecute()(SESSION_MODEL_SET_ACTION_ID_V1,
                        buildExistingSessionModelActionInput({ sessionId, modelId, providerConnectionId: null, applyTiming: 'next_prompt' }),
                        { surface: 'ui', defaultSessionId: sessionId, serverId: account.serverId });
                    expect(selected, JSON.stringify(selected)).toMatchObject({ ok: true, result: { status: 'intent_updated' } });
                };
                const submit = async (text: string, extra?: Partial<Pick<Parameters<typeof submitUiSessionMessage>[1],
                    'requestedAction' | 'displayText' | 'metaOverrides'>>) =>
                    await submitUiSessionMessage(createSyncBackedSubmitPort(), {
                        sessionId, session: await readSession(), text, configuredMode: 'server_pending',
                        forceImmediate: extra?.requestedAction?.kind !== 'enqueue',
                        resumeCapabilityOptions: {}, serverId: account.serverId,
                        accountLifetime: account.accountLifetime, ...extra,
                    });
                const expectPending = async (...args: Parameters<typeof submit>) => {
                    const result = await submit(...args);
                    expect(result, JSON.stringify(result)).toMatchObject({ persistence: 'pending' });
                    return result.localId;
                };
                const waitForTurns = (count: number) => vi.waitFor(async () => {
                    const completed = await db.sessionTurn.count({ where: { sessionId, status: 'completed' } });
                    if (completed !== count) {
                        const pending = await db.sessionPendingMessage.findMany({ where: { sessionId }, select: {
                            status: true, deliveryState: true, deliveryFailure: true,
                        } });
                        expect(completed, JSON.stringify({ sentModels, pending })).toBe(count);
                    }
                }, { timeout: 10_000 });

                refuseFollowup = false;
                if (provider.stopAt) {
                    await waitForTurns(1);
                    await selectModel(nextModel);
                    const reached = Promise.withResolvers<void>();
                    const resume = Promise.withResolvers<void>();
                    pauseInput = async boundary => {
                        if (boundary !== provider.stopAt) return;
                        pauseInput = undefined;
                        reached.resolve();
                        await resume.promise;
                    };
                    let stoppedLocalId: string;
                    try {
                        stoppedLocalId = await expectPending('Stop this pending prompt');
                        await reached.promise;
                        expect(vendorPrompts).toEqual(['Start on this Home']);
                        await expectPending('Already waiting', { requestedAction: { v: 1, kind: 'enqueue' } });
                        await stopForeground();
                    } finally {
                        pauseInput = undefined;
                        resume.resolve();
                    }
                    await expectPending('Sent after Stop');
                    await vi.waitFor(() => expect(vendorPrompts).toContain('Sent after Stop'), { timeout: 10_000 });
                    expect(vendorPrompts).toEqual(['Start on this Home', 'Already waiting', 'Sent after Stop']);
                    await waitForTurns(3);
                    const stopped = await db.sessionPendingMessage.findUniqueOrThrow({
                        where: { sessionId_localId: { sessionId, localId: stoppedLocalId } },
                    });
                    expect(stopped).toMatchObject({
                        status: 'queued', deliveryState: 'blocked',
                        deliveryBlockedReason: 'provider_rejected_before_acceptance',
                        deliveryFailure: { code: 'input_stopped_before_read' },
                    });
                    const pending = await app.inject({ method: 'GET', url: `/v2/sessions/${sessionId}/pending`, headers });
                    expect(pending.statusCode).toBe(200);
                    const row = pending.json<{ pending: Array<{ localId: string; deliveryStatus: unknown }> }>()
                        .pending.find(row => row.localId === stoppedLocalId);
                    expect(row?.deliveryStatus).toMatchObject({
                        status: 'blocked', reason: 'provider_rejected_before_acceptance',
                        runtimeIssueV1: { code: 'input_stopped_before_read' },
                    });
                    if (!isRecord(row?.deliveryStatus) || row.deliveryStatus.reason !== 'provider_rejected_before_acceptance') {
                        throw new Error('Expected the stopped Pending row');
                    }
                    const { getPendingDeliveryBlockedReasonPresentation } = await import(
                        '../../../../../ui/sources/components/sessions/pending/pendingMessageVisualState');
                    expect(getPendingDeliveryBlockedReasonPresentation({
                        id: stoppedLocalId, localId: stoppedLocalId,
                        recipient: undefined, pendingDeliveryBlockedReasonRaw: undefined,
                        pendingDeliveryDisposition: undefined, pendingDeliveryStatusRaw: undefined,
                        pendingDeliveryBlockedReason: row.deliveryStatus.reason,
                        pendingDeliveryRuntimeIssue: SessionRuntimeIssueV1Schema.parse(row.deliveryStatus.runtimeIssueV1),
                    }).message).toBe('Not sent: the turn was stopped');
                    return;
                }
                const reopen = async () => {
                    const reopened = await executeAccountHomeCloudAction({
                        account, actionId: SESSION_OPEN_ACTION_ID_V1, requestId: randomUUID(),
                        sessionEncryptionMode: 'plain', input: { sessionId, intent: 'resume' },
                        context: { surface: 'ui', authority: 'present_user' },
                    });
                    expect(reopened).toMatchObject({ ok: true, result: { ok: true } });
                };
                const sendNow = async (localId: string) => {
                    const session = await readSession();
                    if (!session) throw new Error('Expected the Home Session in the App');
                    storage.getState().applySessions([session]);
                    const released = await createFrontDoorActionExecute()(SESSION_PENDING_SEND_NOW_ACTION_ID_V1,
                        { sessionId, localId, deliveryIntent: 'interrupt_and_send' },
                        { surface: 'ui', defaultSessionId: sessionId, serverId: account.serverId });
                    expect(released, JSON.stringify(released)).toMatchObject({ ok: true });
                };
                if (levelJourney) {
                    const session = await readSession();
                    if (!session) throw new Error('Expected the Home Session in the App');
                    storage.getState().applySessions([session]);
                    await selectModel(chosenModel);
                    const configured = await createFrontDoorActionExecute()(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1,
                        buildExistingSessionConfigOptionActionInput({ sessionId, configId: 'thinking', valueId: 'high' }),
                        { surface: 'ui', defaultSessionId: sessionId, serverId: account.serverId });
                    expect(configured, JSON.stringify(configured)).toMatchObject({ ok: true });
                    await expectPending('Use the high Thinking level');
                    await waitForTurns(2);
                    expect(sentModels.at(-1)).toBe(chosenModel);
                    expect(vendorParameters.at(-1)).toEqual([{ id: 'thinking', value: 'high' }]);

                    if (provider.retry === 'level-explicit-model') {
                        await expectPending('Use another model for this prompt', {
                            metaOverrides: withSessionMessageModelSelectionV1({}, { v: 1, updatedAt: Date.now() + 1, ref: {
                                agentTargetKey: buildBackendTargetKeyV2(input.agentTarget), modelId: nextModel, providerConnectionId: null,
                            } }),
                        });
                        await waitForTurns(3);
                        await expectPending('Keep the Session model and its level');
                        await waitForTurns(4);
                        expect(sentModels).toEqual([chosenModel, chosenModel, nextModel, chosenModel]);
                        expect(vendorParameters[2] ?? []).toEqual([]);
                        expect(vendorParameters[3]).toEqual([{ id: 'thinking', value: 'high' }]);
                        return;
                    }

                    const defaultModel = provider.retry === 'level-default';
                    await selectModel(defaultModel ? 'default' : nextModel);
                    await expectPending('Send with the new model choice');
                    await waitForTurns(3);
                    expect(sentModels.at(-1)).toBe(defaultModel ? null : nextModel);
                    expect(vendorParameters.at(-1) ?? []).toEqual([]);
                    if (defaultModel) {
                        await publisher.close();
                        publisher = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
                        await reopen();
                        await expectPending('Use the vendor default after reopening');
                        await waitForTurns(4);
                        expect(sentModels).toEqual([chosenModel, chosenModel, null, null]);
                        expect(vendorModels.slice(2)).toEqual([undefined, undefined]);
                    } else {
                        await selectModel(chosenModel);
                        await expectPending('Return to the first model');
                        await waitForTurns(4);
                        expect(sentModels.at(-1)).toBe(chosenModel);
                        expect(vendorParameters.at(-1) ?? []).toEqual([]);
                    }
                    return;
                }
                if (provider.retry === 'model-default-recovery') {
                    await selectModel('default');
                    refuseFollowup = true;
                    const first = await expectPending('Retry the refused Default prompt');
                    await vi.waitFor(async () => {
                        expect(await db.sessionPendingMessage.findUnique({
                            where: { sessionId_localId: { sessionId, localId: first } },
                        })).toMatchObject({
                            deliveryState: 'blocked', deliveryBlockedReason: 'provider_rejected_before_acceptance',
                            content: { t: 'plain', v: { meta: { model: null } } },
                        });
                    });
                    await selectModel(nextModel);
                    refuseFollowup = false;
                    await sendNow(first);
                    await waitForTurns(2);
                    expect(sentModels).toEqual([chosenModel, null, nextModel]);
                    expect(vendorPrompts.slice(1)).toEqual(['Retry the refused Default prompt', 'Retry the refused Default prompt']);
                    return;
                }
                if (recoveryJourney) {
                    await expectPending('Send on an available model first');
                    await waitForTurns(2);
                    await selectModel(unavailableModel);
                    const first = await expectPending('First held prompt');
                    await vi.waitFor(async () => {
                        expect(await db.sessionPendingMessage.findUnique({
                            where: { sessionId_localId: { sessionId, localId: first } },
                        })).toMatchObject({ deliveryState: 'blocked',
                            deliveryFailure: { code: 'cursor_cloud_model_unavailable' } });
                    });
                    const second = await expectPending('Second held prompt', { requestedAction: { v: 1, kind: 'enqueue' } });
                    const readQueue = () => db.sessionPendingMessage.findMany({
                        where: { sessionId, localId: { in: [first, second] } },
                        orderBy: { position: 'asc' }, select: { localId: true, status: true, deliveryState: true },
                    });
                    expect(await readQueue()).toMatchObject([
                        { localId: first, status: 'queued', deliveryState: 'blocked' },
                        { localId: second, status: 'queued' },
                    ]);
                    expect(sentModels).toEqual([chosenModel, chosenModel]);
                    const recoverWithPicker = provider.retry === 'model-picker-recovery';
                    if (recoverWithPicker) {
                        await expectPending('Keep the model chosen for this prompt', {
                            requestedAction: { v: 1, kind: 'enqueue' },
                            metaOverrides: withSessionMessageModelSelectionV1({}, { v: 1, updatedAt: 0, ref: {
                                agentTargetKey: buildBackendTargetKeyV2(input.agentTarget), modelId: unavailableModel, providerConnectionId: null,
                            } }),
                        });
                        await selectModel(nextModel);
                        expect(await readQueue()).toMatchObject([
                            { localId: first, status: 'queued', deliveryState: 'blocked' },
                            { localId: second, status: 'queued' },
                        ]);
                        expect(sentModels).toEqual([chosenModel, chosenModel]);
                    } else {
                        await publisher.close();
                        publisher = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
                    }
                    vendorOffersUnavailableModel = true;
                    await sendNow(first);
                    await waitForTurns(recoverWithPicker ? 5 : 4);
                    const releasedModel = recoverWithPicker ? nextModel : unavailableModel;
                    expect(sentModels).toEqual([chosenModel, chosenModel, releasedModel, releasedModel,
                        ...(recoverWithPicker ? [unavailableModel] : [])]);
                    expect(vendorPrompts.slice(2)).toEqual(['First held prompt', 'Second held prompt',
                        ...(recoverWithPicker ? ['Keep the model chosen for this prompt'] : [])]);
                    return;
                }
                const firstFollowup = Promise.withResolvers<void>();
                holdFollowupResponse = () => firstFollowup.promise;
                try {
                    await expectPending('Continue with the chosen cloud model');
                    await vi.waitFor(() => expect(sentModels).toEqual([chosenModel, chosenModel]));
                    await expectPending('Queue with the current model', { requestedAction: { v: 1, kind: 'enqueue' } });
                    await selectModel(nextModel);
                    expect(sentModels).toEqual([chosenModel, chosenModel]);
                } finally {
                    holdFollowupResponse = undefined;
                    firstFollowup.resolve();
                }
                await waitForTurns(3);
                expect(sentModels).toEqual([chosenModel, chosenModel, nextModel]);

                const changedModelInput = await expectPending('Use the changed picker model', {
                    displayText: 'Continue on the newly selected model',
                });
                await waitForTurns(4);
                expect(sentModels.at(-1)).toBe(nextModel);
                expect(await db.sessionMessage.findFirst({ where: { sessionId, localId: changedModelInput } })).toMatchObject({
                    content: { t: 'plain', v: { meta: { displayText: 'Continue on the newly selected model' } } },
                });

                await selectModel('default');
                await expectPending('Use the vendor default');
                await waitForTurns(5);
                expect(sentModels.at(-1)).toBeNull();

                await selectModel(nextModel);
                await publisher.close();
                publisher = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
                await reopen();
                await expectPending('Continue after reopening on a restarted Home');
                await waitForTurns(6);
                const structured = await submit('Review @notes.md', {
                    metaOverrides: { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: {
                        v: 1, mentions: [{ kind: 'happier.file', ref: 'file:notes.md', token: '@notes.md', label: 'notes.md' }],
                    } },
                });
                expect(structured, JSON.stringify(structured)).toMatchObject({
                    persistence: 'none', errorCode: 'unsupported_operation',
                    errorMessage: expect.stringContaining('structured commands or references'),
                });
                expect(sentModels).toEqual([chosenModel, chosenModel, nextModel, nextModel, null, nextModel]);

                const { guestMode } = provider;
                if (!guestMode) return;
                const guestSecret = randomBytes(32);
                const guestKey = resolveAccountContentSecretKey({ type: 'legacy', secret: guestSecret });
                const guest = await db.account.create({ data: {
                    encryptionMode: guestMode,
                    ...(guestMode === 'e2ee' ? createSignedAccountContentBinding(
                        nacl.box.keyPair.fromSecretKey(guestKey).publicKey, nacl.sign.keyPair.fromSeed(guestSecret)) : {}),
                } });
                if (guestMode === 'e2ee') await enrollE2eeFixtureAccount(guest.id, guestSecret);
                await db.sessionGrant.create({ data: { sessionId, principalKind: 'account', createdByAccountId: accountId,
                    accountId: guest.id, accessLevel: 'edit', canApprovePermissions: true } });
                const guestToken = await createAccountTokenForTests(guest.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
                const guestCredentials = guestMode === 'e2ee'
                    ? { token: guestToken, secret: encodeBase64(guestSecret, 'base64url') } : { token: guestToken };
                await device?.dispose();
                await homes.addHome({ name: 'Cloud Home', serverUrl: homeOrigin, serverIdentityId: homeId,
                    accountId: guest.id, credentials: guestCredentials, accountEncryptionMode: guestMode });
                device = await restoreDevice(guest.id, guestCredentials);
                const guestAccount = await captureLazyActionAccountContext(device.serverId);
                try {
                    expect(guestAccount.accountId).toBe(guest.id);
                    const guestSession = await readSession(guestAccount);
                    expect(guestSession?.access).toMatchObject({ role: 'recipient', level: 'edit' });
                    if (!guestSession) throw new Error('Expected the shared Home Session in the guest App');
                    storage.getState().applySessions([guestSession]);
                    const guestSend = await submitUiSessionMessage(createSyncBackedSubmitPort(), {
                        sessionId, session: guestSession, text: 'Guest message from the App', configuredMode: 'server_pending',
                        forceImmediate: true, resumeCapabilityOptions: {}, serverId: guestAccount.serverId,
                        accountLifetime: guestAccount.accountLifetime,
                    });
                    expect(guestSend, JSON.stringify(guestSend)).toMatchObject({ persistence: 'pending' });
                    await waitForTurns(7);
                    expect.soft(sentModels.at(-1)).toBe(nextModel);

                    const explicitInput = {
                        sessionId, localId: randomUUID(), message: 'Guest requests a different model',
                        modelSelection: { v: 1, updatedAt: 0, ref: {
                            agentTargetKey: buildBackendTargetKeyV2(input.agentTarget), modelId: chosenModel, providerConnectionId: null,
                        } },
                    } satisfies SessionMessageSendAuthoredInput;
                    const explicit = await executeAccountHomeCloudAction({
                        account: guestAccount, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, requestId: randomUUID(),
                        sessionEncryptionMode: 'plain', input: explicitInput, context: { surface: 'ui', authority: 'present_user' },
                    });
                    expect(explicit, JSON.stringify(explicit)).toMatchObject({ ok: true });
                    await vi.waitFor(async () => {
                        const response = await app.inject({
                            method: 'GET', url: `/v2/sessions/${sessionId}/pending`,
                            headers: { authorization: 'Bearer ' + guestToken },
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        expect(response.json()).toMatchObject({ pending: [{
                            localId: explicitInput.localId,
                            deliveryStatus: { status: 'blocked', runtimeIssueV1: { code: SESSION_MODEL_CHOICE_BY_OWNER_V1 } },
                        }] });
                    });
                    expect(sentModels).toHaveLength(7);
                } finally {
                    guestAccount.dispose();
                }
                return;
            }
            if (provider.retry === 'allow') {
                await publisher.close();
                publisher = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
                await inTx(tx => withdrawHomeCloudCredentialCopiesInTx(tx, { ownerAccountId: accountId, ref }));
                const pendingUrl = `/v2/sessions/${sessionId}/pending`;
                const localIds = [randomUUID(), randomUUID()];
                for (const [index, localId] of localIds.entries()) {
                    const input = { sessionId, localId, message: `Held follow-up ${index}` };
                    const sent = await executeAccountHomeCloudAction({
                        account, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, requestId: randomUUID(),
                        sessionEncryptionMode: 'plain', input,
                        context: { surface: 'ui', authority: 'present_user' },
                    });
                    expect(sent).toMatchObject({ ok: true });
                }
                await vi.waitFor(async () => {
                    const rows = await db.sessionPendingMessage.findMany({ where: { sessionId, localId: { in: localIds } },
                        orderBy: { position: 'asc' }, select: { localId: true, deliveryState: true, deliveryFailure: true } });
                    expect(rows).toEqual(localIds.map(localId => ({ localId, deliveryState: 'blocked',
                        deliveryFailure: expect.objectContaining({ code: 'cloud_credential_missing' }) })));
                });
                expect(await allow()).toMatchObject({ ok: true });
                refuseFollowup = false;
                const { sync } = await import('../../../../../ui/sources/sync/sync');
                const { releaseHomeCloudCredentialBlockedPending } = await import(
                    '../../../../../ui/sources/sync/domains/session/input/releaseHomeCloudCredentialBlockedPending');
                const wake = vi.fn(async () => {
                    const input = { sessionId, intent: 'resume' };
                    const opened = await executeAccountHomeCloudAction({
                        account, actionId: SESSION_OPEN_ACTION_ID_V1, requestId: randomUUID(),
                        sessionEncryptionMode: 'plain', input,
                        context: { surface: 'ui', authority: 'present_user' },
                    });
                    expect(opened).toMatchObject({ ok: true, result: { ok: true } });
                });
                const requeued: string[] = [];
                await releaseHomeCloudCredentialBlockedPending({
                    localIds, isCurrent: () => account.accountLifetime.isCurrent(), wake,
                    requeue: async localId => {
                        requeued.push(localId);
                        const url = `${pendingUrl}/${localId}`;
                        if (localId === localIds[0]) {
                            const removed = await app.inject({ method: 'DELETE', url, headers });
                            expect(removed.statusCode, removed.body).toBe(200);
                        }
                        await sync.updatePendingRequestedAction(sessionId, localId, { v: 1, kind: 'enqueue' }, {
                            serverId: account.serverId, accountLifetime: account.accountLifetime,
                        });
                    },
                });
                expect(requeued).toEqual(localIds);
                expect(wake).toHaveBeenCalledTimes(1);
                expect(refusals).toContainEqual(expect.stringMatching(/\/action (404|409) /));
                await vi.waitFor(async () => {
                    const messages = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                    expect(JSON.stringify(messages)).toContain('Recovered reply');
                    expect(JSON.stringify(messages)).toContain('Held follow-up 1');
                    expect(JSON.stringify(messages)).not.toContain('Held follow-up 0');
                });
                expect(requests.filter(({ method, path }) => method === 'POST' && path === followupPath)).toHaveLength(1);
            } else if (provider.retry) {
                const localId = randomUUID();
                const text = 'Retry this held follow-up';
                const input = { sessionId, message: text, localId };
                const submitted = await executeAccountHomeCloudAction({
                    account, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                    requestId: randomUUID(), sessionEncryptionMode: 'plain',
                    input,
                    context: { surface: 'ui', authority: 'present_user' },
                });
                expect(submitted, refusals.join(', ')).toMatchObject({ ok: true });
                const pendingUrl = `/v2/sessions/${sessionId}/pending`;
                await vi.waitFor(async () => {
                    const response = await app.inject({ method: 'GET', url: pendingUrl, headers });
                    expect(response.json().pending).toContainEqual(expect.objectContaining({ localId, deliveryStatus: expect.objectContaining({ status: 'blocked' }) }));
                });
                if (provider.replaceKey) {
                    const listConsent = async (target = ref) => SharedHostedCredentialListOutputV1Schema.parse(await executeHomeAction({
                        actionId: SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1, input: { purpose: 'cloud_session', ref: target },
                        context: { surface: 'ui', authority: 'present_user' },
                    }));
                    const before = await listConsent();
                    expect(before).toMatchObject({ cloudSelection: 'ready', resources: [{ resourceId: expect.any(String) }] });
                    const replacement = 'synthetic-rotated-cursor-key';
                    const saved = await createUiConnectedServiceAction(account)({
                        actionId: CONNECTED_SERVICES_SAVE_CREDENTIALS_ACTION_ID_V1,
                        input: { account: ref, modeId: 'api-key', fields: { token: replacement },
                            expectedCredentialRevision: snapshot.credentialRevision },
                        context: { surface: 'ui', authority: 'present_user' },
                    });
                    expect(saved, refusals.join(', ')).toMatchObject({ account: ref });
                    authorization = `Basic ${Buffer.from(`${replacement}:`).toString('base64')}`;
                    expect(await listConsent()).toMatchObject({ cloudSelection: 'ready',
                        resources: [{ resourceId: before.resources[0].resourceId }] });
                    expect(await listConsent({ ...ref, accountId: randomUUID() })).toMatchObject({ resources: [] });
                }
                if (provider.retry === 'restarted' || provider.retry === 'racing-wake') {
                    await publisher.close();
                    publisher = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
                }
                const projected = await app.inject({ method: 'GET', url: `/v2/sessions/${sessionId}`,
                    headers: { ...headers, 'x-happier-account-stored-content-protocol': '4' } });
                expect(projected.json().session).toMatchObject({ active: provider.retry === 'active', runtimePlacement: { kind: 'home' } });

                if (provider.retry === 'racing-wake') {
                    const pressSendNow = () => app.inject({
                        method: 'PATCH', url: `${pendingUrl}/${localId}/action`, headers,
                        payload: { requestedAction: { v: 1, kind: 'send_now' } },
                    });

                    await inTx(tx => withdrawHomeCloudCredentialCopiesInTx(tx, { ownerAccountId: accountId, ref }));
                    const beforeRefusal = log.mock.calls.length;
                    const reportedWakeRefusal = (from: number) => log.mock.calls.slice(from).some(([entry, message]) =>
                        message === 'Unexpected HTTP request error' && typeof entry === 'object'
                        && entry !== null && 'module' in entry && entry.module === 'fastify-error'
                        && 'method' in entry && entry.method === 'PATCH');
                    expect((await pressSendNow()).statusCode).toBe(200);
                    await vi.waitFor(async () => {
                        expect(reportedWakeRefusal(beforeRefusal)).toBe(true);
                        const response = await app.inject({ method: 'GET', url: pendingUrl, headers });
                        expect(response.statusCode).toBe(200);
                        expect(response.json().pending).toContainEqual(expect.objectContaining({
                            localId, deliveryStatus: expect.objectContaining({
                                status: 'blocked', reason: 'provider_rejected_before_acceptance',
                                runtimeIssueV1: expect.objectContaining({ code: 'cloud_credential_missing' }),
                            }),
                        }));
                    });

                    let winnerActive: boolean | undefined;
                    let loserActive: boolean | undefined;
                    const resumeWinner = Promise.withResolvers<void>();
                    const resumeLoser = Promise.withResolvers<void>();
                    let vendorReached = false;
                    const accept = Promise.withResolvers<void>();
                    let wakeReads = 0;
                    const findUnique = db.session.findUnique.bind(db.session);
                    const readSession = vi.spyOn(db.session, 'findUnique').mockImplementation(args => {
                        const query = findUnique(args);
                        if (args.where.id !== sessionId || args.where.accountId !== accountId
                            || !args.select?.latestTurnStatus || !args.select.ownerMetadata || !args.select.active) return query;
                        const holdWinner = ++wakeReads === 1;
                        // With the winner parked, the loser's third read captures inactivity after its credential refusal.
                        const holdLoser = wakeReads === 4;
                        if (!holdWinner && !holdLoser) return query;
                        return new Proxy(query, {
                            get(target, property, receiver) {
                                if (property !== 'then') return Reflect.get(target, property, receiver);
                                return (...callbacks: Parameters<typeof query.then>) => query.then(async row => {
                                    if (holdWinner) {
                                        winnerActive = row?.active;
                                        await resumeWinner.promise;
                                    } else {
                                        loserActive = row?.active;
                                        await resumeLoser.promise;
                                    }
                                    return row;
                                }).then(...callbacks);
                            },
                        });
                    });
                    holdFollowupResponse = async () => {
                        vendorReached = true;
                        await accept.promise;
                    };
                    const beforeRace = requests.filter(({ method, path }) => method === 'POST' && path === followupPath).length;
                    const beforeLosingReport = log.mock.calls.length;
                    try {
                        expect((await pressSendNow()).statusCode).toBe(200);
                        await vi.waitFor(() => expect(winnerActive).toBe(false));
                        const losingPress = await pressSendNow();
                        expect(losingPress.statusCode).toBe(200);
                        await vi.waitFor(() => expect(loserActive).toBe(false));

                        expect(await allow()).toMatchObject({ ok: true });
                        refuseFollowup = false;
                        resumeWinner.resolve();
                        await vi.waitFor(() => expect(vendorReached).toBe(true));
                        resumeLoser.resolve();
                        await vi.waitFor(() => expect(reportedWakeRefusal(beforeLosingReport)).toBe(true));

                        const retry = await pressSendNow();
                        accept.resolve();
                        await vi.waitFor(async () => {
                            const messages = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                            expect(JSON.stringify(messages)).toContain('Recovered reply');
                        });
                        expect(requests.filter(({ method, path }) => method === 'POST' && path === followupPath))
                            .toHaveLength(beforeRace + 1);
                        expect(retry.statusCode).toBe(409);
                        expect(retry.json()).toEqual({ error: 'action-conflict' });
                    } finally {
                        resumeWinner.resolve();
                        resumeLoser.resolve();
                        accept.resolve();
                        readSession.mockRestore();
                    }
                    return;
                }

                refuseFollowup = false;
                const { sync } = await import('../../../../../ui/sources/sync/sync');
                const retry = () => sync.sendPendingMessageNow(sessionId, {
                    localId, text, createdAt: 0,
                    rawRecord: { role: 'user', content: { type: 'text', text } },
                }, { serverId: account.serverId, accountLifetime: account.accountLifetime });
                const attempts = await Promise.allSettled([retry(), retry()]);
                expect(attempts).toContainEqual({ status: 'fulfilled', value: { type: 'retry_scheduled' } });
                for (const attempt of attempts) {
                    if (attempt.status === 'rejected') {
                        expect(['already-sent', 'action-conflict']).toContain(attempt.reason?.code);
                    }
                }
                await vi.waitFor(async () => {
                    const messages = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                    expect(JSON.stringify(messages)).toContain('Recovered reply');
                });
                expect(requests.filter(({ method, path }) => method === 'POST' && path === followupPath)).toHaveLength(2);
            }
        } finally {
            account.dispose();
        }
    } finally {
        burst.resolve();
        terminal.resolve();
        try {
            await device?.dispose();
            await publisher.close();
            await app.close();
            await homes.reset();
        } finally {
            materialization?.mockRestore();
            admission?.mockRestore();
            nativeSession?.mockRestore();
            livePublications.mockRestore();
            fetchVendor.mockRestore();
            debug.mockRestore();
            warn.mockRestore();
            log.mockRestore();
            await home.close();
        }
    }
}, 90_000);
