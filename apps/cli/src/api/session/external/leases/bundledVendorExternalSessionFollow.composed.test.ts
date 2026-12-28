import '@happier-dev/protocol/workflows/workflowV1';
import { appendFile, mkdir, readFile, realpath, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import axios from 'axios';

import { buildLinkedExternalSessionQualifiedIdentityV1, createPlainSessionOwnerMetadataEnvelopeV1,
    SessionMetadataTuplePatchV1Schema, SessionOwnerMetadataV1Schema, type ExternalSessionsSource } from '@happier-dev/protocol';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { expect, it, vi } from 'vitest';

import { EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { resolveExternalSessionTranscriptRefreshBinding } from '@/api/session/external/secureRefresh/resolveExternalSessionTranscriptRefreshBinding';
import { executeExternalSessionTranscriptPageAction, executeExternalSessionTranscriptReadAfterAction } from '@/session/actions/externalSessions/transcriptActions';
import { getExternalSessionFollowInventory } from '@/api/session/external/backgroundFollow/externalSessionFollowInventory';
import { writeExternalSessionFollowStatus } from '@/api/session/external/backgroundFollow/externalSessionBackgroundFollowMetadata';
import { loadLinkedExternalSessionFromRaw } from '@/api/session/external/takeover/loadLinkedExternalSession';
import { logger } from '@/ui/logger';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { writeCredentialsTokenOnly } from '@/persistence';
import { createAccountEncryptionCurrentnessFixture, createSessionReadBatchResponseFixture,
    createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { executeExternalSessionFollowPolicySetAction } from '@/session/actions/externalSessions/backgroundFollowAction';
import { executeExternalSessionAttachAction, executeExternalSessionDetachAction } from '@/session/actions/externalSessions/followLeaseActions';
import { resolveOccurrenceBoundExternalSessionFollowSurface } from '@/session/actions/externalSessions/providerOpsResolution';
import type { ExternalSessionFollowSource } from '@/session/external/admitProviderSessionFollowSource';
import { createExternalSessionOperationExclusion } from '@/session/external/operationExclusion';
import { withTempDir } from '@/testkit/fs/tempDir';

import { cursorAppSampleBubbles, writeCursorAppStore } from '../../../../../../../packages/plugins/cursor/src/agent/externalSessions/__fixtures__/appStore.test-support';
import { cursorCliSampleMessages, writeCursorCliStore } from '../../../../../../../packages/plugins/cursor/src/agent/externalSessions/__fixtures__/cliStore.test-support';
import { cursorFixtureRow, writeCursorNativeFixture } from '../../../../../../../packages/plugins/cursor/src/agent/externalSessions/__fixtures__/native.test-support';
import { createGrokNativeHistoryFixture } from '../../../../../../../packages/plugins/grok/src/agent/externalSessions/__fixtures__/grokNative.test-support';
import grokBuild from '../../../../../../../packages/plugins/grok/src/agent/externalSessions/__fixtures__/grok-build-2.0.15.json';
import { createKiroChatV1Fixture } from '../../../../../../../packages/plugins/kiro/src/agent/externalSessions/__fixtures__/kiroChatV1.test-support';
import { writeKimiFixture } from '../../../../../../../packages/plugins/kimi/src/agent/externalSessions/__fixtures__/kimiCode.test-support';
import * as geminiFixture from '../../../../../../../packages/plugins/gemini/src/agent/surfaces/sessions/external/__fixtures__/gemini064';
import * as qwenFixture from '../../../../../../../packages/plugins/qwen/src/agent/externalSessions/__fixtures__/qwen0253';
import { buildAuggieNativeSession } from '../../../../../../../packages/plugins/auggie/src/agent/surfaces/sessions/external/__fixtures__/nativeSession.test-support';
import { createDevinNativeFixture } from '../../../../../../../packages/plugins/devin/src/agent/externalSessions/__fixtures__/nativeSession.test-support';

import { acquireCanonicalExternalSessionFollowLease, canAttemptCanonicalExternalSessionLiveFollow } from './acquireCanonicalExternalSessionFollowLease';
import { createExternalSessionObservationDaemonProjection } from './createExternalSessionObservationDaemonProjection';
import { resolveExternalSessionObservationLinkInput } from './resolveExternalSessionObservationLinkInput';

import { createExternalSessionFollowLeaseManager } from './createExternalSessionFollowLeaseManager';
import { startExternalSessionPassiveObservation } from './startExternalSessionPassiveObservation';

const pluginFixtures = new URL('../../../../../../../packages/plugins/', import.meta.url);

async function recordedTurn(fixture: string, file: string) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, await readFile(new URL(fixture + '-initial.jsonl', pluginFixtures)));
    return async () => appendFile(file, await readFile(new URL(fixture + '-append.jsonl', pluginFixtures)));
}

const nativeId = 'fixture-native';
type VendorFixture = Readonly<{
    source: ExternalSessionsSource;
    remoteSessionId: string;
    append: () => void | Promise<void>;
    close?: () => void;
}>;

const vendors = [
    { name: 'Copilot', agentId: 'copilot', async seed(home) {
        const homeDir = join(home, '.copilot');
        const remoteSessionId = '38c772d9-22be-4e69-b733-2e7f9595662f';
        const append = await recordedTurn('copilot/src/agent/externalSessions/__fixtures__/copilot-1.0.123',
            join(homeDir, 'session-state', remoteSessionId, 'events.jsonl'));
        return { source: { kind: 'copilotHome', homeDir }, remoteSessionId, append };
    } },
    { name: 'Cursor JSONL', agentId: 'cursor', async seed(home) {
        const homeDir = join(home, '.cursor');
        const fixture = await writeCursorNativeFixture(homeDir);
        return { source: { kind: 'cursorHome', homeDir }, remoteSessionId: fixture.nativeSessionId,
            append: () => appendFile(fixture.transcriptPath, cursorFixtureRow('assistant', 'A later fixture turn')) };
    } },
    { name: 'Cursor CLI SQLite', agentId: 'cursor', async seed(home) {
        const homeDir = join(home, '.cursor');
        const store = await writeCursorCliStore(join(homeDir, 'acp-sessions', nativeId), { id: nativeId, keepOpen: true });
        const mtime = new Date('2026-12-01T10:00:00Z');
        await utimes(store.storePath, mtime, mtime);
        await utimes(store.storePath + '-wal', mtime, mtime);
        return { source: { kind: 'cursorHome', homeDir }, remoteSessionId: nativeId,
            append: () => store.setMessages([...cursorCliSampleMessages(), { role: 'user', content: 'A later fixture turn' }]),
            close: () => store.db.close() };
    } },
    { name: 'Cursor App SQLite', agentId: 'cursor', async seed(home) {
        const dataDir = join(home, '.cursor-app');
        const bubbles = cursorAppSampleBubbles();
        const store = await writeCursorAppStore(dataDir, { conversations: [{ id: nativeId, bubbles }], keepOpen: true });
        return { source: { kind: 'cursorApp', dataDir }, remoteSessionId: nativeId,
            append: () => store.putConversation({ id: nativeId, bubbles: [...bubbles, { id: 'later', type: 1, text: 'A later fixture turn' }] }),
            close: () => store.db.close() };
    } },
    { name: 'Kiro CLI V1', agentId: 'kiro', async seed(home) {
        const kiroHome = join(home, '.kiro');
        const fixture = await createKiroChatV1Fixture({ home: kiroHome });
        return { source: { kind: 'kiroChatStore', kiroHome }, remoteSessionId: fixture.sessionId,
            append: () => appendFile(fixture.transcriptPath, JSON.stringify({
                version: 'v1', kind: 'AssistantMessage', data: { content: [{ kind: 'text', data: 'A later fixture turn' }] },
            }) + '\n') };
    } },
    { name: 'Kimi', agentId: 'kimi', async seed(home) {
        const config = join(home, '.kimi');
        vi.stubEnv('KIMI_CODE_HOME', config);
        const remoteSessionId = 'session_fixture';
        const fixture = await writeKimiFixture(config, remoteSessionId);
        const append = await recordedTurn('kimi/src/agent/externalSessions/__fixtures__/kimi-2.9.1', fixture.wirePath);
        return { source: { kind: 'kimiCodeHome' }, remoteSessionId, append };
    } },
    { name: 'Droid local', agentId: 'droid', async seed(home) {
        const factoryDir = join(home, '.factory');
        const remoteSessionId = 'd0710955-8a29-499d-a48f-aaf311cc6bad';
        const append = await recordedTurn('droid/src/agent/externalSessions/__fixtures__/droid-1.30.0',
            join(factoryDir, 'sessions', '-workspace', remoteSessionId + '.jsonl'));
        return { source: { kind: 'droidFactoryDir', factoryDir }, remoteSessionId, append };
    } },
    { name: 'Grok local', agentId: 'grok', async seed(home) {
        vi.stubEnv('GROK_HOME', join(home, '.grok'));
        const fixture = await createGrokNativeHistoryFixture(home);
        return { source: { kind: 'grokHome' }, remoteSessionId: fixture.id,
            append: () => appendFile(fixture.historyPath, JSON.stringify({
                type: 'assistant', content: 'A later fixture turn', timestamp: '2026-10-01T10:00:04Z',
            }) + '\n') };
    } },
    { name: 'Grok Build SQLite', agentId: 'grok', async seed(home) {
        const grokHome = join(home, '.grok');
        vi.stubEnv('GROK_HOME', grokHome);
        const remoteSessionId = grokBuild.first.meta.sessionId;
        const directory = join(grokHome, 'agent-host', 'sessions', remoteSessionId);
        await mkdir(directory, { recursive: true });
        const db = openSqliteDatabaseSync(join(directory, 'session.sqlite'));
        db.exec('PRAGMA journal_mode = WAL; CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
        const upsert = db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
        async function writeTurn(turn: typeof grokBuild.first | typeof grokBuild.second) {
            for (const [hash, value] of Object.entries(turn.messages)) {
                upsert.run('agentKv:blob:' + hash, Buffer.from(value));
            }
            upsert.run('agentKv:blob:' + turn.meta.latestRootBlobIdHex, Buffer.from(turn.rootHex, 'hex'));
            await writeFile(join(directory, 'meta.json'), JSON.stringify(turn.meta));
        }
        try {
            await writeTurn(grokBuild.first);
            return { source: { kind: 'grokHome' }, remoteSessionId,
                append: () => writeTurn(grokBuild.second), close: () => db.close() };
        } catch (error) {
            db.close();
            throw error;
        }
    } },
    { name: 'Pi', agentId: 'pi', async seed(home) {
        const agentDir = join(home, '.pi', 'agent');
        const remoteSessionId = '01a25a3c-9c34-7255-82c0-e768bcea8211';
        vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);
        const append = await recordedTurn('pi/src/agent/externalSessions/__fixtures__/pi-1.8.0',
            join(agentDir, 'sessions', '--workspace--', '2026-12-09T09-57-31-316Z_' + remoteSessionId + '.jsonl'));
        return { source: { kind: 'piAgentDir', agentDir }, remoteSessionId, append };
    } },
    { name: 'Oh My Pi', agentId: 'ohMyPi', localId: 'ohmypi', async seed(home) {
        const agentDir = join(home, '.omp', 'agent');
        const remoteSessionId = '01a25a3e-d9d7-76d2-8a1e-c27322f3b005';
        vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);
        const append = await recordedTurn('ohmypi/src/agent/surfaces/sessions/external/__fixtures__/ohmypi-19.4.9',
            join(agentDir, 'sessions', '-fixture-work', '2026-12-09T09-59-58-167Z_' + remoteSessionId + '.jsonl'));
        return { source: { kind: 'ohMyPiAgentDir', agentDir }, remoteSessionId, append };
    } },
    { name: 'Claude', agentId: 'claude', async seed(home) {
        const configDir = join(home, '.claude');
        const projectId = '-workspace';
        const remoteSessionId = '149ed0c6-4f55-40b9-8df8-cbdf7e172f91';
        const append = await recordedTurn('claude/src/agent/surfaces/sessions/external/__fixtures__/claude-2.1.339',
            join(configDir, 'projects', projectId, remoteSessionId + '.jsonl'));
        return { source: { kind: 'claudeConfig', configDir, projectId }, remoteSessionId, append };
    } },
    { name: 'Gemini', agentId: 'gemini', watched: false, async seed(home) {
        const configDir = join(home, '.gemini');
        const chats = join(configDir, 'tmp', 'project', 'chats');
        await mkdir(chats, { recursive: true });
        await writeFile(join(configDir, 'projects.json'), JSON.stringify({ projects: { '/repo': 'project' } }));
        const file = join(chats, 'session-2026-10-20T10-00-8b6e1959.jsonl');
        await writeFile(file, geminiFixture.jsonl());
        return { source: { kind: 'geminiConfigDir', configDir }, remoteSessionId: geminiFixture.sessionId,
            append: () => appendFile(file, geminiFixture.jsonl([geminiFixture.user('u2', 'A later fixture turn')])) };
    } },
    { name: 'Qwen', agentId: 'qwen', watched: false, async seed(home) {
        const runtimeDir = join(home, '.qwen');
        const file = join(runtimeDir, 'projects', '-repo', 'chats', qwenFixture.sessionId + '.jsonl');
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, qwenFixture.jsonl());
        return { source: { kind: 'qwenRuntimeDir', runtimeDir }, remoteSessionId: qwenFixture.sessionId,
            append: () => appendFile(file, qwenFixture.jsonl([qwenFixture.record('u2', 'result', 'user',
                { message: { role: 'user', parts: [{ text: 'A later fixture turn' }] } })])) };
    } },
    { name: 'Auggie', agentId: 'auggie', watched: false, async seed(home) {
        const file = join(home, '.augment', 'sessions', 'native-session.json');
        await mkdir(dirname(file), { recursive: true });
        const write = (texts: readonly string[]) => writeFile(file, JSON.stringify(buildAuggieNativeSession(texts)));
        await write(['First fixture turn']);
        return { source: { kind: 'auggieHome' }, remoteSessionId: 'native-session',
            append: () => write(['First fixture turn', 'A later fixture turn']) };
    } },
    { name: 'CodeBuddy', agentId: 'codebuddy', watched: false, async seed(home) {
        const configDir = join(home, '.codebuddy');
        vi.stubEnv('CODEBUDDY_CONFIG_DIR', configDir);
        const file = join(configDir, 'projects', 'fixture-workspace', 'fixture-session.jsonl');
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, await readFile(new URL('codebuddy/src/agent/externalSessions/__fixtures__/codebuddy-2.170.0-producer.jsonl', pluginFixtures)));
        return { source: { kind: 'codebuddyHome' }, remoteSessionId: 'fixture-session',
            append: () => appendFile(file, JSON.stringify({ id: 'u2', parentId: 'result1', type: 'message', role: 'user',
                content: [{ type: 'input_text', text: 'A later fixture turn' }], timestamp: 1788851510005, cwd: '/fixture/workspace' }) + '\n') };
    } },
    { name: 'Devin local', agentId: 'devin', watched: false, async seed(home) {
        const devinHome = join(home, 'devin');
        const native = createDevinNativeFixture(devinHome);
        return { source: { kind: 'devinHome', devinHome }, remoteSessionId: native.sessionId,
            append: () => { native.append('A later fixture turn'); }, close: native.close };
    } },
    { name: 'FX', agentId: 'fx', async seed(home) {
        const remoteSessionId = 'w59GjpYn-yqg';
        const append = await recordedTurn('fx/src/agent/externalSessions/__fixtures__/fx-0.0.19',
            join(home, '.fx', 'sessions', 'v2', remoteSessionId, 'log.jsonl'));
        await mkdir(join(home, '.fx', 'sessions', 'v2', '.tmp'));
        return { source: { kind: 'fxHome' }, remoteSessionId, append };
    } },
] satisfies readonly { name: string; agentId: string; localId?: string; /** Read again on request; no file watch. */ watched?: false; seed(home: string): Promise<VendorFixture> }[];

