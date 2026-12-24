import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import { describeManagedPresetFacts, describeManagedPresetOffer, describeManagedPresetSize, type ManagedConfigurationReceiptInput } from './managedConfigurationPresentation';
import { MachineSizeColumns, MachineSizeFact } from '@/components/machines/summary/MachineSummaryStrip';
import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { describeArchiveChoiceConsequence } from './managedRetentionPresentation';
import { hasOpenedManagedMachinePresetCreationV1, type OpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import type { MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { loadDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { slicePluginSections } from '@/sync/domains/plugins/ui/projectionSections';
import { resolvePluginProjectedActionPresentation } from '@/sync/domains/plugins/ui/actionPresentation';
import type { PluginProjectionInstalledPackageV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { Icon } from '@/components/ui/icons/Icon';
import { HappierBrandMark, type HostCatalogMark } from '@/components/ui/media/HappierBrandMark';
import { useServerInstalledPluginBrand } from '@/components/settings/plugins/PluginMark';
import { useBundledPluginBrandPresentationResolution } from '@/components/plugins/shared/installedPluginBrandPresentation';
import { getPreferredLanguage, t } from '@/text';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { resolvePluginContributedActionIconName } from '@/components/plugins/actions/pluginContributedActionPresentation';
import { launchPluginSurfaceAction } from '@/components/plugins/surfaces/launchPluginSurfaceAction';
import { createPluginUiProjectedActionResolver } from '@/sync/domains/plugins/ui/projection';
import type { ManagedPrerequisiteV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import type { GuestCliIdentityV1 } from '@happier-dev/protocol/features';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMountedClientActionDemand } from '@/components/appShell/plugins/mountedClientActionDemand';
import type { PluginUiClientExecutableProjectionSource } from '@/components/plugins/reactNative/clientExecutableProjection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readDeclaredConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeSelectionV1';
import { BUNDLED_MACHINE_PROVISIONER_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { readRuntimeFetchHost } from '@/utils/system/runtimeFetch';
import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import { readUiManagedMachineEnrollmentCapabilities } from '@/sync/api/machines/managedMachineEnrollment';
import { readTransientAvailabilityFailure } from '@/utils/errors/transientAvailability';
import { resolveSystemTaskFailureMessage } from '@/components/systemTasks/resolveSystemTaskFailureMessage';
import type { PluginSurfaceActionDispatchOutcome } from '@/components/plugins/surfaces/actionFailure';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { describeManagedActionFailureDiagnostic } from './managedNativeFailurePresentation';
import type { ManagedConfiguratorProvisioner } from './managedConfiguratorModel';

export type ManagedProvisionerRepairFailure = Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>;

/** A repair failed; the catalog and its check still describe this provider. */
export function ManagedProvisionerRepairFailureNotice(props: Readonly<{ failure: ManagedProvisionerRepairFailure; testID: string }>) {
    const failure = props.failure;
    const fallback = failure.layer ? resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: failure.code }).body : t('pluginRuntime.actionFailed');
    const message = resolveActionExecutionFailureMessage({ ok: false, errorCode: failure.code,
        error: failure.message, details: failure.details, failureCause: failure.failureCause }, fallback) ?? fallback;
    return <SurfaceStateCard testID={props.testID} kind="error" size="line" title={message}
        diagnosticCode={failure.reason} diagnosticDetail={[failure.diagnostics?.join('\n'),
            failure.failureCause ? describeManagedActionFailureDiagnostic(failure.code, failure.details, undefined, failure.failureCause) : undefined,
        ].filter(Boolean).join('\n') || undefined} />;
}

type Provisioner = MachineProvisionersListResultV1['provisioners'][number];
const selectInstallationId = (machine: Machine | null) => machine?.installationId;

/** A failed read is not a provider verdict; keep its cause human wherever the offer is drawn. */
export function describeManagedProvisionerFailure(code: string): string {
    if (code === 'machine-unavailable') return t('settingsProviders.detail.machineOffline');
    return readTransientAvailabilityFailure(code)?.message
        ?? resolveSystemTaskFailureMessage({ code })
        ?? t('managedMachines.providers.unavailable');
}
/** Public descriptor only; a preset projection never carries credential options or a native catalog occurrence. */
export function projectManagedPresetProvisioner(preset: Pick<OpenedManagedMachinePresetV1, 'launch' | 'controller' | 'teamAcquireDelegated'> | null | undefined,
    savedDescriptor?: Provisioner['descriptor']): (Pick<Provisioner, 'contribution' | 'descriptor'> & Readonly<{ acquireExecutionTarget?: never }>) | undefined {
    if (!hasOpenedManagedMachinePresetCreationV1(preset) || !preset.teamAcquireDelegated) return undefined;
    return savedDescriptor ? { contribution: preset.launch.provider, descriptor: savedDescriptor } : undefined;
}
// Identity, translations, credential titles and repair/option Actions are the
// presented question. Other Agent, tool and workflow inventories are unrelated.
const PRESENTATION_SECTIONS = ['familiesById.pluginUi', 'familiesById.machineProvisioners',
    'familiesById.connectedAccounts', 'actionsById', 'resourcesById'] as const;
// The catalog picker renders marks and localized titles/descriptions without hydrating the
// full Actions/Resources catalogue until a person invokes a repair action.
const PICKER_SECTIONS = ['familiesById.pluginUi', 'familiesById.machineProvisioners'] as const;
// A mark alone reads the provisioner's descriptor (its icon) and its installed package, which every
// manifest carries: a row or rail mark never hydrates translations, credential titles or repair Actions.
const MARK_SECTIONS = ['familiesById.machineProvisioners'] as const;
const RECEIPT_SECTIONS = [...PICKER_SECTIONS, 'actionsById'] as const;
// An offer reads the options declaration in the same projection request as its identity.
const OFFER_SECTIONS = [...MARK_SECTIONS, 'actionsById'] as const;
/**
 * A provisioner's mark at each slot it stands in (lab `l12-kit.js` / `screens-x-machines.js`): a page
 * header, a receipt's identity or a provider tile, a list row, the collection rail. No tile behind it.
 */
export const MANAGED_PROVISIONER_MARK_SIZE = {
    header: 28,
    receipt: 22,
    tile: 22,
    row: 17,
    rail: 15,
} as const;

type ProvisionerMarkProps = Readonly<{
    pluginId?: string;
    icon?: string;
    size: number;
    installedPackage?: PluginProjectionInstalledPackageV2 | null;
    machineId?: string;
    serverId: string;
    /** The controller's projection is still loading and the descriptor's glyph isn't known yet. */
    resolving?: boolean;
}>;

/** The provisioner's identity: its package's contributed brand mark, else the glyph its descriptor names. */
function ManagedProvisionerMark(props: ProvisionerMarkProps) {
    if (props.installedPackage?.source.kind === 'bundled'
        || (props.installedPackage?.brand?.state === 'available' && props.machineId)) return <ManagedProvisionerBrandMark {...props} />;
    // Hold the mark's place blank rather than draw the generic glyph and swap it for the real one a moment later.
    if (props.resolving) return <View style={{ width: props.size, height: props.size }} />;
    return <ManagedProvisionerGlyph pluginId={props.installedPackage ? undefined : props.pluginId} icon={props.icon} size={props.size} />;
}

/**
 * Brand art fills the slot its row or tile gives a glyph. How heavy a solid mark reads beside an open one is the mark
 * owner's optical scale (`HappierBrandMark`, from the bundled marks' producer), the one place a mark is drawn smaller
 * than its box; a second ratio here drew the same provider smaller in a picker row than in the field above it.
 */
function ManagedProvisionerBrandArt(props: Readonly<{ brand: HostCatalogMark; size: number }>) {
    return <HappierBrandMark brand={props.brand} externallyLabelled pixelSize={props.size} />;
}

/** A brand stands for a provider only with its art; a name alone would be drawn as a second (letter) fallback. */
function withArt(brand: HostCatalogMark | null): HostCatalogMark | null {
    return brand && (brand.bytes || brand.light || brand.dark) ? brand : null;
}

function ManagedProvisionerBrandMark(props: ProvisionerMarkProps) {
    const brand = withArt(useServerInstalledPluginBrand(props));
    if (!props.installedPackage) return null;
    if (brand) return <ManagedProvisionerBrandArt brand={brand} size={props.size} />;
    // Art that is on its way keeps its place blank; a package without art falls back like every other provider,
    // to the glyph its descriptor names, never a second (letter) fallback.
    if (props.installedPackage.brand?.state === 'available') return <View style={{ width: props.size, height: props.size }} />;
    return <ManagedProvisionerGlyph icon={props.icon} size={props.size} />;
}

function ManagedProvisionerGlyph(props: Readonly<{ pluginId?: string; icon?: string; size: number }>) {
    const resolution = useBundledPluginBrandPresentationResolution(props.pluginId);
    const brand = withArt(resolution.presentation);
    if (brand) return <ManagedProvisionerBrandArt brand={brand} size={props.size} />;
    if (resolution.resolving) return <View style={{ width: props.size, height: props.size }} />;
    return <Icon name={resolvePluginContributedActionIconName(props.icon)} size={props.size} />;
}

/** Runtime host demand belongs to an open provider catalog or configurator. */
export function useManagedProvisionerRuntimeHost(input: Readonly<{
    serverId: string; accountScope?: ServerAccountScope | null;
}>): (Readonly<{ host: 'browser' | 'native'; guestCli: GuestCliIdentityV1 }>
    & ReturnType<typeof readUiManagedMachineEnrollmentCapabilities>) | 'unavailable' | null {
    const serverUrl = input.accountScope ? getServerProfileById(input.serverId)?.serverUrl : undefined;
    const features = useServerFeaturesSnapshotForServerId(input.serverId, { enabled: !!serverUrl });
    const [host, setHost] = React.useState<Readonly<{ serverUrl: string; value: 'browser' | 'native' | 'unavailable' }> | null>(null);
    React.useEffect(() => {
        if (!serverUrl) return;
        let active = true;
        void readRuntimeFetchHost(serverUrl).then(value => {
            if (active) setHost({ serverUrl, value });
        }, () => { if (active) setHost({ serverUrl, value: 'unavailable' }); });
        return () => { active = false; };
    }, [serverUrl]);
    const runtimeHost = host?.serverUrl === serverUrl ? host?.value ?? null : null;
    const guestCli = features.status === 'ready' ? features.features.capabilities.guestCli : undefined;
    const available = React.useMemo(() => runtimeHost && runtimeHost !== 'unavailable' && guestCli
        ? { host: runtimeHost, guestCli, ...readUiManagedMachineEnrollmentCapabilities() } : null, [runtimeHost, guestCli]);
    if (runtimeHost === 'unavailable' || features.status !== 'loading' && !guestCli) return 'unavailable';
    return available;
}

/** Catalog declarations own display identity; the selected controller's admitted bundles own translation. */
export function useManagedProvisionerPresentation(input: Readonly<{
    serverId: string; controller?: ManagedControllerV1; accountScope?: ServerAccountScope | null;
    provisioner?: ManagedConfiguratorProvisioner;
    provider?: Provisioner['contribution']; schemaVersion?: number;
    /** Changes when the person asks to read again: the projection is read anew. */
    refreshKey?: number;
    /** Only repair surfaces activate client Actions; picker/marks demand only the sections they draw. */
    purpose?: 'presentation' | 'picker' | 'mark' | 'offer' | 'receipt' | 'repair';
    /** Preset authoring consumes the catalog's declarations without demanding executable availability. */
    declarationsOnly?: boolean;
    onApprovalPending?: (registration: ActionApprovalRegistration) => void;
}>) {
    const pluginId = input.provisioner?.contribution.pluginId ?? input.provider?.pluginId;
    const accountReader = usePluginAccountAvailabilityReader(input.accountScope ?? null, pluginId, { enabled: !input.controller, exact: pluginId !== undefined });
    const accountSelection = !input.declarationsOnly && !input.controller && pluginId ? accountReader?.readCurrentAccountExecution(pluginId) : null;
    React.useEffect(() => {
        if (!input.declarationsOnly && !input.controller && pluginId && accountReader && accountSelection?.kind === 'unavailable'
            && accountSelection.code === 'plugin_ui_declaration_pending') void accountReader.ensureCurrentAccountExecution(pluginId);
    }, [accountReader, input.declarationsOnly, input.controller, pluginId, accountSelection?.kind, accountSelection?.kind === 'unavailable' ? accountSelection.code : null]);
    const controllerInstallationId = useServerScopedMachine(input.serverId, input.controller?.machineId ?? '', selectInstallationId);
    const controllerAdmitted = !!input.controller && controllerInstallationId === input.controller.installationId;
    const { binding: controllerAccountLifetime } = useServerCredentialAccountScopeBinding(controllerAdmitted ? input.serverId : null);
    const sections = React.useMemo(() => {
        if (input.purpose === 'mark' || input.purpose === 'offer') {
            const rowSections = input.purpose === 'mark' ? MARK_SECTIONS : OFFER_SECTIONS;
            return pluginId ? slicePluginSections(rowSections, pluginId) : rowSections;
        }
        if (input.purpose === 'receipt') return RECEIPT_SECTIONS;
        if (input.purpose === 'picker') return PICKER_SECTIONS;
        return PRESENTATION_SECTIONS;
    }, [input.purpose, pluginId]);
    const projection = useDaemonMergedProjectionInputs({ serverId: input.serverId, machineId: controllerAdmitted ? input.controller?.machineId : undefined, enabled: controllerAdmitted,
        accountLifetime: controllerAccountLifetime,
        sections,
        ...(input.refreshKey === undefined ? {} : { refreshKey: input.refreshKey }) });
    const uiProjection = input.controller ? projection.inputs?.pluginUiProjection ?? EMPTY_PLUGIN_UI_PROJECTION
        : accountReader?.readAccountUiProjection() ?? EMPTY_PLUGIN_UI_PROJECTION;
    const controllerMachineId = input.controller?.machineId;
    const clientActionSource = React.useMemo<PluginUiClientExecutableProjectionSource | null>(() =>
        input.purpose === 'repair' && controllerMachineId && projection.phase === 'ready'
            ? { projection: uiProjection, directMachineAuthority: { machineId: controllerMachineId, serverId: input.serverId } } : null,
    [controllerMachineId, input.purpose, input.serverId, projection.phase, uiProjection]);
    useMountedClientActionDemand(controllerAccountLifetime, clientActionSource);
    const accountReady = accountSelection?.kind === 'available';
    const locale = getPreferredLanguage();
    const qualifiedProviderKey = input.provider ? buildQualifiedPluginContributionKey(input.provider) : null;
    const projected = qualifiedProviderKey
        ? projection.inputs?.pluginProjectionV2?.familiesById.machineProvisioners?.entriesById[qualifiedProviderKey]
        : undefined;
    const bundled = qualifiedProviderKey ? BUNDLED_MACHINE_PROVISIONER_DECLARATIONS[qualifiedProviderKey] : undefined;
    const accountDescriptor = accountSelection?.kind === 'available' && input.provider
        ? accountSelection.manifest.contributes.machineProvisioners.find(descriptor => descriptor.id === input.provider?.localId
            && descriptor.schemaVersion === input.schemaVersion) : undefined;
    const provisioner = input.provisioner ?? (accountDescriptor && input.provider
        ? { contribution: input.provider, descriptor: accountDescriptor }
        : projected && projected.definition.schemaVersion === input.schemaVersion
        ? { contribution: { pluginId: projected.pluginId, localId: projected.definition.id }, descriptor: projected.definition }
        : bundled?.descriptor.schemaVersion === input.schemaVersion ? bundled : undefined);
    const localized = usePluginLocalizedTextResolver({
        projection: uiProjection,
        locale,
    });
    // Daemon Actions are absent from the Account UI projection. Their public field
    // labels still belong to the admitted manifest, even when a preset hides its controller.
    const savedLaunchPresentation = React.useMemo<ManagedConfigurationReceiptInput['savedLaunchPresentation']>(() => {
        if (!provisioner || input.purpose === 'mark') return undefined;
        const optionsId = provisioner.descriptor.actions.options;
        const manifest = accountSelection?.kind === 'available' ? accountSelection.manifest
            : input.declarationsOnly ? accountReader?.readCurrentAccountExecutionDeclarations()
                .find(selected => selected.manifest.id === provisioner.contribution.pluginId)?.manifest : undefined;
        const projectedAction = optionsId ? createPluginUiProjectedActionResolver(uiProjection.actionsById)({
            pluginId: provisioner.contribution.pluginId, localId: optionsId,
        }) : undefined;
        const action = input.controller
            ? projectedAction && (!input.provisioner || projectedAction.occurrenceId === input.provisioner.occurrenceId) ? projectedAction : undefined
            : manifest?.contributes.actions.find(action => action.id === optionsId);
        const inputHints = action ? resolvePluginProjectedActionPresentation({ pluginId: provisioner.contribution.pluginId,
            presentation: action, projection: uiProjection, localize: localized }).inputHints : null;
        return { schema: provisioner.descriptor.launchSchema, ...(inputHints ? { inputHints } : {}) };
    }, [provisioner, input.purpose, input.declarationsOnly, input.controller, input.provisioner, accountSelection, accountReader, uiProjection, localized]);
    const currentController = React.useRef(input.controller);
    currentController.current = input.controller;
    const repair = async (action: NonNullable<ManagedPrerequisiteV1['repairAction']>, binding: ServerCredentialAccountScopeBinding,
        signal?: AbortSignal, isCurrentTarget?: () => boolean) => {
        const controller = input.controller;
        const isCurrent = () => binding.isCurrent() && (isCurrentTarget?.() ?? true)
            && currentController.current?.machineId === controller?.machineId
            && currentController.current?.installationId === controller?.installationId;
        if (!controller || !isCurrent()) return { ok: false as const, code: 'unavailable', reason: 'controller_unavailable' };
        let repairUiProjection = uiProjection;
        if (input.purpose === 'picker') {
            if (projection.phase === 'error' || projection.phase === 'unsupported') {
                const reason = projection.failureReason ?? 'controller_unavailable';
                return { ok: false as const, code: 'unavailable', reason,
                    ...(reason === 'machine-unavailable' ? { message: describeManagedProvisionerFailure(reason) } : {}) };
            }
            const loaded = await loadDaemonMergedProjectionCacheEntry({
                machineId: controller.machineId,
                serverId: input.serverId,
                accountLifetime: binding,
                signal,
                reuseFreshReady: true,
                sections: PRESENTATION_SECTIONS,
            });
            if (!isCurrent()) return { ok: false as const, code: 'unavailable', reason: 'controller_unavailable' };
            if (loaded?.kind !== 'ready') {
                const reason = loaded?.kind === 'error' ? loaded.reason : 'controller_unavailable';
                return { ok: false as const, code: 'unavailable', reason,
                    ...(reason === 'machine-unavailable' ? { message: describeManagedProvisionerFailure(reason) } : {}) };
            }
            repairUiProjection = loaded.inputs.pluginUiProjection;
        } else if (projection.phase !== 'ready') {
            const reason = projection.failureReason ?? 'controller_unavailable';
            return { ok: false as const, code: 'unavailable', reason,
                ...(reason === 'machine-unavailable' ? { message: describeManagedProvisionerFailure(reason) } : {}) };
        }
        const result = await launchPluginSurfaceAction({ action: action.action, input: action.input,
            contributedAction: { machineId: controller.machineId, serverId: input.serverId, accountLifetime: binding,
                onApprovalPending: input.onApprovalPending },
            clientAction: {},
            hostAction: { execute: scopedHomeActionExecutor(binding.scope),
                context: { serverId: binding.scope.serverId, expectedAccountId: binding.scope.accountId } },
            pluginUiProjection: repairUiProjection, resolveContributedAction: createPluginUiProjectedActionResolver(repairUiProjection.actionsById),
            ...(signal ? { signal } : {}),
            isCurrent,
        });
        return result.outcome;
    };
    const installedPackages = projection.inputs?.pluginProjectionV2?.installedPackagesById;
    // The brand belongs to the package, so a launch whose definition this controller no longer projects
    // (another schema version) still carries its provider's mark.
    const markedProvisioner = provisioner ?? (input.provider ? { contribution: input.provider } : undefined);
    const projectionResolving = Boolean(input.controller) && !projection.inputs
        && (projection.phase === 'loading' || projection.phase === 'idle');
    // Each slot owner names the size it draws the mark at; the header's is the default.
    const markFor = (row?: Readonly<{ contribution: Provisioner['contribution']; descriptor?: Pick<Provisioner['descriptor'], 'icon'> }>,
        size: number = MANAGED_PROVISIONER_MARK_SIZE.header) => (
        <ManagedProvisionerMark pluginId={row?.contribution.pluginId} icon={row?.descriptor?.icon} size={size} resolving={!row?.descriptor?.icon && projectionResolving}
            installedPackage={row ? installedPackages?.[row.contribution.pluginId] : null} machineId={input.controller?.machineId} serverId={input.serverId} />
    );
    // Which connected services a purpose draws on, from the same declaration source as the rest of this presentation:
    // the controller's projection, or with no controller the Account's admitted manifest (as the Connect sheet reads it).
    const purposeConsumer = provisioner?.contribution;
    const purposeServiceRefs = React.useCallback((purpose: string) => {
        if (!purposeConsumer) return undefined;
        const qualified = { consumer: purposeConsumer, purpose };
        return (!input.controller && accountSelection?.kind === 'available'
            ? readDeclaredConnectedAccountPurposeV1({ purpose: qualified, accountSelection })
            : readDeclaredConnectedAccountPurposeV1({ purpose: qualified, projection: uiProjection,
                machineProvisionersById: uiProjection.machineProvisionersById }))?.serviceRefs;
    }, [purposeConsumer, input.controller, accountSelection, uiProjection]);
    return { localized, title: provisioner ? localized(provisioner.contribution.pluginId, provisioner.descriptor.title) : null,
        descriptor: provisioner?.descriptor,
        savedLaunchPresentation,
        billing: provisioner?.descriptor.billing,
        kindTitle: provisioner?.descriptor.kindTitle ? localized(provisioner.contribution.pluginId, provisioner.descriptor.kindTitle) : null,
        description: provisioner?.descriptor.description ? localized(provisioner.contribution.pluginId, provisioner.descriptor.description) : null,
        resourceIdPath: provisioner?.descriptor.resourceIdPath ?? null,
        mark: markFor(markedProvisioner), markAt: (size: number) => markFor(markedProvisioner, size), markFor,
        projection: uiProjection, projectionReady: input.declarationsOnly ? true : input.controller ? projection.phase === 'ready' : accountReady,
        projectionFailed: input.controller ? projection.phase === 'error' || projection.phase === 'unsupported'
            : accountSelection?.kind === 'unavailable' && accountSelection.code !== 'plugin_ui_declaration_pending', repair, purposeServiceRefs };
}

/** A Preset as its mark reads it: creation (launch + controller) is optional; setup-only Presets have none. */
export type ManagedPresetMarkSource = Pick<OpenedManagedMachinePresetV1, 'teamAcquireDelegated'> & Readonly<{
    launch?: OpenedManagedMachinePresetV1['launch'] | null;
    controller?: OpenedManagedMachinePresetV1['controller'] | null;
}>;

/**
 * A preset's mark (the rail, the machine picker, its page header): the provisioner its launch names, read
 * through its controller's projection like the preset page, at the size the row draws it. A setup-only
 * preset creates nothing, so it has no provider: it carries the setup glyph instead, never a guessed one. A preset
 * this Account cannot open yet has an unknown launch: it carries the plain preset glyph, as an unmarked offer does.
 */
export function ManagedPresetMark(props: Readonly<{
    serverId: string;
    accountScope?: ServerAccountScope | null;
    preset: ManagedPresetMarkSource;
    size: number;
    includeOfferFacts?: boolean;
}>) {
    const { theme } = useUnistyles();
    const { creation, presentation } = useManagedPresetMarkPresentation(props, props.includeOfferFacts ? 'offer' : 'mark');
    return creation ? presentation.markAt(props.size)
        : <Icon name={'kind' in props.preset && props.preset.kind === 'private_content_unavailable' ? MANAGED_PRESET_GLYPH : MACHINE_SETUP_PRESET_GLYPH}
            size={props.size} color={theme.colors.text.secondary} />;
}

/** A preset's provisioner as its mark reads it: the same identity-only read serves its mark and its cost. */
function useManagedPresetMarkPresentation(props: Readonly<{ serverId: string; accountScope?: ServerAccountScope | null; preset: ManagedPresetMarkSource }>, purpose: 'mark' | 'offer' = 'mark') {
    const creation = hasOpenedManagedMachinePresetCreationV1(props.preset) ? props.preset : null;
    const presentation = useManagedProvisionerPresentation({ serverId: props.serverId, accountScope: props.accountScope,
        controller: creation && !creation.teamAcquireDelegated ? creation.controller : undefined,
        provider: creation?.launch.provider, schemaVersion: creation?.launch.schemaVersion, purpose });
    return { creation, presentation };
}

/**
 * What the chosen end of a new machine (Keep, Stop or Delete) means for its bill, under that choice (T3 R3). The
 * provider is named through the mark's own identity read; the billing facts are the reviewed receipt's, else the
 * provisioner's declaration. Without either, it says nothing rather than a guess.
 */
export function ManagedArchiveChoiceConsequence(props: Readonly<{
    serverId: string;
    preset: ManagedPresetMarkSource;
    billing?: ManagedConfigurationFactsV1['billing'];
    choice: 'keep' | 'stop' | 'delete';
    style?: React.ComponentProps<typeof Text>['style'];
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const { presentation } = useManagedPresetMarkPresentation(props, 'offer');
    const billing = props.billing ?? presentation.billing;
    if (!billing || !presentation.title) return null;
    return <Text variant="meta" style={[{ color: theme.colors.text.secondary }, props.style]} testID={props.testID}>
        {describeArchiveChoiceConsequence(props.choice, { location: billing.location, stoppedBilling: billing.stoppedBilling,
            provider: presentation.title, ...(billing.storageCharges ? { storageCharges: billing.storageCharges } : {}),
            ...(presentation.kindTitle ? { kind: presentation.kindTitle } : {}) })}
    </Text>;
}

/**
 * A preset offer's line in the machine picker (lab m-pick, "Hetzner · CX32 · until you delete it"): the provider its
 * launch names, through the mark's own identity read (no other fetch), then what the preset says of itself
 * (`describeManagedPresetOffer`). It keeps the row's subtitle role; `extra` ends the line ("created when it runs").
 */
export function ManagedPresetOfferLine(props: Readonly<{
    serverId: string;
    accountScope?: ServerAccountScope | null;
    preset: ManagedPresetMarkSource & Parameters<typeof describeManagedPresetOffer>[0];
    extra?: string;
}>) {
    const { creation, presentation } = useManagedPresetMarkPresentation(props, 'offer');
    const rowSubtitleStyle = useItemSubtitleTextStyle();
    const line = [describeManagedPresetOffer({ ...props.preset, providerTitle: creation ? presentation.title : null,
        ...(creation ? { launch: creation.launch, savedLaunchPresentation: presentation.savedLaunchPresentation } : {}) }), props.extra]
        .filter(Boolean).join(' · ');
    return line ? <Text numberOfLines={1} style={rowSubtitleStyle}>{line}</Text> : null;
}

/**
 * A preset row in the composer picker (machine-pick-1204 p-cols, approved): what it makes beside its name ("Linux
 * machine", else its provider), the line under it (where it runs and its Keep it rule, its size being in the columns)
 * and its size in the picker's columns, or on a phone one fact. Each reads the mark's own identity read; nothing more.
 */
export function ManagedPresetPickerKind(props: Readonly<{ serverId: string; accountScope?: ServerAccountScope | null; preset: ManagedPresetMarkSource }>) {
    const { theme } = useUnistyles();
    const { creation, presentation } = useManagedPresetMarkPresentation(props, 'offer');
    const kind = creation ? presentation.kindTitle ?? presentation.title : null;
    return kind ? <Text variant="meta" numberOfLines={1} style={{ color: theme.colors.text.tertiary, flexShrink: 1 }}>{kind}</Text> : null;
}

export function ManagedPresetPickerLine(props: Readonly<{
    serverId: string;
    accountScope?: ServerAccountScope | null;
    preset: ManagedPresetMarkSource & Parameters<typeof describeManagedPresetOffer>[0];
}>) {
    const { creation, presentation } = useManagedPresetMarkPresentation(props, 'offer');
    const rowSubtitleStyle = useItemSubtitleTextStyle();
    const facts = describeManagedPresetFacts({ ...props.preset, providerTitle: creation ? presentation.title : null,
        ...(creation ? { launch: creation.launch, savedLaunchPresentation: presentation.savedLaunchPresentation } : {}) });
    const line = [...facts.place, ...(facts.keep ? [facts.keep] : [])].join(' · ');
    return line ? <Text numberOfLines={1} style={rowSubtitleStyle}>{line}</Text> : null;
}

export function ManagedPresetPickerColumns(props: Readonly<{
    serverId: string;
    accountScope?: ServerAccountScope | null;
    preset: ManagedPresetMarkSource & Parameters<typeof describeManagedPresetSize>[0];
    phone: boolean;
}>) {
    const { creation, presentation } = useManagedPresetMarkPresentation(props, 'offer');
    const size = describeManagedPresetSize({ ...props.preset,
        ...(creation ? { launch: creation.launch, savedLaunchPresentation: presentation.savedLaunchPresentation } : {}) });
    return props.phone ? <MachineSizeFact size={size} /> : <MachineSizeColumns size={size} metrics={MANAGED_PRESET_PICKER_METRICS} omitUnknown />;
}
const MANAGED_PRESET_PICKER_METRICS = ['cpu', 'memory', 'disk'] as const;

/**
 * A preset's offer facts apart (the Presets table: its provider and place under the name, its size in its own
 * column), through the mark's own identity read, from the same owner as the picker's one line.
 */
export function useManagedPresetFacts(props: Readonly<{
    serverId: string;
    accountScope?: ServerAccountScope | null;
    preset: ManagedPresetMarkSource & Parameters<typeof describeManagedPresetOffer>[0];
}>) {
    const { creation, presentation } = useManagedPresetMarkPresentation(props, 'offer');
    return describeManagedPresetFacts({ ...props.preset, providerTitle: creation ? presentation.title : null,
        ...(creation ? { launch: creation.launch, savedLaunchPresentation: presentation.savedLaunchPresentation } : {}) });
}

/** The glyph a setup-only preset stands under (lab `setup/over` Tools row): what it sets up, not who makes it. */
export const MACHINE_SETUP_PRESET_GLYPH = 'wrench';
/** The glyph a preset stands under when its provider has no mark to draw (an unmarked offer, an unopened preset). */
export const MANAGED_PRESET_GLYPH = 'stack';
