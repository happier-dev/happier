// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createHash } from 'node:crypto';
import {
    createPluginUiTestkit,
    createSurfaceContextFixture,
    createTestResourceInvocationContext,
    type PluginUiSemanticSurfaceAdapter,
    type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    createPluginUiHostApiResourceClient,
    createPluginUiResourceStore,
    type PluginUiResourceStore,
} from '../../../../plugin-ui/src/hostApi/resourceStore.js';
import {
    TESTKIT_SOURCE_INSTANCE_ID,
    testkitEntryRef,
    testkitObservation,
    testkitSnapshot,
} from '../corpus/testkit/observations.test-support.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { TRIAGE_SESSION_LINKS_RESOURCE_RUNTIME } from '../sessions/sessionLinksResource.js';
import { useTriageSessionLinkCandidates } from '../sessions/cockpit/useSessionLinkCandidates.js';
import { useTriageEntryDetail, type TriageEntryDetailInputSourceV1 } from '../ui/detail/useTriageEntryDetail.js';
import { useTriageListSessionActivityV1 } from '../ui/list/useListSessionActivity.js';
import { TriageLatestWidget } from '../ui/widget/latestWidget.js';
import { createTriageEphemeralSharedScopeFixture } from '../ui/window/ephemeralSharedScope.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
    await act(async () => {
        for (const fixture of mounted.splice(0)) await fixture.dispose();
    });
});

function withControlledActivity<TSurface extends (context: RenderContext) => unknown>(
    surface: TSurface,
    activeRef: { current: boolean },
) {
    return (context: RenderContext) => surface({ ...context, activity: { active: activeRef.current } });
}

