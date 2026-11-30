import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';
import {
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';
import { describe, expect, it } from 'vitest';

import {
    CORPUS_SESSION_LINKS_COLLECTION_ID,
    CORPUS_SOURCE_INSTANCES_COLLECTION_ID,
    CORPUS_SOURCE_INSTANCE_LIFECYCLE,
    CORPUS_USER_MARKS_COLLECTION_ID,
} from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { testkitLocator, testkitSnapshot, testkitViewer } from '../corpus/testkit/observations.test-support.js';
import type { TriageAdmittedSourceV1 } from './listEntries.js';
import { createTriageSearchEntriesActionHandler } from './searchEntries.js';

const SOURCE_A = Object.freeze({ pluginId: 'happier.example.sourcea', localId: 'forge-a' });
const SOURCE_B = Object.freeze({ pluginId: 'happier.example.sourceb', localId: 'forge-b' });
const INSTANCE_A = '11111111-1111-4111-8111-111111111111';
const INSTANCE_B = '22222222-2222-4222-8222-222222222222';

describe('createTriageSearchEntriesActionHandler cost contract', () => {
    it('dispatches 0 listScopeUnits RPCs while still scanning and returning matching search items', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        control.sourceInstances.seed(toCorpusStoredValue({
            instanceTag: `a${'0'.repeat(42)}`,
            sourceQualifiedId: `${SOURCE_A.pluginId}/${SOURCE_A.localId}`,
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
            configuredAtMs: 1,
            configured: TriageConfiguredSourceInstanceV1Schema.parse({
                v: 1,
                instance: { source: SOURCE_A, sourceInstanceId: INSTANCE_A },
                binding: {
                    purpose: 'triage-source',
                    account: { service: { pluginId: SOURCE_A.pluginId, localId: 'accounts' }, accountId: 'account-a' },
                },
                localInstanceKey: 'example/repo-a',
                configuration: { v: 1, token: 'routing-token-a' },
            }),
        }));
        control.sourceInstances.seed(toCorpusStoredValue({
            instanceTag: `b${'0'.repeat(42)}`,
            sourceQualifiedId: `${SOURCE_B.pluginId}/${SOURCE_B.localId}`,
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
            configuredAtMs: 2,
            configured: TriageConfiguredSourceInstanceV1Schema.parse({
                v: 1,
                instance: { source: SOURCE_B, sourceInstanceId: INSTANCE_B },
                binding: {
                    purpose: 'triage-source',
                    account: { service: { pluginId: SOURCE_B.pluginId, localId: 'accounts' }, accountId: 'account-b' },
                },
                localInstanceKey: 'example/repo-b',
                configuration: { v: 1, token: 'routing-token-b' },
            }),
        }));

        const scanHandleA = { role: 'scan-a' };
        const scanHandleB = { role: 'scan-b' };
        const scopeHandleA = { role: 'listScopeUnits-a' };
        const scopeHandleB = { role: 'listScopeUnits-b' };

        const admitted = [
            {
                contributor: { pluginId: SOURCE_A.pluginId, contributionId: SOURCE_A.localId, immutableGenerationId: 'gen-a' },
                protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 },
                descriptor: {
                    v: 1,
                    purpose: 'triage-source',
                    displayName: 'Forge A',
                    scopeUnit: { singularLabel: 'Repository', pluralLabel: 'Repositories' },
                    kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' }],
                },
                operations: { listInstances: {}, scan: scanHandleA, get: {}, listScopeUnits: scopeHandleA },
                surfaces: { detail: {} },
            },
            {
                contributor: { pluginId: SOURCE_B.pluginId, contributionId: SOURCE_B.localId, immutableGenerationId: 'gen-b' },
                protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 },
                descriptor: {
                    v: 1,
                    purpose: 'triage-source',
                    displayName: 'Forge B',
                    scopeUnit: { singularLabel: 'Project', pluralLabel: 'Projects' },
                    kinds: [{ id: 'issue', workflowSubject: 'issue', displayName: 'Issue' }],
                },
                operations: { listInstances: {}, scan: scanHandleB, get: {}, listScopeUnits: scopeHandleB },
                surfaces: { detail: {} },
            },
        ] as unknown as TriageAdmittedSourceV1[];

        let listScopeUnitsCalls = 0;
        let scanCalls = 0;

        const context = {
            signal: new AbortController().signal,
            services: {
                storage: {
                    account: {
                        collection: (definition: PluginAccountCollectionDefinition) => (
                            definition.id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID
                                ? collections.sourceInstances
                                : definition.id === CORPUS_USER_MARKS_COLLECTION_ID
                                    ? collections.userMarks
                                    : definition.id === CORPUS_SESSION_LINKS_COLLECTION_ID
                                        ? collections.sessionLinks
                                        : collections.sourceInstances
                        ),
                    },
                },
                targetedContributions: {
                    observeForSelf: () => ({
                        readCurrent: async () => ({
                            occurrenceId: 'occ-1',
                            contributions: admitted,
                            unavailablePlugins: [],
                        }),
                        dispose: () => {},
                    }),
                },
                actions: {
                    executeAdmittedTargetedOperation: async (operation: unknown) => {
                        if (operation === scopeHandleA || operation === scopeHandleB) {
                            listScopeUnitsCalls += 1;
                            return { kind: 'loaded', units: [] };
                        }
                        scanCalls += 1;
                        if (operation === scanHandleA) {
                            const result: TriageScanResultV1 = {
                                kind: 'complete',
                                observations: [{
                                    kind: 'present',
                                    localRef: {
                                        kindId: 'pull-request',
                                        collisionScope: 'example/repo-a',
                                        entryId: '42',
                                    },
                                    locator: testkitLocator(),
                                    snapshot: testkitSnapshot({
                                        title: 'Fix OAuth token refresh',
                                        scopeLabel: 'example/repo-a',
                                    }),
                                    viewer: testkitViewer(),
                                }],
                                evidence: { kind: 'walkFinished' },
                            };
                            return result;
                        }
                        const empty: TriageScanResultV1 = {
                            kind: 'complete',
                            observations: [],
                            evidence: { kind: 'walkFinished' },
                        };
                        return empty;
                    },
                },
            },
        } as unknown as PluginAccountActionContext;

        const result = await createTriageSearchEntriesActionHandler()({ query: 'OAuth', limit: 10 }, context);
        expect(result.failure).toBeUndefined();
        expect(result.items).toHaveLength(1);
        expect(result.items[0]?.title).toBe('Fix OAuth token refresh');
        expect(scanCalls).toBe(2);
        expect(listScopeUnitsCalls).toBe(0);
    });
});
