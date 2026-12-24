import { computeCanonicalDomainSeparatedDigest, createCanonicalJsonSigningInput, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { AutomationDatabaseFindingSubjectV1ProtocolSchema, automationSubjectKeyV1,
    type AutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { admitCheckpointedPluginEventObservationForSourcesV1,
    createPluginEventAutomationSetupResultV1JsonSchema } from '@happier-dev/plugin-sdk/events';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { DATABASE_FINDING_CHECKPOINT_ACTION_REF_V1, DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
    DatabaseFindingCheckpointResultV1Schema, type CapturedDatabaseFindingV1 } from '@happier-dev/database-protocol';
import {
    DatabaseFindingObservationV1ProtocolSchema,
    type DatabaseFindingObservationV1,
} from '@happier-dev/plugin-sdk/database';
import { DATABASE_FINDING_EVENT_REF, DatabaseFindingEventSourceV1Schema, type DatabaseFindingEventSourceV1 } from './findingEventSource.js';

export { DATABASE_FINDING_EVENT_REF } from './findingEventSource.js';
export const DATABASE_FINDING_SETUP_LOCAL_ID = 'insights/observation/setup';
export { DATABASE_FINDING_SOURCE_CONTRACT_VERSION } from '@happier-dev/database-protocol';

export const DatabaseFindingEventPayloadV1Schema = defineProtocolObject({
    subject: AutomationDatabaseFindingSubjectV1ProtocolSchema, observation: DatabaseFindingObservationV1ProtocolSchema,
}, { policy: 'closed' });

/** A source identifies this Machine's observations, not a global database incident. */
export function databaseFindingEventSourceInstanceId(source: DatabaseFindingEventSourceV1): string {
    return computeCanonicalDomainSeparatedDigest('happier.database.finding-source.v1', [
        source.subject === undefined ? '' : automationSubjectKeyV1(source.subject),
        createCanonicalJsonSigningInput(source.sourceScope),
    ]);
}

/** Arming observes future completed reads; setup performs no database operation. */
export const databaseFindingEventSetupAction = {
    title: { key: 'plugins.databaseWorkbench.text.observeDatabaseFindings', fallback: 'Observe database findings' }, execution: { target: 'daemon' as const },
    scopes: ['global', 'machine'] as const, surfaces: ['plugin', 'ui', 'cli', 'agent', 'mcp'] as const,
    dangerLevel: 'safe' as const, readOnly: true, returnsContent: 'none' as const,
    inputSchema: DatabaseFindingEventSourceV1Schema,
    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
        DatabaseFindingEventSourceV1Schema.jsonSchema),
    async run(input: JsonValue) {
        // The registered Action receives the output of this definition's inputSchema.
        const source = input as DatabaseFindingEventSourceV1;
        return { v: 1 as const, sourceInstanceId: databaseFindingEventSourceInstanceId(source),
            sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
            sourceConfig: source, displayLabel: 'Database observations' };
    },
};

export const databaseFindingEvent = {
    declaration: { kind: 'event' as const, title: { key: 'plugins.databaseWorkbench.text.databaseFindingObserved', fallback: 'Database finding observed' },
        description: { key: 'plugins.databaseWorkbench.text.aCompletedDatabaseObservationContainsFindingEvidence', fallback: 'A completed database observation contains finding evidence.' },
        payloadSchema: DatabaseFindingEventPayloadV1Schema.jsonSchema,
        automation: { v: 1 as const, eligible: true as const, subjectKinds: ['database' as const], source: {
            sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
            supportedObservationTransports: ['checkpointedPull' as const],
            sourceConfigSchema: DatabaseFindingEventSourceV1Schema.jsonSchema,
            setupActionRef: { pluginId: DATABASE_FINDING_EVENT_REF.pluginId, localId: DATABASE_FINDING_SETUP_LOCAL_ID },
        } },
    },
};

/** AE owns matching, conditions and occurrence dedupe. No source-local seen store. */
export async function emitDatabaseFindingObservation(input: Readonly<{
    subject: AutomationDatabaseFindingSubjectV1;
    /** The producer retains this fact when replaying the same evidence. */
    observationReceivedAt: number;
    observedDelta: 0 | 1;
} & (
    | { observation: DatabaseFindingObservationV1 }
    | { sourceScope: DatabaseFindingObservationV1['sourceScope']; projectObservation: () => DatabaseFindingObservationV1 }
)>, context: PluginInvocationContext, checkpoint?: () => Promise<unknown>): Promise<Readonly<{ code: string }> | undefined> {
    const { subject } = input;
    // The Capture subscriber parsed both fields at ingress. Native projection
    // builds its observation on demand and validates it before publishing.
    const [sourceScope, readObservation] = 'observation' in input
        ? [input.observation.sourceScope, () => input.observation] as const
        : [input.sourceScope, () => DatabaseFindingObservationV1ProtocolSchema.parse(input.projectObservation())] as const;
    const source = { v: 1 as const, subject, sourceScope };
    const disposition = await admitCheckpointedPluginEventObservationForSourcesV1({
        eventRef: DATABASE_FINDING_EVENT_REF,
        sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
        sourceInstanceIds: [
            databaseFindingEventSourceInstanceId({ v: 1, sourceScope }),
            databaseFindingEventSourceInstanceId(source),
        ],
        buildObservation: () => {
            const observation = readObservation();
            return {
                occurrenceId: computeCanonicalDomainSeparatedDigest('happier.database.finding-evidence.v1', [
                    createCanonicalJsonSigningInput(observation.sourceRef), observation.evidenceIdentity,
                ]),
                occurredAt: observation.observedWindow.toMs,
                observationReceivedAt: input.observationReceivedAt, observedDelta: input.observedDelta,
                payload: { subject, observation },
                subjectContexts: [{ role: 'operand', subject }],
            };
        },
    }, context, checkpoint && { checkpointOnOccurrenceConflict: true });
    if (disposition.kind === 'unsettled') return disposition.failure ?? { code: 'action_failed' };
    // No matching definition is safe for ordinary source cursors, but has no Home disposition to retain.
    if (checkpoint && disposition.admissions?.length) {
        context.signal.throwIfAborted();
        await checkpoint();
    }
}

export async function emitCapturedDatabaseFinding(finding: CapturedDatabaseFindingV1, context: PluginInvocationContext) {
    const { checkpointSource: source, observation } = finding;
    if (source === undefined) return emitDatabaseFindingObservation(finding, context);
    const identity = { source, sourceScope: observation.sourceScope, findingId: observation.evidenceIdentity };
    const options = { signal: context.signal };
    // The local subscription is serialized, but copies accepted before the write can be queued behind it.
    const checkpoint = DatabaseFindingCheckpointResultV1Schema.parse(
        await context.services.actions.execute(DATABASE_FINDING_CHECKPOINT_ACTION_REF_V1, identity, options),
    );
    if (checkpoint.kind === 'seen') return;
    return emitDatabaseFindingObservation(finding, context, async () => DatabaseFindingCheckpointResultV1Schema.parse(
        await context.services.actions.execute(DATABASE_FINDING_CHECKPOINT_ACTION_REF_V1, {
            ...identity, at: observation.observedWindow.toMs,
        }, options),
    ));
}
