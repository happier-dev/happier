import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import type { VoiceConnectionDriver } from '@/voice/runtime/connection/VoiceRealtimeConnection';
import { createDeferred, waitForTestEvent } from '@/dev/testkit';
import { createXaiRealtimeProtocolAdapter } from '@happier-dev/plugins-xai/ui/voice';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';

await initializeRealAppRuntimeForTests();

const sdkProviderId = 'conformance.voice.scoped-transcript/sdk';

function voiceFinal(id: string, text: string) {
    return { type: 'response.output_audio_transcript.done', event_id: id, item_id: id, transcript: text };
}

async function startDirectProvider(params: Readonly<{
    host: ReturnType<typeof import('./bundledConversationRuntimeHost').createBundledConversationRuntimeHostLease>['host'];
    target: Readonly<{ serverId: string; sessionId: string }> | null;
    registerCleanup: (cleanup: () => Promise<void>) => void;
    earlierWordsUnavailable?: boolean;
    onTranscriptDecoded?: () => void;
}>) {
    const { createBundledRealtimeProviderRuntime } = await import('./createBundledRealtimeProviderRuntime');
    const connections: Array<Parameters<VoiceConnectionDriver['open']>[0]> = [];
    const protocol = createXaiRealtimeProtocolAdapter({
        prepare: async () => ({ kind: 'prepared', session: { config: null, safeMetadata: null } }),
    });
    let renewedAttempt: string | undefined;
    const { adapter, dispose } = createBundledRealtimeProviderRuntime(params.host, {
        providerId: sdkProviderId,
        providerTitle: 'Voice Service',
        execution: { kind: 'direct_media' },
        microphoneMode: 'provider_managed',
        setInputMuted: () => {},
        protocol: {
            id: sdkProviderId,
            turnControls: {
                cancelResponse: 'immediate', truncatePlayback: 'unsupported', clearInput: true,
                stopSession: false, resumption: 'none', exactMessage: true,
            },
            decodeControl(control) {
                const events = protocol.decodeControl(control);
                if (events.some(event => event.type === 'transcript')) params.onTranscriptDecoded?.();
                return events;
            },
            encodeTurnControl: protocol.encodeTurnControl,
            async prepare(input) {
                if (input.reason === 'reconnect') renewedAttempt = await input.renewTranscriptAttempt?.();
                if (params.earlierWordsUnavailable) input.onConversationReplay?.({ hadEarlierWords: true, replayed: false });
                return { kind: 'prepared', session: { config: null, safeMetadata: null } };
            },
        },
        async createConnection({ media }) {
            return media.createSdkHandleConnection({ driver: {
                async open(input) { connections.push(input); }, async sendControl() {}, async close() {},
            } });
        },
        encodeToolResults: () => [], encodeToolContinuation: () => ({ type: 'unused' }),
        encodeContextUpdate: () => [], encodeTextTurn: () => [],
        resolveSurfaceCapabilities: () => ({
            allowsGlobalStart: params.target === null, controlSessionScope: params.target === null ? 'global' : 'surface', requiresVoiceAgentFeature: false, bargeInEnabled: false,
        }),
    });
    params.registerCleanup(dispose);
    const start = { sessionId: params.target?.sessionId ?? '', requestedTargetSessionAddress: params.target, initialContext: '' };
    await adapter.start(start);
    expect(adapter.getSnapshot().status).toBe('connected');
    expect(connections).toHaveLength(1);
    return {
        adapter,
        deliver: (id: string, text: string) => connections.at(-1)!.onControl(voiceFinal(id, text)),
        async reconnect() {
            if (!adapter.retry) throw new Error('Direct provider did not expose reconnect');
            await adapter.retry(start);
            expect(adapter.getSnapshot().status).toBe('connected');
            expect(connections).toHaveLength(2);
            expect(renewedAttempt).toEqual(expect.any(String));
        },
    };
}

