import { getAgentModelConfig } from '@happier-dev/agents';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings } from '@happier-dev/protocol/account/settings/connected-services';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { ConnectSheetAccountRequest } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { useFirstConnection } from '@/components/projects/deployments/useFirstConnection';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ConnectedAccountPurposeTargetChooser } from '@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { ExactModelChoicePicker } from '@/components/sessions/modelPicker/useExactModelChoice';
import type { SessionModelPickerProps } from '@/components/sessions/modelPicker/SessionModelPicker';
import type { ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';
import { SessionAuthoringConnectedServicesField } from '@/components/sessions/authoring/controls/SessionAuthoringConnectedServicesField';
import { t } from '@/text';
import { useScopedConnectedAccounts } from '@/hooks/server/connectedServices/useScopedConnectedAccounts';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import { useExecutionRunTeamCredentialModel } from './useExecutionRunTeamCredentialModel';
import { applyExecutionRunChildSelection, clearExecutionRunChildSelection, readExecutionRunOptionValues, setExecutionRunOptionValue } from './executionRunChildChoice';

/** Mount the exact Agent's Team demand only while its model detail is open. */
type AgentModelPickerProps = Readonly<{
    choice: ExecutionRunLauncherBackendChoice;
    sessionId: string | null;
    serverId: string | null;
    machineId: string | null;
    cwd?: string | null;
    actionInput: Record<string, unknown>;
    selected: PersonalSessionModelRef | null;
    providerProtocols?: SessionModelPickerProps['providerProtocols'];
    connectedAccountPurposes?: NonNullable<ReviewEngineListItem['runnerAgents']>[number]['connectedAccountPurposes'];
    inheritedTeamCredentialModel: TeamCredentialProviderModelSelectionV1 | null;
    connectedServices?: SessionModelPickerProps['connectedServices'];
    /** The Session's option values, while the shown model is the Session's: the Run takes them too. */
    inheritedOptionValues?: Readonly<Record<string, string>>;
    /** Said beside the sign-in choice while the Agent's own sign-in is the route and the Machine has none. */
    signInNeeded?: string;
    selectBackend: (targetKey: string) => void;
    setActionInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
}>;

export function ExecutionRunAgentModelPicker(props: AgentModelPickerProps) {
    const catalog = props.choice.agentCatalogEntry;
    const purposes = props.connectedAccountPurposes;
    const choice = React.useMemo(() => catalog && purposes !== undefined
        ? { ...props.choice, agentCatalogEntry: { ...catalog, connectedAccounts: catalog.connectedAccounts.filter(
            declaration => purposes.includes(declaration.purpose),
        ) } } : props.choice, [catalog, props.choice, purposes]);
    const connectedServices = React.useMemo(() => {
        if (props.connectedServices !== undefined) return props.connectedServices;
        if (props.actionInput.connectedServices === null) return null;
        const parsed = ConnectedServiceBindingsV2Schema.safeParse(props.actionInput.connectedServices);
        return parsed.success ? parsed.data : undefined;
    }, [props.connectedServices, props.actionInput.connectedServices]);
    return getAgentModelConfig(props.choice.agentId)?.supportsSelection === false
        ? <ExecutionRunAccountPurposePicker {...props} choice={choice} connectedServices={connectedServices} />
        : <ExecutionRunAgentModelPickerContent {...props} choice={choice} connectedServices={connectedServices} />;
}

/** Account-only engines consume their Agent declaration, with no model catalog demand. */
function ExecutionRunAccountPurposePicker(props: AgentModelPickerProps) {
    const catalog = props.choice.agentCatalogEntry;
    const { binding: accountLifetime, resolution } = useServerCredentialAccountScopeBinding(props.serverId);
    const scope = accountLifetime?.scope ?? null;
    const addressed = useStorage(state => props.serverId !== null && !areServerAccountScopesEqual(state.profileScope, scope),
        { profileScope: true });
    const inventory = useScopedConnectedAccounts(scope, addressed && Boolean(catalog?.connectedAccounts.length));
    const addressedAccounts = addressed ? {
        lifetime: accountLifetime,
        status: accountLifetime ? inventory.status : resolution.kind === 'resolving' ? 'loading' as const : 'failed' as const,
        accounts: inventory.status === 'ready' ? inventory.accounts : undefined,
        retry: inventory.retry,
    } : undefined;
    if (!catalog?.identity) return null;
    const consumer = catalog.identity;
    const serverIdentityId = props.serverId ? getServerProfileById(props.serverId)?.serverIdentityId : null;
    const initialMachineTarget = serverIdentityId && props.machineId ? { serverIdentityId, machineId: props.machineId } : null;
    return <>{catalog.connectedAccounts.map(declaration => <ExecutionRunAccountPurposeField key={declaration.purpose}
        declaration={declaration} consumer={consumer} agentTitle={props.choice.title} signInNeeded={props.signInNeeded} initialMachineTarget={initialMachineTarget}
        accountLifetime={accountLifetime} addressedAccounts={addressedAccounts}
        bindings={props.connectedServices} setActionInput={props.setActionInput} />)}</>;
}

function ExecutionRunAccountPurposeField(props: Readonly<{
    declaration: React.ComponentProps<typeof ConnectedAccountPurposeTargetChooser>['declaration'];
    consumer: NonNullable<NonNullable<ExecutionRunLauncherBackendChoice['agentCatalogEntry']>['identity']>;
    agentTitle: string;
    signInNeeded?: string;
    initialMachineTarget: ConnectSheetAccountRequest['initialMachineTarget'];
    accountLifetime: ServerAccountScopeLifetime | null;
    addressedAccounts?: NonNullable<React.ComponentProps<typeof ConnectedAccountPurposeTargetChooser>['addressedAccounts']>
        & Pick<ReturnType<typeof useScopedConnectedAccounts>, 'status' | 'retry'>;
    bindings: SessionModelPickerProps['connectedServices'];
    setActionInput: AgentModelPickerProps['setActionInput'];
}>) {
    const { declaration, consumer } = props;
    const binding = props.bindings?.bindingsByServiceId[buildQualifiedPluginContributionKey(declaration.service)];
    const value = binding?.source === 'connected'
        ? binding.selection === 'group' ? { kind: 'group' as const, service: declaration.service, groupId: binding.groupId }
            : { kind: 'account' as const, account: { service: declaration.service, accountId: binding.profileId } }
        : null;
    const select: React.ComponentProps<typeof ConnectedAccountPurposeTargetChooser>['onChange'] = (target, teamResource) =>
        props.setActionInput(previous => ({
            ...clearExecutionRunChildSelection(previous),
            connectedServices: projectAgentConnectedAccountPurposeDefaultsToSessionBindings([{
                purpose: { consumer, purpose: declaration.purpose }, service: declaration.service, target, teamResource,
            }]),
        }));
    const { addressedAccounts, accountLifetime } = props;
    const connection = useFirstConnection(accountLifetime, declaration.service, account => select({ kind: 'account', account }, null),
        props.initialMachineTarget, undefined, addressedAccounts);
    const testID = `execution-run-account:${declaration.purpose}`;
    const ownSignIn = t('connectedServices.purposeTargets.ownSignIn', { agent: props.agentTitle });
    if (connection.pending || addressedAccounts?.status === 'loading') return <SurfaceStateCard testID={`${testID}:pending`} size="line" kind="loading" title={t('common.loading')} />;
    if (connection.unavailable || addressedAccounts?.status === 'failed') return <SurfaceStateCard testID={`${testID}:unavailable`} size="line" kind="unavailable"
        title={t('settings.connectedAccounts')} reason={t('errors.connectedAccountsUnavailable')}
        action={connection.unavailable || accountLifetime
            ? { label: t('common.retry'), onPress: addressedAccounts?.retry ?? connection.retry } : undefined} />;
    if (value === null && connection.missing) return <SurfaceStateCard testID={`${testID}:missing`} size="line" kind="unavailable"
        title={ownSignIn} reason={props.signInNeeded ?? t('connectedServices.authModal.nativeAuthSubtitle')}
        action={{ label: t('settings.connectAccount'), onPress: connection.connect, testID: `${testID}:connect` }} />;
    return <ConnectedAccountPurposeTargetChooser testID={testID} declaration={declaration}
        localizedTextPluginId={consumer.pluginId} accountsOnly value={value}
        noneLabel={ownSignIn} description={props.signInNeeded} onChange={select}
        addressedAccounts={addressedAccounts} onReload={addressedAccounts?.retry}
        addAccount={{ label: t('settings.connectAccount'), onPress: connection.connect }} />;
}

function ExecutionRunAgentModelPickerContent(props: AgentModelPickerProps) {
    const { theme } = useUnistyles();
    const setSelection = React.useCallback<React.Dispatch<React.SetStateAction<Record<string, unknown>>>>(update => {
        props.selectBackend(props.choice.targetKey);
        props.setActionInput(update);
    }, [props.choice.targetKey, props.selectBackend, props.setActionInput]);
    const team = useExecutionRunTeamCredentialModel({ ...props, modelAgentTargetKey: props.choice.targetKey,
        inheritedSelection: props.inheritedTeamCredentialModel,
        // Browsing another Agent does not normalize or commit the draft.
        hasBackendChoices: false, setActionInput: setSelection });
    const { connectedServices } = props;
    const optionValues = React.useMemo(() => ({ ...props.inheritedOptionValues, ...readExecutionRunOptionValues(props.actionInput) }),
        [props.actionInput, props.inheritedOptionValues]);
    const selectOptionValue = React.useCallback((optionId: string, value: string) => setSelection(previous =>
        setExecutionRunOptionValue(previous, optionId, value)), [setSelection]);
    const catalog = props.choice.agentCatalogEntry;
    const anchorRef = React.useRef(null);
    const chipRenderContext = React.useMemo(() => ({ chipStyle: () => null, iconColor: theme.colors.text.secondary, showLabel: true,
        textStyle: null, countTextStyle: null, chipAnchorRef: anchorRef, popoverAnchorRef: anchorRef }), [theme.colors.text.secondary]);
    const selectAccount: NonNullable<React.ComponentProps<typeof SessionAuthoringConnectedServicesField>['onChange']> = React.useCallback((value, teamBindings) => {
        setSelection(previous => ({ ...clearExecutionRunChildSelection(previous), connectedServices: value,
            ...(teamBindings?.length ? { teamCredentialBindings: teamBindings } : {}) }));
    }, [setSelection]);
    const models = (
        <>
            {props.signInNeeded ? <SurfaceStateCard testID="execution-run-sign-in-needed" size="line" kind="warning" title={props.signInNeeded} /> : null}
            <ExactModelChoicePicker
                agentTargetKey={buildBackendTargetKeyV2(props.choice.backendTarget)}
                agentId={props.choice.agentId}
                machineId={props.machineId}
                cwd={props.cwd}
                serverId={props.serverId}
                selected={props.selected}
                includeProviderConnectedAccounts
                connectedServices={connectedServices}
                providerProtocols={props.providerProtocols}
                teamModelChoice={team.pickerProps}
                modelOptionOverrides={optionValues}
                onSelectOptionControlValue={selectOptionValue}
                title={t('agentInput.model.title')}
                fallbackLabel={t('runPage.menu.selectionChoose')}
                onSelect={(ref, binding) => setSelection(previous => ref
                    ? applyExecutionRunChildSelection(previous, ref, binding) : clearExecutionRunChildSelection(previous))}
            />
        </>
    );
    return <View style={styles.panel}>
        {catalog?.connectedAccounts.length ? <SessionAuthoringConnectedServicesField agentId={props.choice.agentId} agentIdentity={catalog.identity}
            nativeAgentTargetKey={props.choice.targetKey} connectedAccounts={catalog.connectedAccounts}
            context={{ serverId: props.serverId, machineId: props.machineId }} value={connectedServices}
            onChange={selectAccount} chipRenderContext={chipRenderContext} trigger="select" testID="execution-run-native-account">
            {models}
        </SessionAuthoringConnectedServicesField> : models}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    // The options popover gives its content no inset of its own; the model rows bring the rest of theirs.
    panel: { paddingHorizontal: theme.space.s8, paddingTop: theme.space.s8 },
}));
