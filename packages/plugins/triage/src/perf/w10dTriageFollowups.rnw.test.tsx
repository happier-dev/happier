// @vitest-environment jsdom
import { act, cloneElement, type ReactElement } from 'react';
import { createHash } from 'node:crypto';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import {
    createPluginUiTestkit,
    createSurfaceContextFixture,
    createTestResourceInvocationContext,
    type PluginUiSemanticSurfaceAdapter,
    type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import {
    testkitEntryRef,
    testkitObservation,
    TESTKIT_SOURCE_INSTANCE_ID,
} from '../corpus/testkit/observations.test-support.js';
import {
    foldTriageListWindow,
    TRIAGE_LIST_DEFAULT_LENS_V1,
    triageEntryRowKey,
} from '../projection/listWindow.js';
import { toTriageListWireRows } from '../projection/listWindowWire.js';
import * as mountedWindow from '../ui/window/mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from '../ui/window/ephemeralSharedScope.test-support.js';
import { TRIAGE_SESSION_LINKS_RESOURCE_RUNTIME } from '../sessions/sessionLinksResource.js';
import type { TriageReadSourceSessionLinksResultV1 } from '../actions/sessionLinksProtocol.js';
import { useTriageSessionLinkCandidates } from '../sessions/cockpit/useSessionLinkCandidates.js';
import {
    createPluginUiHostApiResourceClient,
    createPluginUiResourceStore,
    type PluginUiResourceStore,
} from '../../../../plugin-ui/src/hostApi/resourceStore.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { useTriageSettledLocation } from '../ui/shell/settledLocation.js';
import { buildTriageRouteSubPathV1, readTriageRouteLensV1 } from '../ui/navigation/location.js';
import { TRIAGE_SURFACE_INITIAL_STATE_V1 } from '../ui/state/surface.js';
import type { TriageListDisplayRowV1 } from '../ui/marks/pinnedRows.js';

vi.mock('../ui/window/mountedWindow.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../ui/window/mountedWindow.js')>();
    return {
        ...actual,
        projectTriageListWindow: vi.fn(actual.projectTriageListWindow),
    };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ENTRY = testkitEntryRef();
const SESSION = 'session-link-picker-perf';
const mounted: PluginUiTestkit[] = [];
const releases: Array<() => void> = [];

async function readRelationsResource(read: () => Promise<TriageReadSourceSessionLinksResultV1>) {
    const text = await TRIAGE_SESSION_LINKS_RESOURCE_RUNTIME.read(createTestResourceInvocationContext({
        context: { kind: 'session', sessionId: SESSION },
        signal: new AbortController().signal,
        readAction: async (ref) => ref.pluginId === 'happier.channels'
            ? { ok: false, errorCode: 'plugin_action_not_found', error: 'Channels is not installed in this fixture.' }
            : { ok: true, result: await read() },
    }));
    const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
    return {
        contentType: 'application/json',
        digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
        bytes,
    };
}

function resourceAdapter(
    scope: ReturnType<typeof createTriageEphemeralSharedScopeFixture>,
): PluginUiSemanticSurfaceAdapter<ReturnType<typeof defineUiSurface>> {
    const base = createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope });
    return {
        async mount(input) {
            function HostedPicker(context: RenderContext): ReactElement {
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
                            return PLUGIN_MANIFEST.contributes.resources.find(
                                (declaration) => declaration.id === id,
                            )?.execution?.target !== 'account';
                        },
                    };
                }, [context.hostApi]);
                React.useEffect(() => () => store.dispose(), [store]);
                return cloneElement(
                    input.surface(context) as ReactElement<{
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
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
    for (const release of releases.splice(0)) release();
});

