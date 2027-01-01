import { expect, it, vi } from 'vitest';
import { PluginUiExecuteActionRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PLUGIN_UI_HOST_API_VERSION_V1 } from '@happier-dev/protocol/plugins/ui';
import { createPluginUiHostApiClientFromTransport } from '../../../../../plugin-sdk/src/ui/clientTransport.js';
import { TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../projection/listWindow.js';
import { createNoPersistenceTriageFixture } from '../../projection/noPersistence.test-support.js';
import { TriageListEntriesInputV1Schema } from '../../actions/listEntriesProtocol.js';
import { testkitLocator, testkitSnapshot, testkitViewer } from '../../corpus/testkit/observations.test-support.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { createTriageEphemeralSharedScopeOriginFixture } from './ephemeralSharedScope.test-support.js';
import {
    acquireTriageListWindow,
    readTriageListWindowReadOwner,
    refreshTriageListWindow,
    setTriageListWindowLens,
    type TriageListWindowHostV1,
} from './mountedWindow.js';

it('keeps a retired populated mount inert when its admitted provider scan settles late', async () => {
    const source = { pluginId: 'happier.example.source', localId: 'example-forge' };
    const sourceInstanceId = '11111111-1111-4111-8111-111111111111';
    const fixture = createNoPersistenceTriageFixture({ sourceInstanceIds: [sourceInstanceId], externalOnly: true });
    let held: Promise<void> | undefined;
    let release = () => {};
    const scanState: { signal?: AbortSignal } = {};
    let entryId = 'baseline';
    const host: TriageListWindowHostV1 = {
        async executeAction(_action, rawInput, options) {
            fixture.setScan(async (_operation, _input, scanOptions) => {
                if (held) scanState.signal = scanOptions?.signal;
                if (held) await held;
                return { kind: 'complete', evidence: { kind: 'walkFinished' }, observations: [{
                    kind: 'present', localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId },
                    locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer(),
                }] };
            });
            return fixture.readEntries(TriageListEntriesInputV1Schema.parse(rawInput), options);
        },
    };
    const lifetime = createTriageEphemeralSharedScopeOriginFixture();
    const scope = lifetime.forExecutionOrigin('daemon-a');
    const lease = acquireTriageListWindow(host, scope);
    try {
        await refreshTriageListWindow('view', host, scope);
        const store = readTriageListWindowReadOwner(host, scope)!;
        expect(store.getSnapshot().window?.rows.map(row => row.entryRef.entryId)).toEqual(['baseline']);
        const published = vi.fn();
        store.subscribe(published);
        held = new Promise<void>(resolve => { release = resolve; });
        entryId = 'late-row';
        const pending = refreshTriageListWindow('manual', host, scope);
        await vi.waitFor(() => expect(scanState.signal).toBeDefined());
        lifetime.retire();
        published.mockClear();
        release();
        await pending;
        expect.soft(published).not.toHaveBeenCalled();
        expect.soft(store.getSnapshot().window?.rows.map(row => row.entryRef.entryId)).not.toContain('late-row');
        expect.soft(store.getRow(triageEntryRowKey({ source, kindId: 'pull-request', collisionScope: 'example/repository', entryId: 'late-row' }))).toBeNull();
        expect.soft(fixture.durableWriteAttempts).toEqual([]);
    } finally {
        release();
        lease.release();
        lifetime.retire();
    }
});

