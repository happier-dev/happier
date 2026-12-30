import { matchesQualifiedConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { VoiceTrackedSessionAddressV1Schema } from '@happier-dev/protocol/sessions/follow/voiceTrackedTargetsCompatibilityV1';
import type { ActionExecutorDeps, ActionExecutorContext, AccountProfile, ConnectedAccountUiProjectionEntryV1, PluginContributionIdentityV1, PluginProjectedResourceV2, PluginProjectionV2, QualifiedConnectedAccountPurposeBindingsV1, JsonValue, PublicActionResultById } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { readBuiltinWidgetDescriptorV1, isSameWidgetDefinitionV1, widgetCandidateDefinitionV1 } from '@happier-dev/protocol/widgets/builtinWidgetDescriptorV1';
import { readWidgetDefinitionResourcesV1 } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import { createWidgetActionInputResolverV1, composeWidgetGroupContextV1 } from '@happier-dev/protocol/widgets/widgetActionInputResolverV1';
import { readWidgetInputTargetV1, resolveConfiguredWidgetTargetInputV1, validateWidgetWorkspaceInputV1 } from '@happier-dev/protocol/widgets/widgetInputAdmissionV1';
import { isWidgetConnectedAccountSelectionEligibleV1, resolveWidgetViewerPurposeValuesV1, resolveWidgetConnectedAccountOptionsV1 } from '@happier-dev/protocol/widgets/widgetViewerPurposeV1';
import { findWidgetLayoutParentV1 } from '@happier-dev/protocol/widgets/widgetLayoutItemV1';
import { readWidgetActionSurfacePortV1 } from '@happier-dev/protocol/widgets/executeWidgetInstanceActionV1';
import { WidgetSurfaceReadV1Schema, readWidgetActionSessionTargetV1 } from '@happier-dev/protocol/widgets/actionsV1';
import type { WidgetInputBindingsV1, WidgetCandidateIdentityV1, WidgetActionInputResolverV1, WidgetInputDescriptorV1 } from '@happier-dev/protocol/widgets';
import { readInputPath } from '@happier-dev/protocol/inputs/inputPredicates';
import { admitWidgetActionSurfaceV1, readWidgetActionSurfaceAdmissionV1 } from '@happier-dev/protocol/widgets/widgetActionScopeV1';
import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { isPublicProfileWidgetSurfaceV1 } from '@happier-dev/protocol/widgets/widgetPublicProfileAdmissionV1';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

type Request = Parameters<WidgetActionInputResolverV1['resolve']>[0];
type Descriptor = WidgetInputDescriptorV1 & Readonly<{ resources?: readonly PluginContributionIdentityV1[]; resourceDeclarations?: readonly PluginProjectedResourceV2[];
    connectedAccountDescriptors?: readonly ConnectedAccountUiProjectionEntryV1[] }>;
type Candidate = Descriptor & WidgetCandidateIdentityV1 & Readonly<{
    availability: 'available' | 'unavailable' | 'denied';
    configurationAvailable?: true;
}>;

/** Overlap finite independent transport reads while preserving declaration-order failure settlement. */
async function awaitAllInOrder<T extends readonly unknown[] | []>(
    values: T,
): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
    const settled = await Promise.allSettled(values);
    for (const entry of settled) {
        if (entry.status === 'rejected') throw entry.reason;
    }
    return settled.map(entry => (entry as PromiseFulfilledResult<unknown>).value) as { -readonly [P in keyof T]: Awaited<T[P]> };
}

