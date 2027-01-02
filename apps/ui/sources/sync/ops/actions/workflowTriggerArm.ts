import type { WorkflowTriggerActionsDependencies } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { projectArmedWorkflowRunMaterialV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { ConversationNotificationDestinationV1Schema } from '@happier-dev/channels-protocol/v1';
import { projectHostedChannelsConnectionCustody, projectHostedChannelsDeliveryConnection } from '@happier-dev/plugins-channels/happier-plugin-ui/channels-account-runtime';
import {
    MACHINE_PRESET_TEAM_KEY_PENDING,
    selectAdmittedMachinePresetReadProjectionV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { deriveWorkflowDestinationsV1 } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import type { WorkflowConversationUnavailableDetailsV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import { randomUUID } from '@/platform/randomUUID';
import { createMachinePresetActionClient } from '@/sync/api/machines/managedMachinePresets';
import { AutomationApiError } from '@/sync/api/automations/apiAutomations';
import { createActivePluginCollectionClientForContractRef } from '@/sync/api/plugins/data/activePluginCollectionClient';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { isServerFeaturesProbeRetryable } from '@/sync/api/capabilities/serverFeaturesProbeRetryability';
import { resolveRuntimeFeatureDecisionFromSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import type { createWorkflowRunAccountStorage } from '@/sync/api/automations/apiWorkflowRunStorage';
import { isWorkflowOperationErrorCode } from '@/sync/domains/workflows/workflowActionError';
import { canArmWorkflowAwayFromOwnComputers } from '@/sync/domains/workflows/awayArmingAvailability';
import type { WorkflowTriggerArmingPreset } from '@/sync/domains/workflows/triggerArmingCustody';
import { readArmedWorkflowSignInNeedsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { prepareHostedWorkflowAutomationArmV1 } from '@/sync/ops/machines/managedMachinePresetCustody';
import { settingsParse } from '@/sync/domains/settings/settings';
import { readHostedWorkflowCustody } from '@/sync/ops/settings/hostedWorkflowCustody';

import type { LazyActionAccountContext } from './actionAccountContext';

type PrepareArm = NonNullable<WorkflowTriggerActionsDependencies['prepareArm']>;
type WorkflowArmInput = Extract<Parameters<PrepareArm>[0], { presetTarget: object }>;
type CustodyReadAccount = Parameters<typeof readHostedWorkflowCustody>[0] & {
    assertCurrent: LazyActionAccountContext['assertCurrent'];
};

function refuse(code: 'automation_hosted_escrow_not_enabled' | 'automation_hosted_escrow_unavailable'
    | 'automation_hosted_escrow_not_supported' | 'storage_unavailable', cause?: unknown): never {
    throw Object.assign(new Error(code, { cause }), { code });
}

/**
 * An arm held by Happier hands content to a service the person's devices don't control: this Home, or their
 * private Broker. So the person's own Allow is read from their encrypted settings before anything is opened,
 * asked for or sent. The Home's word alone is not enough: both must hold. The Home checks its own setting
 * again when it stores the arm.
 */
async function requireHeldByHappierAllowed(
    account: CustodyReadAccount,
    signal: AbortSignal | undefined,
): Promise<void> {
    const choice = await readHostedWorkflowCustody(account, signal)
        .catch(error => rejectCustodyRead(account, signal, error));
    if (choice !== 'on') refuse('automation_hosted_escrow_not_enabled');
}

function rejectCustodyRead(
    account: Pick<CustodyReadAccount, 'assertCurrent'>,
    signal: AbortSignal | undefined,
    error: unknown,
): never {
    signal?.throwIfAborted();
    account.assertCurrent();
    // A refusal the Home already typed (signed out, for one) keeps its own code.
    if (error instanceof AutomationApiError && isWorkflowOperationErrorCode(error.code ?? null)) throw error;
    return refuse('automation_hosted_escrow_unavailable', error);
}

/** A Home-sealed arm also needs a Home that can seal it, then the same Allow. */
async function readHomeSealedArmingSettings(account: LazyActionAccountContext, signal: AbortSignal | undefined) {
    // The local feature policy, the person's Allow, and material all read the same opened settings.
    const [snapshot, raw] = await Promise.all([
        getServerFeaturesSnapshot({ serverId: account.serverId }),
        account.readRawSettings().catch(error => rejectCustodyRead(account, signal, error)),
    ]);
    const settings = settingsParse(raw);
    account.assertCurrent();
    const hostedEscrow = resolveRuntimeFeatureDecisionFromSnapshot({ featureId: 'workflows.hostedEscrow', settings, snapshot });
    if (hostedEscrow?.state === 'unknown' && isServerFeaturesProbeRetryable(snapshot)) refuse('storage_unavailable');
    if (hostedEscrow?.state !== 'enabled') refuse('automation_hosted_escrow_not_supported');
    await requireHeldByHappierAllowed({ ...account, readRawSettings: async () => raw }, signal);
    return settings;
}

/**
 * An armed Workflow runs on a computer made for it, which opens only the Sessions its own Run starts. A step that
 * continues another Session would stop there with this same reason, so the person hears it while saving.
 */
function requireStepsStartTheirSessions({ workflowCopy, context: { inlineDefinition, inputs } }: WorkflowArmInput): void {
    const definition = workflowCopy.target?.definition ?? inlineDefinition;
    if (!definition) return;
    const children = Object.fromEntries(Object.entries(workflowCopy.children).map(([ref, child]) => [ref, child.definition]));
    const ids = deriveWorkflowDestinationsV1({ definition, inputs, children }).targetSessionIds;
    if (ids.length === 0) return;
    const details: WorkflowConversationUnavailableDetailsV1 = { code: 'workflow_conversation_unavailable', reason: 'machine_mismatch',
        expected: { kind: 'session', ids }, observed: { kind: 'unavailable' } };
    throw Object.assign(new Error(details.code), { code: details.code, details });
}

/**
 * The UI's arm for one exact trigger definition. It reads the current facts the
 * arm pins (the preset row, the owner's Run recipient census and launch
 * settings). A hosted arm, Home-sealed or for the private Broker, needs the Account's opt-in; a Home-sealed one
 * then goes through the hosted preset custody adapter; a
 * device arm goes to the captured Account with the preset's controller, which
 * verifies that installation and decides personal or Team. Both sign through
 * the captured Account. Hosted Channels opens just the selected connection
 * revision through that same Account before signing the permitted disclosure. It is
 * exempt from the opt-in, as on the Home: the Data View's own delivery consent covers it.
 */
export function createUiWorkflowTriggerPrepareArm(params: Readonly<{
    account: LazyActionAccountContext;
    runStorage: Pick<ReturnType<typeof createWorkflowRunAccountStorage>, 'execute'>;
    readArmedRunContentRoot: (signal?: AbortSignal) => Promise<Uint8Array | undefined>;
    prepareBrokerArm: PrepareArm;
    observedPreset?: WorkflowTriggerArmingPreset;
}>): PrepareArm {
    const { account, runStorage, prepareBrokerArm } = params;
    const observedPreset = params.observedPreset && 'preset' in params.observedPreset ? params.observedPreset : undefined;
    const renewal = params.observedPreset !== undefined && observedPreset === undefined;
    return async (input, signal, caller) => {
        if (input.presetTarget) requireStepsStartTheirSessions(input);
        if (renewal && !input.presetTarget) return null;
        if (input.presetTarget && input.armingIssuer === 'private_provision_broker') {
            if (!canArmWorkflowAwayFromOwnComputers()) refuse('automation_hosted_escrow_not_supported');
            // The Broker's keys are held by Happier too: the same Allow decides before anything is sealed to them.
            await requireHeldByHappierAllowed(account, signal);
            return await prepareBrokerArm(input, signal, caller);
        }
        if (!input.presetTarget) {
            const { hostedDeliverySelection, observationOnly, cloudDataView } = input.context;
            const homeId = account.serverIdentityId;
            if (!hostedDeliverySelection || !homeId) return null;
            const alert = observationOnly.hostedDataViewAlert;
            const destination = ConversationNotificationDestinationV1Schema.safeParse(
                alert?.destination ?? observationOnly.hostedDataViewDigest?.destination,
            );
            if (!destination.success) return null;
            const { binding, connectionContract, providerPluginId } = hostedDeliverySelection;
            const { connectionId, connectionRevision, destinationDigest, credentialResourceId, credentialRevision } = binding;
            const collection = await createActivePluginCollectionClientForContractRef({ ref: connectionContract,
                accountLifetime: account.accountLifetime, signal });
            if (collection.status !== 'ready') return null;
            const found = await collection.client.get(connectionId, { signal }, true);
            if (found.status !== 'ready' || !found.row) return null;
            const connection = projectHostedChannelsDeliveryConnection(found.row, { connectionId, connectionRevision, providerPluginId });
            if (!connection) return null;
            const custody = await projectHostedChannelsConnectionCustody(found.row);
            if (!custody) return null;
            const prepared = await account.prepareAutomationArmingGrant({
                kind: 'hosted-channels',
                scope: { homeId, automationId: input.automationId, templateVersion: input.templateVersion, armingGrantId: randomUUID() },
                resources: [{ kind: 'savedSecret', ownerAccountId: account.accountId,
                    resourceId: credentialResourceId, resourceRevision: credentialRevision }],
                delivery: { dataViewId: cloudDataView.dataViewId, dataViewRevision: cloudDataView.revision,
                    connectionId, connectionRevision, destinationDigest },
                material: { connection, destination: destination.data, custody,
                    ...(alert ? { condition: alert.condition } : { intent: 'digest' }) },
            }, signal);
            return prepared?.grant ?? null;
        }
        const { homeId, presetId } = input.presetTarget;
        if (homeId !== account.serverIdentityId) return null;
        if (observedPreset && (observedPreset.accountId !== account.accountId || observedPreset.custody !== input.armingCustody
            || observedPreset.preset.homeId !== homeId || observedPreset.preset.id !== presetId)) return null;
        const hostedSettings = input.armingCustody === 'hosted' ? await readHomeSealedArmingSettings(account, signal) : null;
        const [found, settings, census, contentRoot] = await Promise.all([
            observedPreset ? { kind: 'found' as const, preset: observedPreset.preset } : createMachinePresetActionClient({ request: account.request })
                .execute('machines.presets.get', { homeId, id: presetId }, { signal }),
            hostedSettings ?? account.readSettings(),
            runStorage.execute({ operation: 'run-key.census', runId: randomUUID(), sourceArtifactId: null,
                visibleTeamId: null }, signal ? { signal } : undefined),
            params.readArmedRunContentRoot(signal),
        ]);
        account.assertCurrent();
        if (found.kind !== 'found' || !contentRoot) return null;
        const material = {
            accountId: account.accountId,
            armingGrantId: randomUUID(),
            contentRoot,
            definition: { automationId: input.automationId, templateVersion: input.templateVersion,
                presetTarget: { homeId, presetId }, content: input.context },
            workflowCopy: input.workflowCopy,
            roles: input.roles,
            settings,
            runKeyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse(census),
        };
        if (input.armingCustody === 'device') {
            const { controller } = found.preset;
            if (!controller) return null;
            const { readNewOwnRunProvidersInContext, readSignInChoicesInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
            const needs = readArmedWorkflowSignInNeedsV1({ definition: input.context, workflowCopy: input.workflowCopy, roles: input.roles });
            if (!renewal && needs.providerConnectionIds.size > 0) {
                const workflow = input.workflowCopy.target?.definition ?? input.context.inlineDefinition;
                const workflows = [...(workflow ? [workflow] : []), ...Object.values(input.workflowCopy.children).map(child => child.definition)];
                await readNewOwnRunProvidersInContext(account, needs.providerConnectionIds, signal, { kind: 'arming', workflows });
            }
            // The device reads the current Provider connection again when the Run is due.
            const steps = await readSignInChoicesInContext(account, needs, '', signal);
            const projected = projectArmedWorkflowRunMaterialV1({ ...material, preset: found.preset, signIns: steps?.signIns });
            if (!projected) return null;
            const prepared = await account.prepareAutomationArmingGrant({
                kind: 'device', controller, material: projected, resources: input.resources }, signal);
            return prepared?.grant ?? null;
        }
        const recipientProjection = 'recipientProjection' in found.preset ? found.preset.recipientProjection
            : selectAdmittedMachinePresetReadProjectionV1(found.preset, account.accountId);
        if (recipientProjection === MACHINE_PRESET_TEAM_KEY_PENDING) return null;
        return await prepareHostedWorkflowAutomationArmV1({
            account,
            renewal,
            preset: { ...found.preset, recipientProjection },
            material,
            authoring: { resources: input.resources },
            ...(signal ? { signal } : {}),
        });
    };
}