it.each(['Refresh', 'new search', 'scope retirement'] as const)(
    'releases an unanswered first roster read on %s', async demand => {
        const fixture = createNoPersistenceTriageFixture({ externalOnly: true });
        fixture.setScan(async () => ({
            kind: 'complete', evidence: { kind: 'walkFinished' }, observations: [{
                kind: 'present', localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId: 'fresh' },
                locator: testkitLocator(), snapshot: testkitSnapshot({ title: 'Fresh result' }), viewer: testkitViewer(),
            }],
        }));
        const emptyFixture = createNoPersistenceTriageFixture({ externalOnly: true, seedSourceInstances: false });
        const identity = { instanceId: 'roster-recovery', mountNonce: demand };
        const disconnected = new AbortController();
        const wire = { wireVersion: 1 as const, identity };
        const seenRosterRequests: string[] = [];
        const cancelled: string[] = [];
        let receive: ((message: unknown) => void) | undefined;
        let sendLateReply: (() => Promise<void>) | undefined;
        const client = await createPluginUiHostApiClientFromTransport({
            identity, authorPlugin: { id: 'happier.triage', version: '0.0.0' }, signal: disconnected.signal,
            transport: {
                subscribe(listener) { receive = listener; return { dispose() { receive = undefined; } }; },
                async send(message) {
                    if (message.kind === 'negotiate') {
                        receive?.({ ...wire, kind: 'negotiated', apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['executeAction'] });
                        return;
                    }
                    if (message.kind === 'cancel') {
                        cancelled.push(message.requestId);
                        return;
                    }
                    if (message.kind !== 'request' || message.method !== 'executeAction') return;
                    const payload = PluginUiExecuteActionRequestV1Schema.parse(message.payload);
                    const input = TriageListEntriesInputV1Schema.parse(payload.input);
                    const reply = async () => {
                        const result = await fixture.readEntries(input);
                        receive?.({ ...wire, kind: 'result', method: message.method, requestId: message.requestId, result });
                    };
                    if (input.limit === 0) {
                        seenRosterRequests.push(message.requestId);
                        if (seenRosterRequests.length === 1) {
                            // A valid but empty answer arriving for the old request must stay retired.
                            sendLateReply = async () => {
                                const result = await emptyFixture.readEntries(input);
                                receive?.({ ...wire, kind: 'result', method: message.method, requestId: message.requestId, result });
                            };
                            return;
                        }
                    }
                    await reply();
                },
            },
        });
        const host: TriageListWindowHostV1 = { executeAction: client.executeAction! };
        const lifetime = createTriageEphemeralSharedScopeOriginFixture();
        const scope = lifetime.forExecutionOrigin('daemon-a');
        const lease = acquireTriageListWindow(host, scope, { pending: false, revision: 1, sourceMachine: { pending: false, ready: true } });
        const store = readTriageListWindowReadOwner(host, scope)!;
        const first = refreshTriageListWindow('view', host, scope);
        let fresh: Promise<void> | undefined;
        try {
            expect(store.getSnapshot()).toMatchObject({ pending: 'initial', passes: 0, configuredSources: [] });
            expect(seenRosterRequests).toHaveLength(1);
            if (demand === 'scope retirement') {
                lifetime.retire();
            } else if (demand === 'Refresh') {
                fresh = refreshTriageListWindow('manual', host, scope);
            } else {
                setTriageListWindowLens({ ...TRIAGE_LIST_DEFAULT_LENS_V1, query: 'fresh' }, host, scope);
            }
            await vi.waitFor(() => expect(cancelled).toEqual([seenRosterRequests[0]]));
            await first;
            if (demand === 'scope retirement') {
                expect(seenRosterRequests).toHaveLength(1);
                return;
            }
            await fresh;
            expect(seenRosterRequests).toHaveLength(2);
            expect(seenRosterRequests[1]).not.toBe(seenRosterRequests[0]);
            expect(store.getSnapshot().window?.rows.map(row => row.entryRef.entryId)).toEqual(['fresh']);
            await sendLateReply?.();
            expect(store.getSnapshot()).toMatchObject({ pending: 'idle', passes: 1 });
            expect(store.getSnapshot().window?.rows.map(row => row.entryRef.entryId)).toEqual(['fresh']);
        } finally {
            disconnected.abort();
            lease.release();
            lifetime.retire();
            await first;
            await fresh;
        }
    },
);
