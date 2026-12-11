import type { WorkflowTriggerActionsDependencies } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import {
    MACHINE_PRESET_TEAM_KEY_PENDING,
    selectAdmittedMachinePresetReadProjectionV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import { randomUUID } from '@/platform/randomUUID';
import { createMachinePresetActionClient } from '@/sync/api/machines/managedMachinePresets';
import type { createWorkflowRunAccountStorage } from '@/sync/api/automations/apiWorkflowRunStorage';
import { prepareHostedWorkflowAutomationArmV1 } from '@/sync/ops/machines/managedMachinePresetCustody';

import type { LazyActionAccountContext } from './actionAccountContext';

type PrepareArm = NonNullable<WorkflowTriggerActionsDependencies['prepareArm']>;

/**
 * The UI's arm for one exact trigger definition. It reads the current facts the
 * arm pins (the preset row, the owner's Run recipient census and launch
 * settings) and hands them to the hosted preset custody adapter, which signs
 * through the captured Account. Device arms and hosted Channels have no UI
 * producer here; they return null and the Action refuses `automation_rearm_required`.
 */
export function createUiWorkflowTriggerPrepareArm(params: Readonly<{
    account: LazyActionAccountContext;
    runStorage: Pick<ReturnType<typeof createWorkflowRunAccountStorage>, 'execute'>;
}>): PrepareArm {
    const { account, runStorage } = params;
    return async (input, signal) => {
        if (input.armingCustody !== 'hosted' || !input.presetTarget) return null;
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
        const recipientProjection = selectAdmittedMachinePresetReadProjectionV1(found.preset, account.accountId);
        if (recipientProjection === MACHINE_PRESET_TEAM_KEY_PENDING) return null;
        return await prepareHostedWorkflowAutomationArmV1({
            account,
            preset: { ...found.preset, recipientProjection },
            material: {
                accountId: account.accountId,
                armingGrantId: randomUUID(),
                definition: { automationId: input.automationId, templateVersion: input.templateVersion,
                    presetTarget: { homeId, presetId }, content: input.context },
                settings,
                runKeyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse(census),
            },
            authoring: { resources: input.resources },
            ...(signal ? { signal } : {}),
        });
    };
}
