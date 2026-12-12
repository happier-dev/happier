import type { WorkflowTriggerActionsDependencies } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { projectArmedWorkflowRunMaterialV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { ConversationNotificationDestinationV1Schema } from '@happier-dev/channels-protocol/v1';
import { projectHostedChannelsConnectionCustody, projectHostedChannelsDeliveryConnection } from '@happier-dev/plugins-channels/happier-plugin-ui/channels-account-runtime';
import {
    MACHINE_PRESET_TEAM_KEY_PENDING,
    selectAdmittedMachinePresetReadProjectionV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import { randomUUID } from '@/platform/randomUUID';
import { createMachinePresetActionClient } from '@/sync/api/machines/managedMachinePresets';
import { createActivePluginCollectionClientForContractRef } from '@/sync/api/plugins/data/activePluginCollectionClient';
import type { createWorkflowRunAccountStorage } from '@/sync/api/automations/apiWorkflowRunStorage';
import { prepareHostedWorkflowAutomationArmV1 } from '@/sync/ops/machines/managedMachinePresetCustody';

import type { LazyActionAccountContext } from './actionAccountContext';

type PrepareArm = NonNullable<WorkflowTriggerActionsDependencies['prepareArm']>;

/**
 * The UI's arm for one exact trigger definition. It reads the current facts the
 * arm pins (the preset row, the owner's Run recipient census and launch
 * settings). A hosted arm goes through the hosted preset custody adapter; a
 * device arm goes to the captured Account with the preset's controller, which
 * verifies that installation and decides personal or Team. Both sign through
 * the captured Account. Hosted Channels opens just the selected connection
 * revision through that same Account before signing the permitted disclosure.
 */
export function createUiWorkflowTriggerPrepareArm(params: Readonly<{
    account: LazyActionAccountContext;
    runStorage: Pick<ReturnType<typeof createWorkflowRunAccountStorage>, 'execute'>;
}>): PrepareArm {
    const { account, runStorage } = params;
    return async (input, signal) => {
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
        const [found, settings, census] = await Promise.all([
            createMachinePresetActionClient({ request: account.request })
                .execute('machines.presets.get', { homeId, id: presetId }, { signal }),
            account.readSettings(),
            runStorage.execute({ operation: 'run-key.census', runId: randomUUID(), sourceArtifactId: null,
                visibleTeamId: input.context.visibleTeamId ?? null }, signal ? { signal } : undefined),
        ]);
        account.assertCurrent();
        if (found.kind !== 'found') return null;
        const material = {
            accountId: account.accountId,
            armingGrantId: randomUUID(),
            definition: { automationId: input.automationId, templateVersion: input.templateVersion,
                presetTarget: { homeId, presetId }, content: input.context },
            settings,
            runKeyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse(census),
        };
        if (input.armingCustody === 'device') {
            const { controller } = found.preset;
            const projected = controller ? projectArmedWorkflowRunMaterialV1({ ...material, preset: found.preset }) : null;
            if (!controller || !projected) return null;
            const prepared = await account.prepareAutomationArmingGrant({
                kind: 'device', controller, material: projected, resources: input.resources }, signal);
            return prepared?.grant ?? null;
        }
        const recipientProjection = selectAdmittedMachinePresetReadProjectionV1(found.preset, account.accountId);
        if (recipientProjection === MACHINE_PRESET_TEAM_KEY_PENDING) return null;
        return await prepareHostedWorkflowAutomationArmV1({
            account,
            preset: { ...found.preset, recipientProjection },
            material,
            authoring: { resources: input.resources },
            ...(signal ? { signal } : {}),
        });
    };
}
