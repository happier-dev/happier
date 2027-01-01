import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { qualifiedPurposeKey, type QualifiedConnectedAccountPurposeBindingV1, type QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { ProviderBoundModelRef } from '@happier-dev/protocol/providers/model-selection';
import type { SessionModelRefV2 } from '@happier-dev/protocol/providers/selection/v2';
import type { SavedSecretSlotBindingsV1 } from '@happier-dev/protocol/providers/settings/v1';
import type { ProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/v1';
import { ProviderContributionV1Schema } from '@happier-dev/protocol/providers/contributions';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { TeamCredentialRouteV1 } from '@happier-dev/protocol/teams';
import { resolveSavedSecretSlotBindingIdV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { t } from '@/text';
import type { DaemonProviderModelProjectionGroupV1 } from '@happier-dev/protocol/rpc';
import { presentProviderConnectionIdentity } from '@/providers/connection/presentation';
import { formatConnectedAccountNameInline, type QualifiedConnectedAccountTargetPresentation } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';

export type RouteSelection = ProviderBoundModelRef | SessionModelRefV2 | null;
export type ProviderRouteSource = Readonly<{
    connectionId: string; providerName: string; connectionName: string;
    connectionRole: 'default' | 'named'; connectionDisplayNameMode: 'automatic' | 'custom';
    suppressedConnectedServiceIds?: readonly string[];
}> & Partial<Pick<DaemonProviderModelProjectionGroupV1, 'authorization' | 'rows'>>;
export type SessionRoute = Readonly<
    /** `pending`: what names this route is still being read; without it the answer is that nothing names it. */
    { kind: 'unknown'; pending?: true } |
    { kind: 'native'; sourceLabel: string; authSource: 'native' | 'connected' | 'mixed' | 'unknown'; connectedCount: number; modelId: string | null } |
    /** No `connectionId` when only the Session's own binding names the connected account. */
    { kind: 'provider'; connectionId: string | null; sourceLabel: string | null; modelId: string; unavailable: boolean;
        connectedAccountBindings?: readonly QualifiedConnectedAccountPurposeBindingV1[];
        connectedAccountEndpointTemplateId?: Extract<SessionModelRefV2, { source: 'connected_account' }>['endpointTemplateId'] } |
    { kind: 'team'; teamId: string | null; resourceId: string; deliveryMode: TeamCredentialRouteV1; sourceLabel: string | null; modelId: string }
>;
export type SessionRoutePresentationInput = Readonly<{
    phase: 'draft' | 'running'; selection: RouteSelection;
    appliedSelection?: RouteSelection; transitionPending?: boolean;
    /** Presentation-only evidence from the canonical model disposition; never live runtime authority. */
    reportedSelection?: RouteSelection;
    native: Readonly<{ label: string; authSource: 'native' | 'connected' | 'mixed' | 'unknown'; connectedCount: number }>;
    /** Runtime binding display snapshot, not a recomputed proposed connection. */
    appliedProviderSource?: ProviderRouteSource | null;
    /** Exact admitted choices; model refs alone identify a purpose, never its Account or Pool. */
    appliedConnectedAccountBindings?: readonly QualifiedConnectedAccountPurposeBindingV1[];
    selectedConnectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1;
    /** Safe names from the existing Account presentation owner; null retains an unreadable target. */
    connectedAccountTargetLabels?: readonly Readonly<{ target: QualifiedConnectedAccountPurposeBindingTargetV1; label: string | null }>[];
    sources?: readonly ProviderRouteSource[];
    /** The names or sources above have not answered yet. */
    answerPending?: boolean;
    teamSources?: readonly Readonly<{ teamId: string | null; resourceId: string; displayName: string; sharerLabel?: string | null }>[];
}>;

/** Discloses only credential use for the resolved route, without returning its private SavedSecret reference. */
export function projectProviderRouteSignInPurposes(input: Readonly<{
    route: SessionRoute;
    machineId: string;
    secretBindings?: SavedSecretSlotBindingsV1;
    /** Null means the source declares no runtime credential, even if a retired binding remains. */
    credentialSlotId?: string | null;
    /** Already resolved, locally materialized managed-purpose names. */
    managedSignInPurposes?: readonly string[];
}>): readonly string[] {
    if (input.route.kind !== 'provider' || !input.route.sourceLabel || !input.machineId) return [];
    if (input.managedSignInPurposes) return input.managedSignInPurposes;
    if (input.credentialSlotId === null) return [];
    return resolveSavedSecretSlotBindingIdV1(input.secretBindings, input.machineId, input.credentialSlotId ?? 'apiKey')
        ? [input.route.sourceLabel] : [];
}

/** How one saved connection is named as a source; a connection's own name stands in for a Provider that isn't read here. */
export function readProviderConnectionRouteSource(connection: ProviderConnectionV1, contributionName?: string): ProviderRouteSource {
    return { connectionId: connection.id,
        providerName: connection.source.kind === 'custom' ? connection.source.template.name : contributionName ?? connection.displayName,
        connectionName: connection.displayName, connectionRole: connection.role, connectionDisplayNameMode: connection.displayNameMode };
}

/** Safe selected connection facts from the same admitted target descriptor that launch consumes. */
export function readProviderConnectionDisclosureSource(input: Readonly<{
    connection: ProviderConnectionV1;
    projection: PluginProjectionV2 | null | undefined;
    machineId: string;
    resolveServiceTitle: (service: PluginContributionIdentityV1) => string;
}>): Readonly<{ source: ProviderRouteSource; credentialSlotId: string | null; managedSignInPurposes?: readonly string[] }> {
    const connection = input.connection;
    const projected = connection.source.kind === 'contribution'
        ? input.projection?.familiesById.providers?.entriesById[connection.source.contributionKey] : null;
    const parsed = ProviderContributionV1Schema.safeParse(projected?.definition);
    const definition = parsed.success ? parsed.data : null;
    const credential = connection.source.kind === 'custom' ? connection.source.template.credential : definition?.credential;
    const source = readProviderConnectionRouteSource(connection, definition?.name);
    if (connection.deployment.kind !== 'managedLocal') return { source,
        credentialSlotId: credential?.transports.some(transport => transport.uses.includes('runtime')) ? credential.slotId : null };
    const local = !connection.gatewayPlacement || connection.gatewayPlacement.kind === 'sessionMachine'
        || connection.gatewayPlacement.machineId === input.machineId;
    const managedSignInPurposes = local ? (definition?.connectedAccounts ?? []).flatMap(declaration => {
        const target = connection.purposeBindingDefaults?.[declaration.purpose];
        if (!target) return [];
        const service = target.kind === 'account' ? target.account.service : target.service;
        return [input.resolveServiceTitle(service)];
    }) : [];
    return { source, credentialSlotId: null, managedSignInPurposes: [...new Set(managedSignInPurposes)] };
}

export function providerConnectionSourceLabel(source: Omit<ProviderRouteSource, 'connectionId'>): string {
    return presentProviderConnectionIdentity({ providerName: source.providerName, displayName: source.connectionName,
        role: source.connectionRole, displayNameMode: source.connectionDisplayNameMode }).sourceLabel;
}
/**
 * The model picker's heading for the Agent's own models: the account or pool it signs in with.
 * Null while it uses only its own sign-in (or that is unknown), where the picker keeps "Built-in".
 */
export function presentNativeRouteSourceLabel(
    native: Readonly<{ label: string; authSource: 'native' | 'connected' | 'mixed' | 'unknown' }>,
): string | null {
    return native.authSource === 'connected' || native.authSource === 'mixed' ? native.label : null;
}

function routeSourceLabel(route: SessionRoute, nativeLabel: string): string | null {
    switch (route.kind) {
        case 'unknown': return null;
        case 'native': return nativeLabel;
        case 'provider': return route.sourceLabel;
        case 'team': return route.sourceLabel ?? t('teams.credentials.title');
    }
}

/** Whether two routes go through the same source: the Agent's own account, one connection or one Team resource. */
function isSameRouteSource(left: SessionRoute, right: SessionRoute): boolean {
    switch (left.kind) {
        case 'unknown': return false;
        case 'native': return right.kind === 'native';
        case 'provider': return right.kind === 'provider'
            && right.connectedAccountEndpointTemplateId === left.connectedAccountEndpointTemplateId
            // Discovery assigns a presentation group id; a Connected Account model's declared
            // source is its qualified purpose, exact target and endpoint, not that group id.
            && (right.connectionId === left.connectionId || (left.connectedAccountEndpointTemplateId !== undefined
                && Boolean(left.connectedAccountBindings?.length && right.connectedAccountBindings?.length)))
            && (left.connectedAccountBindings?.length ?? 0) === (right.connectedAccountBindings?.length ?? 0)
            && (left.connectedAccountBindings ?? []).every(binding => right.connectedAccountBindings?.some(other => sameStrictJsonValue(binding, other)));
        case 'team': return right.kind === 'team' && right.teamId === left.teamId && right.resourceId === left.resourceId;
    }
}

/** The applied route, or while it is unreadable the last reported one; never a guess from the selection. */
export function readRunningRoute(presentation: Readonly<{ applied: SessionRoute; reported?: SessionRoute }>): SessionRoute {
    return presentation.applied.kind === 'unknown' ? presentation.reported ?? presentation.applied : presentation.applied;
}

/**
 * Whether the armed change keeps the source the session already runs through and changes only its
 * model (D15). The composer then names that model, not the unchanged source.
 */
export function isArmedModelOnlySessionChange(
    presentation: Readonly<{ applied: SessionRoute; pending: SessionRoute | null; reported?: SessionRoute }>,
): boolean {
    return presentation.pending !== null && isSameRouteSource(readRunningRoute(presentation), presentation.pending);
}

/**
 * The source a running session continues through once the next message is sent (D15): a route
 * picked while it runs is armed for that message, like an Agent switch. Null when nothing is armed,
 * when the armed source cannot be named, or when only the model changes within the source that
 * already runs — the route does not switch, so naming it as "next" would claim a change that isn't.
 */
export function presentArmedSessionRouteSource(
    presentation: Readonly<{ applied: SessionRoute; pending: SessionRoute | null; reported?: SessionRoute }>,
    native: Readonly<{ label: string }>,
): string | null {
    if (!presentation.pending || isArmedModelOnlySessionChange(presentation)) return null;
    return routeSourceLabel(presentation.pending, native.label);
}

type NativeRouteSource = Readonly<{
    label: string;
    authSource: 'native' | 'connected' | 'mixed' | 'unknown';
    /** `label` is the account chosen while an answer still runs on the one before it. */
    accountChanged?: boolean;
}>;

/**
 * The composer chip's words for a route (D6). The native case keeps the incumbent account label,
 * which follows the user's account choice as they make it. An armed change is named as what comes
 * next ("Next via …") — a choice already made, not something that needs attention. A missing runner
 * observation retains coherent last-reported route presentation, without granting it live authority.
 * An unreadable running route stays unavailable, rather than inheriting the Agent's native label.
 */
export function presentSessionRouteChip(
    presentation: Readonly<{ applied: SessionRoute; pending: SessionRoute | null; reported?: SessionRoute }>,
    native: NativeRouteSource,
): Readonly<{ label: string }> | null {
    const route = presentSessionRouteSource(presentation, native);
    if (route === null) {
        const running = readRunningRoute(presentation);
        return running.kind === 'unknown' ? { label: t(running.pending ? 'common.loading' : 'common.unavailable') } : null;
    }
    return {
        label: route.kind === 'armed' ? t('connectedServices.authChip.nextVia', { source: route.source })
            : route.kind === 'own_sign_in' ? t('connectedServices.authChip.runsThroughOwnSignIn')
                : t('connectedServices.authChip.runsThrough', { source: route.source }),
    };
}

/**
 * The route's source alone, for a field select whose field name ("Runs through") is said apart from its value: an
 * armed change, the Agent's own sign-in, or the source a running route goes through. `null` as for the chip.
 */
export function presentSessionRouteSource(
    presentation: Readonly<{ applied: SessionRoute; pending: SessionRoute | null; reported?: SessionRoute }>,
    native: NativeRouteSource,
): Readonly<{ kind: 'armed' | 'own_sign_in' | 'source'; source: string }> | null {
    const armed = presentArmedSessionRouteSource(presentation, native);
    if (armed) return { kind: 'armed', source: armed };
    const applied = readRunningRoute(presentation);
    if (native.accountChanged && (presentation.pending ?? applied).kind === 'native') return { kind: 'armed', source: native.label };
    if (applied.kind === 'native' && native.authSource === 'unknown') return null;
    const source = routeSourceLabel(applied, native.label);
    if (!source) return null;
    return applied.kind === 'native' && native.authSource === 'native'
        ? { kind: 'own_sign_in', source: t('connectedServices.authModal.nativeAuthTitle') } : { kind: 'source', source };
}

/** One account or pool as a route names it; null when the Account no longer has it. */
export function connectedAccountRouteLabel(
    presentation: Pick<QualifiedConnectedAccountTargetPresentation, 'primaryLabel' | 'identityLabel' | 'targetMissing'>,
): string | null {
    return presentation.targetMissing ? null : formatConnectedAccountNameInline({
        primaryLabel: presentation.primaryLabel, identityLabel: presentation.identityLabel ?? null });
}

export function readProviderRouteConnectionId(selection: RouteSelection): string | null {
    return selection && 'source' in selection
        ? selection.source === 'account_provider_connection' ? selection.providerConnectionId : null
        : selection?.providerConnectionId ?? null;
}

/** Match projected rows by the full authored source, including the Provider purpose and endpoint. */
export function readProjectedConnectedAccountRoute(selection: Extract<SessionModelRefV2, { source: 'connected_account' }>,
    sources: readonly ProviderRouteSource[] | undefined, binding?: QualifiedConnectedAccountPurposeBindingV1) {
    const key = sessionModelSelectionKey(selection);
    let match: { source: ProviderRouteSource; row: NonNullable<ProviderRouteSource['rows']>[number] } | null = null;
    for (const source of sources ?? []) {
        const row = source.rows?.find(row => sessionModelSelectionKey(row.ref) === key
            && (!binding || row.gatewaySlots?.some(slot => sameStrictJsonValue(slot, binding))));
        if (!row) continue;
        // A purpose-only ref can appear under more than one Account or Pool.
        if (match && match.source.connectionId !== source.connectionId) return null;
        match = { source, row };
    }
    return match;
}

export function resolveSessionRoutePresentation(input: SessionRoutePresentationInput): Readonly<{ applied: SessionRoute; pending: SessionRoute | null; reported?: SessionRoute }> {
    const accountLabelFor = (bindings: readonly QualifiedConnectedAccountPurposeBindingV1[]): string | null => {
        const labels = bindings.map(binding => input.connectedAccountTargetLabels?.find(entry => sameStrictJsonValue(entry.target, binding.target))?.label);
        if (labels.some(label => !label)) return null;
        return [...new Set(labels)].join(', ');
    };
    const boundSourceLabel = (source: ProviderRouteSource, bindings: readonly QualifiedConnectedAccountPurposeBindingV1[]): string | null => {
        if (!bindings.length) return providerConnectionSourceLabel(source);
        const accountLabel = accountLabelFor(bindings);
        return accountLabel === null ? null : `${providerConnectionSourceLabel(source)} · ${accountLabel}`;
    };
    const resolve = (selection: RouteSelection, applied: boolean): SessionRoute => {
        if (selection && 'source' in selection && selection.source === 'team_resource') {
            const source = input.teamSources?.find(source => source.teamId === selection.teamId && source.resourceId === selection.resourceId);
            return { kind: 'team', teamId: selection.teamId, resourceId: selection.resourceId,
                deliveryMode: selection.deliveryMode, modelId: selection.modelId,
                sourceLabel: source?.sharerLabel ? `${source.displayName} · ${source.sharerLabel}` : source?.displayName ?? null };
        }
        if (selection && 'source' in selection && selection.source === 'connected_account') {
            const appliedBinding = input.appliedConnectedAccountBindings?.find(binding => qualifiedPurposeKey(binding.purpose) === qualifiedPurposeKey(selection.purpose));
            const selectedBinding = input.selectedConnectedAccountBinding;
            const binding = applied ? appliedBinding : (selectedBinding
                && qualifiedPurposeKey(selectedBinding.purpose) === qualifiedPurposeKey(selection.purpose) ? selectedBinding
                // A stopped Session starts again through the account it is already bound to.
                : input.phase === 'draft' ? appliedBinding : undefined);
            const projected = readProjectedConnectedAccountRoute(selection, input.sources, binding);
            // A retained runner's exact binding names its source before model browsing is demanded.
            // The same declared purpose also identifies the Gateway for a newly armed Account/Pool.
            const source = projected?.source ?? (binding && appliedBinding ? input.appliedProviderSource : null);
            // The person connected an account, so the account names this route, never the service that forwards to it.
            const sourceLabel = binding ? accountLabelFor([binding]) : source?.connectionName ?? null;
            if (sourceLabel === null) return { kind: 'unknown', ...(input.answerPending ? { pending: true as const } : {}) };
            return { kind: 'provider', connectionId: source?.connectionId ?? null, sourceLabel, modelId: selection.modelId,
                unavailable: source?.authorization?.authorized !== true,
                connectedAccountEndpointTemplateId: selection.endpointTemplateId,
                ...(binding ? { connectedAccountBindings: [binding] } : {}) };
        }
        const connectionId = readProviderRouteConnectionId(selection);
        if (connectionId && selection) {
            const current = input.sources?.find(source => source.connectionId === connectionId);
            // A retained Session can edit its next-launch choice before the picker is demanded.
            // Its matching applied snapshot still names that exact source without a catalog RPC.
            const snapshot = input.appliedProviderSource?.connectionId === connectionId ? input.appliedProviderSource : null;
            const source = applied ? snapshot ?? current : current ?? snapshot;
            const bindings = applied && snapshot ? input.appliedConnectedAccountBindings ?? [] : [];
            const sourceLabel = source ? boundSourceLabel(source, bindings) : null;
            if (source && bindings.length && sourceLabel === null) return { kind: 'unknown' };
            return { kind: 'provider', connectionId, sourceLabel, modelId: selection.modelId, unavailable: current === undefined,
                ...(bindings.length ? { connectedAccountBindings: bindings } : {}) };
        }
        return { kind: 'native', sourceLabel: input.native.label, authSource: input.native.authSource,
            connectedCount: input.native.connectedCount, modelId: selection?.modelId ?? null };
    };
    return {
        applied: input.phase === 'draft' ? resolve(input.selection, false)
            : input.appliedSelection ? resolve(input.appliedSelection, true) : { kind: 'unknown' },
        ...(input.phase === 'running' && !input.appliedSelection && input.reportedSelection
            ? { reported: resolve(input.reportedSelection, true) } : {}),
        pending: input.phase === 'running' && input.transitionPending ? resolve(input.selection, false) : null,
    };
}