describe('direct Voice transcript on its admitted Home', () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each([
        { afterClear: 'same Home', switchHome: false },
        { afterClear: 'another Home', switchHome: true },
    ])('settles the next final after clearing history with $afterClear', async ({ switchHome }) => {
        const { encodeBase64 } = await import('@/encryption/base64');
        const { storage } = await import('@/sync/domains/state/storage');
        const { sync } = await import('@/sync/sync');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const { readSourceRow, withSourceTranscript } = await import('@/sync/api/session/sessionMessageInvocationApi');
        const { runVoiceTranscriptHistoryCarrierOperation } = await import('@/voice/persistence/voiceTranscriptHistorySession');
        const { createBundledConversationRuntimeHostLease } = await import('./bundledConversationRuntimeHost');
        const { log } = await import('@/log');

        const { settleInitialHomeReadsForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const aAccount = 'history-a';
        const bAccount = 'history-b';
        const aSessions = createSessionMetadataHttpBoundary(() => ({}));
        const bSessions = createSessionMetadataHttpBoundary(() => ({}));
        const carrierRequests: Array<{ home: string; id: string }> = [];
        const rows: Array<{ home: string; sessionId: string; message: ReturnType<typeof SessionMessageV1Schema.parse> }> = [];
        const writes = new EventTarget();
        const served = await serveAccountHomes({
            homes: [
                { key: 'b', accountId: bAccount, serverUrl: 'https://history-b.example.test', accountMode: 'plain' },
                { key: 'a', accountId: aAccount, serverUrl: 'https://history-a.example.test', accountMode: 'e2ee',
                    credentials: { token: createServedHomeAccountToken(aAccount),
                        secret: encodeBase64(new Uint8Array(32).fill(8), 'base64url') } },
            ],
            route: ({ home, accountId, method, path, url, body }) => {
                if (accountId !== (home === 'a' ? aAccount : bAccount)) return Response.json({}, { status: 401 });
                const sessions = home === 'a' ? aSessions : bSessions;
                if (method === 'POST' && path === '/v1/sessions') {
                    const preparedId = body && typeof body === 'object' ? Reflect.get(body, 'preparedFinalSessionId') : null;
                    const id = typeof preparedId === 'string' ? preparedId : `history-${home}-${carrierRequests.length + 1}`;
                    carrierRequests.push({ home, id });
                    return sessions.createSessionFromPost(id, { body: JSON.stringify(body) });
                }
                const messages = /^\/v2\/sessions\/([^/]+)\/messages(?:\/by-local-id\/(.+))?$/u.exec(path);
                if (messages) {
                    const sessionId = decodeURIComponent(messages[1]!);
                    const selected = rows.filter(row => row.home === home && row.sessionId === sessionId);
                    if (method === 'POST') {
                        if (!body || typeof body !== 'object') throw new Error('Expected a transcript write');
                        const message = SessionMessageV1Schema.parse({
                            ...body, id: `row-${rows.length + 1}`, seq: selected.length + 1, createdAt: Date.now(),
                            content: 'ciphertext' in body ? { t: 'encrypted', c: body.ciphertext } : 'content' in body ? body.content : null,
                        });
                        rows.push({ home, sessionId, message });
                        writes.dispatchEvent(new Event('write'));
                        return Response.json({ didWrite: true, message });
                    }
                    if (messages[2]) {
                        const localId = decodeURIComponent(messages[2]);
                        const row = selected.find(({ message }) => message.localId === localId);
                        return row ? Response.json({ message: row.message }) : Response.json({}, { status: 404 });
                    }
                    return Response.json({ messages: selected.map(row => row.message), hasMore: false });
                }
                return sessions.handle(url, { method, body: JSON.stringify(body) }) ?? undefined;
            },
        });
        const lease = createBundledConversationRuntimeHostLease();
        let disposeProvider: (() => Promise<void>) | undefined;
        const releaseCarrier = createDeferred<void>();
        const carrierHeld = createDeferred<void>();
        let clearing: Promise<void> | undefined;
        try {
            const a = { serverId: served.homes.a!.id, accountId: aAccount };
            const b = { serverId: served.homes.b!.id, accountId: bAccount };
            expect(getActiveServerAccountScope()).toMatchObject(a);
            await settleInitialHomeReadsForTest();
            storage.setState(({ settings }) => ({ settings: { ...settings, voice: {
                ...acceptHostedVoiceProcessing(settings.voice), providerId: sdkProviderId,
                providers: { [sdkProviderId]: { schemaVersion: 1, config: {} } },
            } } }));
            vi.stubGlobal('window', new EventTarget());
            vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
            const decoded = createDeferred<void>();
            const provider = await startDirectProvider({
                host: lease.host, target: null, registerCleanup: dispose => { disposeProvider = dispose; },
                onTranscriptDecoded: () => decoded.resolve(),
            });
            expect(carrierRequests.map(({ home }) => home)).toEqual(['a']);
            const oldCarrier = carrierRequests[0]!.id;
            clearing = runVoiceTranscriptHistoryCarrierOperation(async () => {
                aSessions.replaceSession(oldCarrier);
                sync.retireLocalSession(oldCarrier, a.serverId);
                carrierHeld.resolve();
                await releaseCarrier.promise;
            });
            await carrierHeld.promise;
            const logStart = log.getLogs().length;
            const words = 'The sample is ready.';
            provider.deliver('after-clear', words);
            await decoded.promise;

            if (switchHome) {
                await setActiveServer({ serverId: served.homes.b!.profileId });
                await switchConnectionToActiveServer();
                expect(getActiveServerAccountScope()).toMatchObject(b);
                lease.revoke();
            }
            const settled = waitForTestEvent(notify => {
                writes.addEventListener('write', notify);
                const unsubscribe = log.onChange(notify);
                return () => { writes.removeEventListener('write', notify); unsubscribe(); };
            }, () => {
                const dropped = log.getLogs().slice(logStart).find(line => line.includes('transcript_dropped'));
                return rows[0] ? { kind: 'saved' as const, row: rows[0] }
                    : dropped ? { kind: 'dropped' as const, diagnostic: dropped } : undefined;
            }, result => result !== undefined);
            releaseCarrier.resolve();
            const result = await settled;
            if (switchHome) {
                expect({ homes: carrierRequests.map(({ home }) => home), result }).toMatchObject({
                    homes: ['a'],
                    result: { kind: 'dropped', diagnostic: expect.stringContaining('"reason":"session_unavailable"') },
                });
                expect(rows).toEqual([]);
            } else {
                expect(carrierRequests.map(({ home }) => home)).toEqual(['a', 'a']);
                const newCarrier = carrierRequests[1]!.id;
                expect(newCarrier).not.toBe(oldCarrier);
                expect(result).toMatchObject({ kind: 'saved', row: { home: 'a', sessionId: newCarrier,
                    message: { content: { t: 'encrypted' } } } });
                if (result?.kind !== 'saved' || !result.row.message.localId) throw new Error('Missing transcript receipt');
                const localId = result.row.message.localId;
                const reopened = await withSourceTranscript(
                    { scope: a, sessionId: newCarrier, isCurrent: () => true },
                    context => readSourceRow(context, newCarrier, localId), true);
                expect(reopened?.raw).toMatchObject({ role: 'agent', content: { data: {
                    message: { content: [{ type: 'text', text: words }] },
                } } });
            }
        } finally {
            releaseCarrier.resolve();
            try {
                await clearing;
                await disposeProvider?.();
            } finally {
                lease.revoke();
                await served.dispose();
                storage.setState(storage.getInitialState(), true);
            }
        }
    });

    it.each([
        { mode: 'plain', response: 'acknowledged', target: 'b' },
        { mode: 'e2ee', response: 'acknowledged', target: 'b' },
        { mode: 'plain', response: 'unavailable', target: 'b' },
        { mode: 'plain', response: 'network loss', target: 'a' },
        { mode: 'plain', response: 'network loss and reconnect', target: 'b' },
        { mode: 'plain', response: 'earlier words unavailable', target: 'b' },
        { mode: 'e2ee', response: 'conflicting plain response', target: 'a' },
    ] as const)('$mode transcript on Home $target after $response', async ({ mode, response, target }) => {
        const networkLoss = response === 'network loss' || response === 'network loss and reconnect';
        const replayNotice = response === 'earlier words unavailable';
        const conflictingMode = response === 'conflicting plain response';
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { storage } = await import('@/sync/domains/state/storage');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { readSourceRow, withSourceTranscript } = await import('@/sync/api/session/sessionMessageInvocationApi');
        const { createBundledConversationRuntimeHostLease } = await import('./bundledConversationRuntimeHost');
        const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const { log } = await import('@/log');
        const voiceSettings = networkLoss || replayNotice ? normalizeVoiceSettingsLocalDelta({ voice: {
            ...acceptHostedVoiceProcessing(settingsDefaults.voice), providerId: sdkProviderId,
            providers: { [sdkProviderId]: { schemaVersion: 1, config: {} } },
        } }, settingsDefaults) : undefined;
        const sessionId = 'same-session';
        const metadata = { path: '/work', host: 'computer' };
        const sentence = 'The sample is ready.';
        const specs = await Promise.all(['b', 'a'].map(async (key, index) => {
            const secret = new Uint8Array(32).fill(index + 1);
            const encryption = mode === 'e2ee' ? await Encryption.create(secret) : null;
            await encryption?.initializeSessions(new Map([[sessionId, null]]));
            const sessionEncryption = encryption?.getSessionEncryption(sessionId);
            const earlier = { role: 'user', content: { type: 'text', text: `Earlier words on ${key}` } };
            const messages = [SessionMessageV1Schema.parse({
                id: `earlier-${key}`, localId: 'earlier', seq: 1, createdAt: 1, messageRole: 'user',
                content: sessionEncryption ? { t: 'encrypted', c: await sessionEncryption.encryptRaw(earlier) }
                    : { t: 'plain', v: earlier },
            })];
            const session = V2SessionRecordSchema.parse({
                id: sessionId, createdAt: 1, updatedAt: 1, seq: 1, active: false, activeAt: 1,
                encryptionMode: mode, dataEncryptionKey: null, metadataVersion: 1,
                metadata: sessionEncryption ? await sessionEncryption.encryptRaw(metadata) : JSON.stringify(metadata),
                metadataLayoutVersion: 0, agentStateVersion: 0, agentState: null, share: null,
                effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
                    capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
            });
            const accountId = `voice-${key}`;
            return {
                key, accountId, serverUrl: `https://voice-${mode}-${key}.example.test`, accountMode: mode,
                credentials: { token: createServedHomeAccountToken(accountId),
                    ...(encryption ? { secret: encodeBase64(secret, 'base64url') } : {}) },
                session, messages, settings: voiceSettings,
            };
        }));
        const sessionPath = `/v2/sessions/${sessionId}`;
        const transcriptWrites: string[] = [];
        const acceptedWrites = new EventTarget();
        let reportPlainMode = false;
        const served = await serveAccountHomes({
            homes: specs,
            route: ({ home, accountId, method, path, body }) => {
                const spec = specs.find(candidate => candidate.key === home);
                if (!spec || !path.startsWith(sessionPath)) return undefined;
                if (spec.accountId !== accountId) return Response.json({}, { status: 401 });
                if (path === sessionPath) return Response.json({ session: {
                    ...spec.session, seq: spec.messages.length, responsibleAccountId: null, responsibleAccount: null,
                    ...(reportPlainMode && home === target ? { encryptionMode: 'plain', metadata: JSON.stringify(metadata) } : {}),
                } });
                if (path === `${sessionPath}/messages` && method === 'POST') {
                    transcriptWrites.push(home);
                    if (home === 'b' && response === 'unavailable') return Response.json({}, { status: 403 });
                    if (networkLoss && transcriptWrites.length === 1) {
                        throw Object.assign(new TypeError('Network request failed'), { code: 'server_unreachable' });
                    }
                    if (!body || typeof body !== 'object') throw new Error('Expected a transcript write');
                    const message = SessionMessageV1Schema.parse({
                        ...body,
                        id: `ack-${home}-${spec.messages.length + 1}`, seq: spec.messages.length + 1, createdAt: Date.now(),
                        content: 'ciphertext' in body ? { t: 'encrypted', c: body.ciphertext } : 'content' in body ? body.content : null,
                    });
                    spec.messages.push(message);
                    acceptedWrites.dispatchEvent(new Event('write'));
                    return Response.json({ didWrite: true, message });
                }
                if (path === `${sessionPath}/messages`) return Response.json({ messages: spec.messages, hasMore: false });
                if (path.startsWith(`${sessionPath}/messages/by-local-id/`)) {
                    const localId = decodeURIComponent(path.split('/').at(-1)!);
                    const message = spec.messages.find(row => row.localId === localId);
                    return message ? Response.json({ message }) : Response.json({}, { status: 404 });
                }
            },
        });
        const lease = createBundledConversationRuntimeHostLease();
        const { host } = lease;
        const cleanup: Array<() => Promise<void>> = [];
        try {
            const a = { serverId: served.homes.a!.id, accountId: 'voice-a' };
            const b = { serverId: served.homes.b!.id, accountId: 'voice-b' };
            expect(getActiveServerAccountScope()).toMatchObject(a);
            const reopen = (scope: typeof b, localId: string) => withSourceTranscript(
                { scope, sessionId, isCurrent: () => true }, context => readSourceRow(context, sessionId, localId), true);
            expect((await reopen(a, 'earlier'))?.raw).toMatchObject({ content: { text: 'Earlier words on a' } });
            expect((await reopen(b, 'earlier'))?.raw).toMatchObject({ content: { text: 'Earlier words on b' } });

            const { sync } = await import('@/sync/sync');
            expect(await sync.ensureSessionVisibleForMessageRoute(sessionId, {
                serverId: a.serverId, forceRefresh: true, hydrateMessages: false,
            })).toMatchObject({ kind: 'available', serverId: a.serverId });
            if (replayNotice) {
                vi.stubGlobal('window', new EventTarget());
                vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
                await startDirectProvider({
                    host, target: { serverId: b.serverId, sessionId }, earlierWordsUnavailable: true,
                    registerCleanup: dispose => cleanup.push(dispose),
                });
                const row = await waitForTestEvent(notify => {
                    acceptedWrites.addEventListener('write', notify);
                    return () => acceptedWrites.removeEventListener('write', notify);
                }, () => specs.find(spec => spec.messages.length > 1)?.messages[1], message => message !== undefined);
                expect(transcriptWrites).toEqual(['b']);
                if (!row?.localId) throw new Error('Missing continuation notice receipt');
                const { t } = await import('@/text');
                expect((await reopen(b, row.localId))?.raw).toMatchObject({
                    role: 'agent', content: { type: 'output', data: { message: { content: [{ type: 'text',
                        text: t('voiceSurface.earlierConversationUnavailable', { service: 'Voice Service' }),
                    }] } } },
                });
                expect(await reopen(a, row.localId)).toBeNull();
                expect(getActiveServerAccountScope()).toMatchObject(a);
                return;
            }
            if (networkLoss) {
                vi.stubGlobal('window', new EventTarget());
                vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
                const selected = target === 'a' ? a : b;
                const other = target === 'a' ? b : a;
                const provider = await startDirectProvider({
                    host, target: { serverId: selected.serverId, sessionId },
                    registerCleanup: dispose => cleanup.push(dispose),
                });
                const logStart = log.getLogs().length;
                provider.deliver('lost', 'This final was lost.');
                const diagnostic = await waitForTestEvent(notify => log.onChange(notify), () =>
                    log.getLogs().slice(logStart).find(line => line.includes('transcript_dropped')),
                line => line !== undefined);
                expect(diagnostic).toContain('"reason":"server_unreachable"');
                expect(diagnostic).not.toContain('This final was lost.');

                const rows = specs.find(spec => spec.key === target)!.messages;
                const otherRows = specs.find(spec => spec.key !== target)!.messages;
                for (const [index, words] of ['The call continues.', 'These words were stored.'].entries()) {
                    if (index === 1 && response === 'network loss and reconnect') await provider.reconnect();
                    const writes = waitForTestEvent(notify => {
                        const unsubscribe = provider.adapter.subscribe?.(notify);
                        if (!unsubscribe) throw new Error('Expected to observe Direct Voice connection state');
                        acceptedWrites.addEventListener('write', notify);
                        return () => {
                            acceptedWrites.removeEventListener('write', notify);
                            unsubscribe();
                        };
                    }, () => ({ status: provider.adapter.getSnapshot().status, row: rows[index + 1] }),
                    ({ status, row }) => status !== 'connected' || row !== undefined);
                    provider.deliver(`kept-${index}`, words);
                    const { status, row } = await writes;
                    expect(status).toBe('connected');
                    if (!row?.localId) throw new Error('Missing durable transcript receipt');
                    expect((await reopen(selected, row.localId))?.raw).toMatchObject({
                        role: 'agent', content: { type: 'output', data: { message: { content: [{ type: 'text', text: words }] } } },
                    });
                    expect(await reopen(other, row.localId)).toBeNull();
                }
                expect(provider.adapter.getSnapshot().status).toBe('connected');
                expect(rows).toHaveLength(3);
                expect(otherRows).toHaveLength(1);
                expect(transcriptWrites).toEqual([target, target, target]);
                expect(getActiveServerAccountScope()).toMatchObject(a);
                return;
            }

            const selectedHome = target === 'a' ? a : b;
            const carrier = await host.acquireDirectMediaConversation({
                adapterId: 'xai', controlSessionId: sessionId,
                requestedTargetSessionAddress: { serverId: selectedHome.serverId, sessionId },
            });
            const attempt = host.beginTranscriptAttempt(carrier);
            expect(attempt).not.toBeNull();
            const protocol = createXaiRealtimeProtocolAdapter({
                prepare: async () => { throw new Error('No provider handshake is needed for delivered media events'); },
            });
            const projected = protocol.decodeControl(voiceFinal('sentence', sentence)).find(event => event.type === 'transcript');
            if (!attempt || !projected) throw new Error('Voice final was not decoded');
            const event = { ...projected.event, epoch: attempt.epoch, sequence: 1 };
            const logStart = log.getLogs().length;
            if (conflictingMode) {
                // The live row retains the admitted mode even when its key and list row are absent.
                storage.setState({ sessionListRowsByServerId: {} });
                sync.encryption?.removeSessionEncryption(sessionId);
                expect(storage.getState().sessions[sessionId]?.encryptionMode).toBe('e2ee');
                expect(sync.encryption?.getSessionEncryption(sessionId)).toBeNull();
                reportPlainMode = true;
            }
            const localId = mode === 'e2ee' ? (() => {
                const admitted = host.admitTranscriptPersistenceEvent({ ...carrier, event });
                if (!admitted) throw new Error('Voice final was not admitted');
                return host.commitAdmittedTranscriptPersistenceEvent(admitted);
            })() : host.projectTranscript({ ...carrier, event });
            if (!localId) throw new Error('Voice final was not projected');
            try {
                await host.settleTranscriptPersistence({ ...carrier, attemptIdentity: attempt.attemptIdentity });
            } finally {
                await host.releaseDirectMediaConversation({ ...carrier, adapterId: 'xai', controlSessionId: sessionId,
                    bindingOwnership: carrier.bindingOwnership, transcriptAttemptIdentity: attempt.attemptIdentity });
            }

            if (conflictingMode) {
                expect(transcriptWrites).toEqual([]);
                const { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } = await import('@happier-dev/protocol/account/encryptionMode');
                const drop = log.getLogs().slice(logStart).find(line => line.includes('transcript_dropped'));
                expect(drop).toContain(`"reason":"${ACCOUNT_MODE_DOWNGRADE_UNVERIFIED}"`);
                expect(drop).not.toContain(sentence);
                return;
            }
            const result = await reopen(b, localId);
            if (response === 'unavailable') {
                expect(result).toBeNull();
                expect(transcriptWrites).toEqual(['b']);
                expect(specs.find(spec => spec.key === 'a')?.messages).toHaveLength(1);
                return;
            }
            expect({
                sentence: result?.raw,
                receipt: result?.message,
                transcriptWrites,
                aCount: specs.find(spec => spec.key === 'a')?.messages.length,
                activeScope: getActiveServerAccountScope(),
            }).toMatchObject({
                sentence: { role: 'agent', content: { type: 'output', data: { message: { content: [{ type: 'text', text: sentence }] } } } },
                transcriptWrites: ['b'],
                receipt: { id: 'ack-b-2', seq: 2, localId, content: { t: mode === 'plain' ? 'plain' : 'encrypted' } },
                aCount: 1,
                activeScope: a,
            });
            expect((await reopen(a, 'earlier'))?.raw).toMatchObject({ content: { text: 'Earlier words on a' } });
        } finally {
            try {
                for (const dispose of cleanup) await dispose();
            } finally {
                lease.revoke();
                await served.dispose();
                storage.setState(storage.getInitialState(), true);
            }
        }
    });
});
