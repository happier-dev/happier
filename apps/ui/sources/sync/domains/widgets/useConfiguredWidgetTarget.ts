import * as React from 'react';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readInputFieldOptionsConstraint, readInputFieldSelectedValues, validateInputFieldSchema, validateInputFieldValue } from '@happier-dev/protocol/inputs/runtime';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { readInputPath, resolveEffectiveInputFields, type InputFieldHint, type InputOption } from '@happier-dev/protocol/inputs';
import { readWidgetInputTargetV1, composeWidgetGroupContextV1, inheritWidgetGroupViewerBindingsV1, resolveConfiguredWidgetInputs, resolveConfiguredWidgetTargetInputV1, resolveWidgetViewerPurposeValuesV1, isSameWidgetDefinitionV1, widgetCandidateDefinitionV1, type WidgetInputBindingsV1, type WidgetInstanceV1, type WidgetSurfaceRefV1, type WidgetInputIssueV1 } from '@happier-dev/protocol/widgets';
import { readWidgetDescriptor, describeAuthoredWidgetDefinitionV1, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { useSessionPluginRuntime } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import type { PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope, useProfile, useSession } from '@/sync/domains/state/storage';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { normalizeSessionAccessProjection } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { resolveConfiguredWidgetTarget, withWidgetInputRepairOutcome, WidgetSessionAddressReadSchema, WidgetConnectedAccountSelectionReadSchema, type ConfiguredWidgetTargetResolution } from './widgetBinding';
import { admitWidgetViewerSelectionMetadataV1 } from './widgetViewerSelectionAdmission';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { isSessionRouteHydrationPending } from '@/sync/domains/session/sessionRouteHydrationState';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import type { ProjectWidgetAreaContextV1 } from './projectWidgetAreaContext';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import type { SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';

const NO_PURPOSE_BINDINGS: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [] };
const PROFILE_WIDGET_TARGET_KEYS = ['id', 'connectedAccountsV4', 'connectedAccountGroupsV4'] as const;
const EMPTY_WIDGET_RESOURCES: readonly never[] = Object.freeze([]);
const EMPTY_EFFECTIVE_INPUT_FIELDS: readonly InputFieldHint[] = Object.freeze([]);
const EMPTY_DRAFT_INPUT: Readonly<Record<string, JsonValue>> = Object.freeze({});
const EMPTY_OPTION_REQUESTS: readonly never[] = Object.freeze([]);
const EMPTY_BOUND_UNAVAILABLE = Object.freeze({ status: 'unavailable' as const, fields: [] as readonly WidgetInputIssueV1[] });
const widgetTargetByDescriptor = new WeakMap<WidgetCandidate, ReturnType<typeof readWidgetInputTargetV1>>();
const resourceValuesByMap = new WeakMap<object, readonly unknown[]>();

function readCachedWidgetInputTarget(descriptor: WidgetCandidate) {
    const cached = widgetTargetByDescriptor.get(descriptor);
    if (cached) return cached;
    const target = readWidgetInputTargetV1(descriptor);
    widgetTargetByDescriptor.set(descriptor, target);
    return target;
}

function readCachedResourceValues<T extends object>(resourcesById: Readonly<Record<string, T>> | undefined): readonly T[] {
    if (!resourcesById) return EMPTY_WIDGET_RESOURCES;
    const cached = resourceValuesByMap.get(resourcesById);
    if (cached) return cached as readonly T[];
    const values = Object.values(resourcesById);
    resourceValuesByMap.set(resourcesById, values);
    return values;
}

/** Physical placement supplies context; exact Session and Project admission retain their existing owners. */
type ConfiguredWidgetTargetOptions = Readonly<{
    scope: WidgetSurfaceRefV1;
    admittedViewer?: ServerAccountScope;
    instance: WidgetInstanceV1;
    descriptor: WidgetCandidate;
    providedContext: Readonly<Record<string, readonly JsonValue[]>>;
    projectContext?: ProjectWidgetAreaContextV1 | null;
    groupBindings?: WidgetInputBindingsV1;
    appRuntime: PluginUiProjectionCurrentness;
    enabled?: boolean;
}>;

const EMPTY_WIDGET_INPUT_FIELDS: readonly InputFieldHint[] = Object.freeze([]);
const WIDGET_INACTIVE_RESOLUTION: ConfiguredWidgetTargetResolution = Object.freeze({
    status: 'unavailable',
    reasonCode: 'widget_inactive',
});

const staticAppBuiltinByDescriptor = new WeakMap<WidgetCandidate, boolean>();

/**
 * Builtin widgets whose immutable descriptor declares only app-level inputs
 * (no session/workspace target, no connected-account viewer bindings/options,
 * and no plugin-defined input types) skip session, workspace, profile, catalog,
 * and recording-visibility hooks while executing the exact same canonical binder.
 */
export function isStaticAppBuiltinWidgetDescriptor(descriptor: WidgetCandidate): boolean {
    const cached = staticAppBuiltinByDescriptor.get(descriptor);
    if (cached !== undefined) return cached;
    let eligible = descriptor.target === 'app'
        && descriptor.authoredDefinition === undefined
        && readCachedWidgetInputTarget(descriptor).kind === 'app'
        && (descriptor.connectedAccountPurposeBindings?.length ?? 0) === 0;
    if (eligible && descriptor.inputs?.fields) {
        for (const field of descriptor.inputs.fields) {
            if (field.connectedAccountOptions === true
                || (field.inputType !== undefined && 'pluginId' in field.inputType)) {
                eligible = false;
                break;
            }
        }
    }
    staticAppBuiltinByDescriptor.set(descriptor, eligible);
    return eligible;
}

const NOOP_READ_SESSION: Parameters<typeof resolveConfiguredWidgetTarget>[0]['readSession'] = () => ({
    status: 'unavailable',
    reasonCode: 'widget_session_unavailable',
});

export type AppBuiltinOptionReadsStateLookup = ReturnType<typeof useInputFieldOptions>['state'];
export type AppBuiltinDynamicOptionBridgeProps = Readonly<{
    requests: Parameters<typeof useInputFieldOptions>[0]['requests'];
    refreshKey: string;
    serverId: string;
    machineId: string | null;
    pluginUiProjection: PluginUiProjectionCurrentness['pluginUiProjection'];
    accountLifetime: PluginUiProjectionCurrentness['accountLifetime'];
    retentionOwner: WidgetInstanceV1;
    onStateChange: (state: AppBuiltinOptionReadsStateLookup) => void;
}>;

export function AppBuiltinDynamicOptionsBridge(props: AppBuiltinDynamicOptionBridgeProps): null {
    const optionReads = useInputFieldOptions({
        enabled: true,
        serverId: props.serverId,
        machineId: props.machineId,
        pluginUiProjection: props.pluginUiProjection,
        accountLifetime: props.accountLifetime,
        retentionOwner: props.retentionOwner,
        refreshKey: props.refreshKey,
        requests: props.requests,
    });
    const onStateChange = props.onStateChange;
    React.useLayoutEffect(() => {
        onStateChange(optionReads.state);
    }, [onStateChange, optionReads.state]);
    return null;
}

/** Narrow hook path for app-targeted builtin widgets (e.g. all 31 Usage settings widgets). */
export function useConfiguredAppBuiltinWidgetTarget(
    input: ConfiguredWidgetTargetOptions,
    optionReadsState?: AppBuiltinOptionReadsStateLookup,
): Readonly<{
    resolution: ConfiguredWidgetTargetResolution;
    optionRequests: Parameters<typeof useInputFieldOptions>[0]['requests'];
    refreshKey: string;
}> {
    const enabled = input.enabled !== false;
    const viewer = useActiveServerAccountScope();
    const inheritedInstance = React.useMemo(
        () => inheritWidgetGroupViewerBindingsV1(input.instance, input.groupBindings, input.descriptor.inputs?.fields ?? EMPTY_WIDGET_INPUT_FIELDS),
        [input.instance, input.groupBindings, input.descriptor.inputs?.fields],
    );
    const providedContext = React.useMemo(
        () => !input.groupBindings
            ? input.providedContext
            : composeWidgetGroupContextV1({ providedContext: input.providedContext, groupBindings: input.groupBindings }),
        [input.providedContext, input.groupBindings],
    );
    const bound = React.useMemo(() => {
        if (!enabled) return EMPTY_BOUND_UNAVAILABLE;
        return resolveConfiguredWidgetInputs({
            instance: inheritedInstance,
            descriptor: input.descriptor,
            providedContext,
            viewerValues: EMPTY_DRAFT_INPUT,
        });
    }, [enabled, inheritedInstance, input.descriptor, providedContext]);
    const fields = React.useMemo(
        () => enabled && bound.status === 'ready'
            ? resolveEffectiveInputFields({ inputHints: input.descriptor.inputs }, bound.input, { includeHidden: true })
            : EMPTY_EFFECTIVE_INPUT_FIELDS,
        [enabled, bound, input.descriptor.inputs],
    );
    const currentViewer = !!viewer && (input.appRuntime.accountLifetime?.isCurrent() ?? true)
        && areServerProfileIdentifiersEquivalent(input.scope.serverId, viewer.serverId)
        && (input.scope.accountId === viewer.accountId || areServerAccountScopesEqual(viewer, input.admittedViewer));
    const currentDefinition = isSameWidgetDefinitionV1(inheritedInstance.definition, widgetCandidateDefinitionV1(input.descriptor));
    const draftInput = bound.status === 'ready' ? bound.input : EMPTY_DRAFT_INPUT;
    const consumer = React.useMemo(
        () => ({ kind: 'widget' as const, surface: input.scope, definition: inheritedInstance.definition }),
        [input.scope, inheritedInstance.definition],
    );
    const optionReadsDemanded = enabled && currentViewer && currentDefinition && bound.status === 'ready';
    const optionRequests = React.useMemo(
        () => optionReadsDemanded
            ? fields.filter(field => readInputFieldOptionsConstraint(field, undefined,
                inheritedInstance.bindings[field.path]?.kind === 'viewer', {
                    contextBound: inheritedInstance.bindings[field.path]?.kind === 'context',
                    value: readInputPath(draftInput, field.path) as JsonValue | undefined,
                }).kind === 'dynamic').map(field => ({
                    field,
                    consumer,
                    draftInput,
                    ...(readInputPath(draftInput, field.path) !== undefined
                        ? { values: readInputFieldSelectedValues(field, readInputPath(draftInput, field.path) as JsonValue) } : {}),
                }))
            : EMPTY_OPTION_REQUESTS,
        [optionReadsDemanded, fields, inheritedInstance.bindings, draftInput, consumer],
    );
    const hasOptionRequests = optionRequests.length > 0;
    const refreshKey = React.useMemo(
        () => optionReadsDemanded && hasOptionRequests ? JSON.stringify([input.descriptor.inputs, fields.map(() => undefined)]) : '',
        [optionReadsDemanded, hasOptionRequests, input.descriptor.inputs, fields],
    );

    const resolution = React.useMemo<ConfiguredWidgetTargetResolution>(() => {
        if (!enabled) return WIDGET_INACTIVE_RESOLUTION;
        let facts: ConfiguredWidgetTargetResolution;
        if (!currentViewer) {
            facts = { status: 'denied', reasonCode: 'widget_viewer_scope_mismatch' };
        } else if (!currentDefinition) {
            facts = { status: 'unavailable', reasonCode: 'widget_type_unavailable' };
        } else {
            let validationFailure: ConfiguredWidgetTargetResolution | null = null;
            if (bound.status === 'ready') {
                for (const field of fields) {
                    const value = readInputPath(draftInput, field.path);
                    if (value === undefined) continue;
                    const refuse = (validation: Exclude<ReturnType<typeof validateInputFieldValue>, { status: 'valid' }>): ConfiguredWidgetTargetResolution => {
                        const reasonCode = validation.reasonCode === 'input_type_option_invalid' ? 'widget_input_option_unavailable' : validation.reasonCode;
                        return { status: validation.status, reasonCode, fields: [{ path: field.path, status: validation.status, reasonCode }] };
                    };
                    const schema = validateInputFieldSchema({ field, value: value as JsonValue, type: undefined });
                    if (schema.status !== 'valid') { validationFailure = refuse(schema); break; }
                    const contextBound = inheritedInstance.bindings[field.path]?.kind === 'context';
                    const constraint = readInputFieldOptionsConstraint(field, undefined, inheritedInstance.bindings[field.path]?.kind === 'viewer', { contextBound, value: value as JsonValue });
                    const state = constraint.kind === 'dynamic' && optionReadsState
                        ? optionReadsState(field, { consumer, draftInput, values: readInputFieldSelectedValues(field, value as JsonValue) })
                        : undefined;
                    const options: readonly InputOption[] | undefined = state?.status === 'ready' ? state.options : undefined;
                    const admitted = validateInputFieldValue({
                        field,
                        value: value as JsonValue,
                        type: undefined,
                        options,
                        storedValue: true,
                        viewerPurpose: inheritedInstance.bindings[field.path]?.kind === 'viewer',
                        contextBound,
                    });
                    if (admitted.status !== 'valid') { validationFailure = refuse(admitted); break; }
                }
            }
            facts = validationFailure ?? resolveConfiguredWidgetTarget({
                scope: input.scope,
                definition: inheritedInstance.definition,
                targetKind: input.descriptor.target,
                resolvedInput: bound,
                projectContext: input.projectContext,
                repairContext: { instance: inheritedInstance, descriptor: input.descriptor },
                descriptor: input.descriptor,
                providedContext: input.providedContext,
                workspaceRefs: undefined,
                appRuntime: input.appRuntime,
                readSession: NOOP_READ_SESSION,
            });
        }
        return withWidgetInputRepairOutcome(facts, { instance: inheritedInstance, descriptor: input.descriptor });
    }, [
        enabled,
        currentViewer,
        currentDefinition,
        bound,
        fields,
        draftInput,
        consumer,
        optionReadsState,
        inheritedInstance,
        input.descriptor,
        input.scope,
        input.projectContext,
        input.providedContext,
        input.appRuntime,
    ]);

    return React.useMemo(
        () => ({ resolution, optionRequests, refreshKey }),
        [resolution, optionRequests, refreshKey],
    );
}

export function useConfiguredWidgetTarget(input: ConfiguredWidgetTargetOptions): ConfiguredWidgetTargetResolution {
    const isSessionVisible = useSessionRecordingVisibility(input.enabled !== false);
    const retentionOwner = input.instance;
    const inheritedInstance = React.useMemo(
        () => inheritWidgetGroupViewerBindingsV1(input.instance, input.groupBindings, input.descriptor.inputs?.fields ?? EMPTY_WIDGET_INPUT_FIELDS),
        [input.instance, input.groupBindings, input.descriptor.inputs?.fields],
    );
    const effectiveInput = React.useMemo(
        () => inheritedInstance === input.instance ? input : { ...input, instance: inheritedInstance },
        [input, inheritedInstance],
    );
    const facts = useConfiguredWidgetTargetFacts(effectiveInput, retentionOwner, isSessionVisible);
    return React.useMemo(
        () => withWidgetInputRepairOutcome(facts, { instance: effectiveInput.instance, descriptor: effectiveInput.descriptor, isSessionVisible }),
        [facts, effectiveInput.instance, effectiveInput.descriptor, isSessionVisible],
    );
}

function useConfiguredWidgetTargetFacts(input: ConfiguredWidgetTargetOptions, retentionOwner: WidgetInstanceV1, isSessionVisible: SessionRecordingVisibility): ConfiguredWidgetTargetResolution {
    const enabled = input.enabled !== false;
    const providedContext = React.useMemo(
        () => !input.groupBindings
            ? input.providedContext
            : composeWidgetGroupContextV1({ providedContext: input.providedContext, groupBindings: input.groupBindings }),
        [input.providedContext, input.groupBindings],
    );
    const targetDeclaration = readCachedWidgetInputTarget(input.descriptor);
    const sessionPath = targetDeclaration.kind === 'session' ? targetDeclaration.path : undefined;
    const viewer = useActiveServerAccountScope();
    const workspaceRefs = useProjectAccountWorkspaceRefs(enabled && targetDeclaration.kind === 'workspace');
    const profile = useProfile(profile => ({ id: profile.id,
        connectedAccountsV4: profile.connectedAccountsV4, connectedAccountGroupsV4: profile.connectedAccountGroupsV4 }), PROFILE_WIDGET_TARGET_KEYS);
    const purposePaths = React.useMemo(
        () => Object.entries(input.instance.bindings).filter(([path, binding]) => binding.kind === 'viewer'
            && input.descriptor.connectedAccountPurposeBindings?.some(declaration => declaration.path === path && declaration.purpose === binding.purpose)
            && input.descriptor.inputs?.fields.some(field => field.path === path && field.connectedAccountOptions === true)).map(([path]) => path),
        [input.instance.bindings, input.descriptor.connectedAccountPurposeBindings, input.descriptor.inputs?.fields],
    );
    const needsPurposeCatalog = purposePaths.length > 0;
    const purposeCatalog = useConnectedAccountCatalog('purposes', needsPurposeCatalog ? viewer : null);
    const purposeCatalogReady = purposeCatalog.status === 'ready' && !purposeCatalog.stale && purposeCatalog.value !== null;
    // Empty is meaningful only for paths which do not consume viewer purposes.
    const purposeBindings = purposeCatalogReady ? purposeCatalog.value! : NO_PURPOSE_BINDINGS;
    const currentViewer = !!viewer && (input.appRuntime.accountLifetime?.isCurrent() ?? true)
        && areServerProfileIdentifiersEquivalent(input.scope.serverId, viewer.serverId)
        && (input.scope.accountId === viewer.accountId || areServerAccountScopesEqual(viewer, input.admittedViewer));
    const authored = input.descriptor.authoredDefinition;
    const builtin = input.instance.definition.kind === 'builtin' || authored?.body.kind === 'builtin';
    const currentDefinition = isSameWidgetDefinitionV1(input.instance.definition, widgetCandidateDefinitionV1(input.descriptor));
    const targetInput = React.useMemo(
        () => currentViewer && currentDefinition && enabled && sessionPath
            ? resolveConfiguredWidgetTargetInputV1({ instance: input.instance, descriptor: input.descriptor,
                providedContext, viewerValues: {} })
            : null,
        [currentViewer, currentDefinition, enabled, sessionPath, input.instance, input.descriptor, providedContext],
    );
    const address = React.useMemo(
        () => sessionPath && targetInput?.status === 'ready'
            ? WidgetSessionAddressReadSchema.safeParse(readInputPath(targetInput.input, sessionPath)) : null,
        [sessionPath, targetInput],
    );
    const requested = address?.success && areServerProfileIdentifiersEquivalent(address.data.serverId, input.scope.serverId) ? address.data : null;
    const selectedSession = useSession(requested?.sessionId ?? '', requested?.serverId ?? input.scope.serverId);
    const selectedAccess = selectedSession?.access === undefined && selectedSession
        ? normalizeSessionAccessProjection({ share: selectedSession.accessLevel ? {
            accessLevel: selectedSession.accessLevel, canApprovePermissions: selectedSession.canApprovePermissions === true,
        } : null }, { allowLegacy: true }) : selectedSession?.access;
    const selectedIdentityMatches = requested !== null && selectedSession?.id === requested.sessionId && areServerProfileIdentifiersEquivalent(selectedSession.serverId, requested.serverId);
    const selectedCanRead = selectedIdentityMatches && selectedAccess?.capabilities.readTranscript === true;
    // A render-cache miss is not absence. Reuse the exact Session's route owner
    // without waking its transcript; denied cached targets are not hydrated.
    const hydrationAddress = requested && (!selectedSession || selectedCanRead) ? requested : null;
    const hydrateServerId = hydrationAddress?.serverId ?? input.scope.serverId;
    const hydrateOptions = React.useMemo(
        () => ({ serverId: hydrateServerId, hydrateMessages: false as const }),
        [hydrateServerId],
    );
    const selectedHydration = useHydrateSession(hydrationAddress?.sessionId ?? '', 'widgets.target.hydrate', hydrateOptions);
    const selectedRuntime = useSessionPluginRuntime({ address: !builtin && selectedCanRead ? requested : null });
    const reference = input.instance.definition;
    const installed = targetDeclaration.kind === 'session' && !builtin && requested && (!authored || authored.body.kind === 'installed')
        ? readWidgetDescriptor(selectedRuntime.pluginUiProjection, input.descriptor.sourceDefinition ?? reference)
        : input.descriptor;
    const candidate = authored && installed && (reference.kind === 'artifact' || reference.kind === 'inline')
        ? describeAuthoredWidgetDefinitionV1(authored, reference, authored.body.kind === 'installed' ? installed : null)
        : installed;
    const executableRuntime = targetDeclaration.kind === 'session' && !builtin ? selectedRuntime : input.appRuntime;
    const resolvedDescriptor = candidate ?? input.descriptor;
    const resolutionRuntime = candidate ? executableRuntime : input.appRuntime;
    const resolutionResources = React.useMemo(
        () => readCachedResourceValues(resolutionRuntime.pluginUiProjection?.resourcesById),
        [resolutionRuntime.pluginUiProjection?.resourcesById],
    );
    const executableResources = React.useMemo(
        () => executableRuntime.pluginUiProjection?.resourcesById === resolutionRuntime.pluginUiProjection?.resourcesById
            ? resolutionResources
            : readCachedResourceValues(executableRuntime.pluginUiProjection?.resourcesById),
        [executableRuntime.pluginUiProjection?.resourcesById, resolutionRuntime.pluginUiProjection?.resourcesById, resolutionResources],
    );
    const hasViewerBindingInputs = React.useMemo(() => {
        if ((resolvedDescriptor.connectedAccountPurposeBindings?.length ?? 0) > 0) return true;
        if (resolvedDescriptor.inputs?.fields.some(field => field.connectedAccountOptions === true)) return true;
        for (const binding of Object.values(input.instance.bindings)) {
            if (binding.kind === 'viewer') return true;
        }
        return false;
    }, [input.instance.bindings, resolvedDescriptor.connectedAccountPurposeBindings, resolvedDescriptor.inputs?.fields]);
    // Non-viewer widgets (e.g. Usage & Machine builtin widgets) do not read viewer profile,
    // connectedAccountProjection, or resolutionResources during input admission; decouple them
    // from those volatile dependencies so projection churn causes 0 re-validations.
    const boundProfile = hasViewerBindingInputs ? profile : null;
    const boundViewer = hasViewerBindingInputs ? viewer : null;
    const boundAdmittedViewer = hasViewerBindingInputs ? input.admittedViewer : undefined;
    const boundScope = hasViewerBindingInputs ? input.scope : undefined;
    const boundPurposeBindings = hasViewerBindingInputs ? purposeBindings : NO_PURPOSE_BINDINGS;
    const boundResolutionResources = hasViewerBindingInputs ? resolutionResources : EMPTY_WIDGET_RESOURCES;
    const boundConnectedAccountProjection = hasViewerBindingInputs ? resolutionRuntime.connectedAccountProjection : undefined;
    const bound = React.useMemo(() => {
        if (!enabled) return EMPTY_BOUND_UNAVAILABLE;
        if (!hasViewerBindingInputs) {
            return resolveConfiguredWidgetInputs({
                instance: input.instance,
                descriptor: resolvedDescriptor,
                providedContext,
                viewerValues: EMPTY_DRAFT_INPUT,
            });
        }
        const now = Date.now();
        const current = needsPurposeCatalog && !purposeCatalogReady ? { values: {}, fields: purposePaths.map(path => ({ path,
            status: 'unavailable' as const, reasonCode: 'connected_account_purpose_catalog_unavailable' })) }
            : boundProfile?.id === boundViewer?.accountId ? resolveWidgetViewerPurposeValuesV1({ instance: input.instance, descriptor: resolvedDescriptor,
            profile: boundProfile, purposeBindings: boundPurposeBindings, resources: boundResolutionResources, now,
            readAuthentication: service => boundConnectedAccountProjection?.kind === 'ready'
                ? boundConnectedAccountProjection.descriptors.find(descriptor => descriptor.pluginId === service.pluginId && descriptor.id === service.localId
                    && descriptor.availability.state === 'available')?.authentication ?? null : null,
        }) : { values: {}, fields: [] };
        const resolved = resolveConfiguredWidgetInputs({ instance: input.instance, descriptor: resolvedDescriptor, providedContext,
            viewerValues: current.values,
            validateValue: (field, value) => {
                if (input.instance.bindings[field.path]?.kind !== 'viewer' && !field.connectedAccountOptions) return { status: 'valid' };
                const selected = WidgetConnectedAccountSelectionReadSchema.safeParse(value);
                if (!selected.success) return { status: 'invalid', reasonCode: 'widgets_viewer_selection_invalid' };
                if (!boundViewer || !boundScope) return { status: 'denied', reasonCode: 'widgets_viewer_scope_mismatch' };
                const refusal = admitWidgetViewerSelectionMetadataV1({ viewer: boundViewer,
                    admittedViewer: boundAdmittedViewer,
                    ref: { surface: boundScope, instanceId: input.instance.id }, instance: input.instance,
                    descriptor: { ...resolvedDescriptor, connectedAccountDescriptors: boundConnectedAccountProjection?.kind === 'ready'
                        ? boundConnectedAccountProjection.descriptors : [] }, profile: boundProfile,
                    values: { [field.path]: selected.data }, now, purposeBindings: boundPurposeBindings,
                    resources: boundResolutionResources });
                return refusal ? { status: 'denied', reasonCode: refusal.errorCode ?? 'widgets_viewer_selection_unavailable' } : { status: 'valid' };
            },
        });
        if (current.fields.length) {
            const fields = [...current.fields, ...(resolved.status === 'ready' ? [] : resolved.fields.filter(field => !current.fields.some(issue => issue.path === field.path)))];
            const status = (['denied', 'invalid', 'unavailable', 'selection_required'] as const).find(status => fields.some(field => field.status === status))!;
            return { status, fields };
        }
        return resolved;
    }, [
        enabled,
        hasViewerBindingInputs,
        needsPurposeCatalog,
        purposeCatalogReady,
        purposePaths,
        boundProfile,
        boundViewer,
        input.instance,
        boundAdmittedViewer,
        boundScope,
        resolvedDescriptor,
        boundPurposeBindings,
        boundResolutionResources,
        boundConnectedAccountProjection,
        providedContext,
    ]);
    const fields = React.useMemo(
        () => enabled && bound.status === 'ready'
            ? resolveEffectiveInputFields({ inputHints: candidate?.inputs }, bound.input, { includeHidden: true })
            : EMPTY_EFFECTIVE_INPUT_FIELDS,
        [enabled, bound, candidate?.inputs],
    );
    const consumer = React.useMemo(
        () => ({ kind: 'widget' as const, surface: input.scope, definition: input.instance.definition,
            ...(requested ? { selectedSession: requested } : {}) }),
        [input.scope, input.instance.definition, requested],
    );
    const draftInput = bound.status === 'ready' ? bound.input : EMPTY_DRAFT_INPUT;
    const inputTypesById = executableRuntime.pluginUiProjection?.inputTypesById;
    const readInputType = React.useCallback((field: InputFieldHint) => {
        if (!field.inputType || !('pluginId' in field.inputType)) return undefined;
        const entry = inputTypesById?.[buildQualifiedPluginContributionKey(field.inputType)];
        return entry?.occurrenceId ? { identity: { pluginId: entry.pluginId, localId: entry.definition.id },
            occurrenceId: entry.occurrenceId, definition: entry.definition } : null;
    }, [inputTypesById]);
    const optionReadsDemanded = enabled && currentViewer && currentDefinition && bound.status === 'ready'
        && (builtin ? targetDeclaration.kind !== 'session' || selectedCanRead : executableRuntime.phase === 'current' && executableRuntime.interactionEnabled);
    const optionRequests = React.useMemo(
        () => optionReadsDemanded
            ? fields.filter(field => readInputFieldOptionsConstraint(field, readInputType(field),
                input.instance.bindings[field.path]?.kind === 'viewer', {
                    contextBound: input.instance.bindings[field.path]?.kind === 'context',
                    value: readInputPath(draftInput, field.path) as JsonValue | undefined,
                }).kind === 'dynamic').map(field => ({ field, consumer, draftInput,
                    // A saved value only needs its own choice checked, never the whole inventory.
                    ...(readInputPath(draftInput, field.path) !== undefined
                        ? { values: readInputFieldSelectedValues(field, readInputPath(draftInput, field.path) as JsonValue) } : {}) }))
            : EMPTY_OPTION_REQUESTS,
        [optionReadsDemanded, fields, readInputType, input.instance.bindings, draftInput, consumer],
    );
    const hasOptionRequests = optionRequests.length > 0;
    const refreshKey = React.useMemo(
        () => optionReadsDemanded && hasOptionRequests ? JSON.stringify([candidate?.inputs, fields.map(field => readInputType(field))]) : '',
        [optionReadsDemanded, hasOptionRequests, candidate?.inputs, fields, readInputType],
    );
    const optionReads = useInputFieldOptions({
        enabled: optionReadsDemanded && hasOptionRequests,
        serverId: input.scope.serverId,
        machineId: targetDeclaration.kind === 'session' ? selectedRuntime.machineId : input.appRuntime.machineId,
        pluginUiProjection: executableRuntime.pluginUiProjection,
        sessionId: requested?.sessionId,
        accountLifetime: executableRuntime.accountLifetime,
        retentionOwner,
        // A replacement serving type is a different choice authority even when
        // the saved field and its value still have the same request identity.
        refreshKey,
        // Exact native refs need discovery only when their consuming field declares it.
        requests: optionRequests,
    });
    const optionReadsState = optionReads.state;
    return React.useMemo<ConfiguredWidgetTargetResolution>(() => {
        const sessionRefusal = (status: WidgetInputIssueV1['status'], reasonCode: string): ConfiguredWidgetTargetResolution => withWidgetInputRepairOutcome({ status, reasonCode,
            ...(sessionPath ? { fields: [{ path: sessionPath, status, reasonCode }] } : {}) }, {
                instance: input.instance, descriptor: input.descriptor, isSessionVisible,
                ...(selectedIdentityMatches && selectedSession ? { sessionLabel: getSessionName(selectedSession, requested.serverId) } : {}),
            });
        if (!enabled) return WIDGET_INACTIVE_RESOLUTION;
        if (!currentViewer)
            return { status: 'denied', reasonCode: 'widget_viewer_scope_mismatch' };
        if (!currentDefinition) return { status: 'unavailable', reasonCode: 'widget_type_unavailable' };
        if (needsPurposeCatalog && purposeCatalog.status === 'loading')
            return { status: 'loading', reasonCode: 'connected_account_purpose_catalog_loading' };
        if (requested && (!selectedSession || selectedCanRead) && isSessionRouteHydrationPending(selectedHydration))
            return { status: 'loading', reasonCode: 'widget_session_hydrating' };
        if (requested && !selectedSession) {
            if (selectedHydration.kind === 'missing' && selectedHydration.cause !== 'not_found')
                return sessionRefusal('denied', 'widget_session_access_denied');
            return sessionRefusal('unavailable', 'widget_session_unavailable');
        }
        if (requested && !selectedIdentityMatches) return sessionRefusal('denied', 'widget_target_identity_mismatch');
        if (requested && !selectedCanRead) return sessionRefusal('denied', 'widget_session_access_denied');
        // A missing type during its projection's establishment is not a removal.
        // Admission waits here; current absent types still fail schema validation below.
        if (executableRuntime.phase === 'establishing' && fields.some(field => field.inputType && 'pluginId' in field.inputType && !readInputType(field)))
            return { status: 'loading', reasonCode: 'widget_projection_establishing' };
        // A readable bound Session is not an absent widget while its exact daemon
        // projection is still being established. Retained AppShell metadata names
        // the definition, but never supplies execution authority for that target.
        if (!candidate && bound.status === 'ready') {
            return {
                status: 'unavailable',
                reasonCode: !builtin && requested && selectedRuntime.phase === 'establishing'
                    ? 'widget_projection_establishing' : 'widget_type_unavailable',
            };
        }
        for (const field of fields) {
            const value = readInputPath(draftInput, field.path);
            if (value === undefined) continue;
            const type = readInputType(field);
            if (field.inputType && 'pluginId' in field.inputType && !type
                && inputTypesById?.[buildQualifiedPluginContributionKey(field.inputType)])
                return { status: 'unavailable', reasonCode: 'widget_projection_unavailable' };
            const refuse = (validation: Exclude<ReturnType<typeof validateInputFieldValue>, { status: 'valid' }>): ConfiguredWidgetTargetResolution => {
                const reasonCode = validation.reasonCode === 'input_type_option_invalid' ? 'widget_input_option_unavailable' : validation.reasonCode;
                return { status: validation.status, reasonCode, fields: [{ path: field.path, status: validation.status, reasonCode }] };
            };
            const schema = validateInputFieldSchema({ field, value: value as JsonValue, type });
            if (schema.status !== 'valid') return refuse(schema);
            const contextBound = input.instance.bindings[field.path]?.kind === 'context';
            const constraint = readInputFieldOptionsConstraint(field, type, input.instance.bindings[field.path]?.kind === 'viewer', { contextBound, value: value as JsonValue });
            // Choices are needed to pick a value, not to show one: a stored value renders while they load or
            // cannot be read. Once they are known, choices that no longer name it still retire it.
            const state = constraint.kind === 'dynamic'
                ? optionReadsState(field, { consumer, draftInput, values: readInputFieldSelectedValues(field, value as JsonValue) }) : undefined;
            const options: readonly InputOption[] | undefined = state?.status === 'ready' ? state.options : undefined;
            const admitted = validateInputFieldValue({ field, value: value as JsonValue, type, options, storedValue: true,
                viewerPurpose: input.instance.bindings[field.path]?.kind === 'viewer', contextBound });
            if (admitted.status !== 'valid') return refuse(admitted);
        }
        return resolveConfiguredWidgetTarget({
            scope: input.scope, definition: input.instance.definition, targetKind: input.descriptor.target,
            authoredBody: candidate?.authoredDefinition?.body,
            resolvedInput: bound,
            projectContext: input.projectContext,
            repairContext: { instance: input.instance, descriptor: candidate ?? input.descriptor, isSessionVisible, connection: { scope: input.scope,
                machineId: executableRuntime.phase === 'current' && executableRuntime.interactionEnabled ? executableRuntime.machineId : null,
                resources: executableResources } },
            descriptor: candidate ?? input.descriptor,
            providedContext: input.providedContext, workspaceRefs, appRuntime: input.appRuntime,
            readSession: ref => {
                if (!requested || !areServerProfileIdentifiersEquivalent(requested.serverId, ref.serverId) || requested.sessionId !== ref.sessionId)
                    return { status: 'denied', reasonCode: 'widget_target_identity_mismatch' };
                if (!selectedSession) return { status: 'unavailable', reasonCode: 'widget_session_unavailable' };
                if (!selectedCanRead)
                    return { status: 'denied', reasonCode: 'widget_session_access_denied' };
                return { status: 'ready', session: selectedSession, runtime: builtin ? input.appRuntime : selectedRuntime };
            },
        });
    }, [
        enabled,
        currentViewer,
        currentDefinition,
        needsPurposeCatalog,
        purposeCatalog.status,
        requested,
        selectedSession,
        selectedCanRead,
        selectedIdentityMatches,
        selectedHydration,
        selectedRuntime,
        executableRuntime,
        executableResources,
        fields,
        readInputType,
        candidate,
        bound,
        builtin,
        draftInput,
        inputTypesById,
        input.instance,
        input.descriptor,
        input.scope,
        input.projectContext,
        input.providedContext,
        input.appRuntime,
        optionReadsState,
        consumer,
        sessionPath,
        isSessionVisible,
        workspaceRefs,
    ]);
}
