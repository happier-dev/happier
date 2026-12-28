import * as React from 'react';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { ExecutionRunAgentModelPicker } from './ExecutionRunAgentModelPicker';
import { selectReviewLauncherRunner } from './executionRunChildChoice';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import type { ExecutionRunProfileCapability } from '@/sync/domains/executionRuns/extractExecutionRunsBackendsFromMachineCapabilities';
import { ReviewRunnerPickerPresentation } from './ReviewRunnerPickerPresentation';

const MACHINE_LOGIN_OPTION_ID = 'machine-login';

/** Engine rows delegate model/account authoring to the same picker as ordinary Agent rows. */
export function ExecutionRunEngineRunnerPicker(props: Readonly<{
    engine: ExecutionRunLauncherBackendChoice;
    sessionId: string | null;
    serverId: string | null;
    machineId: string | null;
    cwd?: string | null;
    actionInput: Record<string, unknown>;
    optionsInputHints?: ExecutionRunProfileCapability['optionsInputHints'];
    selected: React.ComponentProps<typeof ExecutionRunAgentModelPicker>['selected'];
    connectedServices?: React.ComponentProps<typeof ExecutionRunAgentModelPicker>['connectedServices'];
    inheritedTeamCredentialModel?: React.ComponentProps<typeof ExecutionRunAgentModelPicker>['inheritedTeamCredentialModel'];
    setActionInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
    onAddMember?: () => void;
}>) {
    const runners = props.engine.reviewRunnerChoices ?? [];
    const target = AgentExecutionTargetV1Schema.safeParse(props.actionInput.runnerAgentTarget);
    const selectedKey = target.success ? buildBackendTargetKeyV2(target.data) : null;
    const selected = runners.find(runner => runner.choice.targetKey === selectedKey);
    return <ReviewRunnerPickerPresentation selectedId={selectedKey ?? MACHINE_LOGIN_OPTION_ID}
            // One runner per engine row: the singular Agent label, and each runner with its mark as in the Who list.
            title={t('newSession.wizardSection.agent')}
            options={[{ id: MACHINE_LOGIN_OPTION_ID, title: t('profiles.machineLogin.title'),
                subtitle: t('connectedServices.authModal.nativeAuthSubtitle'), testID: `review-runner:${MACHINE_LOGIN_OPTION_ID}` },
                ...runners.map(({ choice }) => ({ id: choice.targetKey, title: choice.title, disabled: choice.disabled,
                    icon: <SessionAgentCatalogIdentityIcon agentId={choice.agentId} machineId={props.machineId}
                        serverId={props.serverId} size={ICON_SIZE.md} />,
                    subtitle: choice.unavailableReason, testID: `review-runner:${choice.targetKey}` }))]}
            onSelect={key => {
                if (key === MACHINE_LOGIN_OPTION_ID) {
                    props.setActionInput(previous => selectReviewLauncherRunner(previous, null, props.optionsInputHints));
                    return;
                }
                const runner = runners.find(candidate => candidate.choice.targetKey === key);
                if (!runner) return;
                props.setActionInput(previous => selectReviewLauncherRunner(previous, runner.agentTarget, props.optionsInputHints));
            }} addMember={props.onAddMember ? { label: t('reviewWalkthrough.start.addPanelMember'), onPress: props.onAddMember } : undefined}>
        {selected ? <ExecutionRunAgentModelPicker choice={selected.choice} providerProtocols={selected.providerProtocols}
            connectedAccountPurposes={selected.connectedAccountPurposes} sessionId={props.sessionId}
            serverId={props.serverId} machineId={props.machineId} cwd={props.cwd} actionInput={props.actionInput}
            selected={props.selected} connectedServices={props.connectedServices}
            inheritedTeamCredentialModel={props.inheritedTeamCredentialModel ?? null} selectBackend={() => undefined}
            setActionInput={props.setActionInput} /> : null}
    </ReviewRunnerPickerPresentation>;
}
