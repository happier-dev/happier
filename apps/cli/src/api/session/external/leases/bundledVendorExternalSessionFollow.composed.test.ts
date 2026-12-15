import '@happier-dev/protocol/workflows/workflowV1';
import { appendFile, mkdir, readFile, realpath, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { buildLinkedExternalSessionQualifiedIdentityV1, type ExternalSessionsSource } from '@happier-dev/protocol';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { expect, it, vi } from 'vitest';

import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveOccurrenceBoundExternalSessionFollowSurface } from '@/session/actions/externalSessions/providerOpsResolution';
import type { ExternalSessionFollowSource } from '@/session/external/admitProviderSessionFollowSource';
import { withTempDir } from '@/testkit/fs/tempDir';

import { cursorAppSampleBubbles, writeCursorAppStore } from '../../../../../../../packages/plugins/cursor/src/agent/externalSessions/__fixtures__/appStore.test-support';
import { cursorCliSampleMessages, writeCursorCliStore } from '../../../../../../../packages/plugins/cursor/src/agent/externalSessions/__fixtures__/cliStore.test-support';
import { cursorFixtureRow, writeCursorNativeFixture } from '../../../../../../../packages/plugins/cursor/src/agent/externalSessions/__fixtures__/native.test-support';
import { createGrokNativeHistoryFixture } from '../../../../../../../packages/plugins/grok/src/agent/externalSessions/__fixtures__/grokNative.test-support';
import grokBuild from '../../../../../../../packages/plugins/grok/src/agent/externalSessions/__fixtures__/grok-build-2.0.15.json';
import { createKiroChatV1Fixture } from '../../../../../../../packages/plugins/kiro/src/agent/externalSessions/__fixtures__/kiroChatV1.test-support';
import { writeKimiFixture } from '../../../../../../../packages/plugins/kimi/src/agent/externalSessions/__fixtures__/kimiCode.test-support';

import { acquireCanonicalExternalSessionFollowLease, canAttemptCanonicalExternalSessionLiveFollow } from './acquireCanonicalExternalSessionFollowLease';
import { createExternalSessionObservationDaemonProjection } from './createExternalSessionObservationDaemonProjection';
import { resolveExternalSessionObservationLinkInput } from './resolveExternalSessionObservationLinkInput';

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
] satisfies readonly { name: string; agentId: string; localId?: string; seed(home: string): Promise<VendorFixture> }[];

it.each(vendors)('$name watches the linked vendor transcript after reopening', async (vendor) => {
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
            const after = await providerOps.readAfterTranscript({ ...request, cursor });
            expect(after.outcome).toBe('advanced');
            if (after.outcome !== 'advanced') return;
            expect(after.items.length).toBeGreaterThan(0);
            expect((await providerOps.readAfterTranscript({ ...request, cursor: after.nextCursor })).outcome).toBe('already_current');
        } finally {
            await lease?.release();
            await projection.dispose();
            await runtime?.dispose();
            fixture.close?.();
            vi.unstubAllEnvs();
        }
    });
});