it.each(vendors)('$name keeps its place in the linked transcript across page sizes, reopening and growth', async (vendor) => {
    const { agentId, seed } = vendor;
    const localId = vendor.localId ?? agentId;
    await withTempDir('vendor-session-follow-', async directory => {
        const home = await realpath(directory);
        const pluginId = 'happier.agent.' + localId;
        vi.stubEnv('HOME', home);
        vi.stubEnv('USERPROFILE', home);
        const fixture: VendorFixture = await seed(home);
        let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        let lease: Awaited<ReturnType<typeof acquireCanonicalExternalSessionFollowLease>> | undefined;
        const refresh = vi.fn();
        const projection = createExternalSessionObservationDaemonProjection({
            publishField: async () => {},
            isTranscriptRefreshDemanded: () => true,
            requestTranscriptRefresh: refresh,
        });
        try {
            runtime = await createAdmittedPluginRuntimeFixture({
                controller: pluginReloadController, happyHomeDir: join(home, 'happier'),
                runtimeOptions: { pluginIds: [pluginId] },
            });
            const { providerOps, resource } = await resolveOccurrenceBoundExternalSessionFollowSurface(agentId, '1000');
            if (!providerOps.listCandidates || !providerOps.resolveLinkIdentity || !providerOps.pageTranscript || !providerOps.readAfterTranscript) {
                throw new Error('Registered vendor history methods are missing');
            }
            const candidates = await providerOps.listCandidates({ source: fixture.source, includeTitles: false, limit: 10 });
            const selected = candidates.candidates.find(candidate => candidate.remoteSessionId === fixture.remoteSessionId);
            if (!selected) throw new Error('Browse did not find the vendor fixture');
            const resolved = await providerOps.resolveLinkIdentity({
                source: fixture.source, remoteSessionId: selected.remoteSessionId, metadata: { linkData: selected.linkData },
            });
            const linkData = resolved.externalSessionMetadata?.linkData ?? selected.linkData;
            const source = resolved.source;
            const remoteSessionId = resolved.remoteSessionId;
            const machineId = 'machine';
            const sessionId = 'linked-' + agentId;
            const qualifiedIdentity = buildLinkedExternalSessionQualifiedIdentityV1({ agent: { pluginId, localId }, sourceKind: source.kind });
            const linked: ExternalSessionFollowSource = {
                source, remoteSessionId, machineId, agentId, linkGeneration: '1000', sessionPath: null,
                metadata: { externalSessionV1: {
                    v: 1, source, remoteSessionId, machineId, agentId, linkedAtMs: 1000, qualifiedIdentity, linkData,
                } },
            };
            const request = { source, remoteSessionId, maxBytes: 64_000, maxItems: 40 };
            const page = await providerOps.pageTranscript({ ...request, direction: 'older' });
            expect(page.items.length).toBeGreaterThan(0);
            expect(page.tailCursor).toBeTruthy();
            // A marker says where the conversation stands, never how much was read to get there: whoever
            // looks with another page size finds the same place and reads on from it.
            const lastItem = await providerOps.pageTranscript({ ...request, maxItems: 1, direction: 'older' });
            expect(lastItem.tailCursor).toBe(page.tailCursor);

            const readsGrowth = async (cursor: string) => {
                const after = await providerOps.readAfterTranscript!({ ...request, cursor });
                expect(after.outcome).toBe('advanced');
                if (after.outcome !== 'advanced') return;
                expect(after.items.length).toBeGreaterThan(0);
                expect((await providerOps.readAfterTranscript!({ ...request, cursor: after.nextCursor })).outcome).toBe('already_current');
            };
            if (vendor.watched === false) {
                await fixture.append();
                await readsGrowth(lastItem.tailCursor!);
                return;
            }

            const observation = await resolveExternalSessionObservationLinkInput({ linked, sessionId });
            expect(canAttemptCanonicalExternalSessionLiveFollow({ observation, resource, providerOps }),
                'canonical follow gate refused the registered vendor reader').toBe(true);
            if (!observation) throw new Error('Registered vendor observation is missing');
            const acquire = (initialCursor?: string) => acquireCanonicalExternalSessionFollowLease({
                sessionId, machineId, resource, linked, observation, providerOps,
                maxBytes: request.maxBytes, maxItems: request.maxItems, initialCursor,
                providerSessionTarget: true, observationProjection: projection,
                credentials: { token: 'fixture', encryption: null },
            });
            lease = await acquire();
            const cursor = lease.readAcceptedCursor?.();
            expect(cursor).toBe(page.tailCursor);
            if (!cursor) throw new Error('Follow did not establish the vendor tail');
            await lease.release();
            lease = await acquire(cursor);
            expect(lease.readAcceptedCursor?.()).toBe(cursor);
            refresh.mockClear();

            await fixture.append();
            await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith({
                sessionId, resource: { linkGeneration: linked.linkGeneration, occurrenceId: resource.occurrenceId },
            }));
            await readsGrowth(cursor);
        } finally {
            await lease?.release();
            await projection.dispose();
            await runtime?.dispose();
            fixture.close?.();
            vi.unstubAllEnvs();
        }
    });
});

