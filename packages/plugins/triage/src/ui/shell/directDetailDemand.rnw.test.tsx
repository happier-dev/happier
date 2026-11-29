// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { PluginUiAccountCollectionForDefinition, PluginUiDataClient } from '@happier-dev/plugin-sdk/ui';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/storage';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1, TriageListEntriesResultV1Schema } from '../../actions/listEntriesProtocol.js';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from '../../actions/entryDetailProtocol.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryResultV1Schema } from '../../actions/reobserveEntryProtocol.js';
import { TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1 } from '../../actions/savedViewsProtocol.js';
import { TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1 } from '../../actions/userMarksProtocol.js';
import { administerConfiguredSourceInstance } from '../../corpus/configuration/administerConfiguredSourceInstance.js';
import { createTestkitCorpusCollections } from '../../corpus/testkit/corpusCollections.test-support.js';
import { createTestkitAccountKv } from '../../settings/testkit/accountKv.test-support.js';
import { testkitLocator, testkitSnapshot, testkitViewer } from '../../corpus/testkit/observations.test-support.js';
import { testkitSourceInstanceDraft } from '../../sessions/testkit/entrySessionTestkit.test-support.js';
import { buildTriageRouteSubPathV1, TRIAGE_ROUTE_DEFAULT_LENS_V1 } from '../navigation/location.js';
import { renderSurface } from '../surface.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';
const ENTRY_TITLE = 'Direct route entry title';
const ENTRY_REF = Object.freeze({
    source: SOURCE,
    kindId: 'pull-request',
    collisionScope: 'example/repository',
    entryId: '54',
});

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
    await act(async () => {
        for (const fixture of mounted.splice(0)) await fixture.dispose();
    });
});

function createObservation() {
    return {
        sourceInstanceId: INSTANCE,
        observedAtMs: 1_760_000_100_000,
        outcome: {
            kind: 'present' as const,
            locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: ENTRY_TITLE }),
            viewer: testkitViewer({ involvement: ['reviewRequested'] }),
        },
    };
}

function createListResult() {
    const observation = createObservation();
    return TriageListEntriesResultV1Schema.parse({
        v: 1,
        configuredSources: [{
            sourceInstanceId: INSTANCE,
            configurationRowId: INSTANCE,
            source: SOURCE,
            displayLabel: 'Example account',
            available: true,
        }],
        configuredSourcesStatus: 'complete',
        window: {
            v: 1,
            rows: [{
                entryRef: ENTRY_REF,
                lane: '1-open',
                sortAtMs: 1_760_000_100_000,
                presence: { kind: 'present', observedAtMs: 1_760_000_100_000 },
                attention: {
                    level: 'required',
                    fromSourceInstanceId: INSTANCE,
                    reasonId: 'involvement/review-requested',
                    reasonLabel: 'Review requested',
                },
                selected: { kind: 'selected', sourceInstanceId: INSTANCE, reason: 'onlyPresent' },
                observation,
                otherObservations: [],
                observedByCount: 1,
            }],
            lanes: [{
                sourceInstanceId: INSTANCE,
                source: SOURCE,
                health: { kind: 'walkFinished' },
                exhausted: true,
            }],
            coverage: 'complete',
            assembledAtMs: 1_760_000_100_000,
        },
    });
}

describe('direct detail route demand isolation', () => {
    it('acquires a direct detail route without pulling the full parent list, then loads the list on dismiss', async () => {
        const corpus = createTestkitCorpusCollections();
        const draft = testkitSourceInstanceDraft({ source: SOURCE });
        await administerConfiguredSourceInstance({
            collections: corpus.collections,
            source: SOURCE,
            declaredPurpose: draft.binding.purpose,
            request: { kind: 'create', draft },
            nowMs: 1,
            mintSourceInstanceId: () => INSTANCE,
        });

        const accountKv = createTestkitAccountKv();
        const dataClient: PluginUiDataClient = {
            collection<TDefinition extends PluginAccountCollectionDefinition>(definition: TDefinition) {
                const collection = definition.id === 'source-instances' ? corpus.collections.sourceInstances
                    : definition.id === 'session-links' ? corpus.collections.sessionLinks
                    : definition.id === 'user-marks' ? corpus.collections.userMarks : null;
                if (collection === null) throw new Error(`Undeclared test Collection: ${definition.id}`);
                return collection as unknown as PluginUiAccountCollectionForDefinition<TDefinition>;
            },
            watchAccountData: async () => ({ dispose() {} }),
            accountKv: accountKv.kv,
            openCollectionQuery: async () => { throw new Error('This mount opens no UI query'); },
        };

        let listReads = 0;
        let exactReads = 0;
        let currentSubPath = buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            selection: ENTRY_REF,
        });

        const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'direct-detail-demand', mountNonce: 'direct-detail-demand-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                subPath: currentSubPath,
                surface: (context) => React.cloneElement(
                    renderSurface({ ...context, activity: { active: true } }) as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
                    { dataClient },
                ),
                surfaceContext: createSurfaceContextFixture({
                    mount: { kind: 'destination', destination: { pluginId: 'happier.triage', localId: 'triage' }, container: 'appPage' },
                }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope,
                    detailsPane: { available: true },
                }),
                handlers: {
                    replacePageLocation: ({ subPath }) => {
                        currentSubPath = subPath;
                        return subPath;
                    },
                    executeAction: async ({ action }) => {
                        const id = typeof action === 'string' ? action : action.localId;
                        if (id === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) {
                            listReads += 1;
                            return createListResult() as unknown as JsonValue;
                        }
                        if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
                            exactReads += 1;
                            return TriageReobserveEntryResultV1Schema.parse({
                                kind: 'observed',
                                entryRef: ENTRY_REF,
                                observation: createObservation(),
                            }) as unknown as JsonValue;
                        }
                        if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                            return { kind: 'unavailable' };
                        }
                        if (id === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
                            return { v: 1, pins: [] };
                        }
                        if (id === TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1) {
                            return { v: 1, availability: 'absent', views: [], revision: 'rev-1' };
                        }
                        throw new Error(`Unexpected action: ${id}`);
                    },
                },
            });
        });
        mounted.push(fixture);

        await vi.waitFor(() => expect(document.body.textContent).toContain(ENTRY_TITLE));
        expect(exactReads).toBe(1);
        expect(listReads).toBe(0);

        // Returning to the list demands the parent list.
        await act(async () => {
            await fixture.press(await fixture.getByRole('button', { name: 'Close details' }));
        });
        await vi.waitFor(() => expect(listReads).toBeGreaterThanOrEqual(1));
    });
});
