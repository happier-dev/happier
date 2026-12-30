import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { PluginUiProjectionPhase } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import type { PluginUiDestinationProjection } from '@/sync/domains/plugins/ui/projection';
import {
    PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY,
    readPluginUiContributionOrigin,
    readPluginUiProjectionEntryExecutionOrigin,
} from '@/sync/domains/plugins/ui/projectionUnion';
import {
    arePluginMachineExecutionOriginsEqual,
    getPluginMachineExecutionOriginRef,
    type PluginMachineExecutionOriginV1,
} from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';

/**
 * The authority a plugin launch input belongs to.
 *
 * `openSurface(destination, input)` hands the host a bounded JSON argument meant for
 * ONE destination, produced by ONE contribution occurrence, on ONE machine, for
 * ONE account/server. Every fact in that sentence can change while the value is
 * still held: a plugin occurrence is replaced, a plugin is uninstalled and
 * reinstalled under the same id, the active server or account changes, or the
 * contributing machine goes away. A launch input that outlives any of them is
 * delivered to a surface the author never addressed.
 *
 * This is the same triple the bound surface controller already treats as the
 * mount's identity (`machineId` / `serverId` / `occurrenceId` in
 * `PluginSurfaceHost`), so a held launch input is scoped by exactly the facts
 * the surface it belongs to is scoped by — rather than by a plugin id, which
 * survives all of them.
 */
export type PluginSurfaceLaunchAuthority = Readonly<{
    serverId: string | null;
    machineId: string | null;
    /** Exact producer occurrence; Account projections use their existing custodyId. */
    occurrenceId: string | null;
    /**
     * The opaque incumbent Account lifetime captured by the owning host scope.
     * It prevents an Account transition that keeps the server id stable from
     * delivering bounded launch input to the successor Account.
     */
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    /**
     * Exact selected Machine materialization when one exists. Account-owned
     * renderers retain `null`: their custody occurrence and Account lifetime
     * identify the producer independently of an optional Machine supply.
     *
     * Do not reconstruct this from the coarse machine/server coordinates:
     * materialization replacement can retain both while changing the producer.
     */
    executionOrigin: PluginMachineExecutionOriginV1 | null;
}>;

export function createPluginSurfaceLaunchAuthority(input: Readonly<{
    serverId?: string | null;
    machineId?: string | null;
    occurrenceId?: string | null;
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    executionOrigin?: PluginMachineExecutionOriginV1 | null;
}>): PluginSurfaceLaunchAuthority {
    return Object.freeze({
        serverId: input.serverId ?? null,
        machineId: input.machineId ?? null,
        occurrenceId: input.occurrenceId ?? null,
        // Retained launches belong to the credential owner. Each responsive
        // presenter has its own reader, whose mount is not an Account change.
        accountLifetime: input.accountLifetime ? readServerAccountScopeOwnerLifetime(input.accountLifetime) : null,
        executionOrigin: input.executionOrigin ?? null,
    });
}

/**
 * Reads the exact Account custody or selected Machine authority carried by an
 * app-scope contribution. The app union is only a catalog: its ambient Machine
 * cannot authorize a launch-input handoff for one of its members.
 *
 * Keep this conversion beside launch-authority equality so every consumer
 * applies the same fail-closed test before retaining bounded plugin JSON.
 */
export function resolveSelectedPluginSurfaceLaunchAuthority(input: Readonly<{
    placement: PluginUiDestinationProjection | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    allowRetainedOffline?: true;
}>): PluginSurfaceLaunchAuthority | null {
    if (!input.placement || input.accountLifetime?.isCurrent() === false) return null;
    const occurrenceId = typeof input.placement.occurrenceId === 'string'
        && input.placement.occurrenceId.trim().length > 0
        ? input.placement.occurrenceId
        : null;
    // Account-owned renderers have custody independently of any optional
    // Machine execution supply. Use the same validated producer stamp as the
    // physical host; never lend a mismatched Account a Machine fallback.
    if (Object.hasOwn(input.placement, 'hostAccountOrigin')) {
        const origin = readPluginUiAccountExecutableOrigin(input.placement);
        const lifetime = input.accountLifetime;
        if (!origin || !lifetime?.isCurrent()
            || origin.accountId !== lifetime.scope.accountId
            || !areServerProfileIdentifiersEquivalent(origin.serverId, lifetime.scope.serverId)
            || occurrenceId !== origin.custodyId) return null;
        return createPluginSurfaceLaunchAuthority({
            serverId: origin.serverId,
            occurrenceId: origin.custodyId,
            accountLifetime: lifetime,
        });
    }
    const origin = readPluginUiContributionOrigin(input.placement);
    const executionOrigin = origin?.executionOrigin ?? null;
    const canPresent = origin?.phase === 'current' && origin.interactionEnabled === true
        || input.allowRetainedOffline === true && origin?.phase === 'retainedOffline';
    if (
        !origin
        || !occurrenceId
        || !canPresent
        || (
            executionOrigin !== null
            && (
                getPluginMachineExecutionOriginRef(executionOrigin).pluginId !== input.placement.pluginId
                || getPluginMachineExecutionOriginRef(executionOrigin).machineId !== origin.machineId
            )
        )
    ) {
        return null;
    }
    return createPluginSurfaceLaunchAuthority({
        serverId: origin.serverId,
        machineId: origin.machineId,
        occurrenceId,
        accountLifetime: input.accountLifetime,
        executionOrigin,
    });
}

