import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { AutomationV3RunListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import {
    WorkflowRunInvocationIndexV1Schema,
    WorkflowRunSummaryV1Schema,
    type WorkflowInvocationLifecycleV1,
    type WorkflowRunInvocationIndexV1,
    type WorkflowRunSummaryV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';
import type { WorkflowRunSourceSummariesResultV1, WorkflowRunAutomationSummariesResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

/**
 * Workflow Run fixtures for both transports, built by parsing the canonical
 * Protocol schemas. Parsing rather than casting is deliberate: when the Run
 * contract gains or moves a field, these factories fail here instead of letting
 * every consuming test assert against a shape the server can no longer produce.
 */

type SummaryOverrides = Partial<Omit<WorkflowRunSummaryV1, 'origin' | 'availability'>> & Readonly<{
    origin?: WorkflowRunSummaryV1['origin'];
    availability?: Partial<WorkflowRunSummaryV1['availability']>;
}>;

export function createWorkflowRunSummaryFixture(overrides: SummaryOverrides = {}): WorkflowRunSummaryV1 {
    const { origin, availability, ...rest } = overrides;
    return WorkflowRunSummaryV1Schema.parse({ sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        id: 'run-1',
        origin: origin ?? { kind: 'automation', automationId: 'automation-1' },
        ...((origin?.kind ?? 'automation') === 'automation' ? { automationScopeSessionId: null } : {}),
        state: 'running',
        revision: 1,
        machineId: 'machine-1',
        workflowCustodyState: 'pending',
        originDeliveryAckRevision: null,
        attentionSeenFailureAt: null,
        failureUnseen: false,
        invocationAttentionRequired: false,
        attentionRequired: false,
        finishedAt: null,
        availability: {
            pause: true,
            resumeBoundary: false,



            restoreWorkspace: false,
            cancel: true,
            inspectExecution: true,
            disabledReasons: [],
            ...availability,
        },
        createdAt: '2026-09-08T10:00:00.000Z',
        updatedAt: '2026-09-08T10:00:00.000Z',
        ...rest,
    });
}

/** The same accepted Workflow row is replayed through both Account transports. */
export async function createPressedTeamWorkflowReplayFixture(input: Readonly<{
    accountId: string; machineId: string; serverIdentityId: string; installationId: string;
    contentRoot: Uint8Array; contentKeyFingerprint: string; presetSecret?: boolean; acceptedRunId?: string;
    randomBytes: (length: number) => Uint8Array;
}>) {
    const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
    const { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
    const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } =
        await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
    const { prepareRestrictedRunStartEnvironmentV1, prepareRestrictedStartLaunchProfileV1 } =
        await import('@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1');
    const { sealRunStartChoicesReceiptV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
    const { projectRunStartEnvironmentSelectorV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
    const { accountId, machineId, serverIdentityId, installationId, contentRoot, contentKeyFingerprint, randomBytes } = input;
    const runId = 'ada793c2-d4ee-4ee9-8938-d4619c526ee0';
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const models = ['first-model', 'preset-model'].map(modelId => ({
        kind: 'team_credential_provider_model', teamId: 'workflow-team', resourceId: 'workflow-credential',
        agentTargetKey, modelId, deliveryMode: 'brokered',
    } as const));
    const selection = (index: number) => {
        const { kind: _kind, ...ref } = models[index]!;
        return { v: 2 as const, updatedAt: 1, ref: { source: 'team_resource' as const, ...ref, expectedResourceRevision: 7 } };
    };
    const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'team-preset', name: 'Team Preset', createdAt: 1, updatedAt: 1,
        preferredAgentTargetKey: agentTargetKey, preferredModelSelection: selection(1),
        extraEnvironmentVariables: [
            { name: 'RUN_FIXTURE', value: 'team-preset-value', isSecret: false },
            ...(input.presetSecret ? [{ name: 'START_TOKEN', value: 'fixture-token', isSecret: true }] : []),
        ] });
    const readPreset = async (id: string) => id === preset.id ? preset : null;
    const profile = await prepareRestrictedStartLaunchProfileV1(preset.id, readPreset);
    if (!profile.ok) throw new Error(JSON.stringify(profile));
    const environment = await prepareRestrictedRunStartEnvironmentV1({}, profile, async () => ({ reason: 'unavailable' }));
    if (!environment.ok) throw new Error(JSON.stringify(environment));
    const startChoicesReceipt = sealRunStartChoicesReceiptV1(contentRoot, { serverIdentityId, accountId, installationId, runId },
        [{ selector: projectRunStartEnvironmentSelectorV1({ profileId: preset.id }), sources: environment.sources }], randomBytes);
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
        { id: 'first', execution: { agentTarget, modelSelection: selection(0) } },
        { id: 'preset', execution: { profileId: preset.id } },
        { id: 'repeated', execution: { agentTarget, modelSelection: selection(0) } },
    ].map(step => ({ kind: 'step', document: { text: 'Write it' }, ...step })) });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition, admission: { kind: 'user' },
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        effects: { resolveTargetAvailability: async () => true, readLaunchProfile: readPreset },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const runDataKey = randomBytes(32);
    const dataEncryptionKey = encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
        purpose: 'workflow-run', contentRoot, dataKey: runDataKey, randomBytes,
    }));
    const acceptedRunId = input.acceptedRunId ?? runId;
    const body = {
        run: createWorkflowRunSummaryFixture({ id: acceptedRunId, ownerAccountId: accountId, machineId }),
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'e2ee', runDataKey, randomBytes, acceptedSnapshot: { ...accepted.snapshot, startChoicesReceipt },
            binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: acceptedRunId },
        })),
        checkpointEnvelope: null, resultEnvelope: null,
        keyCensus: { runId: acceptedRunId, ownerAccountId: accountId, visibleTeamId: null, encryptionMode: 'e2ee', access: 'owner',
            ownerAccountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint },
            dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [] },
    };
    const { ProfileRecordV1Schema, sealProfileRecordContentV1 } = await import('@happier-dev/protocol/profiles/profileRecordV1');
    const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
    const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const sealing = { mode: 'e2ee' as const, randomBytes,
        material: { type: 'contentRoot' as const, contentRoot },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) };
    const revision = 1;
    const profileContent = sealProfileRecordContentV1({ ...sealing, record: ProfileRecordV1Schema.parse({
        v: 1, id: preset.id, enabled: true, promptStack: [], secretBindings: {},
        definition: { kind: 'inline', profile: profile.launchProfile },
    }) });
    const transferControl = { status: 'present' as const, revision, content: sealProfileTransferContentV1({ ...sealing,
        record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0,
            inventory: [{ kind: 'account_row', id: preset.id, revision }] },
    }) };
    return { body, runId, definition, models, runDataKey, preset, profileRow: { id: preset.id, revision, content: profileContent }, transferControl };
}

