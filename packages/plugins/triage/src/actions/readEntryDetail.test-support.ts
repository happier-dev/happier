import type { PluginInvocationCaller } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import {
    type PluginAccountCollectionDefinition,
} from '@happier-dev/plugin-sdk/collections';
import {
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageConfiguredSourceInstanceV1,
    type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';

import type { CorpusCollectionsV1 } from '../corpus/collections/bindCorpusCollections.js';
import {
    CORPUS_SESSION_LINKS_COLLECTION_ID,
    CORPUS_SOURCE_INSTANCES_COLLECTION_ID,
    CORPUS_SOURCE_INSTANCE_LIFECYCLE,
} from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import {
    TriageReadEntryDetailInputV1Schema,
} from './entryDetailProtocol.js';
import type { TriageAdmittedSourceV1 } from './listEntries.js';

export const SOURCE = Object.freeze({ pluginId: 'happier.example.forge', localId: 'example-forge' });
export const OTHER_SOURCE = Object.freeze({ pluginId: 'happier.example.tracker', localId: 'example-tracker' });
export const INSTANCE_A = '11111111-1111-4111-8111-111111111111';
export const INSTANCE_B = '22222222-2222-4222-8222-222222222222';
export const SESSION_ID = 'session-1';

export const ENTRY_REF: TriageEntryRefV1 = Object.freeze({
    source: SOURCE,
    kindId: 'pull-request',
    collisionScope: 'example/repository',
    entryId: '17',
});

export function configuredInstance(input: Readonly<{
    source: Readonly<{ pluginId: string; localId: string }>;
    sourceInstanceId: string;
    token: string;
}>): TriageConfiguredSourceInstanceV1 {
    return TriageConfiguredSourceInstanceV1Schema.parse({
        v: 1,
        instance: { source: input.source, sourceInstanceId: input.sourceInstanceId },
        binding: {
            purpose: 'triage-source',
            account: {
                service: { pluginId: input.source.pluginId, localId: 'accounts' },
                accountId: `account-${input.token}`,
            },
        },
        localInstanceKey: `${input.source.localId}/${input.token}`,
        configuration: { v: 1, token: input.token },
        locator: { v: 1, displayLabel: `${input.source.localId} ${input.token}` },
    });
}

export function instanceRow(input: Readonly<{
    tag: string;
    configured: TriageConfiguredSourceInstanceV1;
    lifecycle?: 'active' | 'retired';
}>): CorpusSourceInstanceRowV1 {
    return {
        instanceTag: input.tag,
        sourceQualifiedId: `${input.configured.instance.source.pluginId}/${input.configured.instance.source.localId}`,
        lifecycle: input.lifecycle === 'retired'
            ? CORPUS_SOURCE_INSTANCE_LIFECYCLE.retired
            : CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs: 1_000,
        configured: input.configured,
        ...(input.lifecycle === 'retired' ? { retiredReason: 'userRemoved' as const } : {}),
    };
}

export function caller(pluginId: string): PluginInvocationCaller {
    return {
        kind: 'plugin',
        pluginId,
        contribution: { id: 'triage', qualifiedId: `${pluginId}/triage` },
        occurrenceId: `test-account:${pluginId}`,
        sourceCustody: { kind: 'account_release', pluginId, version: '1.0.0', archiveDigestSha256: `sha256:${'a'.repeat(64)}` },
    };
}

export function createContext(input: Readonly<{
    collections: CorpusCollectionsV1;
    callerPluginId?: string;
    hostSurface?: PluginAccountActionContext['surface'];
    relationFailure?: Error;
    readRelations?: () => Promise<unknown>;
    readReview?: (reviewId: string) => Promise<unknown>;
    executeAction?: (id: string, input: unknown) => Promise<unknown>;
    sources?: readonly TriageAdmittedSourceV1[];
}>): PluginAccountActionContext {
    return {
        signal: new AbortController().signal,
        surface: input.hostSurface ?? 'plugin',
        ...(input.hostSurface ? {} : { caller: caller(input.callerPluginId ?? TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1) }),
        services: {
            targetedContributions: {
                observeForSelf: () => ({
                    readCurrent: async () => ({ contributions: input.sources ?? [{
                        contributor: { pluginId: SOURCE.pluginId, contributionId: SOURCE.localId },
                        descriptor: { v: 1, purpose: 'triage-source', displayName: 'Example source', kinds: [
                            { id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' },
                        ] }, operations: input.relationFailure === undefined && input.readRelations === undefined ? {} : {
                            readSessionLinks: { role: 'readSessionLinks' }, linkSession: { role: 'linkSession' },
                        },
                    } as unknown as TriageAdmittedSourceV1] }),
                    dispose: () => {},
                }),
            },
            actions: {
                executeAdmittedTargetedOperation: async () => {
                    if (input.readRelations !== undefined) return await input.readRelations();
                    throw input.relationFailure;
                },
                execute: input.executeAction ?? (async (actionId: string, actionInput: { reviewId: string }) => {
                    if (actionId !== 'review.get' || input.readReview === undefined) throw new Error('Unexpected Action');
                    return await input.readReview(actionInput.reviewId);
                }),
            },
            storage: {
                account: {
                    collection: (definition: PluginAccountCollectionDefinition) => (
                        definition.id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID
                            ? input.collections.sourceInstances
                            : definition.id === CORPUS_SESSION_LINKS_COLLECTION_ID
                                ? input.collections.sessionLinks
                                : input.collections.userMarks
                    ),
                },
            },
        },
    } as unknown as PluginAccountActionContext;
}

export function detailInput(sourceInstanceId: string) {
    return TriageReadEntryDetailInputV1Schema.parse({
        v: 1,
        entryRef: ENTRY_REF,
        sourceInstanceId,
    });
}

export async function seedTwoConnections(): Promise<Readonly<{ collections: CorpusCollectionsV1 }>> {
    const { collections, control } = createTestkitCorpusCollections();
    control.sourceInstances.seed(toCorpusStoredValue(instanceRow({
        tag: `a${'0'.repeat(42)}`,
        configured: configuredInstance({ source: SOURCE, sourceInstanceId: INSTANCE_A, token: 'token-a' }),
    })));
    control.sourceInstances.seed(toCorpusStoredValue(instanceRow({
        tag: `b${'0'.repeat(42)}`,
        configured: configuredInstance({ source: SOURCE, sourceInstanceId: INSTANCE_B, token: 'token-b' }),
    })));
    return { collections };
}
