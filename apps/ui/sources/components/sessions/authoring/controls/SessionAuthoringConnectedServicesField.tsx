import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import type {
    ConnectedServiceBindingsV2} from '@happier-dev/protocol/connect/connected-service-bindings';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveSessionSetupTeamConnectedServiceSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';
import type { SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import type { ConnectedServicesServiceBinding } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { t } from '@/text';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { resolveAgentSessionStartBlockLine, type AgentSessionStartBlockLine } from '@/components/machines/agents/agentSessionStartBlockLine';
import { showAgentSetupSheet } from '@/components/machines/agents/AgentSetupSheet';
import { useManagedSessionDefaults } from '@/hooks/teams/useManagedSessionDefaults';
import type {
    PluginProjectedAgentConnectedAccountPurposeV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { getAgentCore, isBundledAgentId } from '@/agents/catalog/catalog';
import type { AgentInputExtraActionChipRenderContext } from '@/components/sessions/agentInput/agentInputContracts';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { SessionModelNativeSourceLabelContext } from '@/components/sessions/modelPicker/SessionModelSourceBrowseHandoff';
import { SessionAuthoringChipDescriptorTrigger, type SessionAuthoringChipHostTrigger } from './SessionAuthoringFieldSelectTrigger';
import { useNewSessionConnectedServices } from '@/components/sessions/new/modules/useNewSessionConnectedServices';
import { composeConnectedServiceTeamCredentialBindingIntents } from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import { getConnectedServicesAuthActionChipPlacement } from '@/components/sessions/agentInput/definitions/createConnectedServicesAuthActionChip';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHomeTeamCredentialModelCatalog } from '@/hooks/teams/useHomeTeamCredentialModelCatalog';
import { readProviderConnectionRouteSource, readProviderRouteConnectionId, type RouteSelection } from '@/providers/session/resolveSessionRoutePresentation';
import { readProviderCatalogConnection, type ProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { useProviderCatalogForServer } from '@/sync/store/useProviderCatalog';
import { CONNECTED_SERVICES_BINDINGS_KEY } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { useSettingsSelector } from '@/sync/domains/state/storage';

import type { SessionAuthoringConnectedServicesContext } from './sessionAuthoringFieldControls';

/**
 * The controlled Connected Service bindings for an authoring value.
 *
 * The chip, its per-service auth label, the selection panel, the Team credential
 * resource coordinator and the reconnect/settings routing are the incumbent New
 * Session Connected Services owner's, so a workflow default or step override
 * binds exactly what New Session binds — including a Team resource. This
 * component only adapts the controlled value to that owner's option-state
 * contract and hosts the chip's content popover, which the composer bar's
 * overlay controller would otherwise own.
 */

type SetupAccounts = SessionSetupBodyV1['connectedAccounts'];
type AuthoredAccountsField = Readonly<{
    value: ConnectedServiceBindingsV2 | null | undefined;
    onChange: (value: ConnectedServiceBindingsV2 | null, teamBindings?: readonly SessionTeamCredentialBindingIntentV1[]) => void;
    setupAccounts?: never;
}> | Readonly<{
    value?: never;
    onChange?: never;
    setupAccounts: Readonly<{
        value: SetupAccounts;
        onChange: (value: SetupAccounts) => void;
        agentTargetKey: string;
    }>;
}>;

export type SessionAuthoringConnectedServicesChipParams = Readonly<{
    agentId: string;
    agentIdentity: PluginContributionIdentityV1 | null;
    nativeAgentTargetKey?: string;
    agentTarget?: AgentExecutionTargetV1;
    /** The Agent on the computer that will run it: signed out there, `startBlockLine` offers a connected account. */
    machineAgent?: MachineAgent;
    /** Opens this chip's own account list, for an offer among several accounts. */
    requestAccountPicker?: () => void;
    connectedAccounts: readonly PluginProjectedAgentConnectedAccountPurposeV2[];
    unavailableNativeSignInServiceIds?: readonly string[];
    context: SessionAuthoringConnectedServicesContext;
    modelSelection?: RouteSelection;
    /**
     * A Composer aimed at several Sessions whose routes differ: the chip says this instead of the route, and its
     * popover chooses no row (Mixed means nothing is chosen) until the person picks one.
     */
    mixedLabel?: string;
    /**
     * Whether the value is an edit the person made here (the chip then rides the row). Defaults to any authored
     * value; a Composer that shows its targets' current value passes only its own pending edit.
     */
    pending?: boolean;
}> & AuthoredAccountsField;

/**
 * The controlled "Runs through" chip descriptor for an authoring value: the incumbent New Session owner adapted to
 * a value-in, `onChange`-out contract. A form hosts it through `SessionAuthoringConnectedServicesField`; a Composer
 * passes it to `AgentInput`, whose overlay owner then hosts its popover.
 */
function useSessionAuthoringConnectedServices(props: SessionAuthoringConnectedServicesChipParams) {
    const { onChange, setupAccounts } = props;
    const router = useRouter();
    const settings = useSettingsSelector((settings) => ({
        connectedServicesDefaultProfileByServiceId: settings.connectedServicesDefaultProfileByServiceId,
    }), ["connectedServicesDefaultProfileByServiceId"]);

    /**
     * Only an omitted value inherits: the owner then seeds its preview from the
     * Account's own default-auth settings exactly as New Session does. Any
     * authored value is explicit, so its record is handed over under the
     * canonical bindings key and the default-auth fallback must not reinterpret
     * it — the owner reads absence of that key, not a falsy record, as
     * inheritance. An authored `null` is the explicit "no connected account",
     * so it carries an empty binding map rather than collapsing into omission
     * and displaying — then saving — Account defaults nobody chose here.
     */
    const agentOptionState = React.useMemo<Record<string, unknown> | null>(() => (
        props.value === undefined
            ? null
            : { [CONNECTED_SERVICES_BINDINGS_KEY]: props.value?.bindingsByServiceId ?? {} }
    ), [props.value]);

    // The owner reports each pick through its option-state writer. Arm exactly
    // one report for that pick; derived rehydration never calls this writer and
    // therefore cannot escape as a new authored override. A parent replacement
    // also invalidates an edit that has not reached its reporting effect yet.
    const pendingUserEditRef = React.useRef(false);
    const parentValueRef = React.useRef(props.value);
    if (!Object.is(parentValueRef.current, props.value)) {
        parentValueRef.current = props.value;
        pendingUserEditRef.current = false;
    }
    const setAgentOptionStateForCurrentAgent = React.useCallback((key: string) => {
        if (key !== CONNECTED_SERVICES_BINDINGS_KEY) return;
        pendingUserEditRef.current = true;
    }, []);

    const agentCore = React.useMemo(
        () => (isBundledAgentId(props.agentId) ? getAgentCore(props.agentId) : null),
        [props.agentId],
    );

    /** The shared picker owns service matching, currentness, and recovery. */
    const serverId = props.context.serverId;
    const providerConnectionId = readProviderRouteConnectionId(props.modelSelection ?? null);
    const selectProviderConnection = React.useCallback((snapshot: ProviderCatalogSnapshot | null) =>
        // No catalog yet says nothing about the connection; a read catalog without it does.
        providerConnectionId && !snapshot ? undefined
            : providerConnectionId ? readProviderCatalogConnection(snapshot?.scope, providerConnectionId) : null,
    [providerConnectionId]);
    const providerConnection = useProviderCatalogForServer(serverId, selectProviderConnection, {
        enabled: providerConnectionId !== null,
    });
    const providerSources = React.useMemo(() =>
        providerConnection ? [readProviderConnectionRouteSource(providerConnection)] : undefined,
    [providerConnection]);
    const credentialResourcesFeatureScope = React.useMemo(
        () => (serverId === null ? undefined : { scopeKind: 'spawn' as const, serverId }),
        [serverId],
    );
    const credentialResourcesEnabled = useFeatureEnabled('teams.credentialResources', credentialResourcesFeatureScope);
    const teamCredentialCatalog = useHomeTeamCredentialModelCatalog({
        serverId,
        machineId: props.context.machineId ?? null,
        enabled: credentialResourcesEnabled,
    });
    const teamCredentialResources = teamCredentialCatalog.resources;
    const { agentIdentity, connectedAccounts } = props;
    const setupValue = setupAccounts?.value;
    const authorsSetup = setupAccounts !== undefined;
    const setupOptions = React.useMemo(() => {
        if (!authorsSetup) return null;
        if (!agentIdentity) return { agentOptions: { [CONNECTED_SERVICES_BINDINGS_KEY]: {} }, unavailable: false };
        const bindings: ConnectedServiceBindingsV2['bindingsByServiceId'] = {};
        let unavailable = false;
        for (const { purpose, choice } of setupValue ?? []) {
            if (choice.account !== 'team') continue;
            const declaration = connectedAccounts.find(entry => qualifiedPurposeKey({ consumer: agentIdentity, purpose: entry.purpose }) === qualifiedPurposeKey(purpose));
            if (!declaration) continue;
            const resource = teamCredentialResources.find(entry => entry.id === choice.resourceId);
            const selection = resource && resolveSessionSetupTeamConnectedServiceSelectionV1(resource, declaration.service, choice);
            if (selection) bindings[buildQualifiedPluginContributionKey(declaration.service)] = selection;
            else unavailable = true;
        }
        return { agentOptions: { [CONNECTED_SERVICES_BINDINGS_KEY]: bindings }, unavailable };
    }, [agentIdentity, authorsSetup, connectedAccounts, setupValue, teamCredentialResources]);
    const editSetup = React.useCallback((serviceId: string, binding: ConnectedServicesServiceBinding) => {
        if (!setupAccounts || !agentIdentity || binding.source === 'connected') return;
        const purposes = connectedAccounts
            .filter(entry => buildQualifiedPluginContributionKey(entry.service) === serviceId)
            .map(entry => ({ consumer: agentIdentity, purpose: entry.purpose }));
        if (purposes.length === 0) return;
        const choice: NonNullable<SetupAccounts>[number]['choice'] = binding.source === 'team_resource'
            ? { account: 'team', resourceId: binding.resourceId, deliveryMode: binding.deliveryMode } : { account: 'own' };
        const touched = new Set(purposes.map(qualifiedPurposeKey));
        setupAccounts.onChange([
            ...(setupValue ?? []).filter(entry => !touched.has(qualifiedPurposeKey(entry.purpose))),
            ...purposes.map(purpose => ({ purpose, choice })),
        ]);
    }, [agentIdentity, connectedAccounts, setupAccounts, setupValue]);

    const sessionDefaults = props.context.sessionDefaults;
    const nativeAgentTargetKey = setupAccounts?.agentTargetKey ?? props.nativeAgentTargetKey;
    // Only an unset value takes the Team's or the Home's default account; an authored one is complete, "no account" too.
    const inheritsSessionDefaults = sessionDefaults !== undefined && !setupAccounts && props.value === undefined;
    const managedSessionDefaults = useManagedSessionDefaults({
        enabled: inheritsSessionDefaults && serverId !== null,
        serverId: serverId ?? '',
        teamId: sessionDefaults?.primaryTeamId ?? null,
        access: sessionDefaults?.access,
        projectContext: sessionDefaults?.projectContext,
        agentTargetKey: nativeAgentTargetKey ?? '',
    }).read.context;

    const { connectedServicesBindingsPayload, connectedServicesAuthChip, nativeSourceLabel, connectedAccountDefaultsStatus,
        connectedServicesRecoveryAction, selectedCredentialMachineAgent, sessionCredential } = useNewSessionConnectedServices({
        placementId: getConnectedServicesAuthActionChipPlacement({ scoped: true }).id,
        placementPending: props.pending ?? (props.value !== undefined || setupValue !== undefined),
        mixedLabel: props.mixedLabel ?? (setupOptions?.unavailable ? t('common.unavailable') : undefined),
        sourceMachineId: setupAccounts || props.machineAgent ? props.context.machineId ?? null : undefined,
        machineAgent: props.machineAgent,
        requestAccountPicker: props.requestAccountPicker,
        managedSessionDefaults: inheritsSessionDefaults ? managedSessionDefaults : undefined,
        agentTarget: props.agentTarget,
        onSelectSetupAccount: setupAccounts ? editSetup : undefined,
        agentCore,
        defaultAuthAgentId: props.agentId,
        defaultAuthConsumer: props.agentIdentity,
        nativeAgentTargetKey,
        modelSelection: props.modelSelection,
        providerSources,
        providerSourcesPending: providerConnection === undefined,
        connectedAccounts: props.connectedAccounts,
        unavailableNativeSignInServiceIds: props.unavailableNativeSignInServiceIds,
        agentOptionState: setupOptions?.agentOptions ?? agentOptionState,
        settings: {
            connectedServicesDefaultProfileByServiceId: settings.connectedServicesDefaultProfileByServiceId ?? {},
        },
        targetServerId: serverId,
        // Choosing native for every service is an authored "use no connected
        // account", not an absence. New Session omits the payload in that case
        // because omission is its own answer there; here it would silently
        // restore inheritance.
        emitWhenAllNative: true,
        teamCredentialResources,
        teamCredentialDisplayNames: teamCredentialCatalog.displayNames,
        teamCredentialResourceStatusByKey: teamCredentialCatalog.resourceStatusByKey,
        teamNameById: teamCredentialCatalog.teamNameById,
        router,
        setAgentOptionStateForCurrentAgent,
    });

    const teamBindings = React.useMemo(() => agentIdentity && connectedServicesBindingsPayload && teamCredentialResources.length > 0
        ? composeConnectedServiceTeamCredentialBindingIntents({
            consumer: agentIdentity, declarations: connectedAccounts,
            bindings: connectedServicesBindingsPayload, resources: teamCredentialResources,
        }) : undefined, [agentIdentity, connectedAccounts, connectedServicesBindingsPayload, teamCredentialResources]);
    const onTeamAccount = sessionDefaults?.onTeamAccount;
    React.useEffect(() => {
        onTeamAccount?.(connectedServicesBindingsPayload && teamBindings?.length
            ? { connectedServices: connectedServicesBindingsPayload, teamCredentialBindings: teamBindings } : null);
        // An Agent without this row carries none.
        return () => onTeamAccount?.(null);
    }, [connectedServicesBindingsPayload, onTeamAccount, teamBindings]);

    // Consume the one-shot edit even when its resolved payload equals the
    // current effective preview: choosing that value still authors an explicit
    // override. Later controlled echoes/resets can only rehydrate the preview.
    React.useEffect(() => {
        if (!pendingUserEditRef.current) return;
        pendingUserEditRef.current = false;
        onChange?.(connectedServicesBindingsPayload, teamBindings);
    }, [connectedServicesBindingsPayload, onChange, teamBindings]);

    const { machineId, machineName } = props.context;
    const startBlockLine = React.useMemo(() => {
        if (!serverId || !machineId || connectedAccountDefaultsStatus !== 'ready' || selectedCredentialMachineAgent?.state !== 'needsSignIn') return null;
        const computer = machineName ?? t('common.unavailable');
        return resolveAgentSessionStartBlockLine({
            agent: selectedCredentialMachineAgent, machineName: computer, connectedServicesRecoveryAction,
            onSetUp: agent => showAgentSetupSheet({ agent, serverId, machineId, machineName: computer, sessionCredential }),
        });
    }, [connectedAccountDefaultsStatus, connectedServicesRecoveryAction, machineId, machineName, selectedCredentialMachineAgent, serverId, sessionCredential]);

    return { connectedServicesAuthChip, nativeSourceLabel, startBlockLine };
}

export function useSessionAuthoringConnectedServicesChip(props: SessionAuthoringConnectedServicesChipParams) {
    return useSessionAuthoringConnectedServices(props).connectedServicesAuthChip;
}

export function SessionAuthoringConnectedServicesField(props: Readonly<{
    agentId: string;
    agentIdentity: PluginContributionIdentityV1 | null;
    nativeAgentTargetKey?: string;
    agentTarget?: AgentExecutionTargetV1;
    machineAgent?: MachineAgent;
    /** The set of controls around this field draws the line that says why the Agent can't start, above its own row. */
    onStartBlockLineChange?: (line: AgentSessionStartBlockLine | null) => void;
    connectedAccounts: readonly PluginProjectedAgentConnectedAccountPurposeV2[];
    context: SessionAuthoringConnectedServicesContext;
    modelSelection?: RouteSelection;
    mixedLabel?: string;
    chipRenderContext: AgentInputExtraActionChipRenderContext;
    /** `select`: the bordered field select of the `selects` presentation; the composer chip otherwise. */
    trigger?: SessionAuthoringChipHostTrigger;
    testID: string;
    children?: React.ReactNode;
}> & AuthoredAccountsField): React.ReactElement | null {
    const [open, setOpen] = React.useState(false);
    const requestAccountPicker = React.useCallback(() => setOpen(true), []);
    const { connectedServicesAuthChip, nativeSourceLabel, startBlockLine } = useSessionAuthoringConnectedServices({ ...props, requestAccountPicker });
    const { onStartBlockLineChange } = props;
    React.useEffect(() => { onStartBlockLineChange?.(startBlockLine); }, [onStartBlockLineChange, startBlockLine]);
    React.useEffect(() => () => onStartBlockLineChange?.(null), [onStartBlockLineChange]);
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const renderContext = React.useMemo<AgentInputExtraActionChipRenderContext>(() => ({
        ...props.chipRenderContext,
        chipAnchorRef: anchorRef,
        toggleCollapsedPopover: () => setOpen((current) => !current),
    }), [props.chipRenderContext]);

    const popover = connectedServicesAuthChip?.collapsedContentPopover;
    const field = connectedServicesAuthChip === null ? null : (
        // Never wider than its row: a long account name ellipsizes inside the field (WF-ACCEPT-1118B item 1, Auth).
        <View testID={props.testID} style={{ alignSelf: props.trigger === 'field' ? 'stretch' : 'flex-start', maxWidth: '100%' }}>
            <SessionAuthoringChipDescriptorTrigger chip={connectedServicesAuthChip} renderContext={renderContext} trigger={props.trigger}
                anchorRef={anchorRef} open={open} onToggle={() => setOpen((current) => !current)} testID={props.testID} />
            {popover === undefined ? null : (
                <AgentInputContentPopover
                    open={open}
                    anchorRef={anchorRef}
                    content={popover.renderContent}
                    onRequestClose={() => setOpen(false)}
                    {...(popover.maxHeightCap === undefined ? {} : { maxHeightCap: popover.maxHeightCap })}
                    {...(popover.maxWidthCap === undefined ? {} : { maxWidthCap: popover.maxWidthCap })}
                    {...(popover.scrollEnabled === undefined ? {} : { scrollEnabled: popover.scrollEnabled })}
                />
            )}
        </View>
    );
    return props.children === undefined ? field : (
        <SessionModelNativeSourceLabelContext.Provider value={nativeSourceLabel}>
            {field}
            {props.children}
        </SessionModelNativeSourceLabelContext.Provider>
    );
}
