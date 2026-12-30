import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { QualifiedConnectedAccountMaterialError } from '@happier-dev/cli-common/connectedAccounts/materialError';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createRunnerDaemonPluginServicesHost, projectRunnerDaemonPluginServiceOperationFailure } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { AgentRuntimeDaemonServiceRequestV1Schema, AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { RunnerDaemonPluginServiceOperationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { dispatchCurrentRunnerDaemonPluginService } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { createCloudTranscriptObservation } from '@happier-dev/agent-session-host/cloudTranscriptObservation';
import { expect, it, vi } from 'vitest';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { cursorPortableAccountRuntime } from '../../../../../../packages/plugins/cursor/src/connectedAccounts/portableRuntime';
import { createStablePluginConnectedAccountsHost } from '../invocation/services/connectedAccounts';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { CURSOR_CLOUD_ACCOUNT_SERVICE, CURSOR_CLOUD_SESSION_PURPOSE } from '../../../../../../packages/plugins/cursor/src/agent/cloudIdentity';
import { CURSOR_CLOUD_ORIGIN } from '../../../../../../packages/plugins/cursor/src/agent/connectedAccount';
import { PLUGIN_MANIFEST as cursorManifest } from '../../../../../../packages/plugins/cursor/src/manifest';
import { createCursorAgentRuntime } from '../../../../../../packages/plugins/cursor/src/agent/runtime/engine';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import type { ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { cloudflareConnectedAccountRuntime } from '../../../../../../packages/plugins/deploy-cloudflare/src/connectedAccounts/runtime';
import { PluginAgentContributionV2Schema, PluginConnectedAccountDescriptorContributionV2Schema, type QualifiedConnectedAccountGroupV4, type QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import { createPluginInvocationServiceBinding } from '../invocation/services/factory';
import { createUnavailablePluginServices } from '../invocation/services/unavailable';
import { createStablePluginHttpHost } from './service';
import type { PluginInvocationServiceBinding } from '../invocation/services/types';
import { createConnectedAccountPluginHttpPurposeHost } from './connectedAccountPurpose';
import { logger } from '@/ui/logger';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

it.each(['owner', 'origin', 'method', 'stream-withdrawal', 'stream-materialization-failure', 'invocation-withdrawal', 'cloudflare-expiry',
    'cancelled-seed', 'cancelled-fragment', 'cancelled-stream-seed', 'cancelled-stream-fragment',
    'request-failure', 'stream-request-failure', 'request-dispatcher-failure',
    'authored-request-failure', 'authored-stream-failure',
    'cursor-first-refused', 'cursor-follow-up-refused', 'cursor-response-lost', 'cursor-read-refused', 'cursor-computer-read-recovery',
    'cursor-computer-key-removed', 'cursor-shared-account-read-recovery'] as const)('keeps issued credential custody at the HTTP owner (%s)', async scenario => {
    const cursor = scenario.startsWith('cursor-');
    const purpose = cursor ? CURSOR_CLOUD_SESSION_PURPOSE : { consumer: { pluginId: 'acme.purpose', localId: 'read' }, purpose: 'read-api' };
    const { consumer } = purpose;
    const { pluginId } = consumer;
    const service = cursor ? CURSOR_CLOUD_ACCOUNT_SERVICE : { pluginId, localId: 'platform' };
    const account = { service, accountId: 'recorded-linker' };
    const origin = cursor ? CURSOR_CLOUD_ORIGIN
        : scenario === 'cloudflare-expiry' ? 'https://api.cloudflare.com' : 'https://api.example.test';
    const replacementSecret = 'replacement-cursor-boundary-key';
    let replacementSaved = false;
    let keyRemoved = false;
    let missingReads = 0;
    const secret = 'private-"credential\\value';
    const revision = 'csr_abcdefghijklmnopqrstuv';
    const profile: QualifiedConnectedAccountProfileV4 = { ref: account, status: 'connected',
        authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: revision,
        configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null,
        displayName: 'Recorded linker', scopes: [] };
    const unexpected = async (): Promise<never> => { throw new Error('No selection or inventory writes'); };
    const acquisitionFailure = new Error('Synthetic acquisition failure');
    // The host answers an unclassified adapter failure with a code and a cause, never with the adapter's own words.
    const reportedAcquisitionFailure = { code: 'action_failed', message: 'Connected Account materialization failed',
        data: { failureCause: { phase: 'connected_accounts.materialize', errorCode: 'action_failed' } } };
    let acquisitions = 0;
    let sends = 0;
    let available = true;
    const invalidations = new Set<() => void>();
    const owner = createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [{ purpose, target: { kind: 'account', account } }] }),
            update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected,
        resolveTarget: createPurposeTargetResolver({ available: true,
            resolveService: async () => ({ service, authentication: { defaultModeId: 'token', modes: [{
                id: 'token', kind: 'manual', outcomeReconciliation: 'none',
                fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
            }] } }), listAccounts: async () => available ? [profile] : [],
        }),
        resolveCredentialRevision: async () => revision,
        materializeAccount: async ({ request, credentialRevisionBasis }) => {
            acquisitions++;
            if (scenario === 'stream-materialization-failure' || scenario === 'cancelled-fragment'
                || scenario === 'cancelled-stream-fragment') throw acquisitionFailure;
            expect(request).toEqual({ kind: 'httpHeaders', origin: origin, headerNames: ['authorization'] });
            if (keyRemoved) {
                missingReads += 1;
                throw new QualifiedConnectedAccountMaterialError('credential_snapshot_unavailable', 'Connected-account credential snapshot is unavailable');
            }
            credentialRevisionBasis?.captureCredentialRevision(revision);
            if (scenario === 'cloudflare-expiry') {
                return cloudflareConnectedAccountRuntime.materialize(
                    request,
                    {
                        plugin: { id: service.pluginId, version: '1.0.0' },
                        contribution: { id: service.localId, qualifiedId: `${service.pluginId}/${service.localId}` },
                        surface: 'cli', invokedAtMs: Date.now(), account,
                        signal: new AbortController().signal,
                        configuration: { target: { kind: 'account', account, modeId: 'oauth' }, revision: 'configuration-1', values: {},
                            getSecret: async () => null },
                        credentials: { get: async key => key === 'token' ? 'synthetic-cloudflare-access-token' : String(2_000) },
                        // This read-only provider callback has only the external HTTP boundary; other services are unreachable.
                        services: { http: createPluginHttpFixture({ request: unexpected }) } as ConnectedAccountReadContext['services'],
                    },
                );
            }
            return { kind: 'httpHeaders', headers: { authorization: `Bearer ${replacementSaved ? replacementSecret : secret}` } };
        }, projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
        subscribeInvalidations(listener) {
            invalidations.add(listener);
            return { dispose() { invalidations.delete(listener); } };
        },
    });
    const host = createConnectedAccountPluginHttpPurposeHost(owner, { registerRawForRedaction() {
        // Publication to the log-redaction boundary occurs after materialization's
        // final owner check, but before this HTTP adapter receives the credential.
        if (scenario === 'stream-withdrawal' && available) {
            available = false;
            for (const listener of invalidations) listener();
        }
    } });
    const invocationAbort = new AbortController();
    const seed = { plugin: { id: pluginId, version: '1.0.0' }, contribution: { id: consumer.localId, qualifiedId: cursor ? `${pluginId}/${consumer.localId}` : `${pluginId}/actions/read` },
        occurrenceId: 'purpose-occurrence', correlationId: 'purpose-operation', surface: cursor ? 'agent' as const : 'cli' as const,
        signal: invocationAbort.signal, isOccurrenceCurrent: () => true };
    const base = createPluginInvocationServiceBinding(seed.occurrenceId, 'purpose');
    const serviceBinding: PluginInvocationServiceBinding = { ...base,
        connectedAccountScopes: [{ purpose: purpose.purpose, serviceRefs: [service], operations: ['use'], materializationKinds: ['httpHeaders'] }],
    };
    if (cursor) {
        const agentId = 'bc-00000000-0000-0000-0000-000000000001';
        const firstPath = '/v1/agents';
        const followUpPath = `${firstPath}/${agentId}/runs`;
        const followUp = scenario === 'cursor-follow-up-refused';
        const lost = scenario === 'cursor-response-lost';
        const computer = scenario === 'cursor-computer-read-recovery';
        const removesKey = scenario === 'cursor-computer-key-removed';
        const sharesAccount = scenario === 'cursor-shared-account-read-recovery';
        const readsCursor = computer || removesKey || sharesAccount || scenario === 'cursor-read-refused';
        const otherAgentId = 'bc-00000000-0000-0000-0000-000000000002';
        const refusedReadPath = `${firstPath}/${otherAgentId}/runs/older-run`;
        const refusedPath = readsCursor ? null : followUp ? followUpPath : firstPath;
        let runReadStatus = 200;
        const scheduledResponses: number[] = [];
        const automaticReads: number[] = [];
        const submissions: { path: string; authorization: string | null }[] = [];
        const replacementRequests: { path: string; usesReplacement: boolean }[] = [];
        let recoveredAfterReopen = false;
        const vendorRequests: string[] = [];
        const adapter = createFetchPluginHttpRuntime(async (url, init) => {
            const path = new URL(url).pathname;
            vendorRequests.push(path);
            if (sharesAccount && !replacementSaved && (path === refusedReadPath || path === followUpPath + '/run-one')) {
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${secret}`);
                return Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 });
            }
            if (sharesAccount && path === refusedReadPath) return Response.json({ id: 'older-run', agentId: otherAgentId, status: 'RUNNING' });
            if (replacementSaved) {
                replacementRequests.push({ path, usesReplacement: new Headers(init?.headers).get('authorization') === `Bearer ${replacementSecret}` });
                if (path === followUpPath + '/run-two/cancel') return Response.json({ id: 'run-two' }, { status: 202 });
                if (path === followUpPath + '/run-two') return Response.json({
                    id: 'run-two', agentId, ...(recoveredAfterReopen ? { status: 'FINISHED', result: 'Reply after reopening' } : { status: 'RUNNING' }),
                });
            }
            if (init?.method === 'POST') {
                submissions.push({ path, authorization: new Headers(init.headers).get('authorization') });
                if (path === refusedPath) {
                    if (lost) throw new TypeError('Connection lost after dispatch');
                    return Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 });
                }
                return Response.json({ agent: { id: agentId }, run: { id: replacementSaved ? 'run-two' : 'run-one', agentId, status: 'CREATING' } });
            }
            if (path === '/v1/environments/saved-one') return Response.json({ id: 'saved-one', name: 'Named environment' });
            if (readsCursor && path === followUpPath + '/run-one') {
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${replacementSaved ? replacementSecret : secret}`);
                const status = scheduledResponses.shift();
                if (status !== undefined) automaticReads.push(status);
                if (status === 200) return Response.json({
                    id: 'run-one', agentId, status: 'FINISHED', result: 'Recovered reply',
                });
                return Response.json({ id: 'run-one', agentId, status: 'RUNNING' }, { status: status ?? runReadStatus });
            }
            if (sharesAccount && path === refusedReadPath + '/stream') {
                return new Response(new ReadableStream<Uint8Array>(), { headers: { 'content-type': 'text/event-stream' } });
            }
            if (path.endsWith('/stream')) return new Response(
                readsCursor ? '' : 'event: result\ndata: {"runId":"run-one","status":"FINISHED","text":"First reply"}\n\n',
                { headers: { 'content-type': 'text/event-stream' } },
            );
            if (path.endsWith('/usage')) return Response.json({ runs: [] });
            throw new Error(`Unexpected Cursor Cloud request ${path}`);
        });
        const unavailable = createUnavailablePluginServices();
        const connectedAccounts = createStablePluginConnectedAccountsHost(owner).bind(seed, serviceBinding.connectedAccountScopes ?? []);
        const localServices = { ...unavailable,
            availability: (id: Parameters<typeof unavailable.availability>[0]) => id === 'http' || id === 'connectedAccounts'
                ? { status: 'available' as const } : unavailable.availability(id),
            connectedAccounts,
            http: createStablePluginHttpHost({ adapter, purposeHost: host }).bind(seed, serviceBinding) };
        const agent = PluginAgentContributionV2Schema.parse(cursorManifest.contributes.agents?.find(agent => agent.id === consumer.localId));
        const runSession = async (services: typeof localServices) => {
            const fixture = createAcpSessionRuntimeContextFixture({ agent, pluginId, sessionId: 'session',
                directory: '/fixture', signal: seed.signal, services,
                protocols: { acp: { open: unexpected, openExecutionRunConversationV1: unexpected } } });
            const runtime = createCursorAgentRuntime({ plugin: fixture.context.plugin, agent, signal: seed.signal });
            try {
                const descriptor = runtime.sessions.resolveCloudSourceDescriptor({ kind: 'environment', selection: { savedEnvironmentId: 'saved-one' } });
                if (!descriptor) throw new Error('Expected a Cursor cloud runtime descriptor');
                const session = await runtime.sessions.open({ kind: 'create', sessionId: 'session', cwd: '/fixture',
                    runtimeDescriptorV1: descriptor, connectedAccounts: [{ purpose: purpose.purpose, account }] }, fixture.context);
                try {
                    const events: AgentSessionRuntimeEvent[] = [];
                    session.watch(event => events.push(event));
                    const send = (id: string) => session.send({ inputIds: [id], input: { text: 'Prompt' }, delivery: { kind: 'newTurn', turnId: id } });
                    if (readsCursor) {
                        await expect(send('tested')).resolves.toEqual({ status: 'admitted' });
                        if (!session.readCloudTranscript) throw new Error('Expected a Cursor cloud transcript reader');
                        const read = session.readCloudTranscript.bind(session, { after: null, signal: seed.signal });
                        const progress = () => events.filter(event => event.kind === 'turn-progress').at(-1);

                        if (removesKey) {
                            const receipt = events.find(event => event.kind === 'turn-start');
                            expect(receipt).toMatchObject({ turnId: 'tested', agentTurnId: 'run-one' });
                            if (!receipt || !receipt.agentTurnId) throw new Error('Expected the retained Cursor turn');
                            await session.dispose();
                            keyRemoved = true;
                            events.length = 0;
                            const reopened = await runtime.sessions.open({ kind: 'resume', sessionId: 'session', cwd: '/fixture',
                                providerSessionId: agentId, runtimeDescriptorV1: runtime.sessions.resolveCloudSourceDescriptor({
                                    kind: 'resume', providerSessionId: agentId,
                                })!, connectedAccounts: [{ purpose: purpose.purpose, account }],
                            }, fixture.context);
                            const turn = new AbortController();
                            let follow: Promise<void> | undefined;
                            try {
                                if (!reopened.readCloudTranscript || !reopened.takeUpCloudTurn) throw new Error('Expected Cursor recovery');
                                const reportFailure = vi.fn();
                                const observation = createCloudTranscriptObservation({
                                    lifetime: seed.signal, committedLocalIds: new Set(),
                                    readCloudTranscript: reopened.readCloudTranscript.bind(reopened),
                                    readTurns: async () => ({ latestTurnId: receipt.turnId, turns: [{
                                        ...receipt, status: 'in_progress' as const,
                                    }] }),
                                    async projectReplayEvent() { return true; },
                                    observeTerminalTurn() {},
                                });
                                reopened.watch(event => {
                                    events.push(event);
                                    if (event.kind === 'turn-start') follow = observation.followTurn(30, turn.signal, reportFailure);
                                });
                                const requestCount = vendorRequests.length;
                                // The reopened Computer Session hands its stored receipt to this owner on subscription.
                                reopened.takeUpCloudTurn({ turnId: receipt.turnId, agentTurnId: receipt.agentTurnId });
                                await vi.waitFor(() => expect(progress()).toMatchObject({
                                    turnId: 'tested', retry: { reason: 'authentication_required' },
                                }), { timeout: 1_500, interval: 10 });
                                // The reopened stream and its trailing GET each try once. The follower must also retry.
                                await vi.waitFor(() => expect(missingReads).toBeGreaterThanOrEqual(4), { timeout: 1_500, interval: 10 });
                                expect(vendorRequests).toHaveLength(requestCount);
                                expect(events.filter(event => event.kind === 'turn-progress' && event.retry)).toHaveLength(1);
                                keyRemoved = false;
                                replacementSaved = true;
                                scheduledResponses.push(200);
                                await vi.waitFor(() => {
                                    expect(events).toContainEqual(expect.objectContaining({
                                        kind: 'transcript-message-committed', role: 'assistant', text: 'Recovered reply',
                                    }));
                                    expect(progress()).not.toHaveProperty('retry');
                                }, { timeout: 1_500, interval: 15 });
                                expect(replacementRequests).toContainEqual({ path: followUpPath + '/run-one', usesReplacement: true });
                                expect(reportFailure).not.toHaveBeenCalled();
                                expect(submissions).toEqual([{ path: firstPath, authorization: `Bearer ${secret}` }]);
                            } finally {
                                turn.abort();
                                await follow;
                                await reopened.dispose();
                            }
                            return;
                        }

                        if (sharesAccount) {
                            const otherFixture = createAcpSessionRuntimeContextFixture({ agent, pluginId, sessionId: 'other-session',
                                directory: '/fixture', signal: seed.signal, services,
                                protocols: { acp: { open: unexpected, openExecutionRunConversationV1: unexpected } } });
                            const other = await runtime.sessions.open({ kind: 'resume', sessionId: 'other-session', cwd: '/fixture',
                                providerSessionId: otherAgentId, runtimeDescriptorV1: runtime.sessions.resolveCloudSourceDescriptor({
                                    kind: 'resume', providerSessionId: otherAgentId,
                                })!, connectedAccounts: [{ purpose: purpose.purpose, account }],
                            }, otherFixture.context);
                            const store = new DatabaseSync(':memory:');
                            store.exec('CREATE TABLE reply (id TEXT PRIMARY KEY, text TEXT NOT NULL)');
                            const writeReply = store.prepare('INSERT INTO reply (id, text) VALUES (?, ?)');
                            const refusedTurn = new AbortController();
                            try {
                                if (!other.takeUpCloudTurn || !other.readCloudTranscript) throw new Error('Expected a Cursor cloud turn reader');
                                other.takeUpCloudTurn({ turnId: 'older-turn', agentTurnId: 'older-run' });
                                const makeObservation = (readCloudTranscript: NonNullable<typeof session.readCloudTranscript>) =>
                                    createCloudTranscriptObservation({
                                        lifetime: seed.signal, accountKey: `${service.pluginId}/${service.localId}:${account.accountId}`,
                                        committedLocalIds: new Set(), readCloudTranscript,
                                        async projectReplayEvent() { return true; },
                                        observeTerminalTurn() {},
                                    });
                                const refused = makeObservation(other.readCloudTranscript.bind(other));
                                const receiving = makeObservation(session.readCloudTranscript.bind(session));
                                const reportFailure = vi.fn();
                                const follow = refused.followTurn(160, refusedTurn.signal, reportFailure);
                                let receive: Promise<void> | undefined;
                                const vendorReads = () => vendorRequests.filter(path => path === refusedReadPath || path === followUpPath + '/run-one');
                                try {
                                    await vi.waitFor(() => expect(vendorReads()).toContain(refusedReadPath), { timeout: 1_500, interval: 5 });
                                    const beforePause = vendorReads().length;
                                    receive = receiving.followTurn(15, refusedTurn.signal, reportFailure);
                                    // The second follower's first read would fall inside the pause set by the first 401.
                                    await new Promise(resolve => setTimeout(resolve, 70));
                                    expect(vendorReads()).toHaveLength(beforePause);
                                    keyRemoved = true;
                                    const requestCount = vendorRequests.length;
                                    await vi.waitFor(() => expect(progress()).toMatchObject({
                                        turnId: 'tested', retry: { reason: 'authentication_required' },
                                    }), { timeout: 1_500, interval: 10 });
                                    expect(vendorRequests).toHaveLength(requestCount);
                                    session.watch(event => {
                                        if (event.kind === 'transcript-message-committed' && event.role === 'assistant') {
                                            writeReply.run(event.messageId, event.text);
                                        }
                                    });
                                    replacementSaved = true;
                                    scheduledResponses.push(200);
                                    keyRemoved = false;
                                    await vi.waitFor(() => expect(store.prepare('SELECT id FROM reply').all()).toEqual([{ id: 'run-one' }]),
                                        { timeout: 2_000, interval: 10 });
                                    expect(replacementRequests).toContainEqual({ path: followUpPath + '/run-one', usesReplacement: true });
                                    expect(store.prepare('SELECT id, text FROM reply').all()).toEqual([{
                                        id: 'run-one', text: 'Recovered reply',
                                    }]);
                                    expect(reportFailure).not.toHaveBeenCalled();
                                    expect(submissions).toEqual([{ path: firstPath, authorization: `Bearer ${secret}` }]);
                                } finally {
                                    refusedTurn.abort();
                                    await Promise.all([follow, receive]);
                                }
                            } finally {
                                try { await other.dispose(); }
                                finally {
                                    store.close();
                                    await otherFixture.dispose();
                                }
                            }
                            return;
                        }

                        if (computer) {
                            scheduledResponses.push(503, 401, 200);
                            const turn = new AbortController();
                            const reportFailure = vi.fn();
                            const observation = createCloudTranscriptObservation({
                                lifetime: seed.signal, committedLocalIds: new Set(),
                                readCloudTranscript: session.readCloudTranscript.bind(session),
                                async projectReplayEvent() { return true; },
                                observeTerminalTurn() {},
                            });
                            const follow = observation.followTurn(15, turn.signal, reportFailure);
                            try {
                                await vi.waitFor(() => {
                                    expect(events.flatMap(event => event.kind === 'turn-progress' && event.retry ? [event.retry.reason] : []))
                                        .toEqual(['server_error', 'authentication_required']);
                                    expect(automaticReads).toEqual([503, 401, 200]);
                                    expect(progress()).not.toHaveProperty('retry');
                                    expect(events).toContainEqual(expect.objectContaining({
                                        kind: 'transcript-message-committed', role: 'assistant', text: 'Recovered reply',
                                    }));
                                    expect(events).toContainEqual(expect.objectContaining({
                                        kind: 'turn-complete', turnId: 'tested',
                                    }));
                                }, { timeout: 1_500, interval: 15 });
                                expect(reportFailure).not.toHaveBeenCalled();
                                expect(submissions).toEqual([{ path: firstPath, authorization: `Bearer ${secret}` }]);
                            } finally {
                                turn.abort();
                                await follow;
                            }

                            replacementSaved = true;
                            await expect(send('second')).resolves.toEqual({ status: 'admitted' });
                            if (!session.cancel) throw new Error('Expected the cloud Session to support cancellation');
                            await expect(session.cancel({ turnId: 'second', reason: 'user' })).resolves.toMatchObject({
                                status: 'requested', providerStopAccepted: true,
                            });
                            await session.dispose();
                            recoveredAfterReopen = true;
                            const reopened = await runtime.sessions.open({ kind: 'resume', sessionId: 'session', cwd: '/fixture',
                                providerSessionId: agentId, runtimeDescriptorV1: runtime.sessions.resolveCloudSourceDescriptor({
                                    kind: 'resume', providerSessionId: agentId,
                                })!, connectedAccounts: [{ purpose: purpose.purpose, account }],
                            }, fixture.context);
                            try {
                                if (!reopened.readCloudTranscript) throw new Error('Expected a Cursor cloud transcript reader');
                                await expect(reopened.readCloudTranscript({ after: null, signal: seed.signal,
                                    retainedTurn: { turnId: 'second', agentTurnId: 'run-two' },
                                })).resolves.toMatchObject({ status: 'replay', events: expect.arrayContaining([
                                    expect.objectContaining({ text: 'Reply after reopening' }),
                                ]) });
                            } finally { await reopened.dispose(); }
                            expect(submissions.map(({ path }) => path)).toEqual([firstPath, followUpPath]);
                            expect(replacementRequests).toEqual(expect.arrayContaining([
                                { path: followUpPath, usesReplacement: true },
                                { path: followUpPath + '/run-two/stream', usesReplacement: true },
                                { path: followUpPath + '/run-two/cancel', usesReplacement: true },
                                { path: followUpPath + '/run-two', usesReplacement: true },
                            ]));
                            expect(replacementRequests.every(request => request.usesReplacement)).toBe(true);
                            return;
                        }

                        runReadStatus = 503;
                        await expect(read()).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'cursor_cloud_http_failed' } });
                        expect(progress()).toMatchObject({ turnId: 'tested', retry: { reason: 'server_error' } });

                        runReadStatus = 401;
                        await expect(read()).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'credential_unavailable' } });
                        expect(progress()).toMatchObject({ turnId: 'tested', retry: { reason: 'authentication_required' } });

                        runReadStatus = 200;
                        await expect(read()).resolves.toEqual({ status: 'replay', events: [], nextCursor: null });
                        expect(progress()).not.toHaveProperty('retry');
                        expect(events.some(event => event.kind === 'turn-failed' || event.kind === 'turn-complete')).toBe(false);
                        expect(submissions).toEqual([{ path: firstPath, authorization: `Bearer ${secret}` }]);
                        return;
                    }
                    if (followUp) {
                        await expect(send('first')).resolves.toEqual({ status: 'admitted' });
                        expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'first' }));
                    }
                    const result = await send('tested');
                    expect(submissions).toEqual((followUp ? [firstPath, followUpPath] : [firstPath])
                        .map(path => ({ path, authorization: `Bearer ${secret}` })));
                    if (lost) {
                        expect(result).toEqual({ status: 'admitted' });
                        expect(events).toContainEqual(expect.objectContaining({ kind: 'input-custody-unknown', inputIds: ['tested'],
                            issue: expect.objectContaining({ code: 'outcome_unknown' }) }));
                    } else {
                        expect(result).toMatchObject({ status: 'rejected', diagnostic: { code: 'credential_unavailable' } });
                        expect(events).toContainEqual(expect.objectContaining({ kind: 'input-rejected', inputIds: ['tested'],
                            diagnostic: expect.objectContaining({ code: 'credential_unavailable' }) }));
                    }
                } finally { await session.dispose(); }
            } finally { await fixture.dispose(); }
        };
        if (computer || removesKey) {
            await withTempDir('cursor-runner-http-', async happyHomeDir => {
                const retainedAgent = createAgentSessionRunnerFactoryBinding({
                    v: 1, pluginId, pluginVersion: '1.0.0', agentId: `${pluginId}/${consumer.localId}`,
                    localAgentId: consumer.localId,
                    sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'localPath' },
                    locator: { module: './agent.js', export: 'createRuntime', runtimeApiVersion: 1 },
                    normalizedModulePath: '/fixture/agent.js', loadMode: 'immutable-js',
                });
                const authority = {
                    sessionId: 'session', runner: { pid: 123, processStartTimeMs: 1, processCommandHash: '4'.repeat(64), snapshotIdentity: 'snapshot-1' },
                    retainedAgent, happyHomeDir, publicReleaseRing: 'stable' as const,
                    path: await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir, publicReleaseRing: 'stable' }),
                };
                const host = createRunnerDaemonPluginServicesHost({ async createInvocation() {
                    return {
                        services: localServices, resourceDescriptors: {},
                        subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
                        dispose() {}, authorizeOperation: () => true,
                        executeCurrentGlobalAction: localServices.actions.execute,
                        currentGlobalMcp: localServices.mcp, currentGlobalExternalSessions: localServices.sessions.external,
                    };
                } });
                const daemon = createServer(async (req, res) => {
                    const chunks: Buffer[] = [];
                    for await (const chunk of req) chunks.push(Buffer.from(chunk));
                    const envelope = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString()));
                    const operation = RunnerDaemonPluginServiceOperationV1Schema.parse(envelope.operation);
                    const response = await host.dispatch({ ...authority, operation, signal: seed.signal }).then(
                        result => ({ ok: true, result }),
                        error => ({ ok: false, error: projectRunnerDaemonPluginServiceOperationFailure(error, operation) }),
                    );
                    res.end(JSON.stringify(AgentRuntimeDaemonServiceResponseV1Schema.parse(response)));
                });
                await new Promise<void>(resolve => daemon.listen(0, '127.0.0.1', resolve));
                try {
                    const address = daemon.address();
                    if (!address || typeof address === 'string') throw new Error('Expected loopback daemon');
                    await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: address.port });
                    const services = await prepareRunnerDaemonPluginServices({
                        invocationId: seed.occurrenceId, signal: seed.signal, local: createUnavailablePluginServices(),
                        readActiveTurnAdmissionWitness: () => ({ inputId: 'tested', turnId: 'tested', userMessageSeq: 1, userMessageSeqs: [1] }),
                        dispatch: (operation, options) => dispatchCurrentRunnerDaemonPluginService({ authority, operation, ...options }),
                    });
                    await runSession(services);
                } finally {
                    invocationAbort.abort();
                    await host.dispose();
                    await new Promise<void>(resolve => daemon.close(() => resolve()));
                }
            });
        } else {
            await runSession(localServices);
        }
        return;
    }
    if (scenario === 'authored-request-failure' || scenario === 'authored-stream-failure') {
        const failureCause = { phase: 'plugin.http.execute', errorClass: 'Error', errorCode: 'EACCES', httpStatus: 403 } as const;
        const details = { nativeCause: { localCause: 'native_options_changed' } };
        const input = { seed, serviceBinding, signal: seed.signal,
            request: { url: origin + '/projects', method: 'GET', redirect: 'error', credentialBinding: {
                kind: 'connectedAccountPurpose', purpose: purpose.purpose, origin, method: 'GET', headerNames: ['authorization'],
            } } satisfies Parameters<typeof host.request>[0]['request'],
            async execute(): Promise<never> { sends++; throw new PluginError({ code: 'credential_unavailable',
                message: 'Sign in to the selected cloud account.', details, failureCause, remediation: { kind: 'retry' },
                diagnostics: [{ code: 'native_diagnostic', severity: 'error', details: { privateOutput: secret } }],
            }, { cause: new Error(secret) }); },
        };
        let failure: unknown;
        try { await (scenario === 'authored-request-failure' ? host.request(input) : host.requestStream(input)); }
        catch (error) { failure = error; }
        expect(failure).toMatchObject({ code: 'credential_unavailable', message: 'Sign in to the selected cloud account.',
            data: { details, failureCause, remediation: { kind: 'retry' } } });
        expect(JSON.stringify(failure)).not.toContain(secret);
        expect(acquisitions).toBe(1);
        expect(sends).toBe(1);
        return;
    }
    if (scenario === 'request-failure' || scenario === 'stream-request-failure' || scenario === 'request-dispatcher-failure') {
        // The file-log sink and HTTP transport are system boundaries; custody remains real.
        const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const causeCode = scenario === 'request-dispatcher-failure' ? 'UND_ERR_INVALID_ARG' : 'ECONNREFUSED';
        const cause = Object.assign(new Error(secret), { code: causeCode });
        const failure = new TypeError(secret, { cause });
        const input = { seed, serviceBinding, signal: seed.signal,
            request: { url: `${origin}/projects`, method: 'GET', redirect: 'error',
                credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose,
                    origin, method: 'GET', headerNames: ['authorization'] } } satisfies Parameters<typeof host.request>[0]['request'],
            async execute(): Promise<never> { sends++; throw failure; } };
        try {
            const pending = scenario === 'request-failure' ? host.request(input) : host.requestStream(input);
            await expect(pending).rejects.toMatchObject({ code: 'outcome_unknown', message: 'outcome_unknown', data: {
                failureCause: { phase: 'connected_account.http.execute', errorClass: 'TypeError', errorCode: causeCode, httpStatus: null },
            } });
            expect(acquisitions).toBe(1);
            expect(sends).toBe(1);
            expect(log.mock.calls).toContainEqual(['[connected-account-http-failure]', {
                phase: 'connected_account.http.execute', errorClass: 'TypeError', errorCode: causeCode, httpStatus: null,
            }]);
            expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
            expect(JSON.stringify(log.mock.calls)).not.toContain(origin);
        } finally { log.mockRestore(); }
        return;
    }
    if (scenario === 'cancelled-seed' || scenario === 'cancelled-fragment'
        || scenario === 'cancelled-stream-seed' || scenario === 'cancelled-stream-fragment') {
        const fragmentAbort = new AbortController();
        const seedCancelled = scenario === 'cancelled-seed' || scenario === 'cancelled-stream-seed';
        (seedCancelled ? invocationAbort : fragmentAbort).abort();
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
        const request = { url: `${origin}/projects`, method: 'GET', redirect: 'error',
            credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose,
                origin, method: 'GET', headerNames: ['authorization'] } } satisfies Parameters<typeof host.requestStream>[0]['request'];
        const execute = async (): Promise<never> => { sends++; throw new Error('Cancelled fragments must not send'); };
        process.on('unhandledRejection', onUnhandled);
        try {
            const input = { seed, serviceBinding, request, signal: fragmentAbort.signal, execute };
            const pending = scenario.startsWith('cancelled-stream') ? host.requestStream(input) : host.request(input);
            await expect(pending).rejects.toBeDefined();
            // Let Node perform its unhandled-rejection checkpoint; no arbitrary timer.
            await new Promise<void>(resolve => setImmediate(resolve));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(unhandled).toEqual([]);
            expect(sends).toBe(0);
            if (!seedCancelled) {
                // Observing a capture must not replace its rejection with success.
                await expect(host.request({ seed, serviceBinding, request, signal: seed.signal, execute })).rejects.toMatchObject(reportedAcquisitionFailure);
            }
        } finally { process.off('unhandledRejection', onUnhandled); }
        return;
    }
    if (scenario === 'invocation-withdrawal' || scenario === 'cloudflare-expiry') {
        const clock = scenario === 'cloudflare-expiry' ? vi.spyOn(Date, 'now').mockReturnValue(1_000) : undefined;
        const fragment = (fragmentSeed = seed) => host.request({ seed: fragmentSeed, serviceBinding, signal: fragmentSeed.signal,
            request: { url: `${origin}/projects`, method: 'GET', redirect: 'error',
                credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose, origin,
                    method: 'GET', headerNames: ['authorization'] } },
            async execute(injection) {
                sends++;
                expect(injection?.headers.authorization).toBe(`Bearer ${scenario === 'cloudflare-expiry' ? 'synthetic-cloudflare-access-token' : secret}`);
                return { status: scenario === 'cloudflare-expiry' && sends > 1 ? 401 : 200,
                    finalUrl: `${origin}/projects`, headers: {}, body: new Uint8Array() };
            },
        });
        try {
            // Real options/destroy roles can start concurrent fragments before acquisition settles.
            if (scenario === 'invocation-withdrawal') {
                await expect(Promise.all([fragment(), fragment()])).resolves.toHaveLength(2);
            } else await expect(fragment()).resolves.toMatchObject({ status: 200 });
            if (scenario === 'cloudflare-expiry') {
                clock!.mockReturnValue(3_000);
                await expect(fragment()).rejects.toMatchObject({ code: 'credential_unavailable', message: 'Sign in again, then retry.' });
                expect(sends).toBe(2);
            } else {
                available = false;
                for (const listener of invalidations) listener();
                await expect(fragment()).resolves.toMatchObject({ status: 200 });
                await expect(fragment({ ...seed, correlationId: 'next-invocation' })).rejects.toBeDefined();
                expect(sends).toBe(3);
            }
            expect(acquisitions).toBe(1);
        } finally { clock?.mockRestore(); }
        return;
    }
    if (scenario === 'stream-withdrawal' || scenario === 'stream-materialization-failure') {
        const pending = host.requestStream({ seed, serviceBinding, signal: seed.signal,
            request: { url: `${origin}/projects`, method: 'GET', redirect: 'error',
                credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose, origin, method: 'GET', headerNames: ['authorization'] } },
            async execute(injection) {
                sends++;
                expect(injection?.headers.authorization).toBe(`Bearer ${secret}`);
                return { status: 200, finalUrl: `${origin}/projects`, headers: {},
                    chunks: { async *[Symbol.asyncIterator]() {} }, async dispose() {} };
            },
        });
        if (scenario === 'stream-materialization-failure') {
            await expect(pending).rejects.toMatchObject(reportedAcquisitionFailure);
            expect(acquisitions).toBe(1);
            expect(sends).toBe(0);
            expect(invalidations.size).toBe(0);
            return;
        }
        const response = await pending;
        try {
            expect(invalidations.size).toBe(0);
            expect(acquisitions).toBe(1);
        } finally { await response.dispose(); }
        expect(invalidations.size).toBe(0);
        return;
    }
    const result = host.request({ seed, serviceBinding, signal: seed.signal,
        request: { url: `${scenario === 'origin' ? 'https://foreign.example.test' : origin}/projects`,
            method: scenario === 'method' ? 'POST' : 'GET', redirect: 'error',
            credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose, origin, method: 'GET', headerNames: ['authorization'] } },
        async execute(injection) {
            sends++;
            expect(injection?.headers.authorization).toBe(`Bearer ${secret}`);
            return { status: 200, finalUrl: `${origin}/projects`, headers: { 'x-echo': secret },
                body: new TextEncoder().encode(JSON.stringify({ echoed: secret })) };
        },
    });
    if (scenario === 'owner') {
        const response = await result;
        expect(response.status).toBe(200);
        expect(response.headers['x-echo']).toBe('[REDACTED]');
        expect(JSON.parse(new TextDecoder().decode(response.body))).toEqual({ echoed: '[REDACTED]' });
        expect(acquisitions).toBe(1); expect(sends).toBe(1);
    } else {
        await expect(result).rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
        expect(acquisitions).toBe(0); expect(sends).toBe(0);
    }
});