/** Host-specific transport reads feed the same binding/schema/options owner used by the UI. */
export function createCliWidgetInputActionDepsV1(input: Readonly<{
    serverId: string;
    accountId: string | null;
    getDeps(): ActionExecutorDeps;
    readCandidates(signal?: AbortSignal, session?: Readonly<{ serverId: string; sessionId: string }>, requiredPluginId?: string, context?: ActionExecutorContext): Promise<readonly Candidate[]>;
    readResources?(signal?: AbortSignal, session?: Readonly<{ serverId: string; sessionId: string }>, context?: ActionExecutorContext): Promise<Readonly<{
        resources: readonly PluginProjectedResourceV2[]; connectedAccountDescriptors: readonly ConnectedAccountUiProjectionEntryV1[] }>>;
    readInputTypes?(signal?: AbortSignal, session?: Readonly<{ serverId: string; sessionId: string }>, requiredPluginId?: string, context?: ActionExecutorContext): Promise<PluginProjectionV2['familiesById']['inputTypes'] | undefined>;
    readViewerPurposeContext?(signal: AbortSignal | undefined, context: ActionExecutorContext): Promise<Readonly<{ profile: AccountProfile; purposeBindings: QualifiedConnectedAccountPurposeBindingsV1 }> | null>;
    validateSession(session: Readonly<{ serverId: string; sessionId: string }>, signal: AbortSignal | undefined, context: ActionExecutorContext): Promise<boolean | Readonly<{ status: 'unavailable'; reasonCode: string }>>;
    readWorkspaceRefs?(signal: AbortSignal | undefined, context: ActionExecutorContext): Promise<readonly WorkspaceRefV1[] | null>;
}>): Pick<ActionExecutorDeps, 'widgetInputs' | 'widgetConnectedAccountOptions'> {
    const descriptors = new WeakMap<Request, Descriptor>();
    const canReadSessionDescriptor = async (session: Readonly<{ serverId: string; sessionId: string }>, request: Request) => {
        const result = await input.validateSession(session, request.signal, request.context);
        if (typeof result !== 'boolean') throw new RpcError(result.reasonCode, result.reasonCode);
        return result;
    };
    const isSessionHomeAdmitted = (serverId: string) => input.getDeps().widgetAccountScope?.()?.isSameServerId?.(serverId)
        ?? areServerProfileIdentifiersEquivalent(input.serverId, serverId);
    const readSurfaceAdmission = (request: Request) => request.admittedSurfaceRead
        ? Promise.resolve({ ok: true as const, read: request.admittedSurfaceRead })
        : readWidgetActionSurfaceAdmissionV1(input.getDeps(), request.ref.surface, { ...request.context, signal: request.signal });
    const groupBindings = new WeakMap<Request, Promise<WidgetInputBindingsV1 | undefined>>();
    const readGroupBindings = (request: Request) => {
        if (request.groupBindings !== undefined) return Promise.resolve(request.groupBindings);
        let pending = groupBindings.get(request);
        if (!pending) {
            pending = (async () => {
                if (!input.accountId) return undefined;
                const admitted = await readSurfaceAdmission(request);
                if (!admitted.ok) return undefined;
                const port = readWidgetActionSurfacePortV1(input.getDeps(), request.ref.surface);
                if (!port) return undefined;
                const read = WidgetSurfaceReadV1Schema.safeParse(admitted.read ?? await port.read(request.ref.surface, request.context, request.signal));
                request.signal?.throwIfAborted();
                return read.success && sameStrictJsonValue(read.data.surface, request.ref.surface)
                    ? (request.ref.surface.owner.kind === 'workBoard' ? read.data.context
                        : findWidgetLayoutParentV1(read.data.items ?? [], request.ref.instanceId)?.context) : undefined;
            })();
            groupBindings.set(request, pending);
        }
        return pending;
    };
    const readViewerPurpose = async (request: Request, descriptor = descriptors.get(request)):
        Promise<ReturnType<typeof resolveWidgetViewerPurposeValuesV1> | null> => {
        if (!descriptor || !input.accountId) return null;
        if (!Object.values(request.instance.bindings).some(binding => binding.kind === 'viewer')) return { values: {}, fields: [] };
        if (!(await readSurfaceAdmission(request)).ok) return null;
        const current = await input.readViewerPurposeContext?.(request.signal, request.context);
        request.signal?.throwIfAborted();
        if (!current) return { values: {}, fields: Object.entries(request.instance.bindings).flatMap(([path, binding]) =>
            binding.kind === 'viewer' ? [{ path, status: 'unavailable' as const, reasonCode: 'widget_viewer_purpose_authority_unavailable' }] : []) };
        if (current.profile.id !== input.accountId) return null;
        return resolveWidgetViewerPurposeValuesV1({ ...current, instance: request.instance, descriptor,
            resources: descriptor.resourceDeclarations ?? [], now: Date.now(), readAuthentication: service => descriptor.connectedAccountDescriptors?.find(candidate =>
                matchesQualifiedConnectedAccountDescriptorV1(candidate, service) && candidate.availability.state === 'available')?.authentication ?? null });
    };
    const readContext = (request: Request): Readonly<Record<string, readonly JsonValue[]>> => {
        const area = request.context.widgetAreaContext;
        if (area && sameStrictJsonValue(area.surface, request.ref.surface)) return area.values;
        const owner = request.ref.surface.owner;
        return owner.kind === 'sessionBoard' || owner.kind === 'companion'
            ? { session: [{ serverId: request.ref.surface.serverId, sessionId: owner.sessionId }] } : {};
    };
    const readProvidedContext = async (request: Request) => composeWidgetGroupContextV1({ providedContext: readContext(request), groupBindings: await readGroupBindings(request) });
    return { widgetConnectedAccountOptions: async ({ consumer, fieldPath, context }) => {
        const unavailable = { ok: false as const, errorCode: 'widget_connected_account_options_unavailable', error: 'widget_connected_account_options_unavailable' };
        if (!input.accountId) return unavailable;
        const refusal = await admitWidgetActionSurfaceV1(input.getDeps(), consumer.surface, context);
        if (refusal) return refusal;
        if (consumer.surface.owner.kind === 'sessionBoard') return { ok: false, errorCode: 'widgets_viewer_selection_unavailable', error: 'widgets_viewer_selection_unavailable' };
        const reference = consumer.definition;
        if (reference.kind === 'artifact' && consumer.surface.accountId !== input.accountId) return unavailable;
        const authored = reference.kind === 'inline' ? reference.definition
            : reference.kind === 'artifact' ? await input.getDeps().widgetDefinitionArtifacts?.get(reference.artifactId, context.signal) : null;
        if ((reference.kind === 'inline' || reference.kind === 'artifact') && !authored) return unavailable;
        const definition = authored?.body.kind === 'installed' || authored?.body.kind === 'builtin' ? authored.body : reference;
        const sessionTarget = readWidgetActionSessionTargetV1(consumer.surface, consumer.selectedSession);
        context.signal?.throwIfAborted();
        const [candidates, resources, current] = await awaitAllInOrder([
            input.readCandidates(context.signal, sessionTarget,
                definition.kind === 'installed' ? definition.surface.pluginId : undefined, context),
            authored && authored.body.kind !== 'installed' && authored.body.kind !== 'builtin'
                ? input.readResources?.(context.signal, sessionTarget, context) ?? Promise.resolve(null)
                : Promise.resolve(null),
            input.readViewerPurposeContext?.(context.signal, context) ?? Promise.resolve(null),
        ]);
        const candidate = candidates.find(candidate => candidate.availability === 'available'
            && isSameWidgetDefinitionV1(widgetCandidateDefinitionV1(candidate), definition));
        const native = definition.kind === 'builtin' ? readBuiltinWidgetDescriptorV1(definition) : null;
        const descriptor: Descriptor | undefined = authored?.body.kind === 'builtin'
            ? native ? { ...native, ...authored } : undefined
            : authored && authored.body.kind !== 'installed'
            ? { ...authored, resources: readWidgetDefinitionResourcesV1(authored), resourceDeclarations: resources?.resources ?? [] }
            : candidate && (authored ? { ...candidate, sizeDeclaration: authored.sizeDeclaration, inputs: authored.inputs, inputSchema: authored.inputSchema,
                connectedAccountPurposeBindings: authored.connectedAccountPurposeBindings } : candidate);
        context.signal?.throwIfAborted();
        if (!descriptor || current?.profile.id !== input.accountId) return unavailable;
        return resolveWidgetConnectedAccountOptionsV1({ descriptor, resources: descriptor.resourceDeclarations ?? [],
            profile: current.profile, path: fieldPath, now: Date.now() }) ?? unavailable;
    }, widgetInputs: createWidgetActionInputResolverV1({
        readGroupBindings,
        readDescriptor: async request => {
            if (!input.accountId || !(await readSurfaceAdmission(request)).ok) return null;
            if (request.instance.definition.kind === 'builtin') {
                const descriptor = readBuiltinWidgetDescriptorV1(request.instance.definition);
                if (descriptor && readWidgetInputTargetV1(descriptor).kind !== 'invalid') descriptors.set(request, descriptor);
                return descriptor;
            }
            const reference = request.instance.definition;
            if (reference.kind === 'artifact' && request.ref.surface.accountId !== input.accountId) return null;
            const authored = reference.kind === 'artifact' ? await input.getDeps().widgetDefinitionArtifacts?.get(reference.artifactId, request.signal)
                : reference.kind === 'inline' ? reference.definition : null;
            if ((reference.kind === 'artifact' || reference.kind === 'inline') && !authored) return null;
            if (isPublicProfileWidgetSurfaceV1(request.ref.surface)) {
                const definition = authored?.body.kind === 'installed' ? authored.body : reference;
                const candidate = definition.kind === 'installed' ? (await input.readCandidates(request.signal, undefined, definition.surface.pluginId, request.context))
                    .find(candidate => candidate.availability === 'available' && isSameWidgetDefinitionV1(widgetCandidateDefinitionV1(candidate), definition)) : null;
                const descriptor = authored ? { ...candidate, ...authored, authoredDefinition: authored } : candidate;
                if (descriptor) descriptors.set(request, descriptor);
                return descriptor ?? null;
            }
            if (authored?.body.kind === 'builtin') {
                const native = readBuiltinWidgetDescriptorV1(authored.body);
                if (!native) return null;
                const descriptor: Descriptor = { ...native, ...authored };
                if (readWidgetInputTargetV1(descriptor).kind === 'invalid') return null;
                descriptors.set(request, descriptor);
                return descriptor;
            }
            if (authored && authored.body.kind !== 'installed') {
                const resources = readWidgetDefinitionResourcesV1(authored);
                // Self-contained definitions already carry their input metadata.
                // Only Resource consumers need declarations from a Machine registry, and one that names its
                // Session takes them from there; the surface's own host answers for the others.
                const readHostResources = async () => resources.length > 0
                    ? await input.readResources?.(request.signal, readWidgetActionSessionTargetV1(request.ref.surface), request.context) : undefined;
                const hostResourcesFirst = readWidgetInputTargetV1(authored).kind !== 'session'
                    || Object.values(request.instance.bindings).some(binding => binding.kind === 'viewer');
                const projection = hostResourcesFirst ? await readHostResources() : undefined;
                let descriptor: Descriptor = { sizeDeclaration: authored.sizeDeclaration, inputs: authored.inputs, inputSchema: authored.inputSchema, sessionInputPath: authored.sessionInputPath,
                    connectedAccountPurposeBindings: authored.connectedAccountPurposeBindings, resources,
                    resourceDeclarations: projection?.resources ?? [], connectedAccountDescriptors: projection?.connectedAccountDescriptors ?? [] };
                const targetDeclaration = readWidgetInputTargetV1(descriptor);
                if (targetDeclaration.kind === 'invalid') return null;
                if (targetDeclaration.kind === 'session') {
                    request.signal?.throwIfAborted();
                    const [providedContext, viewerPurpose] = await awaitAllInOrder([
                        readProvidedContext(request),
                        readViewerPurpose(request, descriptor),
                    ]);
                    const bound = resolveConfiguredWidgetTargetInputV1({ instance: request.instance, descriptor, providedContext,
                        viewerValues: viewerPurpose?.values ?? {} });
                    const session = bound.status === 'ready' ? VoiceTrackedSessionAddressV1Schema.safeParse(readInputPath(bound.input, targetDeclaration.path)) : null;
                    if (session?.success && isSessionHomeAdmitted(session.data.serverId) && await canReadSessionDescriptor(session.data, request)) {
                        const target = resources.length > 0 ? await input.readResources?.(request.signal, session.data, request.context) : undefined;
                        descriptor = { ...descriptor, resourceDeclarations: target?.resources ?? [], connectedAccountDescriptors: target?.connectedAccountDescriptors ?? [] };
                    } else if (bound.status === 'ready') return null;
                    else if (!hostResourcesFirst) {
                        const host = await readHostResources();
                        descriptor = { ...descriptor, resourceDeclarations: host?.resources ?? [], connectedAccountDescriptors: host?.connectedAccountDescriptors ?? [] };
                    }
                }
                descriptors.set(request, descriptor);
                return descriptor;
            }
            const definition = authored?.body.kind === 'installed' ? authored.body : reference;
            const matches = (candidate: Candidate) => (candidate.availability === 'available'
                || request.admission === 'configuration' && candidate.configurationAvailable === true)
                && isSameWidgetDefinitionV1(widgetCandidateDefinitionV1(candidate), definition);
            const ownerSession = readWidgetActionSessionTargetV1(request.ref.surface);
            const requiredPluginId = definition.kind === 'installed' ? definition.surface.pluginId : undefined;
            const savedForSession = authored ? readWidgetInputTargetV1(authored).kind === 'session' : false;
            let candidate = savedForSession ? undefined
                : (await input.readCandidates(request.signal, ownerSession, requiredPluginId, request.context)).find(matches);
            // A saved definition supplies its exact target field, so the surface's own
            // host is not asked for it. Bare installed copies discover metadata through
            // a unique current binding value, retaining exact Session access checks.
            if (!candidate && !authored) {
                const providedContext = await readProvidedContext(request);
                const eligibleBindings: Array<Readonly<{ path: string; target: { serverId: string; sessionId: string } }>> = [];
                for (const [path, binding] of Object.entries(request.instance.bindings)) {
                    const values = binding.kind === 'value' ? [binding.value]
                        : binding.kind === 'context' ? providedContext[binding.slot] ?? [] : [];
                    if (values.length !== 1) continue;
                    const target = VoiceTrackedSessionAddressV1Schema.safeParse(values[0]);
                    if (!target.success || !isSessionHomeAdmitted(target.data.serverId)) continue;
                    eligibleBindings.push({ path, target: target.data });
                }
                request.signal?.throwIfAborted();
                const discoveredGroups = await awaitAllInOrder(eligibleBindings.map(async ({ path, target }) => {
                    if (!await canReadSessionDescriptor(target, request)) return [];
                    request.signal?.throwIfAborted();
                    return (await input.readCandidates(request.signal, target, requiredPluginId, request.context)).filter(candidate => {
                        const declaration = readWidgetInputTargetV1(candidate);
                        return matches(candidate) && declaration.kind === 'session' && declaration.path === path;
                    });
                }));
                const discovered = discoveredGroups.flat();
                if (discovered.length !== 1) return null;
                candidate = discovered[0];
            }
            const targetDescriptor = authored && readWidgetInputTargetV1(authored).kind !== 'app' ? authored : candidate;
            const targetDeclaration = targetDescriptor ? readWidgetInputTargetV1(targetDescriptor) : null;
            if (targetDeclaration?.kind === 'invalid') return null;
            if (targetDescriptor && targetDeclaration?.kind === 'session') {
                request.signal?.throwIfAborted();
                const [providedContext, viewerPurpose] = await awaitAllInOrder([
                    readProvidedContext(request),
                    readViewerPurpose(request, targetDescriptor),
                ]);
                const bound = resolveConfiguredWidgetTargetInputV1({ instance: request.instance, descriptor: targetDescriptor,
                    providedContext, viewerValues: viewerPurpose?.values ?? {} });
                const target = bound.status === 'ready' ? VoiceTrackedSessionAddressV1Schema.safeParse(readInputPath(bound.input, targetDeclaration.path)) : null;
                if (target?.success && isSessionHomeAdmitted(target.data.serverId) && await canReadSessionDescriptor(target.data, request)) {
                    const current = (await input.readCandidates(request.signal, target.data, requiredPluginId, request.context)).find(matches);
                    candidate = current && sameStrictJsonValue(readWidgetInputTargetV1(current), targetDeclaration) ? current : undefined;
                } else return null;
            }
            if (!candidate || authored && !sameStrictJsonValue(readWidgetInputTargetV1(candidate), readWidgetInputTargetV1(authored))) return null;
            const descriptor = authored ? { ...candidate, sizeDeclaration: authored.sizeDeclaration, inputs: authored.inputs, inputSchema: authored.inputSchema,
                sessionInputPath: authored.sessionInputPath, connectedAccountPurposeBindings: authored.connectedAccountPurposeBindings } : candidate;
            descriptors.set(request, descriptor);
            return descriptor;
        },
        readContext: async request => readContext(request),
        readViewerValues: async request => (await readViewerPurpose(request)) ?? { values: {} },
        readInputType: async (field, request) => {
            if (!field.inputType || 'hostType' in field.inputType) return null;
            const descriptor = descriptors.get(request);
            if (!descriptor) return null;
            const targetDeclaration = readWidgetInputTargetV1(descriptor);
            if (targetDeclaration.kind === 'invalid') return null;
            request.signal?.throwIfAborted();
            const [providedContext, viewerPurpose] = await awaitAllInOrder([
                readProvidedContext(request),
                readViewerPurpose(request),
            ]);
            const bound = resolveConfiguredWidgetTargetInputV1({ instance: request.instance, descriptor,
                providedContext, viewerValues: viewerPurpose?.values ?? {} });
            const selected = targetDeclaration.kind === 'session' && bound.status === 'ready'
                ? VoiceTrackedSessionAddressV1Schema.safeParse(readInputPath(bound.input, targetDeclaration.path)) : null;
            // The widget's selected daemon projection is the type catalog for
            // standalone callers, runtime hosts and saved definitions alike.
            const types = await input.readInputTypes?.(request.signal,
                readWidgetActionSessionTargetV1(request.ref.surface, selected?.success ? selected.data : undefined), field.inputType.pluginId, request.context);
            request.signal?.throwIfAborted();
            const entry = types?.entriesById[buildQualifiedPluginContributionKey(field.inputType)];
            return entry?.occurrenceId && entry.pluginId === field.inputType.pluginId && entry.definition.id === field.inputType.localId
                ? { identity: field.inputType, occurrenceId: entry.occurrenceId, definition: entry.definition } : null;
        },
        validateValue: async (field, value, request) => {
            const binding = request.instance.bindings[field.path];
            if (binding?.kind === 'viewer') {
                const supplied = QualifiedConnectedAccountRefSchema.safeParse(value);
                const current = await readViewerPurpose(request);
                const own = current?.values[field.path];
                if (!supplied.success) return { status: 'invalid', reasonCode: 'widgets_viewer_selection_invalid' };
                if (!current || !own) return { status: 'unavailable', reasonCode: current?.fields.find(issue => issue.path === field.path)?.reasonCode ?? 'widget_viewer_connection_missing' };
                return isWidgetConnectedAccountSelectionEligibleV1({ field, binding, surface: request.ref.surface,
                    selection: supplied.data, viewerValues: current.values, profile: null, now: Date.now() })
                    ? { status: 'valid' } : { status: 'denied', reasonCode: 'widgets_viewer_selection_unavailable' };
            }
            if (field.connectedAccountOptions) {
                const supplied = QualifiedConnectedAccountRefSchema.safeParse(value);
                if (!supplied.success) return { status: 'invalid', reasonCode: 'widgets_viewer_selection_invalid' };
                const current = await input.readViewerPurposeContext?.(request.signal, request.context);
                if (!current || current.profile.id !== input.accountId || !isWidgetConnectedAccountSelectionEligibleV1({ field, binding,
                    surface: request.ref.surface, selection: supplied.data, viewerValues: {}, profile: current.profile, now: Date.now() }))
                    return { status: 'denied', reasonCode: 'widgets_viewer_selection_unavailable' };
                return { status: 'valid' };
            }
            const descriptor = descriptors.get(request);
            const target = descriptor ? readWidgetInputTargetV1(descriptor) : null;
            if (target?.kind === 'invalid') return { status: 'unavailable', reasonCode: target.reasonCode };
            if (target?.kind === 'workspace' && target.path === field.path) {
                const workspaceRefs = await input.readWorkspaceRefs?.(request.signal, request.context);
                request.signal?.throwIfAborted();
                if (!(await readSurfaceAdmission(request)).ok)
                    return { status: 'denied', reasonCode: 'widget_target_scope_mismatch' };
                if (!workspaceRefs) return { status: 'unavailable', reasonCode: 'widget_workspace_authority_unavailable' };
                return validateWidgetWorkspaceInputV1({ value, serverId: input.serverId, workspaceRefs }, {
                    normalizeServerId: serverId => isSessionHomeAdmitted(serverId) ? input.serverId : serverId,
                });
            }
            if (target?.kind !== 'session' || target.path !== field.path) return { status: 'valid' };
            const session = VoiceTrackedSessionAddressV1Schema.safeParse(value);
            if (!session.success) return { status: 'invalid', reasonCode: 'widget_session_selection_invalid' };
            if (!isSessionHomeAdmitted(session.data.serverId)) return { status: 'denied', reasonCode: 'widget_target_scope_mismatch' };
            const admission = await input.validateSession(session.data, request.signal, request.context);
            return typeof admission === 'boolean'
                ? admission ? { status: 'valid' } : { status: 'denied', reasonCode: 'widget_session_access_denied' }
                : admission;
        },
        resolveOptions: async (field, value, request, values) => {
            const descriptor = descriptors.get(request);
            const target = descriptor ? readWidgetInputTargetV1(descriptor) : null;
            const selected = target?.kind === 'session' ? VoiceTrackedSessionAddressV1Schema.safeParse(readInputPath(value, target.path)) : null;
            const executor = createActionExecutor(input.getDeps());
            const result = await executor.execute('action.options.resolve', {
                consumer: { kind: 'widget', surface: request.ref.surface, definition: request.instance.definition,
                    ...(selected?.success ? { selectedSession: selected.data } : {}) },
                fieldPath: field.path, draftInput: value, values,
            }, { ...request.context, ...(request.signal ? { signal: request.signal } : {}) });
            if (!result.ok) return { status: result.errorCode === 'credential_scope_denied' ? 'denied' : 'unavailable', reasonCode: result.errorCode ?? 'widget_input_options_unavailable' };
            return (getActionSpec('action.options.resolve').outputSchema!.parse(result.result) as PublicActionResultById['action.options.resolve']).options;
        },
    }) };
}