type RecentRunSummary = WorkflowRunSourceSummariesResultV1['summaries'][number]['recent'][number];

/** The summary-only projection carries the same admitted attention facts as a full Run row. */
export function createWorkflowRunRecentSummaryFixture(overrides: Partial<RecentRunSummary> = {}): RecentRunSummary {
    const run = createWorkflowRunSummaryFixture();
    return { runId: run.id, state: run.state, workflowCustodyState: null,
        attentionRequired: run.attentionRequired, failureUnseen: run.failureUnseen,
        invocationAttentionRequired: run.invocationAttentionRequired, ...overrides };
}

type AutomationLastRunSummary = NonNullable<WorkflowRunAutomationSummariesResultV1['automationSummaries'][number]['lastRun']>;

export function createWorkflowAutomationLastRunSummaryFixture(overrides: Partial<AutomationLastRunSummary> = {}): AutomationLastRunSummary {
    const run = createWorkflowRunSummaryFixture();
    return { id: run.id, state: run.state, workflowCustodyState: null,
        attentionRequired: run.attentionRequired, failureUnseen: run.failureUnseen,
        invocationAttentionRequired: run.invocationAttentionRequired, createdAt: run.createdAt, startedAt: run.createdAt, ...overrides };
}

/** Real accepted-snapshot/key producers for full private Run-list HTTP answers. */
export async function createWorkflowRunListStorageFixture(params: Readonly<{
    runs: readonly WorkflowRunSummaryV1[];
    definition: WorkflowDefinitionV1;
    metadata?: Readonly<{ title: string }>;
}>) {
    const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
    const { sealWorkflowRunAcceptedEnvelopesV1 } = await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
    const { WorkflowRunRecipientCensusResponseV1Schema } = await import('@happier-dev/protocol/workflows/workflowRunKeyV1');
    const entries = await Promise.all(params.runs.map(async run => {
        if (!run.machineId) throw new Error('The saved Workflow Run fixture requires a machine');
        const machineId = run.machineId;
        const materialized = await materializeWorkflowAcceptedSnapshotV1({
            definition: params.definition, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
            context: { source: run.origin.kind === 'automation' ? { kind: 'automation', automationId: run.origin.automationId } : { kind: 'inline' },
                inputs: {}, machineId, executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                ...(run.origin.kind === 'direct' ? { origin: run.origin } : { actionCaller: { kind: 'automationRun' as const,
                    runId: run.id, automationId: run.origin.automationId, cause: { kind: 'manual' as const, invokedAt: 1 } } }),
                ...(params.metadata ? { metadata: params.metadata } : {}), authorization: { principal: { kind: 'host' } } },
        });
        if (!materialized.ok) throw new Error(`fixture_materialization_failed:${materialized.error.code}`);
        const sealed = sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain',
            accountId: run.ownerAccountId, runId: run.id, acceptedSnapshot: materialized.snapshot });
        const census = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: run.id, ownerAccountId: run.ownerAccountId,
            access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
        return { id: run.id, ...sealed, census };
    }));
    return { runs: params.runs,
        displayEnvelopesByRunId: Object.fromEntries(entries.map(row => [row.id, row.displayEnvelope])),
        acceptedEnvelopesByRunId: Object.fromEntries(entries.map(row => [row.id, row.acceptedEnvelope])),
        keyCensusByRunId: Object.fromEntries(entries.map(row => [row.id, row.census])) };
}

