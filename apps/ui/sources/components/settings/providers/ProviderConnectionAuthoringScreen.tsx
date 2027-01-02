import * as React from 'react';
import { providerConnectionDetailRoute } from './collection/providerCollectionModel';
import { useIsFocused, useIsPresented } from '@/components/appShell/workspace/destinationRoute';
import type { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Redirect, useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useUnistyles } from 'react-native-unistyles';
import { areProviderContributionKeysEqualV1 } from '@happier-dev/protocol/providers/contribution-identity';
import { createProviderErrorV1, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { ProviderEndpointUrlSyntaxSchema } from '@happier-dev/protocol/providers/endpoint-url';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { findLocalProviderAddress, turnOnWhereLocalAddressCounts } from '@/providers/connection/enableMutation';
import { parseProviderManualModelInput } from '@happier-dev/protocol/providers/manualModelInput';
import type { DaemonProviderConnectionsDescribeResponseV1, DaemonProviderContributionAuthoringPreviewV1 } from '@happier-dev/protocol/rpc';
import { chooseProviderGatewayContributionV1, readProviderGatewayContributionPurposesV1 } from '@happier-dev/protocol/providers/gatewayContributionsV1';
import { isProviderContributionAuthoringMachineRequiredV1 } from '@happier-dev/protocol/providers/connections/creationV1';
import { resolveManagedPurposeBindingIntentsV1, resolveProviderManagedRuntimeFromContributionV1 } from '@happier-dev/protocol/providers/contributions';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { readAccountProviderDeclaration, readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { createProviderGateway, readProviderGatewayModelRoles, readProviderGatewayFamilyAvailability, type ProviderGatewayDraftConfiguration, type ProviderGatewayModelRole } from '@/providers/connection/gatewayConfiguration';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import {
    buildCustomProviderTemplate,
    CUSTOM_PROTOCOLS,
    createCustomProviderDraft,
    createCustomProviderDraftFromTemplate,
    customProviderAdvancedEndpointHasProbe,
    type CustomProviderDraft,
    type CustomProviderPreset,
    updateCustomProviderDraftPreset,
} from '@/providers/authoring/state';
import {
    useRetireProviderStateOnAccountChange,
} from '@/providers/hooks/accountLifetimeRetirement';
import { useProviderSettingsTarget, type ProviderSettingsMachineRowV1 } from '@/providers/hooks/targetMachine';
import { useProviderConnectionMutation } from '@/providers/hooks/useProviderConnectionMutation';
import { useProviderActionClient } from '@/providers/actions/useProviderActionClient';
import { useProviderConnections, type ProviderConnectionRefreshScope } from '@/providers/hooks/useProviderConnections';
import { providerErrorFromRpcFailure } from '@/providers/actions/client';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useProviderCatalog } from '@/sync/store/useProviderCatalog';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { ProviderFeatureAvailabilityNotice, useProviderFeatureAvailability } from './ProviderFeatureAvailability';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';
import { BuiltInProviderAuthoringView } from './authoring/BuiltInProviderAuthoringView';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { parseProviderContributionIdentityV1 } from '@happier-dev/protocol/providers/contribution-identity';
import { useProviderEndpointDraft } from './authoring/useProviderEndpointDraft';
import { CustomProviderAuthoringView } from './authoring/CustomProviderAuthoringView';
import { parseProviderModelContextWindow } from './ProviderModelContextWindowField';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';
import { MachineAdministrationContextBar } from '@/components/settings/machines/MachineAdministrationContextBar';

import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { ProviderFieldRow } from './authoring/ProviderFieldRow';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';

const EMPTY_ENDPOINT_TEMPLATES = [] as const;
const SAVE_ENABLE_KEY = 'save:enable';

function isInvalidEnteredProviderAddress(value: string) {
    return value.trim() !== '' && !ProviderEndpointUrlSyntaxSchema.safeParse(value).success;
}

type AuthoringDescription = Readonly<{
    serverId: string | null;
    machineId: string | null;
    result: Extract<DaemonProviderConnectionsDescribeResponseV1, { status: 'success' }>;
}>;

/** Form values; placement/helper settings become top-level fields of the existing Create Action. */
export type ProviderManagedGatewayDraft = ProviderGatewayDraftConfiguration;

/**
 * The pristine-vs-edited form fingerprint behind the unsaved-changes guard.
 * Account retirement rebuilds the same fingerprint from reset values, so the
 * guard keeps comparing like with like.
 */
function buildAuthoringStateKey(input: Readonly<{
    draft: CustomProviderDraft;
    secretId: string | null;
    enableAfterSaving: boolean;
    selectedCandidateId: string | null;
    contributionDisplayName: string | null;
    contributionEndpointValues: Readonly<Record<string, string>>;
    contributionEndpointPublicHeaders?: Readonly<Record<string, Readonly<Record<string, string>>>>;
    managedDeployment?: ProviderManagedGatewayDraft | null;
}>): string {
    return JSON.stringify({
        draft: input.draft,
        secretId: input.secretId,
        enableAfterSaving: input.enableAfterSaving,
        selectedCandidateId: input.selectedCandidateId,
        contributionDisplayName: input.contributionDisplayName,
        contributionEndpointValues: input.contributionEndpointValues,
        contributionEndpointPublicHeaders: input.contributionEndpointPublicHeaders ?? {},
        ...(input.managedDeployment ? { managedDeployment: input.managedDeployment } : {}),
    });
}

function localEndpointHint(draft: CustomProviderDraft): string | null {
    return findLocalProviderAddress(draftAddresses(draft));
}

function draftAddresses(draft: CustomProviderDraft): readonly string[] {
    return draft.advanced
        ? draft.endpoints.filter((endpoint) => endpoint.enabled).map((endpoint) => endpoint.baseUrl)
        : [draft.baseUrl];
}

function draftProbeObservationFacts(draft: CustomProviderDraft): Readonly<Record<string, unknown>> {
    const manualModelsText = draft.manualModelsText;
    if (draft.advanced) {
        return {
            advanced: true,
            manualModelsText,
            requiresApiKey: draft.requiresApiKey,
            endpoints: draft.endpoints.filter((endpoint) => endpoint.enabled).map((endpoint) => ({
                protocol: endpoint.protocol,
                baseUrl: endpoint.baseUrl,
                publicHeadersText: endpoint.publicHeadersText,
                probePathsText: endpoint.probePathsText,
                probeParser: endpoint.probeParser,
                ...(draft.requiresApiKey ? {
                    credentialStyle: endpoint.credentialStyle,
                    credentialHeader: endpoint.credentialHeader,
                } : {}),
            })),
        };
    }
    return {
        advanced: false,
        manualModelsText,
        protocol: draft.protocol,
        baseUrl: draft.baseUrl,
        catalog: draft.catalog,
        ...(draft.catalog === 'probe' ? { modelsPath: draft.modelsPath } : {}),
        requiresApiKey: draft.requiresApiKey,
        ...(draft.requiresApiKey ? {
            credentialStyle: draft.credentialStyle,
            credentialHeader: draft.credentialHeader,
        } : {}),
    };
}

/** A saved custom connection reopened in this editor (F08), captured when the editor opened. */
type ProviderCustomConnectionEdit = Readonly<{
    connectionId: string;
    /** The connection revision the draft was read from; a newer write refuses the save instead of overwriting it. */
    expectedRevision: number;
    initialDraft: CustomProviderDraft;
    /** It is on for all Machines; a local address then needs one Machine to count on. */
    onForAllMachines: boolean;
}>;

export type ProviderConnectionAuthoringScreenProps = Readonly<{
    candidateId?: string;
    displayName?: string;
    initialTarget?: MachineAdministrationTargetV1;
    /** The caller goes on with `initialTarget`'s computer, so the form offers no other. */
    fixedTarget?: boolean;
    edit?: ProviderCustomConnectionEdit;
    /** Collection callers settle the same acknowledged create without a Providers jump. */
    onCreated?: (connectionId: string, serverId: string | null) => void;
    onDiscard?: () => void;
    /** The existing authoring owner holds this buffer; collection composition supplies its fields. */
    renderManagedDeployment?: (input: Readonly<{
        binding: ServerCredentialAccountScopeBinding | null;
        deployment: ProviderManagedGatewayDraft;
        declarations: NonNullable<ReturnType<typeof readProviderGatewayContributionPurposesV1>>;
        families: NonNullable<ReturnType<typeof readProviderGatewayFamilyAvailability>>;
        modelRoles: readonly ProviderGatewayModelRole[];
        machines: readonly ProviderSettingsMachineRowV1[];
        onChange: (deployment: ProviderManagedGatewayDraft) => void;
        /** A choice made for the person: it joins the draft's starting state instead of counting as an edit. */
        onPreselect: (deployment: ProviderManagedGatewayDraft) => void;
        disabled: boolean;
    }>) => React.ReactNode;
}> & (Readonly<{ contributionKey?: string; managedDeployment?: never }>
    | Readonly<{ contributionKey: string; managedDeployment: ProviderManagedGatewayDraft }>);

export const ProviderConnectionAuthoringScreen = React.memo(function ProviderConnectionAuthoringScreen(
    props: ProviderConnectionAuthoringScreenProps,
) {
    // The rail can replace the candidate on a retained New Provider route.
    // A different candidate starts a new draft, including its preview and save lifecycle.
    return <ProviderConnectionDraft key={props.candidateId} {...props} />;
});

function selectVisibleMachineSentenceName(machine: Machine | null): string | null {
    return machine && isMachineVisibleForSelection(machine) ? getMachineSentenceName(machine) : null;
}

function ProviderConnectionDraft(props: ProviderConnectionAuthoringScreenProps) {
    return useProviderConnectionEditor(props).render();
}

export function useProviderConnectionEditor(
    props: ProviderConnectionAuthoringScreenProps,
    presented = true,
    hosted = false,
) {
    const routePresented = useIsPresented();
    const shown = presented && routePresented;
    const router = useRouter();
    const navigation = useNavigation();
    const { theme } = useUnistyles();
    const { enabled, presentation: availabilityPresentation } = useProviderFeatureAvailability();
    // Managed gateway drafts author slots/placement, never Saved Secret credentials.
    const savedSecretCatalog = useSavedSecretCatalog(!shown || props.managedDeployment ? { scope: null } : undefined);
    const providerTarget = useProviderSettingsTarget({
        rows: props.renderManagedDeployment ? 'choices' : undefined,
        initialTarget: props.initialTarget,
    });
    const {
        machineId,
        resolveCurrentTarget,
        selectedTargetServerMatchesActiveAccount,
        accountServerId: serverId,
        accountAddressAvailable,
    } = providerTarget;
    // The page names the target machine only; key-scope to that exact Home and machine so unrelated updates do zero work.
    const targetMachineName = useServerScopedMachine(serverId, machineId, selectVisibleMachineSentenceName);
    // Route seeds belong to the selected target, whose identity exists before
    // its credential/presence resolution can admit machine execution.
    const candidateMachineId = props.managedDeployment ? null : providerTarget.connectionRouteTarget.machine?.machineId ?? null;
    const { describeProviderConnections, probeProviderDraft, accountScope: { resolution, binding } } = useProviderActionClient(serverId, accountAddressAvailable ? undefined : null);
    const addressedScope = accountAddressAvailable && resolution.kind === 'bound' ? resolution.scope : null;
    const focused = useIsFocused() && presented;
    // A preview the Machine refuses describes no Provider, so one only the Machine declares needs its list to show its form.
    const [machineListNeeded, setMachineListNeeded] = React.useState(false);
    // Built-in drafts already receive the Machine facts in their exact preview response.
    const query = useProviderConnections({ enabled: enabled && accountAddressAvailable, active: shown, machineId, serverId,
        machineConnectionChecks: !props.contributionKey || Boolean(props.managedDeployment) || machineListNeeded });
    const refreshConnections = React.useCallback(async (scope?: ProviderConnectionRefreshScope): Promise<void> => {
        await query.refresh(scope);
    }, [query.refresh]);
    const mutation = useProviderConnectionMutation({
        resolveTarget: resolveCurrentTarget,
        serverId,
        initiatingLifetime: accountAddressAvailable ? undefined : null,
        refresh: refreshConnections,
    });
    const mountedRef = useMountedRef();
    const savedEndpointEnableFailed = mutation.errorKey === SAVE_ENABLE_KEY;
    const savedEndpointEnablePending = mutation.isPending(SAVE_ENABLE_KEY);
    const connectionId = React.useRef(props.edit?.connectionId ?? `pc_${randomUUID()}`).current;
    const [draft, setDraft] = React.useState<CustomProviderDraft>(() => props.edit?.initialDraft ?? createCustomProviderDraft('openai-responses'));
    const [secretId, setSecretId] = React.useState<string | null>(null);
    const [saveInProgress, setSaveInProgress] = React.useState(false);
    const saveOperation = React.useRef<{ promise: Promise<boolean> | null; controller: AbortController } | null>(null);
    const pendingProbe = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => {
        saveOperation.current?.controller.abort();
        saveOperation.current = null;
    }, []);
    const effectiveSecretId = selectedTargetServerMatchesActiveAccount ? secretId : null;
    React.useEffect(() => {
        if (!selectedTargetServerMatchesActiveAccount) setSecretId(null);
    }, [selectedTargetServerMatchesActiveAccount]);
    const [presetOpen, setPresetOpen] = React.useState(false);
    const [probeState, setProbeState] = React.useState<'idle' | 'probing' | 'success' | 'notSupported'>('idle');
    const [probeError, setProbeError] = React.useState<ProviderErrorV1 | null>(null);
    const [localError, setLocalError] = React.useState<string | null>(null);
    const [manualModelsError, setManualModelsError] = React.useState<string | null>(null);
    const [contextWindowError, setContextWindowError] = React.useState<string | null>(null);
    const [selectedCandidateId, setSelectedCandidateId] = React.useState<string | null>(props.candidateId ?? null);
    const [contributionDisplayName, setContributionDisplayName] = React.useState<string | null>(props.displayName ?? null);
    const connectionName = contributionDisplayName?.trim() || null;
    const initialManagedDeployment = React.useRef<ProviderManagedGatewayDraft | null>(props.managedDeployment ?? null);
    const [managedDeployment, setManagedDeployment] = React.useState(initialManagedDeployment.current);
    const managed = managedDeployment !== null;
    const [authoringDescription, setAuthoringDescription] = React.useState<AuthoringDescription | null>(null);
    const [authoringPreview, setAuthoringPreview] = React.useState<DaemonProviderContributionAuthoringPreviewV1 | null>(null);
    const [authoringPreviewLoading, setAuthoringPreviewLoading] = React.useState(false);
    const [authoringPreviewError, setAuthoringPreviewError] = React.useState<ProviderErrorV1 | null>(null);
    const [authoringPreviewRefreshNonce, setAuthoringPreviewRefreshNonce] = React.useState(0);
    const [enableAfterSaving, setEnableAfterSaving] = React.useState(true);
    const [invalidField, setInvalidField] = React.useState<'name' | 'baseUrl' | 'apiKey' | null>(null);
    const nameFieldRef = React.useRef<React.ComponentRef<typeof FieldTextInput>>(null);
    const baseUrlFieldRef = React.useRef<React.ComponentRef<typeof FieldTextInput>>(null);
    const manualModelsFieldRef = React.useRef<React.ComponentRef<typeof FieldTextInput>>(null);
    const contextWindowFieldRef = React.useRef<React.ComponentRef<typeof FieldTextInput>>(null);
    const apiKeyControlRef = React.useRef<{ focus?: () => void } | null>(null);
    const ignoreUnsavedGuardRef = React.useRef(false);
    const isDirtyRef = React.useRef(false);
    const rebaselineRef = React.useRef(false);
    const probeGenerationRef = React.useRef(0);
    const authoringPreviewGenerationRef = React.useRef(0);
    const candidateContextRef = React.useRef({
        machineId: candidateMachineId,
        serverId,
        candidateId: props.candidateId ?? null,
        displayName: props.displayName ?? null,
    });
    const requestedContributionKey = props.contributionKey;
    const currentDescription = authoringDescription && authoringDescription.serverId === serverId
        && (authoringDescription.machineId === null || authoringDescription.machineId === machineId)
        ? authoringDescription.result : null;
    const contribution = requestedContributionKey
        ? (currentDescription?.available ?? query.data?.available)?.find((item) =>
            areProviderContributionKeysEqualV1(item.contributionKey, requestedContributionKey))
        : undefined;
    const configuredContribution = requestedContributionKey && managed
        ? query.data?.connections.find(row => row.contributionKey
            && areProviderContributionKeysEqualV1(row.contributionKey, requestedContributionKey))
        : undefined;
    const managedChoice = React.useMemo(() => managed && requestedContributionKey
        ? chooseProviderGatewayContributionV1(readAccountProviderDeclarations(query.declarationContext), { contributionKey: requestedContributionKey })
        : null, [managed, query.declarationContext, requestedContributionKey]);
    // `available` deliberately excludes configured contributions. An untouched interrupted row
    // still has an admitted declaration and must reach the existing atomic repair/Create owner.
    const managedReady = managedChoice?.status === 'selected' && Boolean(query.data) && !query.loading && !query.error;
    const managedFamilies = React.useMemo(() => managed && requestedContributionKey
        ? readProviderGatewayFamilyAvailability(requestedContributionKey, query.declarationContext) ?? []
        : [], [managed, query.declarationContext, requestedContributionKey]);
    const managedPurposeBindings = managedDeployment?.purposeBindingDefaults;
    // Create and leave-prompt Save preview the Account Action's binding admission.
    const managedCanCreate = React.useMemo(() => {
        if (!managedReady || !requestedContributionKey) return false;
        const implementationIdentity = parseProviderContributionIdentityV1(requestedContributionKey)?.identity;
        const definition = readAccountProviderDeclaration(requestedContributionKey, query.declarationContext)?.definition;
        if (!implementationIdentity || !definition?.managedRuntime) return false;
        const managedRuntime = resolveProviderManagedRuntimeFromContributionV1({
            implementationIdentity, definition: { ...definition, managedRuntime: definition.managedRuntime },
        });
        const bindings = resolveManagedPurposeBindingIntentsV1({ purposeBindingDefaults: managedPurposeBindings }, {
            implementationIdentity, managedRuntime,
        });
        return bindings !== null && bindings !== 'unbound';
    }, [managedPurposeBindings, managedReady, query.declarationContext, requestedContributionKey]);
    const managedPurposes = React.useMemo(() => managed && requestedContributionKey
        ? readProviderGatewayContributionPurposesV1(requestedContributionKey, readAccountProviderDeclarations(query.declarationContext)) ?? []
        : [], [managed, query.declarationContext, requestedContributionKey]);
    const contributionEndpointTemplates = contribution?.endpointTemplates ?? EMPTY_ENDPOINT_TEMPLATES;
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const managedModelRoles = React.useMemo(() => managed
        ? readProviderGatewayModelRoles(query.declarationContext, localizePluginText) : [], [managed, query.declarationContext, localizePluginText]);
    const contributionPluginId = props.contributionKey
        ? parseProviderContributionIdentityV1(props.contributionKey)?.identity.pluginId ?? props.contributionKey
        : '';
    const endpointDraft = useProviderEndpointDraft(contributionEndpointTemplates);
    const contributionEndpointValues = endpointDraft.values;
    const contributionEndpointPublicHeaders = endpointDraft.publicHeaders;
    const contributionEndpointOverrides = endpointDraft.overrides;
    const endpointEditPending = endpointDraft.unsettledBaseUrls.size > 0;
    const invalidContributionEndpoints = React.useMemo(() => new Set(contributionEndpointOverrides
        .filter(({ baseUrl }) => baseUrl !== undefined && isInvalidEnteredProviderAddress(baseUrl))
        .map(({ endpointTemplateId }) => endpointTemplateId)), [contributionEndpointOverrides]);
    const invalidCustomEndpoints = React.useMemo(() => new Set(draft.advanced ? draft.endpoints
        .filter(({ enabled, baseUrl }) => enabled && isInvalidEnteredProviderAddress(baseUrl))
        .map(({ protocol }) => protocol) : []), [draft.advanced, draft.endpoints]);
    const customBaseUrlInvalid = !draft.advanced && isInvalidEnteredProviderAddress(draft.baseUrl);
    const invalidAddress = invalidContributionEndpoints.size > 0 || invalidCustomEndpoints.size > 0 || customBaseUrlInvalid;
    const contributionEndpointOverridesKey = JSON.stringify(contributionEndpointOverrides);
    const draftRequiresApiKey = draft.requiresApiKey;
    const draftHasProbe = draft.advanced
        ? draft.endpoints.some((endpoint) => endpoint.enabled && customProviderAdvancedEndpointHasProbe(endpoint))
        : draft.catalog === 'probe';
    const selectedSecretObservation = React.useMemo(() => {
        if (!draftRequiresApiKey || effectiveSecretId === null) return null;
        const selected = savedSecretCatalog.resolveReference(effectiveSecretId);
        const identity = {
            recordFingerprint: selected.fingerprint,
            materialStatus: selected.entry?.materialStatus ?? null,
        };
        if (selected.status !== 'ready' || !selected.entry) {
            return { ...identity, status: 'missing' as const };
        }
        return {
            ...identity,
            status: 'present' as const,
            name: selected.entry.name,
        };
    }, [draftRequiresApiKey, effectiveSecretId, savedSecretCatalog.resolveReference]);
    // Unsaved work is the draft itself. The target machine is a persisted
    // Machine Administration preference that survives navigation and is
    // restored on return, and it can be initialized automatically from a sole
    // verified candidate after the first render — including it here would mark
    // a pristine form dirty and prompt for changes the user never made.
    const authoringStateKey = buildAuthoringStateKey({
        draft, secretId: effectiveSecretId, enableAfterSaving,
        selectedCandidateId, contributionDisplayName,
        contributionEndpointValues, contributionEndpointPublicHeaders,
        managedDeployment,
    });
    const probeObservationKey = JSON.stringify({
        machineId,
        draft: draftProbeObservationFacts(draft),
        savedSecretId: draftRequiresApiKey ? effectiveSecretId : null,
        // Local material can be withdrawn during revalidation without changing
        // the Secret admitted by the daemon. Only its catalog identity is input.
        selectedSecretObservation: selectedSecretObservation ? {
            recordFingerprint: selectedSecretObservation.recordFingerprint,
            materialStatus: selectedSecretObservation.materialStatus,
        } : null,
    });
    const initialAuthoringStateKeyRef = React.useRef(authoringStateKey);
    if (rebaselineRef.current) {
        rebaselineRef.current = false;
        initialAuthoringStateKeyRef.current = authoringStateKey;
    }
    isDirtyRef.current = authoringStateKey !== initialAuthoringStateKeyRef.current;

    // Everything this form holds is Account-derived authoring state: the draft
    // and its secret/config buffers, validation and probe truth, the candidate
    // and preview the Account's daemon produced, and the pristine baseline the
    // unsaved-changes guard compares against. The incumbent Account lifetime
    // retires all of it when Account A hands this route to Account B, while the
    // same Account keeps full route continuity. Dispatch-time fencing is owned
    // independently by the target resolver, so a buffer captured under A can
    // reach neither this screen's state nor B's daemon.
    const discardAuthoringDraft = React.useCallback(() => {
        const freshDraft = props.edit?.initialDraft ?? createCustomProviderDraft('openai-responses');
        const resetCandidateContext = candidateContextRef.current.machineId === candidateMachineId
            && candidateContextRef.current.serverId === serverId
            ? candidateContextRef.current
            : { machineId: candidateMachineId, serverId, candidateId: null, displayName: null };
        const resetStateKey = buildAuthoringStateKey({
            draft: freshDraft,
            secretId: null,
            enableAfterSaving: true,
            selectedCandidateId: resetCandidateContext.candidateId,
            contributionDisplayName: resetCandidateContext.displayName,
            contributionEndpointValues: {},
            managedDeployment: initialManagedDeployment.current,
        });
        setDraft(freshDraft);
        setSecretId(null);
        saveOperation.current?.controller.abort();
        saveOperation.current = null;
        setSaveInProgress(false);
        setPresetOpen(false);
        setProbeState('idle');
        setProbeError(null);
        setLocalError(null);
        setManualModelsError(null);
        setContextWindowError(null);
        setInvalidField(null);
        setSelectedCandidateId(resetCandidateContext.candidateId);
        setContributionDisplayName(resetCandidateContext.displayName);
        setManagedDeployment(initialManagedDeployment.current);
        endpointDraft.reset();
        setAuthoringDescription(null);
        setAuthoringPreview(null);
        setAuthoringPreviewLoading(false);
        setAuthoringPreviewError(null);
        setEnableAfterSaving(true);
        setAuthoringPreviewRefreshNonce(0);
        // Fence queued probe/preview continuations from the retired Account.
        probeGenerationRef.current += 1;
        authoringPreviewGenerationRef.current += 1;
        mutation.clearError();
        ignoreUnsavedGuardRef.current = false;
        isDirtyRef.current = false;
        candidateContextRef.current = resetCandidateContext;
        // The reset form is pristine again, so the guard must not claim
        // unsaved Account A work on Account B's behalf.
        initialAuthoringStateKeyRef.current = resetStateKey;
    }, [candidateMachineId, endpointDraft.reset, mutation.clearError, props.edit, serverId]);
    const discardAccountScopedAuthoringState = React.useCallback(() => {
        // Discovery defaults came from the retiring Account, even when its
        // successor restores the same server and machine identifiers.
        candidateContextRef.current = { machineId: candidateMachineId, serverId, candidateId: null, displayName: null };
        // Serves and Runs on were selected under the retiring Account. The new
        // Account may author a gateway, but never inherits those targets.
        if (initialManagedDeployment.current) initialManagedDeployment.current = { kind: 'managedLocal', purposeBindingDefaults: {} };
        discardAuthoringDraft();
    }, [candidateMachineId, discardAuthoringDraft, serverId]);
    // One incumbent lifetime owns both synchronous form retirement and every
    // callback fence; there is no Provider-local Account epoch.
    const accountLifetime = useRetireProviderStateOnAccountChange(discardAccountScopedAuthoringState, addressedScope);
    const accountStillCurrent = React.useCallback(
        () => accountLifetime?.isCurrent() ?? true, [accountLifetime]);
    React.useEffect(() => {
        probeGenerationRef.current += 1;
        pendingProbe.current?.abort();
        pendingProbe.current = null;
        setProbeState('idle');
        setProbeError(null);
        return () => {
            probeGenerationRef.current += 1;
            pendingProbe.current?.abort();
            pendingProbe.current = null;
        };
    }, [focused, probeObservationKey, serverId]);

    React.useEffect(() => {
        if (candidateContextRef.current.machineId === candidateMachineId && candidateContextRef.current.serverId === serverId) return;
        candidateContextRef.current = { machineId: candidateMachineId, serverId, candidateId: null, displayName: null };
        // Discovery route seeds belong to the old machine. Retiring them from
        // a pristine (including just-discarded) form is not a user edit.
        if (!isDirtyRef.current) {
            initialAuthoringStateKeyRef.current = buildAuthoringStateKey({
                draft, secretId: effectiveSecretId, enableAfterSaving,
                selectedCandidateId: null, contributionDisplayName: null,
                contributionEndpointValues,
                contributionEndpointPublicHeaders,
                managedDeployment,
            });
        }
        setSelectedCandidateId(null);
        setContributionDisplayName(null);
    }, [candidateMachineId, contributionEndpointPublicHeaders, contributionEndpointValues, draft, effectiveSecretId, enableAfterSaving, managedDeployment, serverId]);

    // Account previews see only bundled declarations. A Machine may supply a different
    // definition under the same key, which Create will use for its review fingerprint.
    const bundledDefinition = React.useMemo(() => requestedContributionKey && !managed
        ? readAccountProviderDeclaration(requestedContributionKey, { kind: 'account' })?.definition
        : undefined, [managed, requestedContributionKey]);
    const previewDefinition = React.useMemo(() => {
        if (!requestedContributionKey || managed || !query.declarationContext.projection) return bundledDefinition;
        return retainIfEqual(bundledDefinition, readAccountProviderDeclaration(requestedContributionKey, query.declarationContext)?.definition);
    }, [bundledDefinition, managed, query.declarationContext, requestedContributionKey]);

    const previewRequiresMachine = !bundledDefinition || previewDefinition !== bundledDefinition
        || isProviderContributionAuthoringMachineRequiredV1({
            definition: previewDefinition, selectedCandidateId, endpointOverrides: contributionEndpointOverrides,
        });
    // The selection only belongs to the identity of a preview addressed to that Machine.
    const previewMachineId = previewRequiresMachine ? machineId : null;

    // Preview identity depends on default versus named role; save reads the current name text.
    React.useEffect(() => {
        const generation = authoringPreviewGenerationRef.current + 1;
        authoringPreviewGenerationRef.current = generation;
        if (!shown) {
            setAuthoringPreviewLoading(false);
            return;
        }
        if (!accountStillCurrent() || !enabled || !props.contributionKey || managed || invalidAddress) {
            // The described fields stay while an address among them is being corrected.
            if (!invalidAddress) setAuthoringDescription(null);
            setAuthoringPreview(null);
            setAuthoringPreviewError(null);
            setAuthoringPreviewLoading(false);
            return;
        }
        setAuthoringPreview(null);
        setAuthoringPreviewError(null);
        setAuthoringPreviewLoading(true);
        const controller = new AbortController();
        const previewTarget = previewMachineId ? { machineId: previewMachineId } : {};
        void describeProviderConnections({
            ...previewTarget,
            serverId,
            authoringPreview: {
                connectionId,
                contributionKey: props.contributionKey,
                displayName: connectionName,
                selectedCandidateId,
                endpointOverrides: contributionEndpointOverrides,
            },
        }, { signal: controller.signal }).then((result) => {
            if (!accountStillCurrent() || authoringPreviewGenerationRef.current !== generation) return;
            setAuthoringPreviewLoading(false);
            if (result.status === 'error') {
                setAuthoringPreviewError(result.error);
                if (!bundledDefinition) setMachineListNeeded(true);
                return;
            }
            setAuthoringDescription({ serverId, machineId: previewMachineId, result });
            if (!result.authoringPreview) {
                setAuthoringPreviewError(createProviderErrorV1('provider_endpoint_unavailable', {
                    connectionId, ...previewTarget,
                }));
                return;
            }
            setAuthoringPreview(result.authoringPreview);
        }).catch((caught) => {
            if (!accountStillCurrent() || authoringPreviewGenerationRef.current !== generation) return;
            setAuthoringPreviewLoading(false);
            setAuthoringPreviewError(providerErrorFromRpcFailure(caught, { connectionId, ...previewTarget }));
        });
        return () => {
            authoringPreviewGenerationRef.current += 1;
            controller.abort();
        };
    }, [accountLifetime, accountStillCurrent, describeProviderConnections, authoringPreviewRefreshNonce, bundledDefinition, connectionId, connectionName === null, contributionEndpointOverridesKey, enabled, shown, invalidAddress, managed, previewDefinition, previewMachineId, props.contributionKey, selectedCandidateId, serverId]);
    const retryAuthoringPreview = React.useCallback(async (): Promise<void> => {
        if (!accountStillCurrent()) return;
        setAuthoringPreviewRefreshNonce((current) => current + 1);
    }, [accountStillCurrent]);

    const pickSecret = React.useCallback(() => {
        if (!accountStillCurrent() || !selectedTargetServerMatchesActiveAccount) return;
        void presentConnectSheet({ intent: 'link', service: { kind: 'key', keyKind: 'apiKey', suggestedName: connectionName || contribution?.name || draft.name.trim() || t('settingsProviders.authoring.apiKey') }, scope: addressedScope, ...(props.contributionKey ? { bindingTarget: { kind: 'provider', contributionKey: props.contributionKey, slot: 'apiKey' } } : {}), ...(secretId ? { current: secretId } : {}) }).then(result => {
            if (result.kind === 'dismissed' || !accountStillCurrent()) return;
            setSecretId(result.secretRef);
            setInvalidField((current) => current === 'apiKey' ? null : current);
            setLocalError((current) => current === 'provider_secret_missing' ? null : current);
        });
    }, [accountStillCurrent, addressedScope, contribution?.name, connectionName, draft.name, props.contributionKey, secretId, selectedTargetServerMatchesActiveAccount]);

    const reviewConnectionDraft = React.useCallback(() => {
        if (!accountStillCurrent()) return;
        mutation.clearError();
        setLocalError(null);
        setProbeError(null);
        baseUrlFieldRef.current?.focus();
    }, [accountStillCurrent, mutation.clearError]);

    const openSavedConnection = React.useCallback((savedConnectionId: string) => {
        if (!accountStillCurrent()) return;
        isDirtyRef.current = false;
        ignoreUnsavedGuardRef.current = true;
        if (!props.edit && props.onCreated) props.onCreated(savedConnectionId, serverId);
        else router.replace(providerConnectionDetailRoute(savedConnectionId, {
            ...providerTarget.connectionRouteTarget,
            connected: !props.edit && Boolean(props.contributionKey),
        }) as never);
    }, [accountStillCurrent, props.contributionKey, props.edit, props.onCreated, providerTarget.connectionRouteTarget, router, serverId]);
    const reviewCurrentState = React.useCallback(() => {
        if (mutation.error?.connectionId) openSavedConnection(mutation.error.connectionId);
    }, [mutation.error, openSavedConnection]);

    const canValidateDraft = React.useCallback(() => accountStillCurrent() && !endpointEditPending, [accountStillCurrent, endpointEditPending]);
    const validateDraft = React.useCallback((reportErrors: boolean) => {
        if (invalidAddress) return null;
        const previewCredential = managed ? null : authoringPreview?.credential ?? contribution?.credential ?? null;
        const contributionSecretId = effectiveSecretId;
        const manualModels = parseProviderManualModelInput(draft.manualModelsText);
        let contextWindowTokens: number | undefined;
        let template: ReturnType<typeof buildCustomProviderTemplate> | null = null;
        if (props.contributionKey) {
            if (managed ? !managedCanCreate : authoringPreview?.status !== 'resolved') return null;
            if (previewCredential?.required && !contributionSecretId) {
                if (reportErrors) {
                    setLocalError('provider_secret_missing');
                }
                return null;
            }
        } else {
            if (!draft.name.trim()) {
                if (reportErrors) {
                    setInvalidField('name');
                    setLocalError('provider_connection_invalid');
                    nameFieldRef.current?.focus();
                }
                return null;
            }
            if (!draft.advanced && !draft.baseUrl.trim()) {
                if (reportErrors) {
                    setInvalidField('baseUrl');
                    setLocalError('provider_connection_invalid');
                    baseUrlFieldRef.current?.focus();
                }
                return null;
            }
            if (manualModels.rejected.length > 0) {
                if (reportErrors) {
                    setManualModelsError(t('settingsProviders.models.invalidModelIds', {
                        ids: manualModels.rejected.map(entry => entry.value).join(', '),
                    }));
                    manualModelsFieldRef.current?.focus();
                }
                return null;
            }
            if (!props.edit) {
                const contextWindow = parseProviderModelContextWindow(draft.manualContextWindowText);
                if (!contextWindow.success) {
                    if (reportErrors) {
                        setContextWindowError(t('settingsProviders.models.outputAllowanceInvalid'));
                        contextWindowFieldRef.current?.focus();
                    }
                    return null;
                }
                contextWindowTokens = contextWindow.data;
            }
            try { template = buildCustomProviderTemplate(draft); }
            catch {
                if (reportErrors) {
                    setLocalError('provider_connection_invalid');
                }
                return null;
            }
            if (draftRequiresApiKey && !contributionSecretId && !props.edit) {
                if (reportErrors) {
                    setInvalidField('apiKey');
                    setLocalError('provider_secret_missing');
                    apiKeyControlRef.current?.focus?.();
                }
                return null;
            }
        }
        return { contributionSecretId, contextWindowTokens, manualModels, template };
    }, [authoringPreview, contribution?.credential, draft, draftRequiresApiKey, effectiveSecretId, invalidAddress, managed, managedCanCreate, props.contributionKey, props.edit]);
    const saveBlocked = savedEndpointEnableFailed || savedEndpointEnablePending;
    const canSave = React.useCallback(() => !saveBlocked && canValidateDraft() && validateDraft(false) !== null,
        [canValidateDraft, saveBlocked, validateDraft]);

    const executeSave = React.useCallback(async (signal: AbortSignal): Promise<boolean> => {
        if (!canValidateDraft() || signal.aborted) return false;
        probeGenerationRef.current += 1;
        pendingProbe.current?.abort();
        pendingProbe.current = null;
        setProbeState('idle');
        setProbeError(null);
        setLocalError(null);
        setManualModelsError(null);
        setContextWindowError(null);
        setInvalidField(null);
        const validated = validateDraft(true);
        if (!validated) return false;
        const { contributionSecretId, contextWindowTokens, manualModels, template } = validated;
        try {
            if (props.edit) {
                // The connection's own update owner: same identity, its bindings and manual models kept.
                const result = await mutation.updateCustomTemplate({
                    connectionId,
                    expectedRevision: props.edit.expectedRevision,
                    template: template!,
                    ...(template!.name !== props.edit.initialDraft.name ? { displayName: template!.name } : {}),
                }, 'save');
                if (!accountStillCurrent() || signal.aborted || result?.status !== 'success' || result.action !== 'update') return false;
                return await turnOnWhereLocalAddressCounts({
                    run: mutation.run,
                    machineId: candidateMachineId,
                    saved: result.connection,
                    previousAddresses: draftAddresses(props.edit.initialDraft),
                    key: SAVE_ENABLE_KEY,
                    onSuccess: () => {
                        if (mountedRef.current && !signal.aborted) openSavedConnection(connectionId);
                    },
                });
            }
            let savedConnectionId: string | null;
            if (managedDeployment && managedChoice?.status === 'selected') {
                savedConnectionId = await createProviderGateway({ run: mutation.run, contribution: managedChoice.contribution,
                    connectionId, machineId, displayName: connectionName, configuration: managedDeployment, key: 'save' });
            } else {
                const request = props.contributionKey ? (() => {
                    if (authoringPreview?.status !== 'resolved') return null;
                    return {
                        action: 'createContribution' as const,
                        ...(machineId ? { machineId } : {}), connectionId, contributionKey: props.contributionKey,
                        // One step (PA1): a provider someone just connected is simply on.
                        displayName: connectionName, savedSecretId: contributionSecretId, enable: true,
                        authoringReview: {
                            candidateId: authoringPreview.candidateId,
                            fingerprint: authoringPreview.fingerprint,
                            revision: authoringPreview.revision,
                            endpointOverrides: contributionEndpointOverrides,
                        },
                    };
                })() : {
                    action: 'createCustom' as const,
                    ...(machineId ? { machineId } : {}), connectionId, template: template!,
                    manualModels: manualModels.accepted.map((id) => ({
                        id,
                        ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
                        ...(draft.manualReasoningEffortLevels.length > 0
                            ? { reasoningEffortLevels: [...draft.manualReasoningEffortLevels] } : {}),
                    })),
                    savedSecretId: draftRequiresApiKey ? contributionSecretId : null, enable: enableAfterSaving,
                };
                if (!request) return false;
                const result = await mutation.run(request, 'save');
                savedConnectionId = result?.status === 'success' && 'connection' in result ? result.connection.connectionId : null;
            }
            if (accountStillCurrent() && !signal.aborted && savedConnectionId) {
                openSavedConnection(savedConnectionId);
                return true;
            }
        } catch {
            if (accountStillCurrent() && !signal.aborted) setLocalError('provider_connection_invalid');
        }
        return false;
    }, [accountStillCurrent, authoringPreview, canValidateDraft, candidateMachineId, connectionId, connectionName, contributionEndpointOverrides, draft.manualReasoningEffortLevels, draftRequiresApiKey, enableAfterSaving, machineId, managedChoice, managedDeployment, mountedRef, mutation, openSavedConnection, props.contributionKey, props.edit, validateDraft]);
    const save = React.useCallback((): Promise<boolean> => {
        if (!accountStillCurrent()) return Promise.resolve(false);
        if (saveOperation.current?.promise) return saveOperation.current.promise;
        if (saveBlocked) return Promise.resolve(false);
        const operation = { promise: null as Promise<boolean> | null, controller: new AbortController() };
        saveOperation.current = operation;
        setSaveInProgress(true);
        operation.promise = executeSave(operation.controller.signal).finally(() => {
            if (saveOperation.current !== operation) return;
            saveOperation.current = null;
            setSaveInProgress(false);
        });
        return operation.promise;
    }, [accountStillCurrent, executeSave, saveBlocked]);

    const chooseAuthoringCandidate = React.useCallback((candidateId: string) => {
        const candidate = currentDescription?.discoveryCandidates.find((entry) => entry.candidateId === candidateId);
        if (!accountStillCurrent()) return;
        let displayName = contributionDisplayName;
        if (candidate?.connection.status === 'requires_named_connection' && connectionName === null) {
            displayName = t('settingsProviders.local.defaultConnectionName', {
                provider: candidate.providerName,
            });
        }
        setContributionDisplayName(displayName);
        setSelectedCandidateId(candidateId);
    }, [accountStillCurrent, connectionName, contributionDisplayName, currentDescription?.discoveryCandidates]);

    const testDraft = React.useCallback(async () => {
        // Re-resolve immediately before the probe so a draft is never tested
        // against a machine the selection has since moved away from.
        if (!focused || !accountStillCurrent()) return;
        const target = resolveCurrentTarget();
        if (!machineId || props.contributionKey || !target || target.machineId !== machineId) return;
        const generation = ++probeGenerationRef.current;
        pendingProbe.current?.abort();
        const controller = new AbortController();
        pendingProbe.current = controller;
        setProbeState('probing');
        setProbeError(null);
        setLocalError(null);
        let template: ReturnType<typeof buildCustomProviderTemplate>;
        try {
            template = buildCustomProviderTemplate(draft);
        } catch {
            setProbeState('idle');
            setProbeError(createProviderErrorV1('provider_connection_invalid', {
                connectionId,
                machineId,
            }));
            return;
        }
        try {
            const result = await probeProviderDraft({
                machineId: target.machineId,
                serverId: target.serverId,
                draftConnectionId: connectionId,
                template,
                savedSecretId: draftRequiresApiKey ? effectiveSecretId : null,
            }, { signal: controller.signal });
            if (!accountStillCurrent() || probeGenerationRef.current !== generation) return;
            if (result.status === 'error') {
                setProbeState('idle');
                setProbeError(result.error);
            } else {
                setProbeState(result.status === 'success' ? 'success' : 'notSupported');
            }
        } catch (caught) {
            if (!accountStillCurrent() || probeGenerationRef.current !== generation) return;
            setProbeState('idle');
            setProbeError(providerErrorFromRpcFailure(caught, {
                connectionId,
                machineId,
            }));
        } finally {
            if (pendingProbe.current === controller) pendingProbe.current = null;
        }
    }, [accountStillCurrent, focused, probeProviderDraft, connectionId, draft, draftRequiresApiKey, effectiveSecretId, machineId, props.contributionKey, resolveCurrentTarget]);

    const requestUnsavedChangesDecision = React.useCallback(async () => {
        if (!accountStillCurrent()) return 'keepEditing' as const;
        const decision = await promptUnsavedChangesAlert((title, message, buttons) => {
            if (accountStillCurrent()) Modal.alert(title, message, buttons);
        }, {
            title: t('common.discardChanges'),
            message: t('settingsProviders.authoring.unsavedDescription'),
            discardText: t('common.discard'),
            ...(canSave() ? { saveText: t('common.save') } : {}),
            keepEditingText: t('common.keepEditing'),
        });
        return accountStillCurrent() ? decision : 'keepEditing';
    }, [accountStillCurrent, canSave]);
    const continueNavigation = React.useCallback((action: unknown) => {
        if (!accountStillCurrent()) return;
        if (action) (navigation as { dispatch?: (value: unknown) => void } | null)?.dispatch?.(action);
    }, [accountStillCurrent, navigation]);

    useUnsavedChangesBeforeRemoveGuard({
        enabled: !hosted,
        ignoreRef: ignoreUnsavedGuardRef,
        isDirty: isDirtyRef.current,
        isDirtyRef,
        requestDecision: requestUnsavedChangesDecision,
        onDiscard: discardAuthoringDraft,
        onSave: save,
        continueOnSave: false,
        onContinue: continueNavigation,
        tag: 'ProviderConnectionAuthoringScreen.beforeRemove',
    });
    const presets = React.useMemo<readonly DropdownMenuItem[]>(() => CUSTOM_PROTOCOLS.map((id) => ({
        id,
        title: t(`settingsProviders.authoring.protocol.${id}.title`),
        subtitle: t(`settingsProviders.authoring.protocol.${id}.description`),
    })), []);
    const leaveDraft = React.useCallback(() => {
        if (!accountStillCurrent()) return;
        // The page's or the dialog's own guard asks first and clears the draft on Discard.
        const result = runGuardedNavigation(() => {
            if (props.onDiscard) props.onDiscard();
            else router.dismissTo('/(app)/settings/providers' as never);
        });
        if (result !== true) fireAndForget(result, { tag: 'ProviderConnectionAuthoringScreen.discard' });
    }, [accountStillCurrent, props.onDiscard, router]);
    // While Connect or Save waits for its approval the page says so and reopens that approval; the
    // request's continuation then lands on the saved provider.
    const pendingApprovalHref = mutation.pendingApproval?.href;
    const pendingApproval = React.useMemo(() => pendingApprovalHref ? {
        onOpen: () => router.pushRetainingCurrent(pendingApprovalHref as never),
    } : null, [pendingApprovalHref, router]);
    // The collection's draft row shows the name being written here.
    const { publish: publishProviderDraftTitle } = useCollectionDraftTitle();
    const draftTitle = props.contributionKey
        ? contributionDisplayName ?? contribution?.name ?? ''
        : draft.name;
    React.useEffect(() => {
        // Only a new provider has a draft row in the rail; an edited one keeps its saved row.
        if (!hosted) publishProviderDraftTitle(props.edit ? '' : draftTitle);
    }, [draftTitle, hosted, props.edit, publishProviderDraftTitle]);
    React.useEffect(() => hosted ? undefined : () => publishProviderDraftTitle(''), [hosted, publishProviderDraftTitle]);
    const retryMutation = React.useCallback(async (): Promise<void> => {
        if (!accountStillCurrent() || !mutation.retry) return;
        if (savedEndpointEnableFailed) await mutation.retry();
        else await save();
    }, [accountStillCurrent, mutation.retry, save, savedEndpointEnableFailed]);

    return { dirtyRef: isDirtyRef, discard: discardAuthoringDraft, canSave, save, render };

    function render() {
    // A custom endpoint is tested on one computer before it is saved; its editor keeps that scope.
    const contextBar = (
        <MachineAdministrationContextBar
            label={t('settingsProvidersCollection.machineScopeLabel')}
            // Choosing where to test this draft edits a field; it does not leave the editor.
            selection={{ ...providerTarget.selection, changeIntent: 'draft' }}
            testIDPrefix="settings.providers.administration.target"
        />
    );
    if (availabilityPresentation) {
        return (
            <ItemList>
                <ItemGroup><ProviderFeatureAvailabilityNotice presentation={availabilityPresentation} /></ItemGroup>
            </ItemList>
        );
    }

    // An incomplete pristine draft is expected while choosing endpoints. Only
    // preview validation waits for an edit; transport/authentication failures,
    // submitted mutations and explicit Test failures keep their own lifecycle.
    const visibleAuthoringPreviewError = authoringPreviewError?.code === 'provider_connection_invalid' && !isDirtyRef.current
        ? null
        : authoringPreviewError;
    const displayError = mutation.error ?? visibleAuthoringPreviewError ?? localError;
    const displayErrorRetry = mutation.error
        ? (mutation.retry ? retryMutation : undefined)
        : visibleAuthoringPreviewError
            ? retryAuthoringPreview
            : undefined;
    const localEndpoint = localEndpointHint(draft);
    const currentMachineName = targetMachineName ?? machineId ?? '';

    // The catalog entry is still arriving: reserve the page rather than draw a generic form.
    if (props.contributionKey && !contribution && !query.data && !query.error) {
        return (
            <ItemList testID="settings-provider-authoring-loading">
                <ItemGroup><Item mode="info" loading title={t('common.loading')} /></ItemGroup>
            </ItemList>
        );
    }

    if (props.contributionKey) {
        const previewCredential = managed ? null : authoringPreview?.credential ?? contribution?.credential ?? null;
        return (
            <BuiltInProviderAuthoringView
                nameField={(
                    <ProviderFieldRow
                        ref={nameFieldRef}
                        testID="settings-provider-authoring-name"
                        title={t('settingsProviders.authoring.name')}
                        optional
                        placeholder={contribution?.name ?? t('settingsProviders.authoring.namePlaceholder')}
                        value={contributionDisplayName ?? ''}
                        editable={!mutation.isPending('save')}
                        onChangeText={(name) => {
                            if (accountStillCurrent()) setContributionDisplayName(name);
                        }}
                    />
                )}
                gatewayDraft={managedDeployment ? {
                    // The draft is called what its row in the column says, the name it will be saved under.
                    title: connectionName || t('settingsProvidersCollection.gateway.mainGatewayName'),
                    ready: managedCanCreate,
                    // While the families load, Create waits without a reason; the reason is for a loaded draft.
                    ...(managedReady && !managedCanCreate ? { blockedReason: t('settingsProvidersCollection.gateway.createNeedsAccount') } : {}),
                    fields: props.renderManagedDeployment?.({ binding: accountAddressAvailable ? binding : null, deployment: managedDeployment,
                        declarations: managedPurposes, families: managedFamilies, modelRoles: managedModelRoles, machines: providerTarget.machineRows,
                        disabled: saveInProgress || !managedReady, onChange: next => {
                            if (accountStillCurrent()) setManagedDeployment(next);
                        }, onPreselect: next => {
                            if (!accountStillCurrent()) return;
                            // An untouched draft starts with it, and Discard keeps it; after an edit it is one more edit.
                            if (!isDirtyRef.current) {
                                initialManagedDeployment.current = next;
                                rebaselineRef.current = true;
                            }
                            setManagedDeployment(next);
                        } }),
                } : undefined}
                machineId={machineId}
                currentMachineName={currentMachineName}
                providerName={contribution?.name ?? configuredContribution?.providerName ?? null}
                icon={contribution?.icon ?? configuredContribution?.icon ?? null}
                contributionKey={props.contributionKey}
                provenance={contribution?.provenance ?? (configuredContribution?.provenance === 'custom'
                    ? null : configuredContribution?.provenance ?? null)}

                keyUrl={contribution?.credential?.keyUrl}
                websiteUrl={contribution?.websiteUrl}
                previewCredential={previewCredential}
                endpointTemplates={managed ? [] : contributionEndpointTemplates}
                endpointValues={contributionEndpointValues}
                invalidEndpointIds={invalidContributionEndpoints}
                endpointPublicHeaders={contributionEndpointPublicHeaders}
                secretSelected={selectedSecretObservation?.status === 'present'}
                selectedSecretName={selectedSecretObservation?.status === 'present' ? selectedSecretObservation.name : null}
                savedSecretSelectionEnabled={selectedTargetServerMatchesActiveAccount}
                preview={endpointEditPending || invalidAddress ? null : authoringPreview}
                previewLoading={authoringPreviewLoading}
                savePending={saveInProgress}
                pendingApproval={pendingApproval}
                error={displayError}
                errorRetry={displayErrorRetry}
                onReviewCurrentState={reviewCurrentState}
                secondaryTextColor={theme.colors.text.secondary}
                warningColor={theme.colors.state.warning.foreground}
                onPickSecret={pickSecret}
                onChooseCandidate={(candidateId) => { void chooseAuthoringCandidate(candidateId); }}
                onEndpointChange={(endpointTemplateId, baseUrl) => {
                    if (!accountStillCurrent()) return;
                    endpointDraft.setBaseUrl(endpointTemplateId, baseUrl);
                }}
                onEndpointBlur={endpointTemplateId => {
                    if (!accountStillCurrent() || !endpointDraft.unsettledBaseUrls.has(endpointTemplateId)) return;
                    setSelectedCandidateId(null);
                    endpointDraft.settleBaseUrl(endpointTemplateId);
                }}
                localizeText={(value) => localizePluginText(contributionPluginId, value)}
                onEndpointPublicHeadersChange={(endpointTemplateId, publicHeaders) => {
                    if (!accountStillCurrent()) return;
                    setSelectedCandidateId(null);
                    endpointDraft.setPublicHeaders(endpointTemplateId, publicHeaders);
                }}
                onSave={() => { void save(); }}

                onDiscard={leaveDraft}
            />
        );
    }

    return (
        <CustomProviderAuthoringView
            // Editing changes the Account's connection; a computer matters only when its address becomes local (D11).
            contextBar={!props.fixedTarget && (!props.edit || props.edit.onForAllMachines && localEndpoint && !localEndpointHint(props.edit.initialDraft)) ? contextBar : undefined}
            model={{
                machineId,
                currentMachineName,
                draft,
                presets,
                presetOpen,
                invalidField,
                baseUrlInvalid: customBaseUrlInvalid,
                invalidEndpointProtocols: invalidCustomEndpoints,
                localEndpoint,
                enableAfterSaving,
                editing: props.edit !== undefined,
                secretSelected: selectedSecretObservation?.status === 'present',
                selectedSecretName: selectedSecretObservation?.status === 'present' ? selectedSecretObservation.name : null,
                savedSecretSelectionEnabled: selectedTargetServerMatchesActiveAccount,
                manualModelsError,
                contextWindowError,
                draftHasProbe,
                probeState,
                savePending: saveInProgress || savedEndpointEnablePending,
                savedEndpointEnableFailed,
                savedEndpointEnablePending,
                pendingApproval,
                error: displayError,
                errorRetry: displayErrorRetry,
                probeError,
                secondaryTextColor: theme.colors.text.secondary,
                nameFieldRef,
                baseUrlFieldRef,
                manualModelsFieldRef,
                contextWindowFieldRef,
                apiKeyControlRef,
            }}
            actions={{
                onPresetOpenChange: (open) => {
                    if (accountStillCurrent()) setPresetOpen(open);
                },
                onPresetSelect: (preset) => {
                    if (!accountStillCurrent()) return;
                    if (CUSTOM_PROTOCOLS.includes(preset as CustomProviderPreset)) {
                        setDraft((current) => updateCustomProviderDraftPreset(current, preset as CustomProviderPreset));
                    }
                },
                onDraftChange: (nextDraft) => {
                    if (accountStillCurrent()) setDraft(nextDraft);
                },
                onNameChange: (name) => {
                    if (!accountStillCurrent()) return;
                    setInvalidField((current) => current === 'name' ? null : current);
                    setDraft((current) => ({ ...current, name }));
                },
                onBaseUrlChange: (baseUrl) => {
                    if (!accountStillCurrent()) return;
                    setInvalidField((current) => current === 'baseUrl' ? null : current);
                    setDraft((current) => ({ ...current, baseUrl }));
                },
                onManualModelsChange: (manualModelsText) => {
                    if (!accountStillCurrent()) return;
                    setManualModelsError(null);
                    setDraft((current) => ({ ...current, manualModelsText }));
                },
                onContextWindowChange: (manualContextWindowText) => {
                    if (!accountStillCurrent()) return;
                    setContextWindowError(null);
                    setDraft((current) => ({ ...current, manualContextWindowText }));
                },
                onEnableAfterSavingChange: (enable) => {
                    if (accountStillCurrent()) setEnableAfterSaving(enable);
                },
                onPickSecret: pickSecret,
                onReviewConnection: savedEndpointEnableFailed ? () => openSavedConnection(connectionId) : reviewConnectionDraft,
                onReviewCurrentState: reviewCurrentState,
                onTest: () => { void testDraft(); },
                onSave: () => { void save(); },
                onDiscard: leaveDraft,
            }}
        />
    );
    }
}