it('counts passive restore, Attach, renewal and physical refresh and retires a withdrawn viewer', async () => {
    await withConfiguredDaemonTestHome({
        prefix: 'passive-restore-count-',
        env: {
            HAPPIER_SERVER_URL: 'http://127.0.0.1:49153',
            HAPPIER_LOCAL_SERVER_URL: undefined,
            HAPPIER_TOKEN: undefined,
            HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined,
        },
    }, async ({ homeDir }) => {
        vi.stubEnv('HOME', homeDir);
        vi.stubEnv('USERPROFILE', homeDir);
        const pluginId = 'happier.agent.copilot';
        const agentId = 'copilot';
        const machineId = 'machine';
        const sessionId = 'restore-copilot';
        const archivedId = 'restore-archived-copilot';
        const credentials = { token: 'fixture-passive-account', encryption: null };
        const { source: requestedSource, remoteSessionId, append } = await vendors[0].seed(homeDir);
        const runtime = await createAdmittedPluginRuntimeFixture({
            controller: pluginReloadController, happyHomeDir: join(homeDir, 'happier'),
            runtimeOptions: { pluginIds: [pluginId] },
        });
        const followLeaseManager = createExternalSessionFollowLeaseManager();
        try {
            const { providerOps, resource } = await resolveOccurrenceBoundExternalSessionFollowSurface(agentId, '1000');
            if (!providerOps.resolveLinkIdentity || !providerOps.listCandidates) throw new Error('Expected the installed Copilot reader');
            const listed = await providerOps.listCandidates({ source: requestedSource, includeTitles: false, limit: 10 });
            const candidate = listed.candidates.find(item => item.remoteSessionId === remoteSessionId);
            if (!candidate) throw new Error('Browse did not find the synthetic Copilot record');
            const resolved = await providerOps.resolveLinkIdentity({
                source: requestedSource, remoteSessionId, metadata: { linkData: candidate.linkData },
            });
            const { source } = resolved;
            const qualifiedIdentity = buildLinkedExternalSessionQualifiedIdentityV1({
                agent: { pluginId, localId: agentId }, sourceKind: source.kind,
            });
            const createRow = (linkedAtMs: number) => createSessionRecordFixture({
                id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1,
                share: null,
                metadata: JSON.stringify({ v: 1, agentPresentation: { agentId } }),
                ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({
                    v: 1, nativeSession: { externalSessionV1: {
                        v: 1, agentId, machineId, remoteSessionId, source, qualifiedIdentity, linkedAtMs,
                        linkData: resolved.externalSessionMetadata?.linkData ?? candidate.linkData,
                        followPolicyV1: { v: 1, policy: 'background_follow', updatedAtMs: 1500 },
                    } },
                })),
            });
            const row = createRow(1000);
            const loaded = await loadLinkedExternalSessionFromRaw({
                credentials, rawSession: row, accountEncryptionMode: 'plain', machineId,
            });
            if (!loaded.ok) throw new Error('Synthetic stored link was refused: ' + loaded.error);
            const observation = await resolveExternalSessionObservationLinkInput({ linked: loaded.session, sessionId });
            expect(canAttemptCanonicalExternalSessionLiveFollow({ observation, resource, providerOps }),
                'synthetic stored link must resolve to a current transcript observer').toBe(true);
            const sessions = [row, { ...row, id: archivedId, archivedAt: 2000 }];
            await writeCredentialsTokenOnly(credentials);
            const inventory = getExternalSessionFollowInventory(credentials, machineId);
            for (const id of [sessionId, archivedId]) {
                await inventory.writePolicy(id, true, async () => {}, error => { throw error; });
            }
            const batchRequests: unknown[] = [];
            const exactReads: string[] = [];
            let viewerRow: typeof row | null = row;
            const restoreDiagnostics = vi.spyOn(logger, 'debug');
            const get = vi.spyOn(axios, 'get').mockImplementation(async (url, request) => {
                const path = new URL(url).pathname;
                expect(request?.headers?.Authorization).toBe('Bearer ' + credentials.token);
                if (path === '/v1/account/encryption/currentness') {
                    return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
                }
                const session = sessions.find(candidate => path === '/v2/sessions/' + candidate.id);
                if (!session) throw new Error('Unexpected Home GET ' + path);
                exactReads.push(session.id);
                const current = session.id === sessionId ? viewerRow : session;
                return current ? { status: 200, data: { session: current } } : { status: 404, data: { error: 'session_not_found' } };
            });
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, request, config) => {
                expect(new URL(url).pathname).toBe('/v2/sessions/read-batch');
                expect(config?.headers?.Authorization).toBe('Bearer ' + credentials.token);
                batchRequests.push(request);
                return { status: 200, data: createSessionReadBatchResponseFixture({ request, sessions }) };
            });
            const readsAtObservation: string[][] = [];
            const lifecycle = startExternalSessionPassiveObservation({
                machineId, startPaused: true, isRestoreEnabled: () => true, followLeaseManager,
                projection: {
                    reconcileLink: async () => {},
                    clearPassiveDemand: async () => {},
                    reconcileTranscriptDemand: async ({ resolved: input, demanded }) => {
                        expect(input.link.sessionId).toBe(sessionId);
                        if (demanded) readsAtObservation.push([...exactReads]);
                        // Settlement below the restore owner is covered by the
                        // canonical lease tests. Count only the first guarded read.
                        return { state: demanded ? 'not-observing' : 'not-demanded' };
                    },
                    removeLink: async () => {}, releaseLink: async () => {},
                },
            });
            try {
                await lifecycle.resume();
                expect(batchRequests).toEqual([expect.objectContaining({ sessionIds: [sessionId, archivedId] })]);
                const homePaths = get.mock.calls.map(([url]) => new URL(url).pathname);
                const failures = restoreDiagnostics.mock.calls
                    .filter(([event]) => event === '[externalSessions][internal_error]'
                        || event === '[externalSessions.follow] Lease acquisition failed');
                expect(readsAtObservation, `EA-07 reached guarded observation; Home paths: ${homePaths.join(', ')}; `
                    + `restore failures: ${JSON.stringify(failures)}`).toEqual([[sessionId]]);
                expect(exactReads).toEqual([sessionId]);
            } finally {
                await lifecycle.dispose();
            }

            const viewerManager = createExternalSessionFollowLeaseManager({ writeFollowStatus: writeExternalSessionFollowStatus });
            const refresh = vi.fn(viewerManager.requestTranscriptRefresh);
            const projection = createExternalSessionObservationDaemonProjection({
                publishField: async () => {},
                isTranscriptRefreshDemanded: viewerManager.hasTranscriptDemand,
                requestTranscriptRefresh: refresh,
            });
            const passive = startExternalSessionPassiveObservation({
                machineId, projection, followLeaseManager: viewerManager, startPaused: true,
                isRestoreEnabled: () => true,
                listCurrentLinks: async () => [{ sessionId, observation }],
            });
            const patch = vi.spyOn(axios, 'patch').mockImplementation(async (url, input) => {
                expect(new URL(url).pathname).toBe(`/v2/sessions/${sessionId}`);
                if (!viewerRow) return { status: 404, data: { error: 'session_not_found' } };
                const mutation = SessionMetadataTuplePatchV1Schema.parse(input);
                if (mutation.mode !== 'owner') throw new Error('Expected an owner metadata tuple mutation');
                expect(mutation).toMatchObject({ expectedOwnerMetadata: viewerRow.ownerMetadata,
                    sharedMetadata: { expectedVersion: viewerRow.metadataVersion } });
                viewerRow = { ...viewerRow, ownerMetadata: mutation.ownerMetadata, metadata: mutation.sharedMetadata.ciphertext,
                    metadataVersion: viewerRow.metadataVersion + 1, agentState: mutation.agentState.ciphertext,
                    agentStateVersion: viewerRow.agentStateVersion + 1 };
                return { status: 200, data: { success: true, metadataLayoutVersion: 1,
                    sharedMetadata: { version: viewerRow.metadataVersion }, agentState: { version: viewerRow.agentStateVersion } } };
            });
            const activeServerDir = join(homeDir, 'server');
            const context = {
                followLeaseManager: viewerManager, observationProjection: projection,
                operationExclusion: createExternalSessionOperationExclusion({ activeServerDir, ownerId: 'viewer' }),
                operationProgress: { activeServerDir, publish: async () => {} },
            };
            const attach = (leaseId: string, requestedRemoteSessionId = remoteSessionId) => executeExternalSessionAttachAction({
                machineId, sessionId, agentId, remoteSessionId: requestedRemoteSessionId, source, leaseId,
            }, context);
            const readCount = async <T>(operation: () => Promise<T>) => {
                const start = exactReads.length;
                const result = await operation();
                return { result, reads: exactReads.slice(start) };
            };
            try {
                expect(await readCount(() => attach('relink-viewer'))).toMatchObject({
                    result: { ok: true, renewed: false }, reads: [sessionId],
                });
                expect(patch).toHaveBeenCalledOnce();
                expect.soft(await readCount(() => attach('relink-viewer', 'another-native-session'))).toMatchObject({
                    result: { ok: false, errorCode: 'invalid_request', error: 'linked_session_identity_mismatch' }, reads: [],
                });
                expect.soft(await readCount(() => attach('relink-viewer'))).toMatchObject({
                    result: { ok: true, renewed: true }, reads: [sessionId],
                });
                await passive.resume();
                expect(viewerManager.isBackgroundFollowEnabled(sessionId)).toBe(true);
                if (!providerOps.pageTranscript || !providerOps.readAfterTranscript) throw new Error('Expected the Copilot transcript reader');
                const request = { source, remoteSessionId, maxBytes: 64_000, maxItems: 40 };
                const { tailCursor } = await providerOps.pageTranscript({ ...request, direction: 'older' });
                if (!tailCursor) throw new Error('Expected the initial Copilot transcript cursor');
                refresh.mockClear();
                await expect(executeExternalSessionFollowPolicySetAction({
                    machineId, sessionId, agentId, remoteSessionId, source, enabled: false,
                }, { ...context, reconcilePassiveFollowSession: passive.reconcileSession }))
                    .resolves.toMatchObject({ ok: true, enabled: false, leaseActive: true });
                await append();
                await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith({ sessionId, resource: {
                    linkGeneration: resource.linkGeneration, occurrenceId: resource.occurrenceId,
                } }));
                const after = await providerOps.readAfterTranscript({ ...request, cursor: tailCursor });
                expect(after.outcome).toBe('advanced');
                if (after.outcome !== 'advanced') throw new Error('Expected the appended Copilot turn');
                expect(JSON.stringify(after.items)).toContain('Happier history follow fixture');
                expect((await providerOps.readAfterTranscript({ ...request, cursor: after.nextCursor })).outcome).toBe('already_current');
                await expect(executeExternalSessionDetachAction({
                    machineId, sessionId, leaseId: 'relink-viewer',
                }, context)).resolves.toMatchObject({ ok: true, detached: true });
                expect(await viewerManager.requestTranscriptRefresh({ sessionId, resource }))
                    .toMatchObject({ requested: false, reason: 'not-demanded' });

                expect(await attach('relink-viewer')).toMatchObject({ ok: true });
                await viewerManager.setBackgroundFollowEnabled({ sessionId, resource, enabled: true });
                await viewerManager.detach({ sessionId, leaseId: 'relink-viewer' });
                expect(await readCount(() => viewerManager.requestTranscriptRefresh({ sessionId, resource }))).toMatchObject({
                    result: { requested: true }, reads: [sessionId],
                });
                expect(await attach('relink-viewer')).toMatchObject({ ok: true });
                expect(await attach('peer-viewer')).toMatchObject({ ok: true });
                viewerRow = createRow(2000);
                expect(await attach('successor-viewer')).toMatchObject({ ok: true, renewed: false });
                await passive.reconcileSession(sessionId, { state: 'disabled', linkGeneration: resource.linkGeneration });
                expect(viewerManager.isBackgroundFollowEnabled(sessionId)).toBe(true);
                refresh.mockClear();
                await append();
                await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith({ sessionId, resource: {
                    linkGeneration: '2000', occurrenceId: resource.occurrenceId,
                } }));
                expect(await readCount(() => attach('relink-viewer'))).toMatchObject({
                    result: { ok: false, error: 'external_session_source_changed', retryable: false }, reads: [sessionId],
                });
                expect.soft(viewerManager.countActiveLeases(sessionId)).toBe(1);
                expect(await readCount(() => attach('successor-viewer'))).toMatchObject({
                    result: { ok: true, renewed: true }, reads: [sessionId],
                });
                expect(await attach('withdrawn-viewer')).toMatchObject({ ok: true, renewed: false });
                viewerRow = null;
                expect(await readCount(() => attach('withdrawn-viewer'))).toMatchObject({
                    result: { ok: false, error: 'external_session_source_changed', retryable: false }, reads: [sessionId],
                });
                expect.soft(viewerManager.countActiveLeases(sessionId)).toBe(0);
                expect.soft(viewerManager.hasBackgroundFollowLease(sessionId)).toBe(false);
                expect(viewerManager.isBackgroundFollowEnabled(sessionId)).toBe(true);
                expect.soft(await readCount(() => viewerManager.requestTranscriptRefresh({
                    sessionId, resource: { ...resource, linkGeneration: '2000' },
                }))).toMatchObject({ result: { requested: false, reason: 'not-demanded' }, reads: [] });
            } finally {
                await passive.dispose();
                await viewerManager.dispose();
                await projection.dispose();
                get.mockRestore();
                patch.mockRestore();
                post.mockRestore();
                restoreDiagnostics.mockRestore();
            }
        } finally {
            await followLeaseManager.dispose();
            await runtime.dispose();
            vi.unstubAllEnvs();
        }
    });
});


