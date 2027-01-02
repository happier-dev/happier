import type { MultiProviderPoolPinV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { SessionModelSourceBrowseHandoffContext } from '@/components/sessions/modelPicker/SessionModelSourceBrowseHandoff';
import { SessionOwnerCompatibilityViewV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { randomUUID } from '@/platform/randomUUID';
import { connectedServicePoolServiceLabel } from '@/components/sessions/connectedServices/diagnostics/poolExclusionPresentation';
import { runSessionAgentTransitionOnMachine } from '@/sync/ops/sessionAgentTransition';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { PublicActionInputById } from '@happier-dev/protocol/actions/actionSpecs';
import { SESSION_CONNECTED_ACCOUNT_NEW_SESSION_REQUIRED, SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID, SessionConnectedServiceAuthSwitchOptionsResultSchema, SessionConnectedServiceAuthSwitchRoutingSchema, type SessionConnectedServiceAuthSwitchOptionsResult } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import { EMPTY_INPUT_OPTIONS, INPUT_OPTIONS_LOADING, type InputFieldOptionsState } from '@/components/sessions/actions/inputFieldOptionsStore';
import { readTeamCredentialDeliveryReadinessV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';
import type { TeamCredentialResourceStatusByKey } from '@/sync/domains/teams/teamCredentialResourceStatus';
import * as React from 'react';
import { connectedAccountRouteLabel, presentArmedSessionRouteSource, presentNativeRouteSourceLabel, presentSessionRouteChip, presentSessionRouteSource, readRunningRoute, resolveSessionRoutePresentation, type SessionRoutePresentationInput } from '@/providers/session/resolveSessionRoutePresentation';
import { useConnectedAccountIdentityPrivacy, type ConnectedAccountIdentityPresenter } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { useNewSessionEntryRouter as useRouter } from '@/components/sessions/new/navigation/newSessionEntry';

import type {
    ConnectedAccountServiceKey, ConnectedServiceBindingsV2} from '@happier-dev/protocol/connect/connected-service-bindings';
import {
    CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS,
    type ConnectedServiceUxDiagnosticV1} from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { isMachineRpcTimeoutError, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import type {
    PluginProjectedAgentConnectedAccountPurposeV2} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type {
    PluginContributionIdentityV1,
} from '@happier-dev/protocol/plugins/contribution-identity';
import type {
    TeamCredentialResourceCatalogEntryV1,
} from '@happier-dev/protocol/teams';
import { findConflictingConnectedAccountAlternative, selectAgentConnectedAccountPurposesForSessionSource } from '@happier-dev/protocol/connect/connected-account-purposes';
import { ConnectedAccountServiceKeySchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings, resolveAgentConnectedAccountPurposeDefaults } from '@happier-dev/protocol/account/settings/connected-services';

import type { AgentInputExtraActionChip, AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import type { AgentInputContentPopoverRenderArgs } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { createConnectedServicesAuthActionChip } from '@/components/sessions/agentInput/definitions/createConnectedServicesAuthActionChip';
import {
    resolveConnectedServiceUxDiagnosticPresentation,
    type ConnectedServiceUxDiagnosticPresentation,
} from '@/components/sessions/connectedServices/diagnostics/connectedServiceUxDiagnostics';
import { buildConnectedServiceUxDiagnosticAlertButtons } from '@/components/sessions/connectedServices/diagnostics/connectedServiceUxDiagnosticAlertActions';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useProjectedConnectedServicesRegistry, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { NewSessionConnectedServicesSelectionContent } from '@/components/sessions/new/components/NewSessionConnectedServicesSelectionContent';
import { resolveUnavailableNativeSignInServiceIds } from '@/components/sessions/connectedServices/unavailableNativeSignInServiceIds';
import type { SessionRouteSources } from '@/components/sessions/new/components/useSessionRouteSourceSections';
import { admitTeamCredentialSelection } from '@/components/sessions/teamCredentials/teamCredentialSelection';
import { buildConnectedServicesBindingsPayload } from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import { buildNewSessionTempDataFromSessionConfiguration } from '@/components/sessions/authoring/draft/sessionConfigurationSeed';
import type { ExistingSessionAuthoringSnapshotSession } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { buildNewSessionLaunchRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { resolveConnectedServicesAuthLabel, resolveConnectedServicesAuthWarningTranslationKey } from '@/components/settings/connectedServices/model/resolveConnectedServicesAuthLabel';
import { ActionListSection } from '@/components/ui/lists/ActionListSection';
import { SurfaceStateCard } from '@/components/ui/surfaces';
import type { ConnectedServicesProfileOption } from '@happier-dev/agents';
import { buildConnectedAccountPurposeTargetChoices } from '@/sync/domains/connectedServices/connectedAccountPurposeTargetChoices';
import { getConnectedAccountAuthentication } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { credentialShareRecoveryPath } from '@/components/settings/teams/credentials/credentialShareRecoveryPath';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { Modal } from '@/modal';
import {
    teamResourceConnectedServiceSelectionKey,
    type ConnectedServicesServiceBinding,
} from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import {
    presentConnectedAccountPurposeTeamResource,
    presentQualifiedConnectedAccountTarget,
    resolveQualifiedConnectedAccountGroupLabel,
    presentQualifiedConnectedAccountTargets,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import {
    applyProjectedCredentialKindRestrictions,
    buildQualifiedConnectedAccountGroupOptionsByServiceId,
    buildQualifiedConnectedAccountProfileOptionsByServiceId,
    resolveProjectedConnectedAccountServiceKeys,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountServiceOptions';
import {
    readSessionConnectedServiceAuthOptions,
    type SessionConnectedServiceAuthSwitchErrorCode,
    type SessionConnectedServiceAuthSwitchResult as DaemonSessionConnectedServiceAuthSwitchResult,
} from '@/sync/ops/connectedServices/sessionAuthSwitch';
import { useProfile, useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { presentSessionAuthSwitchFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { HappyError } from '@/utils/errors/errors';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import {
    createManualAuthSwitchRestartSignal,
    resolveSessionIntentionalRestartRecoveryEvidenceAtMs,
    resolveSessionIntentionalRestartState,
    type SessionIntentionalRestartSignal,
    type SessionIntentionalRestartSourceEvent,
    type SessionIntentionalRestartState,
} from './sessionIntentionalRestartSignal';
import {
    buildPartialAuthSwitchApplicationStatusBadges,
    resolvePartialAuthSwitchApplicationNotice,
    type PartialAuthSwitchApplicationNotice,
} from './sessionAuthSwitchPartialStatusBadges';

type SessionConnectedServicesAuthSwitchDisabledReason = 'read_only';

export type SessionConnectedServicesAuthSwitchResult = Readonly<{
    routePresentation: ReturnType<typeof resolveSessionRoutePresentation> | null;
    /** The applied account or pool the Agent's own models run through; null for its own sign-in. */
    nativeSourceLabel: string | null;
    /**
     * The source a route or model change armed for the next message continues through (D15), or null
     * when nothing is armed. The send control names it; the send owner applies it.
     */
    armedRouteSourceLabel: string | null;
    connectedServicesAuthChip: AgentInputExtraActionChip | null;
    statusBadges: ReadonlyArray<AgentInputStatusBadge>;
    restartState: SessionConnectedServicesAuthSwitchRestartState;
    actionableState: SessionConnectedServicesAuthSwitchActionableState | null;
}>;

export type SessionConnectedServicesAuthSwitchRestartState = SessionIntentionalRestartState;

export type SessionConnectedServicesAuthSwitchActionableState =
    | Readonly<{
        kind: 'provider_state_sharing_required';
        route: '/(app)/settings/connected-services/provider-state-sharing';
      }>
    | Readonly<{
        kind: 'not_group_selection' | 'connected_service_required' | 'profile_action_required';
        route: '/(app)/settings/connected-services';
      }>
    | Readonly<{
        kind: 'reconnect_profile';
        profileId: string;
      }>
    | Readonly<{
        kind: 'provider_session_state_unavailable_for_resume';
        recovery: 'retry_required';
        diagnostic?: ConnectedServiceUxDiagnosticV1;
      }>;

type ProviderSessionUnavailableDiagnosticActionState = Readonly<{
    diagnostic: ConnectedServiceUxDiagnosticV1;
    serviceId: string;
    binding: ConnectedServicesServiceBinding;
    failureServiceId: string;
}> | null;

type SwitchInput = PublicActionInputById[typeof SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1];
type SwitchRouting = SwitchInput['routing'];
const SWITCH_OPTIONS_FIELD = { path: 'routing', optionsSourceId: SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID } as const;

type SetBindingForServiceOptions = Readonly<{
    routing?: SwitchRouting;
    rematerializeServiceId?: ConnectedAccountServiceKey;
    /**
     * Re-apply even when the target equals the current optimistic binding — used
     * by the partial hot-apply Revert: the optimistic binding was already reset
     * to the previous account on the failed attempt, so a plain re-apply would be
     * a no-op while the live session may still be diverged.
     */
    forceReapply?: boolean;
}>;

function presentAuthSwitchDiagnosticAlert(params: Readonly<{
    presentation: ConnectedServiceUxDiagnosticPresentation;
    retry?: () => void;
    startFreshUnderSelectedAccount?: () => void;
    resumeCurrentAccount?: () => void;
    openConnectedAccounts?: () => void;
    reconnectProfile?: () => void;
    enableStateSharing?: () => void;
    viewLatestFork?: () => void;
    viewNativeFork?: () => void;
    dismiss: () => void;
}>): void {
    Modal.alert(
        t(params.presentation.titleKey),
        t(params.presentation.bodyKey),
        buildConnectedServiceUxDiagnosticAlertButtons({
            actions: params.presentation.actions,
            handlers: {
                retry: params.retry,
                startFreshUnderSelectedAccount: params.startFreshUnderSelectedAccount,
                resumeCurrentAccount: params.resumeCurrentAccount,
                openConnectedAccounts: params.openConnectedAccounts,
                reconnectProfile: params.reconnectProfile,
                enableStateSharing: params.enableStateSharing,
                viewLatestFork: params.viewLatestFork,
                viewNativeFork: params.viewNativeFork,
                dismiss: params.dismiss,
            },
            translate: t,
        }),
    );
}

function resolveDiagnosticConnectedServiceId(params: Readonly<{
    diagnostic?: ConnectedServiceUxDiagnosticV1 | null;
    fallbackServiceId: string;
}>): ConnectedAccountServiceKey | undefined {
    const candidates = [
        params.diagnostic?.serviceId,
        params.fallbackServiceId,
    ];
    for (const candidate of candidates) {
        if (typeof candidate !== 'string' || !candidate.trim()) continue;
        const parsed = ConnectedAccountServiceKeySchema.safeParse(candidate.trim());
        if (parsed.success) return parsed.data;
    }
    return undefined;
}

function readDiagnosticProfileId(diagnostic: ConnectedServiceUxDiagnosticV1 | null | undefined): string | null {
    const profileId = diagnostic?.profileId;
    return typeof profileId === 'string' && profileId.trim() ? profileId.trim() : null;
}

function resolveSessionConnectedServiceAuthSwitchActionableState(
    result: Readonly<{
        errorCode: SessionConnectedServiceAuthSwitchErrorCode;
        diagnostics?: Readonly<{
            uxDiagnostic?: ConnectedServiceUxDiagnosticV1;
            actionRequired?: Readonly<{
                kind?: string;
                profileId?: string;
            }>;
        }>;
    }>,
): SessionConnectedServicesAuthSwitchActionableState | null {
    switch (result.errorCode) {
        case 'provider_state_sharing_required':
            return {
                kind: 'provider_state_sharing_required',
                route: '/(app)/settings/connected-services/provider-state-sharing',
            };
        case 'not_group_selection':
        case 'connected_service_required':
            return {
                kind: result.errorCode,
                route: '/(app)/settings/connected-services',
            };
        case 'profile_action_required': {
            const actionRequired = result.diagnostics?.actionRequired;
            const profileId = typeof actionRequired?.profileId === 'string' && actionRequired.profileId.trim()
                ? actionRequired.profileId.trim()
                : null;
            if (actionRequired?.kind === 'reconnect_profile' && profileId) {
                return {
                    kind: 'reconnect_profile',
                    profileId,
                };
            }
            return {
                kind: 'profile_action_required',
                route: '/(app)/settings/connected-services',
            };
        }
        case 'provider_session_state_unavailable_for_resume':
            return {
                kind: 'provider_session_state_unavailable_for_resume',
                recovery: 'retry_required',
                ...(result.diagnostics?.uxDiagnostic ? { diagnostic: result.diagnostics.uxDiagnostic } : {}),
            };
        default:
            return null;
    }
}

type SessionConnectedServicesAuthSwitchPendingRestart = Readonly<{
    attemptId: number;
    expectedBindingsByServiceId: Readonly<Record<string, ConnectedServicesServiceBinding>>;
    timedOut: boolean;
}>;

type SessionConnectedServicesAuthSwitchRetryState = Readonly<{
    attemptId: number;
    expectedBindingsByServiceId: Readonly<Record<string, ConnectedServicesServiceBinding>>;
}>;

function areServiceBindingsEqual(
    left: ConnectedServicesServiceBinding | undefined,
    right: ConnectedServicesServiceBinding | undefined,
): boolean {
    if ((left?.source ?? 'native') !== (right?.source ?? 'native')) return false;
    if ((left?.source ?? 'native') === 'native') return true;
    if (left?.source === 'team_resource' || right?.source === 'team_resource') {
        return left?.source === 'team_resource'
            && right?.source === 'team_resource'
            && left.resourceId === right.resourceId
            && teamResourceConnectedServiceSelectionKey(left) === teamResourceConnectedServiceSelectionKey(right);
    }
    if (left?.source !== 'connected' || right?.source !== 'connected') return false;
    if (left?.selection !== right?.selection) return false;
    if (left?.selection === 'group' && right?.selection === 'group') {
        return Boolean(left.groupId) && left.groupId === right.groupId;
    }
    return left?.profileId === right?.profileId
        && left?.groupId === right?.groupId;
}

function areBindingsEqual(
    left: Readonly<Record<string, ConnectedServicesServiceBinding | undefined>>,
    right: Readonly<Record<string, ConnectedServicesServiceBinding | undefined>>,
): boolean {
    const serviceIds = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const serviceId of serviceIds) {
        const leftBinding = left[serviceId];
        const rightBinding = right[serviceId];
        if (!areServiceBindingsEqual(leftBinding, rightBinding)) return false;
        if (leftBinding?.source === 'connected' && leftBinding.selection === 'group'
            && rightBinding?.source === 'connected' && rightBinding.selection === 'group'
            && leftBinding.appliedProfileId !== rightBinding.appliedProfileId) return false;
    }
    return true;
}

function arePendingRestartBindingsApplied(
    pendingRestart: Readonly<{
        expectedBindingsByServiceId: Readonly<Record<string, ConnectedServicesServiceBinding>>;
    }>,
    metadataBindingsByServiceId: Readonly<Record<string, ConnectedServicesServiceBinding | undefined>>,
): boolean {
    for (const [serviceId, expectedBinding] of Object.entries(pendingRestart.expectedBindingsByServiceId)) {
        if (!areServiceBindingsEqual(metadataBindingsByServiceId[serviceId], expectedBinding)) return false;
    }
    return true;
}

function readRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function readErrorTokens(value: unknown): ReadonlyArray<string> {
    const tokens: string[] = [];
    if (typeof value === 'string') tokens.push(value);
    if (value instanceof Error) tokens.push(value.message);
    const raw = readRecord(value);
    if (raw) {
        for (const key of ['code', 'error', 'errorCode', 'message', 'rpcErrorCode']) {
            const token = raw[key];
            if (typeof token === 'string') tokens.push(token);
        }
    }
    return tokens;
}

function isNonTerminalRestartTimeoutError(value: unknown): boolean {
    return readErrorTokens(value).some((token) => token.toLowerCase().includes('timeout'));
}

function findSwitchRouting(options: readonly SwitchRouting[], serviceId: string, binding: ConnectedServicesServiceBinding): SwitchRouting | undefined {
    return options.find(option => option.selectedServiceId === serviceId
        && areServiceBindingsEqual(option.bindings.bindingsByServiceId?.[serviceId], binding));
}

type PinnedPoolOptions = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    pin: MultiProviderPoolPinV1;
    onChoose: () => void;
}>;

type ManualPinnedLegs = NonNullable<Extract<SessionConnectedServiceAuthSwitchOptionsResult, { ok: true }>['manualPinnedLegs']>;

function usePinnedSessionAuthOptions(lifetime: ServerAccountScopeLifetime | undefined, machineId: string | null | undefined, sessionId: string) {
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [loaded, setLoaded] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        machineId: string;
        sessionId: string;
        attempt: number;
        published: InputFieldOptionsState;
        legs?: ManualPinnedLegs;
    }>>();
    React.useEffect(() => {
        if (!lifetime?.isCurrent() || !machineId) return;
        const cancel = new AbortController();
        const retirement = lifetime.onRetire(() => cancel.abort());
        const requestId = randomUUID();
        const settle = (published: InputFieldOptionsState, legs?: ManualPinnedLegs) => {
            if (!cancel.signal.aborted && lifetime.isCurrent()) {
                setLoaded({ lifetime, machineId, sessionId, attempt, published, legs });
            }
        };
        const fail = (errorCode: string) => settle({ status: 'failed', options: EMPTY_INPUT_OPTIONS, errorCode, requestId });
        void readSessionConnectedServiceAuthOptions({
            machineId, sessionId, ...lifetime.scope, includeManualPinnedLegs: true,
        }, { surface: 'ui', signal: cancel.signal, actionRequestId: requestId }).then(raw => {
            const parsed = SessionConnectedServiceAuthSwitchOptionsResultSchema.safeParse(raw);
            if (!parsed.success) return fail('invalid_response');
            if (!parsed.data.ok) return fail(parsed.data.errorCode);
            settle({ status: 'ready', options: parsed.data.options.map(({ routing, label }) => ({ label, value: routing })) },
                parsed.data.manualPinnedLegs);
        }, error => fail(isMachineRpcTimeoutError(error) ? 'timeout' : readRpcErrorCode(error) ?? 'unavailable'));
        return () => { cancel.abort(); retirement.dispose(); };
    }, [lifetime, machineId, sessionId, attempt]);
    const current = loaded && loaded.lifetime === lifetime && loaded.machineId === machineId
        && loaded.sessionId === sessionId && loaded.attempt === attempt && lifetime?.isCurrent() ? loaded : undefined;
    return { published: current?.published ?? INPUT_OPTIONS_LOADING, legs: current?.legs, retry };
}

function PinnedPoolLegChoices({ legs, pin, labelsByKey, groupOptionsByServiceId, lifetime, onChoose, machineId, sessionId }: Readonly<{
    legs: ManualPinnedLegs;
    pin: MultiProviderPoolPinV1;
    labelsByKey: Readonly<Record<string, string>>;
    groupOptionsByServiceId: React.ComponentProps<typeof NewSessionConnectedServicesSelectionContent>['groupOptionsByServiceId'];
    lifetime: ServerAccountScopeLifetime;
    onChoose: () => void;
    machineId: string;
    sessionId: string;
}>) {
    if (legs.choices.length === 0) return null;
    const { agentId } = legs;
    const actions = legs.choices.map(({ legIndex, serviceId }) => {
        const group = pin.pool.legs[legIndex]?.group;
        const serviceLabel = connectedServicePoolServiceLabel(serviceId);
        const groupLabel = group && (resolveQualifiedConnectedAccountGroupLabel({ group, labelsByKey })
            ?? groupOptionsByServiceId[serviceId]?.find(option => option.groupId === group.groupId)?.label
            ?? group.groupId);
        return {
            id: `provider-pool-leg-${legIndex}`,
            testID: `provider-pool-leg-${legIndex}`,
            label: groupLabel ?? serviceLabel,
            subtitle: group ? serviceLabel : undefined,
            onPress: () => {
                if (!lifetime.isCurrent()) return;
                onChoose();
                fireAndForget(runSessionAgentTransitionOnMachine({
                    machineId, serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
                    request: { v: 1, sessionId, expectedCurrentAgentId: agentId,
                        selection: { v: 1, agentId, multiProviderPoolLegIndex: legIndex } },
                }).then(result => {
                    if (!lifetime.isCurrent() || !('ok' in result) && result.type === 'accepted') return;
                    const message = 'ok' in result ? resolveActionExecutionFailureMessage(result, result.error)
                        : 'errorDetail' in result && result.errorDetail ? result.errorDetail.message
                            : 'code' in result ? result.code : undefined;
                    Modal.alert(t('common.requestFailed'), message ?? t('common.requestFailed'));
                }), { tag: 'session-provider-pool-switch' });
            },
        };
    });
    return <ActionListSection title={legs.label} actions={actions} />;
}

function SessionConnectedServicesSwitchSelection({
    sessionId, machineId, serverId, applyRouting, presentIdentity, pinnedPool, labelsByKey, guestRouting, ...props
}: React.ComponentProps<typeof NewSessionConnectedServicesSelectionContent> & Readonly<{
    sessionId: string;
    machineId?: string | null;
    serverId?: string | null;
    applyRouting: (serviceId: string, binding: ConnectedServicesServiceBinding, routing: SwitchRouting) => void;
    presentIdentity: ConnectedAccountIdentityPresenter;
    pinnedPool?: PinnedPoolOptions;
    labelsByKey: Readonly<Record<string, string>>;
    guestRouting?: readonly SwitchRouting[];
}>) {
    const browse = React.useContext(SessionModelSourceBrowseHandoffContext)?.browse;
    const request = { actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, field: SWITCH_OPTIONS_FIELD };
    const ordinary = useInputFieldOptions({ requests: [request], enabled: Boolean(machineId) && !pinnedPool && !guestRouting, machineId, sessionId, serverId });
    const pinned = usePinnedSessionAuthOptions(pinnedPool?.lifetime, machineId, sessionId);
    const published = pinnedPool ? pinned.published : ordinary.state(SWITCH_OPTIONS_FIELD);
    const retry = pinnedPool ? pinned.retry : ordinary.retry;
    const accountOptionsNotice = !machineId ? (
        <SurfaceStateCard kind="error" size="line" lineDensity="menu" title={t('session.collaboration.readiness.cause.machineMissing')} />
    ) : !guestRouting && published.status === 'loading' ? (
        <SurfaceStateCard kind="loading" size="line" lineDensity="menu" title={t('common.loading')} />
    ) : !guestRouting && published.status === 'failed' ? (
        <SurfaceStateCard testID="session-auth-switch-options" kind="error" size="line"
            title={t('workflows.start.choicesFailed')} diagnosticCode={published.errorCode} diagnosticDetail={published.requestId}
            action={{ label: t('common.retry'), onPress: () => retry() }} />
    ) : undefined;
    const { options, profileOptionsByServiceId } = React.useMemo(() => {
        if (guestRouting) return { options: guestRouting, profileOptionsByServiceId: props.profileOptionsByServiceId };
        const options: SwitchRouting[] = [];
        const profiles: Record<string, ConnectedServicesProfileOption[]> = {};
        const presentation = Object.fromEntries(Object.entries(props.profileOptionsByServiceId).map(([serviceId, rows]) =>
            [serviceId, new Map(rows.map(row => [row.profileId, row]))]));
        for (const option of published.options) {
            const parsed = SessionConnectedServiceAuthSwitchRoutingSchema.safeParse(option.value);
            if (!parsed.success) continue;
            const routing = parsed.data;
            options.push(routing);
            const serviceId = routing.selectedServiceId;
            if (!serviceId) continue;
            const binding = routing.bindings.bindingsByServiceId[serviceId];
            if (binding?.source !== 'connected' || binding.selection !== 'profile') continue;
            const profileId = binding.profileId;
            // The daemon admits Session routes. Account rows only supply presentation metadata.
            const row = presentation[serviceId]?.get(profileId);
            const label = row?.label ?? presentIdentity({
                label: option.label, labelKind: option.label === profileId ? 'accountId' : 'providerName',
            }).label;
            (profiles[serviceId] ??= []).push({ profileId, label, providerEmail: row?.providerEmail, status: 'connected' });
        }
        return { options, profileOptionsByServiceId: profiles };
    }, [guestRouting, published.options, props.profileOptionsByServiceId, presentIdentity]);
    const canChoose = (service: string, binding: ConnectedServicesServiceBinding) => Boolean(findSwitchRouting(options, service, binding));
    return (
        <NewSessionConnectedServicesSelectionContent
            {...props}
            allowDefaultProfileFallback={false}
            includeNativeAuthOption={guestRouting ? true : props.includeNativeAuthOption}
            accountChoice={guestRouting ? 'guest_session' : props.accountChoice}
            accountOptionsNotice={accountOptionsNotice}
            accountOptionsHeader={pinnedPool && pinned.legs && machineId
                ? <PinnedPoolLegChoices legs={pinned.legs} pin={pinnedPool.pin} labelsByKey={labelsByKey}
                    groupOptionsByServiceId={props.groupOptionsByServiceId} lifetime={pinnedPool.lifetime}
                    onChoose={pinnedPool.onChoose} machineId={machineId} sessionId={sessionId} /> : undefined}
            profileOptionsByServiceId={profileOptionsByServiceId}
            groupOptionsByServiceId={Object.fromEntries(Object.entries(props.groupOptionsByServiceId).map(([service, groups]) =>
                [service, groups.filter(group => canChoose(service, { source: 'connected', selection: 'group', groupId: group.groupId }))]))}
            teamCredentialResources={props.teamCredentialResources?.flatMap(resource => {
                const service = resource.sourcePresentation?.kind === 'connected_service'
                    ? buildQualifiedPluginContributionKey(resource.sourcePresentation.service) : undefined;
                const selections = service ? resource.connectedServiceSelections.filter(selection => canChoose(service, selection)) : [];
                return selections.length ? [{ ...resource, connectedServiceSelections: selections }] : [];
            })}
            resolveOptionAvailability={input => canChoose(input.serviceId, input.binding)
                ? props.resolveOptionAvailability?.(input) ?? {}
                : { disabled: true, subtitle: t('common.unavailable') }}
            setBindingForService={(serviceId, binding) => {
                const routing = findSwitchRouting(options, serviceId, binding);
                if (!routing) return;
                const nativeAgentTargetKey = props.nativeAgentTargetKey ?? props.routeSources?.agentTargetKey;
                if (props.appliedRoute?.kind === 'provider' && binding.source === 'connected'
                    && binding.selection === 'profile' && nativeAgentTargetKey && browse) {
                    const label = profileOptionsByServiceId[serviceId]?.find(profile => profile.profileId === binding.profileId)?.label;
                    browse(nativeAgentTargetKey, {
                        connectionId: null, label: label ?? labelsByKey[serviceId] ?? t('connectedServices.authModal.nativeAuthTitle'),
                    }, () => applyRouting(serviceId, binding, routing));
                    return;
                }
                applyRouting(serviceId, binding, routing);
            }}
        />
    );
}

const AUTH_SWITCH_PROFILE_KEYS = ['connectedAccountsV4', 'connectedAccountGroupsV4'] as const;
const selectAuthSwitchAccountProfile = (profile: ReturnType<typeof useProfile>) => ({
    connectedAccountsV4: profile?.connectedAccountsV4,
    connectedAccountGroupsV4: profile?.connectedAccountGroupsV4,
});

/** A Session set to an account keeps that account's service name even while the account itself is gone. */
function readAccountSource(
    label: ReturnType<typeof resolveConnectedServicesAuthLabel>,
    supportedServiceIds: readonly string[],
    ownSignInLabel: string,
    resolveServiceTitle: (serviceId: string) => string,
): Readonly<{ label: string; authSource: 'native' | 'connected' | 'mixed' }> {
    if (label.connectedCount > 0) {
        return { label: label.label, authSource: label.connectedCount === supportedServiceIds.length ? 'connected' : 'mixed' };
    }
    const chosen = supportedServiceIds.find(serviceId => label.serviceStatesById[serviceId]?.requestedSource === 'connected');
    return chosen === undefined ? { label: ownSignInLabel, authSource: 'native' }
        : { label: resolveServiceTitle(chosen), authSource: 'connected' };
}

export type SessionAuthBindingApplyResult = DaemonSessionConnectedServiceAuthSwitchResult
    | Readonly<{ ok: false; errorCode: 'target_unavailable' }>;

export function useSessionConnectedServicesAuthSwitch(params: Readonly<{
    route?: Omit<SessionRoutePresentationInput, 'native'>;
    /** The session Agent's Gateways and Providers for the "Runs through" popover; omitted, it names none. */
    routeSources?: SessionRouteSources;
    nativeAgentTargetKey?: string | null;
    sessionId: string;
    /** The readable source configuration for a fresh, independently authored Session. */
    sessionConfiguration?: ExistingSessionAuthoringSnapshotSession;
    agentId: string | null | undefined;
    /** The running Agent's name, for naming its own sign-in. */
    agentTitle?: string;
    machineId: string | null | undefined;
    serverId?: string | null;
    connectedAccounts: readonly PluginProjectedAgentConnectedAccountPurposeV2[];
    connectedToNativeSwitchUnsupported?: true;
    agentIdentity?: PluginContributionIdentityV1 | null;
    armedContinuationAgent?: Readonly<{
        agentId: string;
        agentIdentity: PluginContributionIdentityV1 | null;
        connectedAccounts: readonly PluginProjectedAgentConnectedAccountPurposeV2[];
    }> | null;
    /** Undefined is unarmed; null is an armed target whose catalog is unavailable. */
    armedAuthoringTarget?: Readonly<{
        agentId: string;
        agentTitle: string;
        agentIdentity: PluginContributionIdentityV1;
        connectedAccounts: readonly PluginProjectedAgentConnectedAccountPurposeV2[];
    }> | null;
    armedBindings?: ConnectedServiceBindingsV2;
    setArmedBinding?: (serviceId: string, binding: ConnectedServicesServiceBinding) => void;
    teamCredentialResources?: readonly TeamCredentialResourceCatalogEntryV1[];
    teamCredentialDisplayNames?: Readonly<Record<string, string | null>>;
    teamCredentialResourceStatusByKey?: TeamCredentialResourceStatusByKey;
    teamNameById?: Readonly<Record<string, string>>;
    sessionMetadata: unknown;
    settings: {
        connectedServicesDefaultProfileByServiceId: Record<string, string | undefined>;
        connectedServicesProviderStateSharingSettingsV1?: unknown;
    };
    switchingDisabledReason: SessionConnectedServicesAuthSwitchDisabledReason | null;
    guestAccountPicker?: boolean;
    pinnedPool?: Omit<PinnedPoolOptions, 'onChoose'>;
    sessionActive?: boolean;
    intentionalRestartSignals?: ReadonlyArray<SessionIntentionalRestartSignal>;
    intentionalRestartSourceEvents?: ReadonlyArray<SessionIntentionalRestartSourceEvent>;
    applyBinding: (input: SwitchInput) => Promise<SessionAuthBindingApplyResult>;
    readRoutingOptions: () => Promise<readonly SwitchRouting[]>;
}>): SessionConnectedServicesAuthSwitchResult {
    // Only the connected-account facts auth switching reads; a timestamp-only Account update leaves it still.
    const accountProfile = useProfile(selectAuthSwitchAccountProfile, AUTH_SWITCH_PROFILE_KEYS);
    const { present } = useConnectedAccountIdentityPrivacy();
    const armedTarget = params.armedAuthoringTarget === undefined ? params.armedContinuationAgent : params.armedAuthoringTarget;
    const needsConnectedLabels = params.connectedAccounts.length > 0 || Boolean(armedTarget?.connectedAccounts.length)
        || Boolean(params.route?.appliedConnectedAccountBindings?.length || params.route?.selectedConnectedAccountBinding);
    const { binding } = useServerCredentialAccountScopeBinding(needsConnectedLabels ? params.serverId : null);
    const armedPurposeCatalog = useConnectedAccountCatalog('purposes', !armedTarget
        ? null
        : params.serverId ? binding?.scope ?? null : undefined);
    const labelsByKey = useConnectedMetadataCatalog(!needsConnectedLabels ? null
        : params.serverId ? binding?.scope ?? null : undefined, selectConnectedMetadataLabels);
    const router = useRouter();
    const connectedServicesRegistry = useProjectedConnectedServicesRegistry();
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const teamCredentialContextRef = React.useRef({
        serverId: params.serverId ?? null,
        resources: params.teamCredentialResources ?? [],
        resourceStatusByKey: params.teamCredentialResourceStatusByKey,
    });
    teamCredentialContextRef.current = {
        serverId: params.serverId ?? null,
        resources: params.teamCredentialResources ?? [],
        resourceStatusByKey: params.teamCredentialResourceStatusByKey,
    };
    const accountGroupsFeatureEnabled = useFeatureEnabled('connectedServices.accountGroups', {
        scopeKind: 'spawn',
        serverId: params.serverId ?? null,
    });
    const switchAttemptIdRef = React.useRef(0);
    const [pendingRestart, setPendingRestart] = React.useState<SessionConnectedServicesAuthSwitchPendingRestart | null>(null);
    const [restartRetryState, setRestartRetryState] = React.useState<SessionConnectedServicesAuthSwitchRetryState | null>(null);
    const [manualRestartSignal, setManualRestartSignal] = React.useState<SessionIntentionalRestartSignal | null>(null);
    const [partialApplicationNotice, setPartialApplicationNotice] =
        React.useState<PartialAuthSwitchApplicationNotice | null>(null);
    const [actionableState, setActionableState] =
        React.useState<SessionConnectedServicesAuthSwitchActionableState | null>(null);
    const [providerSessionDiagnosticActionState, setProviderSessionDiagnosticActionState] =
        React.useState<ProviderSessionUnavailableDiagnosticActionState>(null);

    const supportedConnectedServiceIds = React.useMemo<ReadonlyArray<ConnectedAccountServiceKey>>(
        () => resolveProjectedConnectedAccountServiceKeys(params.connectedAccounts),
        [params.connectedAccounts],
    );

    const exclusiveAlternatives = React.useMemo(() => [...new Map(params.connectedAccounts.flatMap(purpose => {
        if (!purpose.exclusiveGroup) return [];
        const serviceId = buildQualifiedPluginContributionKey(purpose.service);
        return [[`${purpose.exclusiveGroup}:${serviceId}`, { exclusiveGroup: purpose.exclusiveGroup, serviceId }] as const];
    })).values()], [params.connectedAccounts]);

    const profileOptionsByServiceId = React.useMemo(() => (
        applyProjectedCredentialKindRestrictions({
            optionsByServiceId: buildQualifiedConnectedAccountProfileOptionsByServiceId({
            accounts: accountProfile?.connectedAccountsV4 ?? [],
            supportedServiceIds: supportedConnectedServiceIds,
            labelsByKey,
            presentIdentity: present,
            }),
            connectedAccounts: params.connectedAccounts,
        })
    ), [accountProfile?.connectedAccountsV4, params.connectedAccounts, labelsByKey, supportedConnectedServiceIds, present]);

    const groupOptionsByServiceId = React.useMemo(() => (
        buildQualifiedConnectedAccountGroupOptionsByServiceId({
            groups: accountProfile?.connectedAccountGroupsV4 ?? [],
            supportedServiceIds: supportedConnectedServiceIds,
            labelsByKey,
        })
    ), [accountProfile?.connectedAccountGroupsV4, labelsByKey, supportedConnectedServiceIds]);

    const metadataSelectionUpdatedAt = React.useMemo(() => {
        if (!params.guestAccountPicker) return;
        const metadata = readRecord(params.sessionMetadata);
        const selection = SessionOwnerCompatibilityViewV1Schema.shape.deferredGuestConnectedAccountSelectionV1.safeParse(
            metadata?.deferredGuestConnectedAccountSelectionV1,
        );
        if (selection.success && selection.data?.bindingsUpdatedAt === metadata?.connectedServicesUpdatedAt) {
            return selection.data?.selectionUpdatedAt;
        }
    }, [params.guestAccountPicker, params.sessionMetadata]);
    const guestSelectionRefusal = React.useMemo(() => {
        if (!params.guestAccountPicker || typeof metadataSelectionUpdatedAt !== 'number') return;
        const events = params.intentionalRestartSourceEvents ?? [];
        for (let index = events.length - 1; index >= 0; index--) {
            const event = events[index]?.event;
            if (event?.type === 'connected-service-account-switch-attempt' && !event.ok
                && event.guestSelectionRefusal?.selectionUpdatedAt === metadataSelectionUpdatedAt) {
                return event.guestSelectionRefusal;
            }
        }
    }, [metadataSelectionUpdatedAt, params.guestAccountPicker, params.intentionalRestartSourceEvents]);
    const metadataBindingsByServiceId = React.useMemo<Readonly<Record<string, ConnectedServicesServiceBinding | undefined>>>(() => {
        const bindings = readSessionConnectedServiceBindings({
            metadata: params.sessionMetadata,
            agentId: params.agentId ?? '',
        })?.bindingsByServiceId ?? {};
        if (!guestSelectionRefusal) return bindings;
        const { serviceId, profileId } = guestSelectionRefusal;
        return { ...bindings, [serviceId]: profileId === null
            ? { source: 'native' } : { source: 'connected', selection: 'profile', profileId } };
    }, [guestSelectionRefusal, params.agentId, params.sessionMetadata]);
    // An account chosen during an answer waits for its end. The newest switch event says whether one still waits, also when
    // the choice was made elsewhere.
    const newestSwitchEvent = params.intentionalRestartSourceEvents?.at(-1)?.event;
    const chosenBindingsByServiceId = React.useMemo<typeof metadataBindingsByServiceId>(() => {
        if (newestSwitchEvent?.type !== 'connected-service-account-switch-deferral'
            && newestSwitchEvent?.type !== 'connected-service-account-switch-deferral-superseded') return metadataBindingsByServiceId;
        const { serviceId, groupId, toProfileId } = newestSwitchEvent;
        if (!serviceId || exclusiveAlternatives.some(alternative => alternative.serviceId === serviceId)) {
            return metadataBindingsByServiceId;
        }
        return { ...metadataBindingsByServiceId, [serviceId]: groupId
            ? { source: 'connected', selection: 'group', groupId, ...(toProfileId ? { profileId: toProfileId } : {}) }
            : toProfileId ? { source: 'connected', selection: 'profile', profileId: toProfileId } : { source: 'native' } };
    }, [exclusiveAlternatives, metadataBindingsByServiceId, newestSwitchEvent]);
    const unavailableNativeSignInServiceIds = React.useMemo(() => resolveUnavailableNativeSignInServiceIds(
        params.guestAccountPicker ? undefined : params.connectedToNativeSwitchUnsupported, metadataBindingsByServiceId,
    ), [params.guestAccountPicker, params.connectedToNativeSwitchUnsupported, metadataBindingsByServiceId]);
    const [optimisticBindingsByServiceId, setOptimisticBindingsByServiceId] = React.useState(chosenBindingsByServiceId);
    const [exclusiveSwitch, setExclusiveSwitch] = React.useState<{
        startedAtMs: number;
        expectedBindingsByServiceId: SessionConnectedServicesAuthSwitchPendingRestart['expectedBindingsByServiceId'];
        retiredServiceIds: readonly string[];
        bindings: typeof metadataBindingsByServiceId;
    } | null>(null);
    const exclusiveSwitchSettled = exclusiveSwitch !== null
        && arePendingRestartBindingsApplied(exclusiveSwitch, metadataBindingsByServiceId)
        && params.intentionalRestartSourceEvents?.some(({ createdAtMs, event }) =>
            createdAtMs >= exclusiveSwitch.startedAtMs && event.type === 'connected-service-account-switch'
            && event.toProfileId === null && exclusiveSwitch.retiredServiceIds.includes(event.serviceId));
    React.useEffect(() => {
        if (exclusiveSwitchSettled) setExclusiveSwitch(null);
    }, [exclusiveSwitchSettled]);
    const payerBindingsByServiceId = exclusiveSwitchSettled
        ? metadataBindingsByServiceId : exclusiveSwitch?.bindings ?? optimisticBindingsByServiceId;
    const ambiguousPayerServices = React.useMemo(() => {
        const isConnected = ({ serviceId }: { serviceId: string }) => {
            const binding = payerBindingsByServiceId[serviceId];
            return binding !== undefined && binding.source !== 'native';
        };
        return new Set(exclusiveAlternatives.flatMap(alternative =>
            findConflictingConnectedAccountAlternative(exclusiveAlternatives.filter(
                other => other.exclusiveGroup === alternative.exclusiveGroup), isConnected)
                ? [alternative.serviceId] : []));
    }, [exclusiveAlternatives, payerBindingsByServiceId]);
    const displayedBindingsByServiceId = React.useMemo(() => ambiguousPayerServices.size === 0
        ? payerBindingsByServiceId
        : Object.fromEntries(Object.entries(payerBindingsByServiceId).filter(([id]) => !ambiguousPayerServices.has(id))),
    [ambiguousPayerServices, payerBindingsByServiceId]);
    const guestRouting = React.useMemo(() => {
        if (!params.guestAccountPicker) return undefined;
        const agentId = params.agentId;
        if (!agentId) return [];
        return supportedConnectedServiceIds.flatMap(serviceId => {
            const route = (binding: ConnectedServiceBindingsV2['bindingsByServiceId'][string]): SwitchRouting => ({
                agentId, selectedServiceId: serviceId, bindings: { v: 2, bindingsByServiceId: { [serviceId]: binding } },
            });
            return [route({ source: 'native' }), ...(profileOptionsByServiceId[serviceId] ?? [])
                .filter(row => row.status === 'connected' || row.status === 'refreshing')
                .map(row => route({ source: 'connected', selection: 'profile', profileId: row.profileId }))];
        });
    }, [params.guestAccountPicker, params.agentId, profileOptionsByServiceId, supportedConnectedServiceIds]);
    const lastChosenSelectionRef = React.useRef({ bindings: chosenBindingsByServiceId, refusal: guestSelectionRefusal });
    React.useEffect(() => {
        const previous = lastChosenSelectionRef.current;
        if (previous.refusal === guestSelectionRefusal && areBindingsEqual(previous.bindings, chosenBindingsByServiceId)) return;
        lastChosenSelectionRef.current = { bindings: chosenBindingsByServiceId, refusal: guestSelectionRefusal };
        setOptimisticBindingsByServiceId((previousBindings) => (
            areBindingsEqual(previousBindings, chosenBindingsByServiceId)
                ? previousBindings
                : chosenBindingsByServiceId
        ));
    }, [guestSelectionRefusal, chosenBindingsByServiceId]);

    const openConnectSheet = React.useCallback((serviceId: string, accountId?: string | null) => {
        const service = parseQualifiedPluginContributionKey(serviceId) ?? undefined;
        return presentConnectSheet({ scope: binding?.scope ?? null, service, intent: 'link',
            ...(service && accountId ? { intent: 'reconnect', account: { service, accountId } } : {}) });
    }, [binding]);

    const freshSessionConfiguration = params.sessionConfiguration && readSessionOwnerMetadataView(params.sessionConfiguration)
        ? params.sessionConfiguration
        : null;

    const startFreshUnderSelectedAccount = React.useCallback(async (serviceId: string, selectedBinding: ConnectedServicesServiceBinding) => {
        const lifetime = binding ?? captureActiveServerAccountScopeLifetime();
        const source = freshSessionConfiguration;
        if (!lifetime?.isCurrent() || !source || source.id !== params.sessionId || !params.machineId) return;
        if (params.serverId && !selectActiveServerAccountScopeForServer(lifetime.scope, params.serverId)) return;
        const configuration = buildNewSessionTempDataFromSessionConfiguration({ session: source, machineId: params.machineId });
        if (!configuration.agentTarget) return;
        const bindings = buildConnectedServicesBindingsPayload({
            supportedConnectedServiceIds,
            connectedServiceProfileOptionsByServiceId: profileOptionsByServiceId,
            connectedServiceAccountGroupOptionsByServiceId: groupOptionsByServiceId,
            connectedServicesBindingsByServiceId: { ...metadataBindingsByServiceId, [serviceId]: selectedBinding },
            defaultProfileByServiceId: params.settings.connectedServicesDefaultProfileByServiceId,
            accountGroupsFeatureEnabled,
            emitWhenAllNative: true,
        });
        if (!bindings) return;
        const outcome = await openSessionAuthoringSeed({
            seed: { placement: { kind: 'exactTarget', serverId: lifetime.scope.serverId, machineId: params.machineId,
                ...(configuration.directory ? { directory: configuration.directory } : {}) } },
            sourceSession: { serverId: lifetime.scope.serverId, sessionId: source.id },
            connectedServices: bindings,
            accountLifetime: lifetime, scope: lifetime.scope, isCurrent: lifetime.isCurrent,
            navigateToNewSession: ({ draftId }) => router.push({ pathname: '/new',
                params: buildNewSessionLaunchRouteParams({ draftId, targetServerId: lifetime.scope.serverId }) }),
        });
        if (outcome.kind === 'opened') {
            setActionableState(null);
            setProviderSessionDiagnosticActionState(null);
        }
    }, [accountGroupsFeatureEnabled, binding, groupOptionsByServiceId, metadataBindingsByServiceId, params.machineId,
        params.serverId, params.sessionId, freshSessionConfiguration, params.settings.connectedServicesDefaultProfileByServiceId,
        profileOptionsByServiceId, router, supportedConnectedServiceIds]);

    const setBindingForService = React.useCallback((serviceId: string, binding: ConnectedServicesServiceBinding, options?: SetBindingForServiceOptions) => {
        const machineId = params.machineId;
        const rematerializeServiceId = options?.rematerializeServiceId;
        const forceReapply = options?.forceReapply ?? false;
        if (!machineId) return;
        if (!forceReapply && !rematerializeServiceId && !ambiguousPayerServices.has(serviceId)
            && areServiceBindingsEqual(optimisticBindingsByServiceId[serviceId], binding)) return;
        // What the picker said when the person chose; the computer's answer below may take a while.
        const chosenFrom = teamCredentialContextRef.current;
        void (async () => {
            const readRouting = async (selection: ConnectedServicesServiceBinding) => {
                try {
                    return findSwitchRouting(await params.readRoutingOptions(), serviceId, selection);
                } catch (error) {
                    const code = error instanceof WorkflowActionError ? error.rawCode : readRpcErrorCode(error) ?? null;
                    alertActionFailure({
                        code,
                        reason: presentSessionAuthSwitchFailure(code ?? undefined),
                        ...(error instanceof WorkflowActionError ? { requestId: error.requestId } : {}),
                    });
                    return null;
                }
            };
            const routing = options?.routing ?? (guestRouting ? findSwitchRouting(guestRouting, serviceId, binding) : await readRouting(binding));
            if (routing === null) return;
            if (!routing) {
                Modal.alert(t('common.error'), t('common.unavailable'));
                return;
            }
            if (binding.source === 'team_resource') {
                const requestedTeamBinding = binding;
                const selectedResource = chosenFrom.resources.find((resource) => (
                    resource.id === requestedTeamBinding.resourceId
                    && resource.connectedServiceSelections.some((selection) => (
                        selection.resourceId === requestedTeamBinding.resourceId
                        && teamResourceConnectedServiceSelectionKey(selection) === teamResourceConnectedServiceSelectionKey(requestedTeamBinding)
                    ))
                ));
                const teamVisibilityGrantConsent = routing.teamVisibilityGrantConsent;
                const admitted = admitTeamCredentialSelection({
                    resource: selectedResource,
                    deliveryMode: requestedTeamBinding.deliveryMode,
                    selection: requestedTeamBinding,
                    isCurrent: () => teamCredentialContextRef.current.serverId === chosenFrom.serverId
                        && (teamCredentialContextRef.current.resourceStatusByKey === undefined
                            || (teamCredentialContextRef.current.resourceStatusByKey.get(`${selectedResource?.teamId}:${requestedTeamBinding.resourceId}`)?.kind === 'current'))
                        && teamCredentialContextRef.current.resources.some((resource) => (
                            resource.id === requestedTeamBinding.resourceId
                            // A rule newer than the one the picker said is not agreed to by this choice.
                            && resource.sessionUsePolicy === selectedResource?.sessionUsePolicy
                            && (!teamVisibilityGrantConsent || resource.sessionUsePolicy === 'team_visibility_required')
                            && readTeamCredentialDeliveryReadinessV1(resource.readiness, requestedTeamBinding.deliveryMode).kind === 'available'
                            && resource.connectedServiceSelections.some((selection) => (
                                selection.resourceId === requestedTeamBinding.resourceId
                                && teamResourceConnectedServiceSelectionKey(selection) === teamResourceConnectedServiceSelectionKey(requestedTeamBinding)
                            ))
                        )),
                });
                if (!admitted) return;
            }
        const previousBindings = optimisticBindingsByServiceId;
        const retired = exclusiveAlternatives.filter(alternative => alternative.serviceId !== serviceId
            && exclusiveAlternatives.some(chosen => chosen.serviceId === serviceId && chosen.exclusiveGroup === alternative.exclusiveGroup)
            && previousBindings[alternative.serviceId]?.source !== undefined
            && previousBindings[alternative.serviceId]?.source !== 'native'
            && routing.bindings.bindingsByServiceId?.[alternative.serviceId]?.source === 'native');
        const expectedBindingsByServiceId = {
            [serviceId]: binding,
            ...Object.fromEntries(retired.map(alternative => [alternative.serviceId, { source: 'native' } as const])),
        };
        const nextBindings = { ...previousBindings, ...expectedBindingsByServiceId };
        const attemptId = switchAttemptIdRef.current + 1;
        switchAttemptIdRef.current = attemptId;
        const startedAtMs = Date.now();
        const pendingRestartForAttempt = {
            attemptId,
            expectedBindingsByServiceId,
            timedOut: false,
        } satisfies SessionConnectedServicesAuthSwitchPendingRestart;
        setPendingRestart(null);
        setRestartRetryState(null);
        setManualRestartSignal(null);
        setPartialApplicationNotice(null);
        setActionableState(null);
        setProviderSessionDiagnosticActionState(null);
        const replacesPayer = params.sessionActive === true && retired.length > 0;
        setExclusiveSwitch(replacesPayer ? {
            startedAtMs,
            expectedBindingsByServiceId,
            retiredServiceIds: retired.map(alternative => alternative.serviceId),
            bindings: payerBindingsByServiceId,
        } : null);
        if (!replacesPayer) setOptimisticBindingsByServiceId(nextBindings);

        const presentFailure = (errorCode: string | undefined, failureServiceId = serviceId) => {
            // Their connected services can't change this one; only a new Session can.
            if (errorCode === SESSION_CONNECTED_ACCOUNT_NEW_SESSION_REQUIRED) {
                Modal.alert(t('connectedServices.authChip.popoverTitle'), presentSessionAuthSwitchFailure(errorCode));
                return;
            }
            Modal.alert(t('common.error'), presentSessionAuthSwitchFailure(errorCode),
                buildConnectedServiceUxDiagnosticAlertButtons({
                    actions: [{ kind: CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.openConnectedAccounts, labelKey: 'connectedServices.title' }],
                    handlers: {
                        openConnectedAccounts: () => fireAndForget(openConnectSheet(failureServiceId),
                            { tag: 'SessionAuthSwitch.connect' }),
                        dismiss: () => {},
                    },
                    translate: t,
                }));
        };
        void params.applyBinding({
            sessionId: params.sessionId, machineId, serverId: params.serverId ?? null,
            routing: { ...routing, ...(rematerializeServiceId ? { rematerializeServiceId } : {}) },
        }).then((result) => {
            if (result.ok) {
                if (switchAttemptIdRef.current === attemptId) {
                    if (result.action !== 'restart_requested') {
                        setExclusiveSwitch(null);
                        if (replacesPayer) setOptimisticBindingsByServiceId(nextBindings);
                    }
                    setManualRestartSignal(result.action === 'restart_requested'
                        ? createManualAuthSwitchRestartSignal({ attemptId, startedAtMs })
                        : null);
                    setPendingRestart(result.action === 'restart_requested' ? pendingRestartForAttempt : null);
                    setPartialApplicationNotice(null);
                    setActionableState(null);
                }
                return;
            }
            if (switchAttemptIdRef.current !== attemptId) return;
            setExclusiveSwitch(null);
            setPendingRestart(null);
            setRestartRetryState(null);
            setManualRestartSignal(null);
            if (result.errorCode === 'target_unavailable') {
                setOptimisticBindingsByServiceId(previousBindings);
                Modal.alert(t('common.error'), t('errors.actionTargetUnavailable'));
                return;
            }
            const partialNotice = resolvePartialAuthSwitchApplicationNotice(result, {
                primaryServiceId: serviceId,
                attemptedBindingsByServiceId: nextBindings,
                previousBindingsByServiceId: previousBindings,
            });
            setPartialApplicationNotice(partialNotice);
            setProviderSessionDiagnosticActionState(null);
            setOptimisticBindingsByServiceId(previousBindings);
            const nextActionableState = resolveSessionConnectedServiceAuthSwitchActionableState(result);
            if (nextActionableState) {
                setActionableState(nextActionableState);
                if (nextActionableState.kind === 'provider_session_state_unavailable_for_resume') {
                    const diagnostic = result.diagnostics?.uxDiagnostic;
                    if (diagnostic) {
                        setProviderSessionDiagnosticActionState({
                            diagnostic,
                            serviceId,
                            binding,
                            failureServiceId: result.serviceId ?? serviceId,
                        });
                        const diagnosticPresentation = resolveConnectedServiceUxDiagnosticPresentation(diagnostic);
                        if (diagnosticPresentation) {
                            const failureServiceId = result.serviceId ?? serviceId;
                            const dismiss = () => {
                                setActionableState(null);
                                setProviderSessionDiagnosticActionState(null);
                            };
                            const diagnosticServiceId = resolveDiagnosticConnectedServiceId({
                                diagnostic,
                                fallbackServiceId: failureServiceId,
                            });
                            const diagnosticProfileId = readDiagnosticProfileId(diagnostic);
                            presentAuthSwitchDiagnosticAlert({
                                presentation: diagnosticPresentation,
                                retry: () => setBindingForService(serviceId, binding),
                                startFreshUnderSelectedAccount: diagnosticServiceId && freshSessionConfiguration
                                    ? () => startFreshUnderSelectedAccount(serviceId, binding)
                                    : undefined,
                                resumeCurrentAccount: dismiss,
                                openConnectedAccounts: () => {
                                    fireAndForget(openConnectSheet(diagnosticServiceId ?? failureServiceId),
                                        { tag: 'SessionAuthSwitch.connect' });
                                },
                                reconnectProfile: () => {
                                    fireAndForget(openConnectSheet(failureServiceId, diagnosticProfileId),
                                        { tag: 'SessionAuthSwitch.reconnect' });
                                },
                                enableStateSharing: () => router.push('/(app)/settings/connected-services/provider-state-sharing'),
                                dismiss,
                            });
                        }
                    }
                    return;
                }
                if (nextActionableState.kind === 'reconnect_profile') {
                    fireAndForget(openConnectSheet(result.serviceId ?? serviceId, nextActionableState.profileId),
                        { tag: 'SessionAuthSwitch.reconnect' });
                } else if (nextActionableState.kind === 'provider_state_sharing_required') {
                    router.push(nextActionableState.route);
                } else {
                    fireAndForget(openConnectSheet(result.serviceId ?? serviceId), { tag: 'SessionAuthSwitch.connect' });
                }
                return;
            }
            const diagnostic = result.diagnostics?.uxDiagnostic;
            const diagnosticPresentation = resolveConnectedServiceUxDiagnosticPresentation(diagnostic);
            if (diagnosticPresentation) {
                const failureServiceId = result.serviceId ?? serviceId;
                const dismiss = () => {
                    setActionableState(null);
                    setProviderSessionDiagnosticActionState(null);
                };
                const diagnosticServiceId = resolveDiagnosticConnectedServiceId({
                    diagnostic,
                    fallbackServiceId: failureServiceId,
                });
                const diagnosticProfileId = readDiagnosticProfileId(diagnostic);
                presentAuthSwitchDiagnosticAlert({
                    presentation: diagnosticPresentation,
                    retry: () => setBindingForService(serviceId, binding),
                    startFreshUnderSelectedAccount: diagnosticServiceId && freshSessionConfiguration
                        ? () => startFreshUnderSelectedAccount(serviceId, binding)
                        : undefined,
                    resumeCurrentAccount: dismiss,
                    openConnectedAccounts: () => {
                        fireAndForget(openConnectSheet(diagnosticServiceId ?? failureServiceId),
                            { tag: 'SessionAuthSwitch.connect' });
                    },
                    reconnectProfile: () => {
                        fireAndForget(openConnectSheet(failureServiceId, diagnosticProfileId),
                            { tag: 'SessionAuthSwitch.reconnect' });
                    },
                    enableStateSharing: () => router.push('/(app)/settings/connected-services/provider-state-sharing'),
                    dismiss,
                });
                return;
            }
            // A partial hot-apply is surfaced by the actionable Retry/Revert status
            // badge (the session-scope mirror of the pool divergence surface).
            // Suppress the generic one-shot error alert so the failure is not
            // double-surfaced and stays recoverable.
            if (partialNotice) return;
            presentFailure(result.errorCode, result.serviceId ?? serviceId);
        }).catch((error) => {
            if (switchAttemptIdRef.current !== attemptId) return;
            if (isNonTerminalRestartTimeoutError(error)) {
                setManualRestartSignal(createManualAuthSwitchRestartSignal({ attemptId, startedAtMs }));
                setPendingRestart({
                    ...pendingRestartForAttempt,
                    timedOut: true,
                });
                return;
            }
            setExclusiveSwitch(null);
            setPendingRestart(null);
            setRestartRetryState(null);
            setManualRestartSignal(null);
            setPartialApplicationNotice(null);
            setActionableState(null);
            setProviderSessionDiagnosticActionState(null);
            setOptimisticBindingsByServiceId(previousBindings);
            presentFailure(error instanceof HappyError ? error.code : readRpcErrorCode(error));
        });
        })();
    }, [
        ambiguousPayerServices,
        exclusiveAlternatives,
        optimisticBindingsByServiceId,
        payerBindingsByServiceId,
        guestRouting,
        params.readRoutingOptions,
        params.applyBinding,
        params.agentId,
        params.machineId,
        params.serverId,
        params.sessionId,
        freshSessionConfiguration,
        params.sessionActive,
        params.settings.connectedServicesDefaultProfileByServiceId,
        profileOptionsByServiceId,
        openConnectSheet,
        router,
        supportedConnectedServiceIds,
        startFreshUnderSelectedAccount,
    ]);

    /**
     * Session-scope reconcile for a partial hot-apply — the mirror of the pool-level
     * Retry/Revert divergence surface. Both actions re-run the canonical
     * {@link setBindingForService} apply path (never a parallel apply): Retry
     * re-converges the running session on the attempted account, Revert re-converges
     * it on the previous account. `forceReapply` is required because the optimistic
     * bindings were already reset to the previous account on the failed attempt, so
     * a plain re-apply would be a no-op while the live session may still be diverged.
     */
    const handlePartialApplicationReconcile = React.useCallback(() => {
        const notice = partialApplicationNotice;
        if (!notice) return;
        const serviceId = notice.primaryServiceId;
        const attemptedBinding = notice.attemptedBindingsByServiceId[serviceId];
        const previousBinding = notice.previousBindingsByServiceId[serviceId] ?? { source: 'native' as const };
        Modal.alert(
            t('connectedServices.authSwitch.partialApply.title'),
            t('connectedServices.authSwitch.partialApply.body'),
            [
                ...(attemptedBinding ? [{
                    text: t('connectedServices.authSwitch.partialApply.retry'),
                    onPress: () => setBindingForService(serviceId, attemptedBinding, { forceReapply: true }),
                }] : []),
                {
                    text: t('connectedServices.authSwitch.partialApply.revert'),
                    onPress: () => setBindingForService(serviceId, previousBinding, { forceReapply: true }),
                },
                { text: t('common.cancel'), style: 'cancel' as const },
            ],
        );
    }, [partialApplicationNotice, setBindingForService]);

    const resolveOptionAvailability = React.useCallback((optionParams: Readonly<{
        serviceId: string;
        binding: ConnectedServicesServiceBinding;
    }>) => {
        const changesBinding = !areServiceBindingsEqual(optimisticBindingsByServiceId[optionParams.serviceId], optionParams.binding);
        if (!changesBinding) return {};
        if (!params.machineId) return {
            disabled: true, availability: 'available' as const,
            subtitle: t('session.collaboration.readiness.cause.machineMissing'),
        };
        if (params.switchingDisabledReason) return {
            disabled: true, availability: 'available' as const,
            subtitle: t('connectedServices.authSwitch.readOnlyDisabled'),
        };
        return {};
    }, [
        optimisticBindingsByServiceId,
        params.machineId,
        params.switchingDisabledReason,
    ]);

    const popoverContent = React.useCallback((
        { requestClose, maxHeight }: AgentInputContentPopoverRenderArgs,
        armedNote?: string | null,
        appliedRoute?: ReturnType<typeof resolveSessionRoutePresentation>['applied'],
    ) => (
        <SessionConnectedServicesSwitchSelection
            sessionId={params.sessionId}
            machineId={params.machineId}
            serverId={params.serverId}
            presentIdentity={present}
            labelsByKey={labelsByKey}
            guestRouting={guestRouting}
            pinnedPool={params.pinnedPool && !params.switchingDisabledReason
                ? { ...params.pinnedPool, onChoose: requestClose } : undefined}
            armedNote={armedNote}
            routeSources={params.routeSources}
            nativeAgentTargetKey={params.nativeAgentTargetKey ?? undefined}
            appliedRoute={appliedRoute}
            supportedServiceIds={supportedConnectedServiceIds}
            profileOptionsByServiceId={profileOptionsByServiceId}
            groupOptionsByServiceId={groupOptionsByServiceId}
            bindingsByServiceId={displayedBindingsByServiceId}
            bindingsKnown={ambiguousPayerServices.size === 0}
            teamCredentialResources={params.teamCredentialResources}
            teamCredentialDisplayNames={params.teamCredentialDisplayNames}
            teamCredentialResourceStatusByKey={params.teamCredentialResourceStatusByKey}
            teamNameById={params.teamNameById}
            onRecoverTeamCredentialResource={(resource) => {
                requestClose();
                if (!params.serverId) return;
                router.push(credentialShareRecoveryPath({ serverId: params.serverId, teamId: resource.teamId }, resource.id));
            }}
            setBindingForService={(serviceId, binding) => {
                requestClose();
                setBindingForService(serviceId, binding);
            }}
            applyRouting={(serviceId, binding, routing) => {
                requestClose();
                setBindingForService(serviceId, binding, { routing });
            }}
            defaultProfileIdByServiceId={params.settings.connectedServicesDefaultProfileByServiceId}
            resolveOptionAvailability={resolveOptionAvailability}
            unavailableNativeSignInServiceIds={unavailableNativeSignInServiceIds}
            onOpenSettings={(serviceId) => {
                requestClose();
                fireAndForget(openConnectSheet(serviceId).then((result) => {
                    if (result.kind === 'dismissed') return;
                    setBindingForService(buildQualifiedPluginContributionKey(result.account.service), {
                        source: 'connected', selection: 'profile', profileId: result.account.accountId,
                    });
                }), { tag: 'SessionAuthSwitch.connectAndSelect' });
            }}
            maxHeight={maxHeight}
        />
    ), [
        groupOptionsByServiceId,
        displayedBindingsByServiceId,
        ambiguousPayerServices,
        unavailableNativeSignInServiceIds,
        params.settings.connectedServicesDefaultProfileByServiceId,
        params.teamCredentialResources,
        params.teamCredentialDisplayNames,
        params.teamCredentialResourceStatusByKey,
        params.teamNameById,
        params.machineId,
        params.serverId,
        params.sessionId,
        params.routeSources,
        guestRouting,
        params.nativeAgentTargetKey,
        labelsByKey,
        params.pinnedPool,
        params.switchingDisabledReason,
        params.agentId,
        profileOptionsByServiceId,
        present,
        resolveOptionAvailability,
        openConnectSheet,
        router,
        setBindingForService,
        freshSessionConfiguration,
        startFreshUnderSelectedAccount,
        supportedConnectedServiceIds,
    ]);

    /** Qualified service-title resolver: public applied descriptor title, neutral fallback for unknown services. */
    const resolveServiceTitle = React.useCallback((serviceId: string) => {
        const service = parseQualifiedPluginContributionKey(serviceId);
        return service
            ? resolveQualifiedConnectedServiceRegistryDisplayName(connectedServicesRegistry, service, t, localizePluginText)
            : t('connectedServices.fallbackName');
    }, [connectedServicesRegistry, localizePluginText]);

    /** The own sign-in inside a sentence ("Continue via …", "Next via …"), where it needs its Agent's name. */
    const automaticLabel = params.guestAccountPicker ? t('connectedServices.authModal.automaticTitle') : null;
    const ownSignInLabel = automaticLabel ?? (params.agentTitle
        ? t('connectedServices.purposeTargets.ownSignIn', { agent: params.agentTitle })
        : t('connectedServices.authModal.nativeAuthTitle'));
    const appliedNativeRoute = React.useMemo(() => {
        const label = resolveConnectedServicesAuthLabel({
            supportedServiceIds: supportedConnectedServiceIds, bindingsByServiceId: exclusiveSwitch || ambiguousPayerServices.size > 0
                ? displayedBindingsByServiceId : metadataBindingsByServiceId,
            profileOptionsByServiceId, accountGroupOptionsByServiceId: groupOptionsByServiceId,
            accountGroupsEnabled: accountGroupsFeatureEnabled,
            defaultProfileIdByServiceId: params.settings.connectedServicesDefaultProfileByServiceId,
            resolveServiceTitle, nativeLabel: ownSignInLabel,
            formatConnectedCountLabel: count => t('connectedServices.authChip.connectedCountLabel', { count }),
            teamCredentialResources: params.teamCredentialResources, teamCredentialDisplayNames: params.teamCredentialDisplayNames, teamNameById: params.teamNameById,
        });
        return { connectedCount: label.connectedCount,
            ...readAccountSource(label, supportedConnectedServiceIds, ownSignInLabel, resolveServiceTitle) };
    }, [ownSignInLabel, params.settings.connectedServicesDefaultProfileByServiceId, supportedConnectedServiceIds,
        metadataBindingsByServiceId, displayedBindingsByServiceId, exclusiveSwitch, ambiguousPayerServices,
        profileOptionsByServiceId, groupOptionsByServiceId, accountGroupsFeatureEnabled, resolveServiceTitle,
        params.teamCredentialResources, params.teamCredentialDisplayNames, params.teamNameById]);
    const routePresentation = React.useMemo(() => {
        if (!params.route) return null;
        const bindings = [...(params.route.appliedConnectedAccountBindings ?? []),
            ...(params.route.selectedConnectedAccountBinding ? [params.route.selectedConnectedAccountBinding] : [])];
        const presentations = presentQualifiedConnectedAccountTargets({ targets: bindings.map(({ target }, index) => {
            const service = target.kind === 'account' ? target.account.service : target.service;
            return { key: String(index), target, serviceTitle: resolveServiceTitle(buildQualifiedPluginContributionKey(service)) };
        }), accounts: accountProfile?.connectedAccountsV4 ?? [], groups: accountProfile?.connectedAccountGroupsV4 ?? [],
            labelsByKey, presentIdentity: present });
        const connectedAccountTargetLabels = bindings.map(({ target }, index) => (
            { target, label: connectedAccountRouteLabel(presentations[String(index)]) }));
        return resolveSessionRoutePresentation({ ...params.route, native: appliedNativeRoute, connectedAccountTargetLabels });
    }, [appliedNativeRoute, params.route, accountProfile?.connectedAccountsV4, accountProfile?.connectedAccountGroupsV4,
        labelsByKey, resolveServiceTitle, present]);
    const nativeSourceLabel = supportedConnectedServiceIds.length > 0 ? presentNativeRouteSourceLabel(appliedNativeRoute) : null;
    const armedRouteSourceLabel = routePresentation ? presentArmedSessionRouteSource(routePresentation, appliedNativeRoute) : null;

    const connectedServicesAuthChip = React.useMemo<AgentInputExtraActionChip | null>(() => {
        if (params.armedAuthoringTarget === null) return null;
        const target = armedTarget;
        if (target) {
            // The next Agent of a Session runs on a computer.
            const connectedAccounts = selectAgentConnectedAccountPurposesForSessionSource(target.connectedAccounts, 'local');
            const serviceIds = resolveProjectedConnectedAccountServiceKeys(connectedAccounts);
            if (serviceIds.length === 0) return null;
            const defaultsReady = Boolean(target.agentIdentity && armedPurposeCatalog.status === 'ready'
                && armedPurposeCatalog.value && !armedPurposeCatalog.stale);
            const unavailableLabel = armedPurposeCatalog.status === 'loading' ? t('common.loading') : t('common.unavailable');
            const defaults = target.agentIdentity && armedPurposeCatalog.value ? resolveAgentConnectedAccountPurposeDefaults({
                    purposeBindings: armedPurposeCatalog.value,
                    consumer: target.agentIdentity,
                    declarations: connectedAccounts,
                }) : [];
            const bindingsByServiceId = {
                ...projectAgentConnectedAccountPurposeDefaultsToSessionBindings(defaults)?.bindingsByServiceId,
                ...params.armedBindings?.bindingsByServiceId,
            };
            const teamResourceChoicesByServiceId = Object.fromEntries(defaults.flatMap((selected) => {
                if (!selected.teamResource) return [];
                const serviceId = buildQualifiedPluginContributionKey(selected.service);
                const choice = buildConnectedAccountPurposeTargetChoices({
                    declaration: { purpose: selected.purpose.purpose, service: selected.service, required: true },
                    selectedTarget: null,
                    selectedTeamResource: selected.teamResource,
                    accounts: accountProfile?.connectedAccountsV4 ?? [],
                    groups: accountProfile?.connectedAccountGroupsV4 ?? [],
                    labelsByKey,
                    serviceTitle: resolveServiceTitle(serviceId),
                    presentIdentity: present,
                    resolveAuthentication: getConnectedAccountAuthentication,
                    teamResources: params.teamCredentialResources,
                    teamResourceDisplayNames: params.teamCredentialDisplayNames,
                    teamResourceStatusByKey: params.teamCredentialResourceStatusByKey,
                    teamNameById: params.teamNameById,
                }).find((candidate) => candidate.current);
                return choice ? [[serviceId, choice]] : [];
            }));
            const targetProfileOptions = applyProjectedCredentialKindRestrictions({
                optionsByServiceId: buildQualifiedConnectedAccountProfileOptionsByServiceId({
                    accounts: accountProfile?.connectedAccountsV4 ?? [],
                    supportedServiceIds: serviceIds,
                    labelsByKey,
                    presentIdentity: present,
                }),
                connectedAccounts,
            });
            const targetGroupOptions = buildQualifiedConnectedAccountGroupOptionsByServiceId({
                groups: accountProfile?.connectedAccountGroupsV4 ?? [],
                supportedServiceIds: serviceIds,
                labelsByKey,
            });
            const label = resolveConnectedServicesAuthLabel({
                supportedServiceIds: serviceIds,
                bindingsByServiceId,
                profileOptionsByServiceId: targetProfileOptions,
                accountGroupOptionsByServiceId: targetGroupOptions,
                accountGroupsEnabled: accountGroupsFeatureEnabled,
                defaultProfileIdByServiceId: params.settings.connectedServicesDefaultProfileByServiceId,
                bindingPresentation: 'requested',
                teamResourceChoicesByServiceId,
                resolveServiceTitle,
                nativeLabel: t('connectedServices.authModal.nativeAuthTitle'),
                formatConnectedCountLabel: (count) => t('connectedServices.authChip.connectedCountLabel', { count }),
            });
            const warningKey = resolveConnectedServicesAuthWarningTranslationKey(label.warningCodes[0]);
            const qualifiedLabel = label.connectedCount === 0 ? t('connectedServices.authModal.nativeAuthTitle')
                : serviceIds.map((serviceId) => {
                    const binding = bindingsByServiceId[serviceId];
                    const serviceTitle = resolveServiceTitle(serviceId);
                    if (binding?.source === 'connected') {
                        const service = parseQualifiedPluginContributionKey(serviceId);
                        const selectionLabel = service ? presentQualifiedConnectedAccountTarget({
                            target: binding.selection === 'group'
                                ? { kind: 'group', service, groupId: binding.groupId }
                                : { kind: 'account', account: { service, accountId: binding.profileId } },
                            accounts: accountProfile?.connectedAccountsV4 ?? [],
                            groups: accountProfile?.connectedAccountGroupsV4 ?? [],
                            labelsByKey,
                            serviceTitle,
                            presentIdentity: present,
                        }).primaryLabel : t('common.unavailable');
                        return `${serviceTitle}: ${selectionLabel}`;
                    }
                    if (binding?.source === 'team_resource') {
                        return teamResourceChoicesByServiceId[serviceId]?.presentation.accessibilityLabel
                            ?? `${serviceTitle}: ${t('common.unavailable')}`;
                    }
                    return `${serviceTitle}: ${t('connectedServices.authModal.nativeAuthTitle')}`;
                }).join(', ');
            const displayLabel = defaultsReady || (armedPurposeCatalog.value && label.connectedCount > 0)
                ? qualifiedLabel : unavailableLabel;
            return createConnectedServicesAuthActionChip({
                label: displayLabel,
                pending: true,
                connectedCount: label.connectedCount,
                authSource: !defaultsReady ? 'unknown'
                    : label.connectedCount === 0 ? 'native' : label.connectedCount === serviceIds.length ? 'connected' : 'mixed',
                popoverContent: params.setArmedBinding && defaultsReady
                    ? ({ requestClose, maxHeight }) => <NewSessionConnectedServicesSelectionContent
                        supportedServiceIds={serviceIds}
                        profileOptionsByServiceId={targetProfileOptions}
                        groupOptionsByServiceId={accountGroupsFeatureEnabled ? targetGroupOptions : {}}
                        bindingsByServiceId={bindingsByServiceId}
                        includeNativeAuthOption
                        allowDefaultProfileFallback={false}
                        setBindingForService={(serviceId, binding) => {
                            params.setArmedBinding?.(serviceId, binding);
                            requestClose();
                        }}
                        onOpenSettings={(serviceId) => {
                            requestClose();
                            fireAndForget(openConnectSheet(serviceId), { tag: 'SessionContinuation.connectAccount' });
                        }}
                        maxHeight={maxHeight}
                    />
                    : () => <ActionListSection actions={[{
                    id: 'armed-agent-auth-default', label: displayLabel,
                    subtitle: !defaultsReady ? unavailableLabel : warningKey ? t(warningKey) : undefined,
                    disabled: true,
                }]} />,
                agentId: target.agentId,
                agentTitle: params.armedAuthoringTarget?.agentTitle,
                testID: 'session-connected-services-auth-chip',
            });
        }
        if (supportedConnectedServiceIds.length === 0) return null;
        const label = resolveConnectedServicesAuthLabel({
            supportedServiceIds: supportedConnectedServiceIds,
            bindingsByServiceId: displayedBindingsByServiceId,
            profileOptionsByServiceId,
            accountGroupOptionsByServiceId: groupOptionsByServiceId,
            accountGroupsEnabled: accountGroupsFeatureEnabled,
            defaultProfileIdByServiceId: params.settings.connectedServicesDefaultProfileByServiceId,
            resolveServiceTitle,
            nativeLabel: automaticLabel ?? t('connectedServices.authModal.nativeAuthTitle'),
            formatConnectedCountLabel: (count) => t('connectedServices.authChip.connectedCountLabel', { count }),
            teamCredentialResources: params.teamCredentialResources, teamCredentialDisplayNames: params.teamCredentialDisplayNames, teamNameById: params.teamNameById,
        });

        const routeNative = readAccountSource(label, supportedConnectedServiceIds, ownSignInLabel, resolveServiceTitle);
        const { authSource } = routeNative;
        const accountChanged = supportedConnectedServiceIds.some((serviceId) => !areServiceBindingsEqual(
            optimisticBindingsByServiceId[serviceId], metadataBindingsByServiceId[serviceId]));
        const chipNative = { ...routeNative, accountChanged: accountChanged && params.sessionActive === true };
        // "Runs through …", or "Next via …" while a route or model change is armed for the next message (D15).
        const routeChip = routePresentation
            ? presentSessionRouteChip(routePresentation, chipNative)
            : null;
        const routeSource = routePresentation
            ? presentSessionRouteSource(routePresentation, chipNative)
            : null;
        const armedSource = routePresentation
            ? presentArmedSessionRouteSource(routePresentation, routeNative)
            : null;
        const automatic = routeSource?.kind === 'own_sign_in' ? automaticLabel : null;
        const armedNote = armedSource ? t('connectedServices.authChip.armedNote', { source: armedSource }) : null;
        return createConnectedServicesAuthActionChip({
            label: ambiguousPayerServices.size > 0 ? t('common.unavailable')
                : automatic ? t('connectedServices.authChip.runsThrough', { source: automatic }) : routeChip?.label ?? (authSource === 'native' ? label.label : routeNative.label),
            ...(ambiguousPayerServices.size === 0 && routeSource && routeSource.kind !== 'armed' ? { fieldValue: automatic ?? routeSource.source } : {}),
            pending: routePresentation?.pending != null || pendingRestart !== null || partialApplicationNotice !== null
                || actionableState !== null || providerSessionDiagnosticActionState !== null || label.warningCodes.length > 0
                || accountChanged,
            connectedCount: label.connectedCount,
            authSource,
            popoverContent: (args: AgentInputContentPopoverRenderArgs) => popoverContent(
                args, armedNote, routePresentation ? readRunningRoute(routePresentation) : undefined,
            ),
            agentId: params.agentId,
            agentTitle: params.agentTitle,
            testID: 'session-connected-services-auth-chip',
        });
    }, [
        armedTarget,
        automaticLabel,
        ownSignInLabel,
        params.armedAuthoringTarget,
        params.armedBindings,
        params.setArmedBinding,
        openConnectSheet,
        armedPurposeCatalog.value,
        armedPurposeCatalog.status,
        armedPurposeCatalog.stale,
        labelsByKey,
        params.teamCredentialResources,
        params.teamCredentialDisplayNames,
        params.teamCredentialResourceStatusByKey,
        params.teamNameById,
        // Only these profile members are read: a profile refresh restamps the whole profile.
        accountProfile?.connectedAccountsV4,
        accountProfile?.connectedAccountGroupsV4,
        present,
        accountGroupsFeatureEnabled,
        groupOptionsByServiceId,
        optimisticBindingsByServiceId,
        displayedBindingsByServiceId,
        ambiguousPayerServices,
        metadataBindingsByServiceId,
        params.settings.connectedServicesDefaultProfileByServiceId,
        pendingRestart,
        partialApplicationNotice,
        actionableState,
        providerSessionDiagnosticActionState,
        popoverContent,
        profileOptionsByServiceId,
        resolveServiceTitle,
        routePresentation,
        params.agentId,
        params.agentTitle,
        params.sessionActive,
        supportedConnectedServiceIds,
    ]);

    const restartSignals = React.useMemo(() => (
        manualRestartSignal || params.intentionalRestartSignals?.length
            ? [manualRestartSignal, ...(params.intentionalRestartSignals ?? [])]
            : null
    ), [manualRestartSignal, params.intentionalRestartSignals]);
    // A replacement publisher can register while the shell still sees the Session as online.
    // Subscribe to the restart decision so reachability timestamps alone do not render the composer.
    const restartState = useSessionSelector(params.sessionId, params.serverId ?? undefined, session => (
        restartSignals ? resolveSessionIntentionalRestartState({
            signals: restartSignals,
            recoveryEvidenceAtMs: session ? resolveSessionIntentionalRestartRecoveryEvidenceAtMs(session) : null,
        }) : null
    ));

    React.useEffect(() => {
        if (!pendingRestart) return;
        const failed = restartState?.status === 'failed';
        const recovered = manualRestartSignal !== null && restartState === null;
        if (!failed && !recovered && params.sessionActive !== true) return;
        if (!failed && arePendingRestartBindingsApplied(pendingRestart, metadataBindingsByServiceId)) {
            setPendingRestart(null);
            setRestartRetryState(null);
            setManualRestartSignal(null);
            return;
        }
        if (failed || recovered || pendingRestart.timedOut) {
            if (failed) setExclusiveSwitch(null);
            setPendingRestart(null);
            setManualRestartSignal(null);
            setOptimisticBindingsByServiceId(chosenBindingsByServiceId);
            setRestartRetryState({
                attemptId: pendingRestart.attemptId,
                expectedBindingsByServiceId: pendingRestart.expectedBindingsByServiceId,
            });
        }
    }, [chosenBindingsByServiceId, manualRestartSignal, metadataBindingsByServiceId, params.sessionActive, pendingRestart, restartState]);

    React.useEffect(() => {
        if (!restartRetryState) return;
        if (arePendingRestartBindingsApplied(restartRetryState, metadataBindingsByServiceId)) {
            setRestartRetryState(null);
            setManualRestartSignal(null);
        }
    }, [metadataBindingsByServiceId, restartRetryState]);

    const statusBadges = React.useMemo<ReadonlyArray<AgentInputStatusBadge>>(() => {
        if (actionableState?.kind === 'provider_session_state_unavailable_for_resume') {
            const diagnosticPresentation = resolveConnectedServiceUxDiagnosticPresentation(actionableState.diagnostic);
            const providerDiagnosticActionState = providerSessionDiagnosticActionState;
            const dismiss = () => {
                setActionableState(null);
                setProviderSessionDiagnosticActionState(null);
            };
            const diagnosticServiceId = providerDiagnosticActionState
                ? resolveDiagnosticConnectedServiceId({
                    diagnostic: providerDiagnosticActionState.diagnostic,
                    fallbackServiceId: providerDiagnosticActionState.failureServiceId,
                })
                : undefined;
            const diagnosticProfileId = readDiagnosticProfileId(providerDiagnosticActionState?.diagnostic);
            const label = diagnosticPresentation
                ? t(diagnosticPresentation.statusKey)
                : t('connectedServices.authSwitch.switchFailed');
            return [{
                key: 'connected-services-auth-switch-retry-required',
                label,
                accessibilityLabel: label,
                testID: 'session-connected-services-auth-switch-retry-required',
                tone: 'warning',
                emphasis: 'prominent',
                ...(diagnosticPresentation && providerDiagnosticActionState
                    ? {
                        onPress: () => presentAuthSwitchDiagnosticAlert({
                            presentation: diagnosticPresentation,
                            retry: () => setBindingForService(
                                providerDiagnosticActionState.serviceId,
                                providerDiagnosticActionState.binding,
                            ),
                            startFreshUnderSelectedAccount: diagnosticServiceId && freshSessionConfiguration
                                ? () => startFreshUnderSelectedAccount(
                                    providerDiagnosticActionState.serviceId,
                                    providerDiagnosticActionState.binding,
                                )
                                : undefined,
                            resumeCurrentAccount: dismiss,
                            openConnectedAccounts: () => {
                                fireAndForget(openConnectSheet(diagnosticServiceId ?? providerDiagnosticActionState.failureServiceId),
                                    { tag: 'SessionAuthSwitch.connect' });
                            },
                            reconnectProfile: () => {
                                fireAndForget(openConnectSheet(providerDiagnosticActionState.failureServiceId, diagnosticProfileId),
                                    { tag: 'SessionAuthSwitch.reconnect' });
                            },
                            enableStateSharing: () => router.push('/(app)/settings/connected-services/provider-state-sharing'),
                            dismiss,
                        }),
                    }
                    : {}),
            }];
        }
        // A restart that is asked for is said once, by the Session's own status line (`restartState`).
        return restartRetryState !== null
            ? [{
                key: 'connected-services-auth-switch-retry',
                label: t('connectedServices.authSwitch.status.retry'),
                accessibilityLabel: t('connectedServices.authSwitch.status.retry'),
                testID: 'session-connected-services-auth-switch-retry-status',
                tone: 'warning',
                emphasis: 'prominent',
            }]
            : buildPartialAuthSwitchApplicationStatusBadges(
                partialApplicationNotice,
                handlePartialApplicationReconcile,
                resolveServiceTitle,
            );
    }, [
        actionableState,
        handlePartialApplicationReconcile,
        partialApplicationNotice,
        providerSessionDiagnosticActionState,
        openConnectSheet,
        restartRetryState,
        freshSessionConfiguration,
        startFreshUnderSelectedAccount,
        router,
        setBindingForService,
    ]);

    return { routePresentation, nativeSourceLabel, armedRouteSourceLabel, connectedServicesAuthChip, statusBadges, restartState, actionableState };
}