describe('W10-D Triage UI hook follow-up cost contracts', () => {
    it('1A: useTriageSessionLinkCandidates does not re-call projectTriageListWindow when query changes', async () => {
        const scope = createTriageEphemeralSharedScopeFixture();
        const lane = {
            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            source: ENTRY.source,
            health: { kind: 'walkFinished' as const },
            exhausted: true,
        };
        const folded = foldTriageListWindow({
            observations: [{ ...testkitObservation(), entryRef: ENTRY }],
            lanes: [lane],
            activeSourceInstanceIds: [TESTKIT_SOURCE_INSTANCE_ID],
            configuredSourcesStatus: 'complete',
            lens: TRIAGE_LIST_DEFAULT_LENS_V1,
            assembledAtMs: Date.now(),
        });
        const seedHost = {
            executeAction: async () => ({
                v: 1,
                configuredSources: [{
                    sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                    configurationRowId: TESTKIT_SOURCE_INSTANCE_ID,
                    source: ENTRY.source,
                    available: true,
                }],
                configuredSourcesStatus: 'complete',
                window: {
                    v: 1,
                    rows: toTriageListWireRows(folded),
                    lanes: [lane],
                    coverage: 'complete',
                    assembledAtMs: Date.now(),
                },
            }),
        };
        const lease = mountedWindow.acquireTriageListWindow(seedHost, scope);
        releases.push(() => lease.release());
        await mountedWindow.refreshTriageListWindow('manual', seedHost, scope);

        let setQueryExternal!: (next: string) => void;
        const probe = defineUiSurface(() => {
            const [query, setQuery] = React.useState('');
            setQueryExternal = setQuery;
            const result = useTriageSessionLinkCandidates(SESSION, query);
            return <Text value={`${result.status}:${result.candidates.length}:${query}`} />;
        });

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'session-link-perf-probe', mountNonce: 'session-link-perf-mount' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: probe,
                surfaceContext: createSurfaceContextFixture({
                    target: { kind: 'session', sessionId: SESSION, agentId: 'codex' },
                    targetedContributions: {
                        ...createSurfaceContextFixture().targetedContributions!,
                        points: [{
                            pointId: 'sources',
                            protocols: [{
                                protocol: { id: 'happier.triage/sources', version: 1 },
                                contributions: [{
                                    contributor: {
                                        pluginId: ENTRY.source.pluginId,
                                        contributionId: ENTRY.source.localId,
                                        occurrenceId: 'picker-source-perf-1',
                                        sourceCustody: { kind: 'development', registeredRootId: 'picker-root' },
                                    },
                                    protocol: { id: 'happier.triage/sources', version: 1 },
                                    descriptor: {
                                        v: 1,
                                        purpose: 'triage-source',
                                        displayName: 'Example forge',
                                        kinds: [{ id: ENTRY.kindId, workflowSubject: 'pullRequest', displayName: 'Pull request' }],
                                    },
                                    operations: [],
                                    surfaces: [],
                                }],
                            }],
                        }],
                    },
                }),
                adapter: resourceAdapter(scope),
                handlers: {
                    readResource: () => readRelationsResource(async () => ({
                        kind: 'complete',
                        links: [],
                        lanes: [{
                            source: ENTRY.source,
                            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                            displayLabel: 'Example forge',
                            kindIds: [ENTRY.kindId],
                            health: { kind: 'complete' },
                        }],
                    })),
                    executeAction: async () => {
                        throw new Error('Picker mount must not refresh sources');
                    },
                },
            });
        });
        mounted.push(fixture);
        await vi.waitFor(() => fixture.getByText('ready:1:'));

        const projectSpy = vi.mocked(mountedWindow.projectTriageListWindow);
        projectSpy.mockClear();

        const keystrokes = ['n', 'no', 'nor', 'norm', 'norma', 'normal', 'normali', 'normaliz', 'normalize', 'nomatch'];
        for (const nextQuery of keystrokes) {
            await act(async () => {
                setQueryExternal(nextQuery);
            });
        }
        await vi.waitFor(() => fixture.getByText('ready:0:nomatch'));
        // Typing 10 keystrokes must not re-project/re-fold the list window.
        expect(projectSpy).toHaveBeenCalledTimes(0);
    });

    it('3B: useTriageSettledLocation looks up located row via rowsByKey.get instead of scanning rowsByKey.values', async () => {
        const count = 300;
        const rowsByKey = new Map<string, Readonly<{ sectionId: string; row: TriageListDisplayRowV1 }>>();
        let targetRef!: TriageEntryRefV1;
        for (let i = 0; i < count; i += 1) {
            const entryRef = testkitEntryRef({ entryId: String(i + 1) });
            const key = triageEntryRowKey(entryRef);
            if (i === 249) targetRef = entryRef;
            rowsByKey.set(key, {
                sectionId: 'everythingElse',
                row: {
                    key,
                    entryRef,
                    sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                    materialized: true,
                    pinned: false,
                    title: `Row ${i + 1}`,
                    scopeLabel: 'org/repo',
                    identifierLabel: `#${i + 1}`,
                    lifecycleLabel: 'Open',
                    sortAtMs: 1_760_000_000_000 + i,
                    attention: null,
                    presence: { kind: 'present', observedAtMs: 1_760_000_000_000 + i },
                    observedByCount: 1,
                } as unknown as TriageListDisplayRowV1,
            });
        }

        const valuesSpy = vi.spyOn(rowsByKey, 'values');
        const getSpy = vi.spyOn(rowsByKey, 'get');
        const applyLensEdit = vi.fn();
        const subPath = buildTriageRouteSubPathV1({
            ...readTriageRouteLensV1(TRIAGE_SURFACE_INITIAL_STATE_V1),
            selection: targetRef,
        });

        function Harness() {
            useTriageSettledLocation({
                subPath,
                launch: undefined,
                pageLaunch: undefined,
                configuredSources: [],
                targetedContributions: createSurfaceContextFixture().targetedContributions!,
                readEntryActivation: () => null,
                surface: TRIAGE_SURFACE_INITIAL_STATE_V1,
                rowsByKey,
                windowSettled: true,
                applyLensEdit,
                observeRoute: (current) => current,
            });
            return null;
        }

        const container = document.createElement('div');
        const root = createRoot(container);
        await act(async () => {
            root.render(React.createElement(Harness));
        });

        expect(applyLensEdit).toHaveBeenCalledTimes(1);
        expect(applyLensEdit).toHaveBeenCalledWith(
            {
                kind: 'rowActivated',
                sectionId: 'everythingElse',
                entryRef: targetRef,
                sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
            },
            'selection',
            undefined,
        );
        expect(valuesSpy).toHaveBeenCalledTimes(0);
        expect(getSpy).toHaveBeenCalledTimes(1);

        await act(async () => {
            root.unmount();
        });
    });
});