describe('Round-2 Packet 1: inactive-surface demand & readiness gating', () => {
    it('R2-3: TriageLatestWidget suppresses list-window view demand while inactive and demands on active regain', async () => {
        const activeRef = { current: false };
        let listCalls = 0;
        const widgetSurface = defineUiSurface(() => <TriageLatestWidget />);

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'r2-3-widget', mountNonce: 'r2-3-widget-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: withControlledActivity(widgetSurface, activeRef),
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
                }),
                handlers: {
                    executeAction: async () => {
                        listCalls += 1;
                        return {
                            v: 1,
                            configuredSources: [],
                            configuredSourcesStatus: 'complete',
                            window: { v: 1, rows: [], lanes: [], coverage: 'complete', assembledAtMs: Date.now() },
                        };
                    },
                },
            });
        });
        mounted.push(fixture);
        await act(async () => { await Promise.resolve(); });
        expect(listCalls).toBe(0);

        activeRef.current = true;
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture()); });
        await vi.waitFor(() => expect(listCalls).toBe(1));
    });

    it('R2-4: useTriageSessionLinkCandidates suppresses list-window view demand while inactive and demands on active regain', async () => {
        const activeRef = { current: false };
        const sessionId = 'r2-4-session';
        let listCalls = 0;
        const scope = createTriageEphemeralSharedScopeFixture();
        const probe = defineUiSurface(() => {
            const result = useTriageSessionLinkCandidates(sessionId, '');
            return <Text value={result.status} />;
        });

        const base = createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope });
        const adapter: PluginUiSemanticSurfaceAdapter<typeof probe> = {
            async mount(input) {
                function HostedPicker(context: RenderContext): React.ReactElement {
                    const store = React.useMemo<PluginUiResourceStore>(() => {
                        const resourceStore = createPluginUiResourceStore({
                            client: createPluginUiHostApiResourceClient(context.hostApi),
                            pluginId: 'happier.triage',
                        });
                        return {
                            ...resourceStore,
                            requiresMachine(resource) {
                                if (typeof resource !== 'string' && 'hostRead' in resource) return false;
                                if (typeof resource !== 'string' && resource.pluginId !== 'happier.triage') return true;
                                const id = typeof resource === 'string' ? resource : resource.localId;
                                return PLUGIN_MANIFEST.contributes.resources.find((d) => d.id === id)?.execution?.target !== 'account';
                            },
                        };
                    }, [context.hostApi]);
                    React.useEffect(() => () => store.dispose(), [store]);
                    return React.cloneElement(
                        input.surface({ ...context, activity: { active: activeRef.current } }) as React.ReactElement<{
                            resourceStore?: PluginUiResourceStore;
                            resourceStoreGeneration?: unknown;
                            ephemeralSharedScope?: typeof scope;
                        }>,
                        { resourceStore: store, resourceStoreGeneration: scope, ephemeralSharedScope: scope },
                    );
                }
                return base.mount({ ...input, surface: (context) => React.createElement(HostedPicker, context) });
            },
        };

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'r2-4-candidates', mountNonce: 'r2-4-candidates-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: probe,
                surfaceContext: createSurfaceContextFixture({ target: { kind: 'session', sessionId, agentId: 'codex' } }),
                adapter,
                handlers: {
                    readResource: async () => {
                        const text = await TRIAGE_SESSION_LINKS_RESOURCE_RUNTIME.read(createTestResourceInvocationContext({
                            context: { kind: 'session', sessionId },
                            signal: new AbortController().signal,
                            readAction: async () => ({ ok: true, result: { kind: 'complete', links: [], lanes: [] } }),
                        }));
                        const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
                        return {
                            contentType: 'application/json',
                            digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
                            bytes,
                        };
                    },
                    executeAction: async () => {
                        listCalls += 1;
                        return {
                            v: 1,
                            configuredSources: [],
                            configuredSourcesStatus: 'complete',
                            window: { v: 1, rows: [], lanes: [], coverage: 'complete', assembledAtMs: Date.now() },
                        };
                    },
                },
            });
        });
        mounted.push(fixture);
        await act(async () => { await Promise.resolve(); });
        expect(listCalls).toBe(0);

        activeRef.current = true;
        await act(async () => {
            await fixture.updateSurface(createSurfaceContextFixture({ target: { kind: 'session', sessionId, agentId: 'codex' } }));
        });
        await vi.waitFor(() => expect(listCalls).toBe(1));
    });

    it('R2-6: useTriageListSessionActivityV1 unsubscribes from useSessionStates when inactive', async () => {
        const linked = testkitEntryRef();
        const entryRefs = [linked];
        const activeRef = { current: true };
        let watchCalls = 0;
        let readCalls = 0;

        const probe = defineUiSurface(() => {
            const state = useTriageListSessionActivityV1({ entryRefs, acquisition: 1, active: activeRef.current });
            return <Text value={state.linksStatus} />;
        });

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'r2-6-activity', mountNonce: 'r2-6-activity-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: probe,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
                }),
                handlers: {
                    watchSession: () => {
                        watchCalls += 1;
                    },
                    readSession: () => {
                        readCalls += 1;
                        return {
                            sessionId: 'sess-1',
                            lifecycle: 'active',
                            runtime: 'idle',
                            operational: 'ready',
                            pendingPermissions: [],
                            workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' },
                        };
                    },
                    executeAction: async () => ({
                        kind: 'entries',
                        entries: [{
                            entryRef: linked,
                            result: {
                                kind: 'complete',
                                links: [{ entryRef: linked, sessionId: 'sess-1', linkedAtMs: 1, displayPath: 'Entry' }],
                                lanes: [{
                                    source: linked.source,
                                    sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                    displayLabel: 'Example',
                                    kindIds: [linked.kindId],
                                    health: { kind: 'complete' },
                                }],
                            },
                        }],
                    }),
                },
            });
        });
        mounted.push(fixture);
        await vi.waitFor(() => expect(watchCalls).toBe(1));
        await vi.waitFor(() => expect(readCalls).toBe(1));

        // While active, a session invalidation re-reads the session
        await act(async () => { fixture.invalidateSession('sess-1', `sha256:${'a'.repeat(64)}`); });
        await vi.waitFor(() => expect(readCalls).toBe(2));

        // Transition to inactive -> session subscription is disposed, so invalidation causes zero reads
        activeRef.current = false;
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture()); });
        await act(async () => { fixture.invalidateSession('sess-1', `sha256:${'b'.repeat(64)}`); });
        await act(async () => { await Promise.resolve(); });
        expect(readCalls).toBe(2);
    });

    it('R2-11: useTriageEntryDetail suppresses version and readiness re-reads while inactive and re-arms on active regain', async () => {
        const entryRef = testkitEntryRef();
        const activeRef = { current: true };
        const sourceRef: { current: TriageEntryDetailInputSourceV1 } = {
            current: {
                selection: { entryRef, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID },
                observation: { ...testkitObservation(), entryRef, snapshot: testkitSnapshot({ version: 1 }) },
            },
        };
        let detailReads = 0;

        const probe = defineUiSurface(() => {
            const detail = useTriageEntryDetail(sourceRef.current);
            return <Text value={detail?.kind ?? 'none'} />;
        });

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'r2-11-detail', mountNonce: 'r2-11-detail-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: withControlledActivity(probe, activeRef),
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
                }),
                handlers: {
                    executeAction: async () => {
                        detailReads += 1;
                        return {
                            v: 1,
                            instance: {
                                instance: { source: entryRef.source, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID },
                                binding: {
                                    purpose: 'triage-source',
                                    account: { service: { pluginId: entryRef.source.pluginId, localId: 'accounts' }, accountId: 'acc-1' },
                                },
                                localInstanceKey: 'example/repo',
                                configuration: { v: 1 },
                                locator: { v: 1, displayLabel: 'example/repo' },
                            },
                            linkedSessions: [],
                        };
                    },
                },
            });
        });
        mounted.push(fixture);
        await vi.waitFor(() => expect(detailReads).toBe(1));

        // Transition to inactive, then bump observation version while inactive -> no re-read yet
        activeRef.current = false;
        sourceRef.current = {
            selection: { entryRef, sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID },
            observation: { ...testkitObservation(), entryRef, snapshot: testkitSnapshot({ version: 2 }) },
        };
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture()); });
        await act(async () => { await Promise.resolve(); });
        expect(detailReads).toBe(1);

        // Regain active -> re-arms and reads version 2 once
        activeRef.current = true;
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture()); });
        await vi.waitFor(() => expect(detailReads).toBe(2));

        // While inactive, requester readiness transitions false -> true -> no re-read while inactive
        activeRef.current = false;
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({ requesterExecutionReady: false })); });
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({ requesterExecutionReady: true })); });
        await act(async () => { await Promise.resolve(); });
        expect(detailReads).toBe(2);

        // Regain active -> re-arms on readiness revision edge and reads once
        activeRef.current = true;
        await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({ requesterExecutionReady: true })); });
        await vi.waitFor(() => expect(detailReads).toBe(3));
    });
});