export function createWorkflowInvocationIndexFixture(
    overrides: Partial<WorkflowRunInvocationIndexV1> = {},
): WorkflowRunInvocationIndexV1 {
    return WorkflowRunInvocationIndexV1Schema.parse({
        id: 'invocation-1',
        runId: 'run-1',
        sequence: '0',
        parentRecordId: null,
        memberOrdinal: '0',
        attempt: '0',
        contentRevision: '0',
        lifecycle: 'running' satisfies WorkflowInvocationLifecycleV1,
        createdAt: '2026-09-08T10:00:00.000Z',
        updatedAt: '2026-09-08T10:00:00.000Z',
        ...overrides,
    });
}

/** The incumbent Automation REST projection of a Run. */
export function createAutomationRunFixture(
    overrides: Partial<AutomationDefinitionRun> = {},
): AutomationDefinitionRun {
    return AutomationV3RunListItemSchema.parse({
        id: 'run-1',
        automationId: 'automation-1',
        revision: 1,
        triggerId: null,
        triggerRetired: false,
        state: 'queued',
        cause: { kind: 'manual', invokedAt: 1 },
        dueAt: 1,
        claimedAt: null,
        startedAt: null,
        finishedAt: null,
        claimedByMachineId: null,
        leaseExpiresAt: null,
        attempt: 0,
        errorCode: null,
        producedSessionId: null,
        executionDispatchState: null,
        executionAttempt: 0,
        replyHandoffState: 'none',
        replyHandoffAttempt: 0,
        replyHandoffDueAt: null,
        createdAt: 1,
        updatedAt: 1,
        ...overrides,
    });
}

