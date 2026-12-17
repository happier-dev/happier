/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/control/contract';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { encodeV2SessionListCursorV1 } from '@happier-dev/protocol/sessions/control/contract';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { invalidateSessionListQueryHome } from '@/sync/domains/session/listing/sessionListQueryInvalidation';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { useVoiceConversationHistory } from './useVoiceConversationHistory';
import { createVoiceHistoryListRowFixture } from './voiceConversationHistory.testkit';
import { createVoiceSettingsAccountTestHarness, type VoiceSettingsAccountTestHarness } from '@/voice/settings/panels/voiceSettingsAccountTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { buildVoiceTranscriptHistorySessionMetadata } from '@/voice/persistence/voiceTranscriptHistorySession';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

describe.each([true, false])('Voice conversation History discovery (filtered listing: %s)', filteredListing => {
    let account: VoiceSettingsAccountTestHarness;
    beforeEach(async () => {
        installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
        account = await createVoiceSettingsAccountTestHarness(settingsParse({}), { features: createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, filteredListing: { enabled: filteredListing } } },
        }) });
        await getServerFeaturesSnapshot({ serverId: account.scope.serverId, force: true });
        const { sync } = await import('@/sync/sync');
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        await sync.refreshSessions();
    });
    afterEach(async () => { setScreenSharingPrivacyActive(false); await account?.dispose(); installDisconnectedServerSocketBoundary(); });
    it('keeps 500 ordinary sessions out of history renders and projects only the changed one of 20 voice transcripts', async () => {
        const serverId = account.scope.serverId;
        const ordinarySessions = Array.from({ length: 500 }, (_, index) => createSessionFixture({
            id: `ordinary-${index}`, serverId, active: false,
        }));
        const { name: _fixtureName, ...voiceMetadata } = createSessionFixture().metadata!;
        const voiceSessions = Array.from({ length: 20 }, (_, index) => createSessionFixture({
            id: `voice-${index}`, serverId, active: false,
            metadata: { ...voiceMetadata, ...(index === 0 ? {} : { name: `Voice ${index}` }),
                ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }) },
        }));
        const listRows = await Promise.all([...ordinarySessions, ...voiceSessions]
            .map(session => createVoiceHistoryListRowFixture(session, { credentials: account.credentials })));
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v2/sessions/query' || path === '/v2/sessions' || path === '/v2/sessions/archived') {
                const archived = path === '/v2/sessions/query'
                    ? SessionListQueryV1Schema.parse(JSON.parse(String(init?.body))).storage === 'archived'
                    : path.endsWith('/archived');
                return Response.json({ sessions: archived ? [] : listRows, nextCursor: null, hasNext: false,
                    attentionNextCursor: null, attentionHasNext: false });
            }
            return request(input, init);
        });
        const projected = new Set<string>();
        const transcript = (id: string, text: string, version: number) => createSessionMessagesFixture({
            isLoaded: true, messagesVersion: version, messageIdsOldestFirst: [id],
            messagesById: { [id]: { id, localId: null, kind: 'user-text', createdAt: 1,
                get text() { projected.add(id); return text; } } },
        });
        const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const previousAct = environment.IS_REACT_ACT_ENVIRONMENT;
        environment.IS_REACT_ACT_ENVIRONMENT = true;
        const previousLanguage = getPreferredLanguage();
        await preloadTranslationsForSettings('en');
        await preloadTranslationsForSettings('es');
        setPreferredLanguageFromSettings('en');
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        let renders = 0;
        const state: { current: ReturnType<typeof useVoiceConversationHistory> | null } = { current: null };
        function Host() { renders += 1; state.current = useVoiceConversationHistory(); return null; }
        try {
            await act(async () => root.render(<Host />));
            await waitForHomeGovernance(async () => { await act(async () => {});
                expect(state.current?.coverageComplete).toBe(true);
                expect(state.current?.conversations).toHaveLength(20);
            });
            await act(async () => storage.getState().applySessions([...ordinarySessions, ...voiceSessions]));
            await act(async () => storage.setState(state => ({ sessionMessages: { ...state.sessionMessages,
                ...Object.fromEntries(voiceSessions.map(session => [session.id, transcript(session.id, 'Original turn', 1)])),
            } })));
            expect(projected.size).toBe(20);
            const selectedRows = storage.getState().sessionListRowsByServerId[serverId]!;
            const readMetadata = vi.fn(() => selectedRows['voice-0']!.metadata);
            await act(async () => storage.setState(state => ({ sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId, [serverId]: { ...selectedRows,
                    'voice-0': { ...selectedRows['voice-0']!, get metadata() { return readMetadata(); } },
                },
            } })));
            readMetadata.mockClear();
            await act(async () => storage.setState(state => ({ sessionMessages: { ...state.sessionMessages,
                unrelated: createSessionMessagesFixture(),
            } })));
            await act(async () => storage.getState().applySettingsLocal({ showLineNumbers: !storage.getState().settings.showLineNumbers }));
            await act(async () => storage.setState(state => ({ machines: { ...state.machines } })));
            expect(readMetadata).toHaveBeenCalledTimes(0);
            const settledRenders = renders;
            projected.clear();
            for (let index = 0; index < 10; index++) {
                await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{
                    sessionId: `ordinary-${index}`, patch: { pendingCount: index + 1 },
                }]));
            }
            expect.soft(renders - settledRenders, 'unrelated ordinary Session arrivals render no history').toBe(0);
            expect.soft(projected.size, 'unrelated arrivals project no voice transcripts').toBe(0);

            const before = state.current!.conversations;
            projected.clear();
            await act(async () => storage.setState(state => ({ sessionMessages: { ...state.sessionMessages,
                'voice-7': transcript('voice-7', 'Changed turn', 2),
            } })));
            expect.soft([...projected], 'one transcript change projects one conversation').toEqual(['voice-7']);
            expect(state.current?.conversations.find(row => row.address.sessionId === 'voice-7'))
                .toMatchObject({ lastLine: 'Changed turn', loadedMessageCount: 1 });
            expect.soft(state.current!.conversations.filter(row => before.includes(row)), 'unchanged conversation identities survive').toHaveLength(19);

            const beforeMetadataUpdate = state.current!.conversations;
            projected.clear();
            await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{
                sessionId: 'voice-7', patch: { pendingCount: 1, pendingBlockedCount: 1 },
            }]));
            expect(state.current?.conversations.find(row => row.address.sessionId === 'voice-7')?.hasBlockedInputs).toBe(true);
            expect(projected.size, 'metadata changes reuse the retained transcripts').toBe(0);
            expect(state.current!.conversations.filter(row => beforeMetadataUpdate.includes(row))).toHaveLength(19);

            const beforeLanguageUpdate = state.current!.conversations;
            const englishTitle = t('settingsVoice.history.conversationUntitled');
            expect(beforeLanguageUpdate.find(row => row.address.sessionId === 'voice-0')?.title).toBe(englishTitle);
            projected.clear();
            await act(async () => setPreferredLanguageFromSettings('es'));
            const spanishTitle = t('settingsVoice.history.conversationUntitled');
            expect(spanishTitle).not.toBe(englishTitle);
            expect.soft(state.current?.conversations.find(row => row.address.sessionId === 'voice-0')?.title,
                'mounted History receives the localized owner title without a Session write').toBe(spanishTitle);
            expect.soft(state.current!.conversations.filter(row => beforeLanguageUpdate.includes(row)),
                'only the localized fallback conversation changes identity').toHaveLength(19);
            expect(projected.size, 'a language change reuses all transcript content').toBe(0);

            await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{
                sessionId: 'voice-7', patch: { pendingCount: 0, pendingBlockedCount: 0 },
            }]));
            expect(state.current?.conversations.find(row => row.address.sessionId === 'voice-0')?.title,
                'summary reuse preserves the complete owner projection after another conversation updates').toBe(spanishTitle);
        } finally {
            await act(async () => root.unmount());
            setPreferredLanguageFromSettings(previousLanguage);
            container.remove();
            environment.IS_REACT_ACT_ENVIRONMENT = previousAct;
            account.request.mockImplementation(request);
        }
    });
    it('does not re-read either History corpus after an invalidation while the retained page is hidden', async () => {
        const reads: string[] = [];
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v2/sessions/query' || path === '/v2/sessions' || path === '/v2/sessions/archived') {
                reads.push(path === '/v2/sessions/query'
                    ? SessionListQueryV1Schema.parse(JSON.parse(String(init?.body))).storage
                    : path.endsWith('/archived') ? 'archived' : 'active');
                return Response.json({ sessions: [], nextCursor: null, hasNext: false,
                    attentionNextCursor: null, attentionHasNext: false });
            }
            return request(input, init);
        });
        const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const previousAct = environment.IS_REACT_ACT_ENVIRONMENT;
        environment.IS_REACT_ACT_ENVIRONMENT = true;
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const state: { current: ReturnType<typeof useVoiceConversationHistory> | null } = { current: null };
        function History() { state.current = useVoiceConversationHistory(); return null; }
        const present = (visible: boolean) => act(async () => root.render(
            <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={visible}>
                <History />
            </PluginSurfaceFocusEligibilityProvider>,
        ));
        const waitForBothCorpora = () => waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(state.current?.states.active?.phase).toBe('ready');
            expect(state.current?.states.archived?.phase).toBe('ready');
        });
        try {
            await present(true);
            await waitForBothCorpora();
            expect([...reads].sort()).toEqual(['active', 'archived']);
            reads.length = 0;

            await present(false);
            await act(async () => invalidateSessionListQueryHome(account.scope.serverId));
            expect.soft(reads, 'hidden History request starts').toEqual([]);

            await present(true);
            await waitForBothCorpora();
            expect([...reads].sort(), 'catch up on presentation').toEqual(['active', 'archived']);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            environment.IS_REACT_ACT_ENVIRONMENT = previousAct;
        }
    });

    it('pages active and archived custody on demand without transcript reads or unrelated arrival work', async () => {
        const serverId = account.scope.serverId;
        const requests: string[] = [];
        let bodyReads = 0;
        const metadataReads: string[] = [];
        const transcriptSessions = ['realtime-history', 'archived-realtime-history'].map((id, index) => createSessionFixture({
            id, serverId, active: false, archivedAt: index ? 10 : null,
            metadata: { ...createSessionFixture().metadata!, name: id, ...buildVoiceTranscriptHistorySessionMetadata() },
        }));
        const unrelatedSystemSession = createSessionFixture({ id: 'other-hidden', serverId, active: false,
            metadata: { ...createSessionFixture().metadata!,
                ...buildSystemSessionMetadataV1({ key: 'other-system', hidden: true }) } });
        const wire = async (id: string, voice: boolean, retired = false, realtime = false) => {
            const session = createSessionFixture({ id, active: false, archivedAt: retired ? 10 : null,
                metadata: { ...createSessionFixture().metadata!, name: id,
                    ...(realtime ? buildVoiceTranscriptHistorySessionMetadata()
                        : voice ? buildSystemSessionMetadataV1({ key: retired ? 'voice_conversation_retired' : 'voice_conversation', hidden: true }) : {}) } });
            return createVoiceHistoryListRowFixture(session, { credentials: account.credentials });
        };
        const [ordinary, older, retired, realtime, archivedRealtime] = await Promise.all([
            wire('ordinary', false), wire('older-voice', true), wire('retired-voice', true, true),
            wire('realtime-history', true, false, true), wire('archived-realtime-history', true, true, true),
        ]);
        const unrelatedSystem = await createVoiceHistoryListRowFixture(unrelatedSystemSession, { credentials: account.credentials });
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(createSessionReadBatchFetchBoundary(async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v2/sessions/query' || path === '/v2/sessions' || path === '/v2/sessions/archived') {
                const query = path === '/v2/sessions/query' ? SessionListQueryV1Schema.parse(JSON.parse(String(init?.body)))
                    : { storage: path.endsWith('/archived') ? 'archived' : 'active', cursor: url.searchParams.get('cursor') };
                requests.push(`${query.storage}:${query.cursor ?? 'first'}`);
                const archived = query.storage === 'archived';
                return Response.json({ sessions: archived ? [retired, archivedRealtime] : query.cursor ? [older, realtime] : [ordinary, unrelatedSystem],
                    nextCursor: archived || query.cursor ? null : encodeV2SessionListCursorV1('ordinary'),
                    hasNext: !archived && !query.cursor, attentionNextCursor: null, attentionHasNext: false });
            }
            const transcriptSession = [...transcriptSessions, unrelatedSystemSession].find(session => path === `/v2/sessions/${session.id}`);
            if (transcriptSession && (init?.method ?? 'GET') === 'GET') {
                metadataReads.push(transcriptSession.id);
                const detail = createPlainSessionByIdResponseFixture(transcriptSession);
                const row = [realtime, archivedRealtime, unrelatedSystem].find(row => row.id === transcriptSession.id)!;
                return Response.json({ ...detail, session: { ...detail.session, displayProjectionV1: row.displayProjectionV1 } });
            }
            if (/\/sessions\/[^/]+\/messages$/u.test(path)) bodyReads += 1;
            return request(input, init);
        }));
        const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const previousAct = environment.IS_REACT_ACT_ENVIRONMENT;
        environment.IS_REACT_ACT_ENVIRONMENT = true;
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        let renders = 0;
        let query = '';
        type History = ReturnType<typeof useVoiceConversationHistory> & Readonly<{
            coverageComplete?: boolean; loadNext?: () => Promise<void>;
        }>;
        const state: { current: History | null } = { current: null };
        function Host() { renders += 1; state.current = useVoiceConversationHistory(query); return null; }
        try {
            await act(async () => root.render(<Host />));
            expect(state.current?.coverageComplete).toBe(false);
            await waitForHomeGovernance(async () => {
                await act(async () => {});
                expect(requests).toEqual(expect.arrayContaining(['active:first', 'archived:first']));
                expect(state.current?.states.active).toMatchObject({ phase: 'ready' });
                expect(state.current?.states.archived).toMatchObject({ phase: 'ready' });
                expect(state.current?.conversations.map(row => row.address.sessionId)).toContain('retired-voice');
                // Unrelated summary windows advance within this Voice page, without a Load more gesture.
                expect(state.current?.conversations.map(row => row.address.sessionId)).toContain('older-voice');
                expect(state.current?.conversations).toEqual(expect.arrayContaining([
                    expect.objectContaining({ address: { serverId, sessionId: 'realtime-history' }, canContinue: false }),
                    expect.objectContaining({ address: { serverId, sessionId: 'archived-realtime-history' }, canContinue: false }),
                ]));
            });
            expect(metadataReads.sort(), 'metadata reads after initial discovery').toEqual(['archived-realtime-history', 'other-hidden', 'realtime-history']);
            await act(async () => { await state.current?.loadNext?.(); });
            await waitForHomeGovernance(async () => { await act(async () => {});
                expect(state.current?.conversations.map(row => row.address.sessionId)).toContain('older-voice'); });
            await waitForHomeGovernance(async () => {
                await act(async () => {});
                expect(state.current?.states.active?.phase).toBe('ready');
                expect(state.current?.states.archived?.phase).toBe('ready');
                expect(state.current?.coverageComplete).toBe(true);
            });
            const beforeSearchRequests = requests.length;
            query = 'OLDER';
            await act(async () => root.render(<Host />));
            expect(state.current?.conversations.map(row => row.address.sessionId)).toEqual(['older-voice']);
            expect(requests.length).toBe(beforeSearchRequests);
            await act(async () => storage.getState().applySessions([createSessionFixture({ id: 'older-voice', serverId,
                metadata: { ...createSessionFixture().metadata!, name: 'older-voice',
                    ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }) } })]));
            await act(async () => storage.setState(state => ({ sessionMessages: { ...state.sessionMessages,
                'older-voice': createSessionMessagesFixture({ isLoaded: true, messagesVersion: 1,
                    messageIdsOldestFirst: ['spoken-question', 'spoken-answer'], messagesById: {
                        'spoken-question': { id: 'spoken-question', kind: 'user-text', localId: null,
                            text: 'Is the release ready yet?', createdAt: 1 },
                        'spoken-answer': { id: 'spoken-answer', kind: 'agent-text', localId: null,
                            text: 'The release is ready', createdAt: 2 },
                    } }),
            } })));
            query = 'release';
            await act(async () => root.render(<Host />));
            // D1: transcript search and preview must preserve the canonical authored Session title.
            expect(state.current?.conversations).toMatchObject([{ title: 'older-voice', lastLine: 'The release is ready', loadedMessageCount: 2 }]);
            expect(requests.length).toBe(beforeSearchRequests);
            expect(bodyReads).toBe(0);
            expect(metadataReads.sort()).toEqual(['archived-realtime-history', 'other-hidden', 'realtime-history']);
            expect(state.current?.conversations.map(row => row.address.sessionId)).not.toContain('other-hidden');
            query = '';
            await act(async () => root.render(<Host />));
            const settledRenders = renders;
            const settledRequests = requests.length;
            for (let index = 0; index < 60; index++) await act(async () => storage.setState(state => ({
                sessionMessages: { ...state.sessionMessages, unrelated: createSessionMessagesFixture({ messagesVersion: index + 1 }) },
            })));
            expect(renders - settledRenders).toBe(0);
            expect(requests.length - settledRequests).toBe(0);
            expect(bodyReads).toBe(0);
            expect(metadataReads).toHaveLength(3);
            await act(async () => storage.setState({ settings: { ...storage.getState().settings,
                sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } },
                sessionOrganizationTagAssignmentsBySessionKey: {
                    [buildSessionOrganizationSessionKey(serverId, 'older-voice')]: { sessionId: 'older-voice', tagIds: ['private'] },
                } }));
            await act(async () => setScreenSharingPrivacyActive(true));
            expect(state.current?.conversations.map(row => row.address.sessionId)).not.toContain('older-voice');
            expect(state.current?.conversations.map(row => row.address.sessionId)).toContain('retired-voice');
            expect(requests.length).toBe(settledRequests);
            await act(async () => setScreenSharingPrivacyActive(false));
            expect(state.current?.conversations.map(row => row.address.sessionId)).toContain('older-voice');
            await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{ sessionId: 'older-voice',
                patch: { pendingCount: 1, pendingBlockedCount: 1 } }]));
            expect(state.current?.conversations.find(row => row.address.sessionId === 'older-voice')?.hasBlockedInputs).toBe(true);
            await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{ sessionId: 'older-voice',
                patch: { pendingCount: 0, pendingBlockedCount: 0 } }]));
            expect(state.current?.conversations.find(row => row.address.sessionId === 'older-voice')?.hasBlockedInputs).toBe(false);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            environment.IS_REACT_ACT_ENVIRONMENT = previousAct;
            account.request.mockImplementation(request);
        }
    });
});