it.each(['available', 'missing'] as const)('uses the active Cursor pool key for a cloud prompt (%s)', async keyState => {
    const service = CURSOR_CLOUD_ACCOUNT_SERVICE;
    const { consumer, purpose } = CURSOR_CLOUD_SESSION_PURPOSE;
    const plugin = { id: consumer.pluginId, version: '1.0.0' };
    const contribution = { id: consumer.localId, qualifiedId: `${plugin.id}/${consumer.localId}` };
    const serviceDescriptor = cursorManifest.contributes.connectedAccountDescriptors?.find(row => row.id === service.localId);
    const materialize = cursorPortableAccountRuntime.materialize;
    if (!serviceDescriptor || !materialize) throw new Error('Expected the Cursor account contribution');
    const { authentication } = PluginConnectedAccountDescriptorContributionV2Schema.parse(serviceDescriptor);
    const revision = 'csr_abcdefghijklmnopqrstuv';
    const group: QualifiedConnectedAccountGroupV4 = {
        v: 1, ref: { service, groupId: 'cursor-pool' }, incarnation: 'fixture-group', displayName: 'Cursor pool',
        activeConnectedAccountId: 'active', generation: 1, runtimeStateRevision: 0,
        policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, state: {}, createdAt: 1, updatedAt: 1,
        members: ['standby', 'active'].map((connectedAccountId, index) => ({
            v: 1, connectedAccountId, priority: index + 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1,
        })),
    };
    const profiles: QualifiedConnectedAccountProfileV4[] = ['standby', 'active'].map(accountId => ({
        ref: { service, accountId }, status: 'connected', authenticationModeId: 'api-key',
        revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true, configurationRevision: null,
        kind: 'token', expiresAt: null, displayName: accountId, scopes: [],
    }));
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected boundary call'); };
    const signal = new AbortController().signal;
    const seed = { plugin, contribution, signal, occurrenceId: 'cursor-pool-setup', correlationId: 'cursor-prompt',
        surface: 'agent' as const, isOccurrenceCurrent: () => true };
    const agentId = 'bc-00000000-0000-0000-0000-000000000001';
    const submissions: (string | null)[] = [];
    const requests: string[] = [];
    const key = 'synthetic-active-api-key';
    const adapter = createFetchPluginHttpRuntime(async (url, init) => {
        const { origin, pathname } = new URL(url);
        requests.push(pathname);
        expect(origin).toBe(CURSOR_CLOUD_ORIGIN);
        if (pathname === '/v1/environments/saved-one') return Response.json({ id: 'saved-one', name: 'Named environment' });
        if (pathname === '/v1/agents' && init?.method === 'POST') {
            submissions.push(new Headers(init.headers).get('authorization'));
            return Response.json({ agent: { id: agentId }, run: { id: 'run-one', agentId, status: 'CREATING' } });
        }
        if (pathname === `/v1/agents/${agentId}/runs/run-one/stream`) return new Response(
            'event: result\ndata: {"runId":"run-one","status":"FINISHED","text":"Reply"}\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
        );
        if (pathname === `/v1/agents/${agentId}/usage`) return Response.json({ runs: [] });
        throw new Error(`Unexpected Cursor Cloud request ${pathname}`);
    });
    const http = createStablePluginHttpHost({ adapter }).bind(seed, createPluginInvocationServiceBinding(seed.occurrenceId, 'purpose'));
    const unboundServices = createUnavailablePluginServices();
    const owner = createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [{ purpose: CURSOR_CLOUD_SESSION_PURPOSE, target: { kind: 'group', ...group.ref } }] }),
            update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected,
        resolveTarget: createPurposeTargetResolver({ available: true,
            resolveService: async () => ({ service, authentication }),
            listAccounts: async () => profiles, readGroup: async () => group,
        }),
        resolveCredentialRevision: async () => revision,
        materializeAccount: async ({ account, request, signal, credentialRevisionBasis }) => {
            credentialRevisionBasis?.captureCredentialRevision(revision);
            return materialize(request, {
                plugin, contribution: { id: service.localId, qualifiedId: `${plugin.id}/${service.localId}` },
                surface: 'cli', invokedAtMs: Date.now(), account, signal,
                configuration: { target: { kind: 'account', account, modeId: 'api-key' }, revision: 'configuration-1', values: {},
                    getSecret: async () => null },
                // The Account vault supplies raw fields. The Cursor contribution creates the header.
                credentials: { async get(field) {
                    if (field === 'credentialKind') return 'token';
                    if (field !== 'apiKey') return null;
                    if (account.accountId === 'standby') return 'synthetic-standby-key';
                    return keyState === 'available' ? key : null;
                } },
                services: unboundServices,
            }, { signal });
        },
        projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
    });
    const host = createStablePluginConnectedAccountsHost(owner);
    const connectedAccounts = host.bind(seed, [{ purpose, serviceRefs: [service], operations: ['use'], materializationKinds: ['httpHeaders'] }]);
    const agent = PluginAgentContributionV2Schema.parse(cursorManifest.contributes.agents?.find(row => row.id === consumer.localId));
    const fixture = createAcpSessionRuntimeContextFixture({ agent, pluginId: plugin.id, sessionId: 'session',
        directory: '/fixture', signal, services: { ...unboundServices, http, connectedAccounts },
        protocols: { acp: { open: unexpected, openExecutionRunConversationV1: unexpected } } });
    try {
        const runtime = createCursorAgentRuntime({ plugin, agent, signal });
        const descriptor = runtime.sessions.resolveCloudSourceDescriptor({ kind: 'environment', selection: { savedEnvironmentId: 'saved-one' } });
        if (!descriptor) throw new Error('Expected a Cursor cloud runtime descriptor');
        // A Computer supplies the daemon auth transport. Neither a healthy key nor an absent key should call it.
        const context = { ...fixture.context, session: { ...fixture.context.session, services: {
            ...fixture.context.session.services, auth: { services: { refreshRuntimeAuth: unexpected } },
        } } };
        const session = await runtime.sessions.open({ kind: 'create', sessionId: 'session', cwd: '/fixture',
            runtimeDescriptorV1: descriptor }, context);
        try {
            const result = await session.send({ inputIds: ['prompt'], input: { text: 'Prompt' }, delivery: { kind: 'newTurn', turnId: 'turn' } });
            if (keyState === 'available') {
                expect(result).toEqual({ status: 'admitted' });
                expect(submissions).toEqual([`Basic ${Buffer.from(key + ':').toString('base64')}`]);
            } else {
                expect(result).toMatchObject({ status: 'rejected', diagnostic: { code: 'credential_unavailable' } });
                expect(requests).toEqual([]);
            }
        } finally { await session.dispose(); }
    } finally {
        host.retire();
        await fixture.dispose();
    }
});