/** A bounded Latest Runs window with observed timings, including an in-flight Run. */
export function createHomeLatestAutomationRunsFixture(now: number) {
    const minute = 60_000;
    const automations = [
        { id: 'triage', name: 'Morning triage', targetType: 'newSession' },
        { id: 'deps', name: 'Nightly dependency check', targetType: 'newSession' },
        { id: 'release', name: 'Weekly release notes', targetType: 'newSession' },
    ] as const;
    const runs = [
        createAutomationRunFixture({ id: 'r2', automationId: 'deps', state: 'running', createdAt: now - 5 * minute,
            startedAt: now - 4 * minute, updatedAt: now }),
        createAutomationRunFixture({ id: 'r1', automationId: 'triage', state: 'succeeded', createdAt: now - 181 * minute,
            startedAt: now - 180 * minute, finishedAt: now - 168 * minute, updatedAt: now - 168 * minute }),
        createAutomationRunFixture({ id: 'r4', automationId: 'triage', state: 'succeeded', createdAt: now - 1621 * minute,
            startedAt: now - 1620 * minute, finishedAt: now - 1616 * minute, updatedAt: now - 1616 * minute }),
        createAutomationRunFixture({ id: 'r3', automationId: 'release', state: 'failed', createdAt: now - 5761 * minute,
            startedAt: now - 5760 * minute, finishedAt: now - 5758 * minute, updatedAt: now - 5758 * minute }),
    ];
    return { automations, runs };
}

/**
 * The smallest definition the canonical schema accepts: one text step. Run
 * detail renders the frozen definition a Run was admitted with, so a fixture
 * that the real codec would reject is worse than useless.
 */
export function createWorkflowDefinitionFixture(
    overrides: Partial<WorkflowDefinitionV1> = {},
): WorkflowDefinitionV1 {
    return WorkflowDefinitionV1Schema.parse({
        version: 1,
        inputs: [],
        defaults: {},
        blocks: [{
            kind: 'step',
            id: 'analyze',
            document: { text: 'Analyze the repository', references: [], attachments: [] },
            input: [],
            result: { kind: 'text' },
        }],
        ...overrides,
    });
}

/** A saved Test with a value for every top-level definition field. */
export function createCompleteWorkflowDefinitionFixture(): WorkflowDefinitionV1 {
    const definition = createWorkflowDefinitionFixture();
    const [step] = definition.blocks;
    if (step?.kind !== 'step') throw new Error('Expected the workflow fixture to start with a step');
    return createWorkflowDefinitionFixture({
        purpose: 'test',
        starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN,
        savedFrom: { reviewId: 'review', expectationId: 'a'.repeat(64) },
        pathPatterns: ['src/**/*.ts', 'tests/**/*.ts'],
        pullRequests: { status: false, comment: 'off' },
        automaticLocatorRepair: false,
        inputs: [{ name: 'revision', valueType: 'string', required: false, default: 'next' }],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        roles: [{ roleId: 'builder', name: 'Builder', instructions: roleInstructionsFromTextV1('Check the change'), runsAs: { kind: 'session' } }],
        onRunFailure: [{ ...step, id: 'recover' }],
        alwaysAtEnd: [{ ...step, id: 'cleanup' }],
        finalOutput: { kind: 'result', producer: { blockId: step.id, scope: { kind: 'current' } }, path: [] },
        observationFingerprint: { kind: 'input', name: 'revision' },
        homeViewCheck: {
            automationId: 'source-automation', triggerId: AutomationTriggerIdSchema.parse('source-trigger'),
            viewRef: { artifactId: 'owner-view', revision: { headerVersion: 4, bodyVersion: 3 } }, granularity: 'day',
        },
    });
}