/**
 * Currentness facts supplied by the registered direct Session/Project scope
 * adapter. They are intentionally not recoverable from a persisted scope id or
 * a placement target selector.
 */
export type PluginSurfaceScopedLaunchFacts = Readonly<{
    serverId: string | null;
    machineId: string | null;
    interactionEnabled: boolean;
    projectionPhase?: PluginUiProjectionPhase;
}>;

function hasContributionOriginField(placement: PluginUiDestinationProjection): boolean {
    return Object.prototype.hasOwnProperty.call(placement, PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY);
}

/**
 * One launch-authority resolver for both selected app-union contributions and
 * direct Session/Project scope adapters. A union-stamped contribution remains
 * fail-closed when its exact origin is missing or invalid; it never falls back
 * to coarse direct facts. A direct scope, in turn, must supply its registered
 * currentness facts and the producer-stamped execution materialization.
 */
export function resolvePluginSurfaceLaunchAuthority(input: Readonly<{
    placement: PluginUiDestinationProjection | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    scoped?: PluginSurfaceScopedLaunchFacts | null;
    /** Only for a delivered workspace file frame matching its retained placement. */
    allowRetainedOffline?: true;
}>): PluginSurfaceLaunchAuthority | null {
    if (!input.placement || input.accountLifetime?.isCurrent() === false) return null;

    // An exact Session/Project scope borrows its own credential authority,
    // including when its projection carries an app-union origin stamp.
    if (input.scoped && (!input.accountLifetime?.isCurrent()
        || !input.scoped.serverId
        || !areServerProfileIdentifiersEquivalent(input.accountLifetime.scope.serverId, input.scoped.serverId))) {
        return null;
    }

    if (hasContributionOriginField(input.placement) || Object.hasOwn(input.placement, 'hostAccountOrigin')) {
        return resolveSelectedPluginSurfaceLaunchAuthority({
            placement: input.placement,
            accountLifetime: input.accountLifetime,
            allowRetainedOffline: input.allowRetainedOffline,
        });
    }

    const scoped = input.scoped ?? null;
    const occurrenceId = typeof input.placement.occurrenceId === 'string'
        && input.placement.occurrenceId.trim().length > 0
        ? input.placement.occurrenceId
        : null;
    if (
        !scoped
        || !occurrenceId
        || (scoped.interactionEnabled !== true
            && !(input.allowRetainedOffline === true && scoped.projectionPhase === 'retainedOffline'))
        || !scoped.machineId
    ) {
        return null;
    }
    const executionOrigin = readPluginUiProjectionEntryExecutionOrigin(input.placement);
    if (
        !executionOrigin
        || getPluginMachineExecutionOriginRef(executionOrigin).pluginId !== input.placement.pluginId
        || getPluginMachineExecutionOriginRef(executionOrigin).machineId !== scoped.machineId
    ) {
        return null;
    }
    return createPluginSurfaceLaunchAuthority({
        serverId: scoped.serverId,
        machineId: scoped.machineId,
        occurrenceId,
        accountLifetime: input.accountLifetime,
        executionOrigin,
    });
}

function areSameExecutionOrigins(
    left: PluginMachineExecutionOriginV1 | null,
    right: PluginMachineExecutionOriginV1 | null,
): boolean {
    return left === right || (
        left !== null
        && right !== null
        && arePluginMachineExecutionOriginsEqual(left, right)
    );
}

/**
 * Exact equality, never a partial match: an unknown identity (`null`) is a
 * DIFFERENT authority from a known one, so a value staged before the projection
 * resolved is never delivered into a resolved one.
 */
export function isSamePluginSurfaceLaunchAuthority(
    left: PluginSurfaceLaunchAuthority,
    right: PluginSurfaceLaunchAuthority,
): boolean {
    const sameCoordinates = left.serverId === right.serverId
        && left.machineId === right.machineId
        && left.occurrenceId === right.occurrenceId;
    if (!sameCoordinates || left.accountLifetime !== right.accountLifetime) {
        return false;
    }
    // The exact materialization is an additional identity fact when supplied.
    // A null/missing stamp never matches a stamped one, so a caller cannot use
    // coarse coordinates as a fallback after selected-origin information exists.
    if (!areSameExecutionOrigins(left.executionOrigin, right.executionOrigin)) {
        return false;
    }
    // A synchronous Account retirement can land before React recreates this
    // authority. The same stale object is not current merely because it is
    // referentially equal, so it cannot keep a pending launch readable.
    return (left.accountLifetime?.isCurrent() ?? true)
        && (right.accountLifetime?.isCurrent() ?? true);
}