it.each([
    { importedFrom: 'Claude', background: false },
    { importedFrom: 'Codex', background: true },
])('follows a stored $importedFrom import in Kilo after a WAL append', async ({ importedFrom, background }) => {
    await withConfiguredDaemonTestHome({
        prefix: 'kilo-import-follow-',
        env: {
            HAPPIER_SERVER_URL: 'http://127.0.0.1:49153',
            HAPPIER_LOCAL_SERVER_URL: undefined,
            HAPPIER_TOKEN: undefined,
            KILO_DB: undefined,
            HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined,
        },
    }, async ({ homeDir }) => {
        const root = await realpath(homeDir);
        const databasePath = join(root, 'imported.db');
        const fixture = (name: string) => readFile(new URL(
            'kilo/src/agent/externalSessions/__fixtures__/kilo-sqlite-7.8.40-' + name + '.sql', pluginFixtures,
        ), 'utf8');
        const db = openSqliteDatabaseSync(databasePath);
        const followLeaseManager = createExternalSessionFollowLeaseManager({ writeFollowStatus: writeExternalSessionFollowStatus });
        const refresh = vi.fn(followLeaseManager.requestTranscriptRefresh);
        const projection = createExternalSessionObservationDaemonProjection({
            publishField: async () => {},
            isTranscriptRefreshDemanded: followLeaseManager.hasTranscriptDemand,
            requestTranscriptRefresh: refresh,
        });
        try {
            db.exec('PRAGMA journal_mode = WAL');
            db.exec(await fixture('initial'));
            const remoteSessionId = String(db.prepare('SELECT id FROM session').get()?.id);
            const machineId = 'machine';
            const sessionId = 'stored-import';
            const agentId = 'kilo';
            const pluginId = 'happier.agent.kilo';
            const source = { kind: 'kiloStorage', storageRoot: root, databasePath };
            const identity = { agentId, machineId, remoteSessionId, source };
            const credentials = { token: 'fixture-kilo-owner', encryption: null };
            const qualifiedIdentity = buildLinkedExternalSessionQualifiedIdentityV1({
                agent: { pluginId, localId: agentId }, sourceKind: source.kind,
            });
            let row = createSessionRecordFixture({
                id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1, currentStorageState: 'machine_only',
                share: null,
                metadata: JSON.stringify({ v: 1, agentPresentation: { agentId } }),
                ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({
                    v: 1,
                    history: { forkV1: { v: 1, parentSessionId: importedFrom, parentCutoffSeqInclusive: 0,
                        createdAtMs: 1000, strategy: EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY } },
                    nativeSession: { externalSessionV1: { v: 1, ...identity, qualifiedIdentity, linkedAtMs: 1000 } },
                })),
            });
            const runtime = await createAdmittedPluginRuntimeFixture({
                controller: pluginReloadController, happyHomeDir: join(root, 'happier'),
                runtimeOptions: { pluginIds: [pluginId] },
            });
            const passive = startExternalSessionPassiveObservation({
                machineId, projection, followLeaseManager, startPaused: true, isRestoreEnabled: () => true,
            });
            const get = vi.spyOn(axios, 'get').mockImplementation(async (url, request) => {
                const path = new URL(url).pathname;
                expect(request?.headers?.Authorization).toBe('Bearer ' + credentials.token);
                if (path === '/v1/account/encryption/currentness') {
                    return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
                }
                expect(path).toBe('/v2/sessions/' + sessionId);
                return { status: 200, data: { session: row } };
            });
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, request, config) => {
                expect(new URL(url).pathname).toBe('/v2/sessions/read-batch');
                expect(config?.headers?.Authorization).toBe('Bearer ' + credentials.token);
                return { status: 200, data: createSessionReadBatchResponseFixture({ request, sessions: [row] }) };
            });
            const patch = vi.spyOn(axios, 'patch').mockImplementation(async (url, input) => {
                expect(new URL(url).pathname).toBe('/v2/sessions/' + sessionId);
                const mutation = SessionMetadataTuplePatchV1Schema.parse(input);
                if (mutation.mode !== 'owner') throw new Error('Expected an owner metadata mutation');
                expect(mutation.expectedOwnerMetadata).toEqual(row.ownerMetadata);
                row = { ...row, ownerMetadata: mutation.ownerMetadata, metadata: mutation.sharedMetadata.ciphertext,
                    metadataVersion: row.metadataVersion + 1, agentState: mutation.agentState.ciphertext,
                    agentStateVersion: row.agentStateVersion + 1 };
                return { status: 200, data: { success: true, metadataLayoutVersion: 1,
                    sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion } } };
            });
            try {
                await writeCredentialsTokenOnly(credentials);
                const pageRequest = { ...identity, direction: 'older' };
                const page = await executeExternalSessionTranscriptPageAction(
                    { ...pageRequest, retainedSessionId: sessionId }, { admittedMachineId: machineId },
                );
                expect(page).toMatchObject({ ok: true, tailCursor: expect.any(String) });
                if (!page.ok || !page.tailCursor) throw new Error('Expected a tail from the stored import');
                const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(root, 'device-key') });
                const emitExternalSessionTranscriptUpdate = vi.fn(async () => {});
                const context = {
                    deviceLocalSecretStorage, emitExternalSessionTranscriptUpdate,
                    followLeaseManager, observationProjection: projection, reconcilePassiveFollowSession: passive.reconcileSession,
                    operationExclusion: createExternalSessionOperationExclusion({ activeServerDir: root, ownerId: 'viewer' }),
                    operationProgress: { activeServerDir: root, publish: async () => {} },
                };
                if (background) {
                    await passive.resume();
                    const setPolicy = (requestedSource: ExternalSessionsSource) => executeExternalSessionFollowPolicySetAction({
                        ...identity, sessionId, source: requestedSource, enabled: true,
                    }, context);
                    expect.soft(await setPolicy({ ...source, databasePath: join(root, 'different.db') })).toMatchObject({
                        ok: false, errorCode: 'invalid_request', error: 'linked_session_identity_mismatch',
                    });
                    const enabled = await executeExternalSessionFollowPolicySetAction({ sessionId, enabled: true }, context);
                    expect(enabled, JSON.stringify(enabled)).toMatchObject({ ok: true, enabled: true, leaseActive: true });
                    await passive.pause();
                    await passive.resume();
                    expect(followLeaseManager.hasBackgroundFollowLease(sessionId)).toBe(true);
                } else {
                    expect.soft(await executeExternalSessionTranscriptPageAction(pageRequest)).toMatchObject({
                        ok: false, errorCode: 'invalid_request',
                    });
                    const attached = await executeExternalSessionAttachAction({
                        ...identity, sessionId, acceptedTailCursor: page.tailCursor,
                    }, context);
                    expect(attached, JSON.stringify(attached)).toMatchObject({ ok: true, acceptedTailCursor: page.tailCursor });
                }
                const binding = await resolveExternalSessionTranscriptRefreshBinding({
                    sessionId, cursor: page.tailCursor, deviceLocalSecretStorage,
                });
                expect(binding).not.toBeNull();
                db.exec(await fixture('append'));
                await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith({
                    sessionId, resource: { linkGeneration: '1000', occurrenceId: expect.any(String) },
                }));
                if (!background) await vi.waitFor(() => expect(emitExternalSessionTranscriptUpdate).toHaveBeenCalled());
                await expect(executeExternalSessionTranscriptReadAfterAction({
                    v: 1, binding, cursor: page.tailCursor,
                }, { deviceLocalSecretStorage })).resolves.toMatchObject({
                    result: { outcome: 'advanced', items: expect.arrayContaining([
                        expect.objectContaining({ raw: expect.objectContaining({ role: 'user' }) }),
                    ]) },
                });
            } finally {
                await passive.dispose();
                await runtime.dispose();
                get.mockRestore();
                post.mockRestore();
                patch.mockRestore();
            }
        } finally {
            await followLeaseManager.dispose();
            await projection.dispose();
            db.close();
        }
    });
});