/**
 * A saved custom connection reopened in the custom editor (F08), from its detail page. The editor is
 * captured once, from the revision it was read at; a connection the form cannot express (or that is
 * not custom) opens its detail instead.
 */
export function ProviderCustomConnectionEditScreen(props: Readonly<{ connectionId: string }>) {
    const { accountServerId, connectionRouteTarget } = useProviderSettingsTarget();
    const scopeBinding = useServerCredentialAccountScopeBinding(accountServerId);
    const scope = scopeBinding.binding?.scope ?? null;
    const catalog = useProviderCatalog(scope);
    const saved = catalog?.data?.connections.find((connection) => connection.id === props.connectionId) ?? null;
    const editorKey = JSON.stringify([scope?.serverId, scope?.accountId, props.connectionId]);
    const editRef = React.useRef<{ key: string; edit: ProviderCustomConnectionEdit | 'unsupported' | null }>({
        key: editorKey, edit: null,
    });
    if (editRef.current.key !== editorKey) editRef.current = { key: editorKey, edit: null };
    const captured = editRef.current;
    // Loaded without this connection (removed, or another Account's target): its detail page explains.
    if (captured.edit === null && !saved && catalog?.data) captured.edit = 'unsupported';
    if (captured.edit === null && saved) {
        const initialDraft = saved.source.kind === 'custom' ? createCustomProviderDraftFromTemplate(saved.source.template) : null;
        captured.edit = initialDraft
            ? { connectionId: saved.id, expectedRevision: saved.revision, initialDraft: { ...initialDraft, name: saved.displayName },
                onForAllMachines: catalog?.data?.accountGrants.some((grant) => grant.connectionId === saved.id) === true }
            : 'unsupported';
    }
    const edit = captured.edit;
    if (edit === 'unsupported') return <Redirect href={providerConnectionDetailRoute(props.connectionId, connectionRouteTarget) as never} />;
    if (edit === null) return <ItemList testID="settings-provider-edit-loading">{null}</ItemList>;
    return (
        <ServerCredentialAccountScopeBindingProvider serverId={accountServerId} state={scopeBinding}>
            <ProviderConnectionAuthoringScreen key={editorKey} edit={edit} />
        </ServerCredentialAccountScopeBindingProvider>
    );
}
