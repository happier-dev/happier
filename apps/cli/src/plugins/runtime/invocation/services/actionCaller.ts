import { AsyncLocalStorage } from 'node:async_hooks';

import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { PluginMachineMaterializationRefV1Schema } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import { PluginSourceCustodyV1Schema } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { PluginMachineMaterializationRefV1 } from '@happier-dev/protocol';
import type { ActionCaller, ActionPluginCaller } from '@happier-dev/protocol/actions';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { PluginInvocationCaller } from '@happier-dev/plugin-sdk';
import { buildQualifiedPluginContributionKey, createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import { arePluginMachineExecutionOriginsEqual, getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol';
import { resolvePluginMachineExecutionOrigin } from '@/plugins/runtime/resolvePluginMachineExecutionOrigin';

/** A new contributed child owns its target expectation, confirmation and hooks; the rest of the admitted source stays. */
export function projectContributedChildContext(context: ActionExecutorContext): ActionExecutorContext {
    const { actionAutomationAdmission: _parentAdmission, prepareAdmittedExecutionOrigin: _parentExecutionOrigin, ...childContext } = context;
    return { ...childContext, presentUserConfirmation: undefined,
        presentUserApproval: undefined, expectedContributedActionOccurrenceId: undefined };
}

/** The admitted plugin caller in its SDK shape. Without complete host-stamped provenance there is no plugin caller. */
export function projectPluginInvocationCaller(
    caller: ActionCaller | null | undefined,
): Extract<PluginInvocationCaller, Readonly<{ kind: 'plugin' }>> | undefined {
    if (caller?.kind !== 'plugin' || !caller.contributionLocalId || !caller.occurrenceId || !caller.sourceCustody) return undefined;
    return {
        kind: 'plugin',
        pluginId: caller.pluginId,
        contribution: {
            id: caller.contributionLocalId,
            qualifiedId: caller.contributionQualifiedId ?? buildQualifiedPluginContributionKey(
                createPluginContributionIdentity({ pluginId: caller.pluginId, localId: caller.contributionLocalId }),
            ),
        },
        occurrenceId: caller.occurrenceId,
        sourceCustody: caller.sourceCustody,
        ...(caller.materialization ? { materialization: caller.materialization } : {}),
        ...(caller.originSurface ? { originSurface: caller.originSurface } : {}),
    };
}

/** Stamp only the current origin that agrees with the already admitted caller custody. */
export async function resolvePluginInvocationCallerExecutionOrigin(
    caller: Pick<ActionPluginCaller, 'pluginId' | 'sourceCustody' | 'materialization'>,
    resolveCurrentOrigin: ((signal?: AbortSignal) => Promise<PluginMachineExecutionOriginV1 | null>) | undefined,
    signal?: AbortSignal,
): Promise<PluginMachineExecutionOriginV1 | null | undefined> {
    if (!resolveCurrentOrigin) return undefined;
    try {
        const current = await resolveCurrentOrigin(signal);
        if (!current) return null;
        // The current-origin owner decides whether this plugin runs as a release
        // materialization or from its source custody. A release-less plugin carries
        // both facts, so the caller is checked against the identity kind the owner
        // chose instead of whichever fact happens to be present.
        const currentRef = getPluginMachineExecutionOriginRef(current);
        const expected = resolvePluginMachineExecutionOrigin({
            pluginId: caller.pluginId,
            context: { serverIdentityId: current.serverIdentityId, machineId: caller.materialization?.machineId ?? currentRef.machineId },
            ...('materializationId' in currentRef
                ? (caller.materialization ? { materializationId: caller.materialization.materializationId } : {})
                : { sourceCustody: caller.sourceCustody }),
        });
        return expected && arePluginMachineExecutionOriginsEqual(expected, current) ? current : null;
    } catch {
        return null;
    }
}

// The broker owns a delivery scope, including an explicitly independent event.
// This keeps callback Actions causal without changing their authorization caller.
const pluginEventActionOrigin = new AsyncLocalStorage<Readonly<{ caller: ActionCaller | undefined }>>();

export function withPluginEventActionOrigin<T>(caller: ActionCaller | undefined, operation: () => T): T {
    return pluginEventActionOrigin.run({ caller }, operation);
}

type PluginActionCallerSeed = Readonly<{
    plugin: Readonly<{ id: string }>;
    /** Host-private original Action provenance, never plugin input or authorization. */
    initiatingActionCaller?: ActionCaller;
    /** Bounded host-control provenance; immediate authorization identity stays unchanged. */
    startedBy?: ActionPluginCaller['startedBy'];
    caller?: PluginInvocationCaller;
    /** Immediate host-stamped contribution. It is never accepted from plugin input. */
    contribution?: Readonly<{ id: string; qualifiedId?: string }>;
    surface?: NonNullable<ActionPluginCaller['originSurface']> | 'plugin';
    /** Exact process-local occurrence, supplied by the runtime owner only. */
    occurrenceId?: string;
    /** Durable source custody, supplied by the runtime owner only. */
    sourceCustody?: unknown;
    /** The resolved runtime registry supplies this live lookup at dispatch. */
    resolveCurrentPluginMaterializationRef?(): PluginMachineMaterializationRefV1 | null;
}>;

/**
 * Host-private exact-reference revalidation supplied by the resolved runtime
 * registry. Callers may ask whether their stamped reference is still current;
 * they never receive a replacement materialization.
 */
export type RevalidatePluginActionCallerMaterialization = (
    reference: PluginMachineMaterializationRefV1,
) => boolean | Promise<boolean>;

/**
 * The runtime owner compares an already host-stamped immutable occurrenceId
 * against its current admitted occurrenceId. It never returns a replacement.
 */
export type RevalidatePluginActionCallerOccurrence = (
    caller: Readonly<{ pluginId: string; occurrenceId: string }>,
) => boolean | Promise<boolean>;

export type PluginActionCallerCurrentness = Readonly<{
    kind: 'current' | 'materializationUnavailable' | 'occurrenceUnavailable';
}>;

/**
 * One composition of the host-private exact-reference revalidators for an
 * Action owner that must prove its host-stamped caller is still current
 * immediately before a durable outward effect. The outer dispatcher rechecks
 * the caller only after the owner returns, which is already past that effect.
 *
 * It rechecks the exact stamped bytes: it never substitutes a replacement
 * reference, resolves a caller by plugin ID, or treats an unavailable
 * revalidator as currentness.
 */
export function createPluginActionCallerCurrentnessCheck(params: Readonly<{
    caller: Readonly<{
        pluginId: string;
        /** Absent only for a legacy in-process caller the host never stamped. */
        occurrenceId?: string;
        materialization?: PluginMachineMaterializationRefV1;
    }>;
    revalidateMaterialization: RevalidatePluginActionCallerMaterialization;
    revalidateOccurrence?: RevalidatePluginActionCallerOccurrence;
}>): () => Promise<PluginActionCallerCurrentness> {
    const { caller } = params;
    return async () => {
        if (caller.materialization !== undefined) {
            try {
                if (!await params.revalidateMaterialization(caller.materialization)) {
                    return { kind: 'materializationUnavailable' };
                }
            } catch {
                return { kind: 'materializationUnavailable' };
            }
        }
        const occurrenceId = caller.occurrenceId;
        if (occurrenceId === undefined) return { kind: 'current' };
        if (!params.revalidateOccurrence) {
            return { kind: 'occurrenceUnavailable' };
        }
        try {
            return await params.revalidateOccurrence({
                pluginId: caller.pluginId,
                occurrenceId,
            })
                ? { kind: 'current' }
                : { kind: 'occurrenceUnavailable' };
        } catch {
            return { kind: 'occurrenceUnavailable' };
        }
    };
}

/**
 * Projects host-owned plugin invocation provenance onto the canonical Action
 * caller contract. Legacy invocations without a contribution remain valid but
 * cannot gain a contribution identity later in the action pipeline.
 */
export function resolvePluginActionCaller(
    seed: PluginActionCallerSeed,
): ActionPluginCaller | null {
    let rawMaterialization: PluginMachineMaterializationRefV1 | null | undefined;
    try {
        rawMaterialization = seed.resolveCurrentPluginMaterializationRef?.();
    } catch {
        return null;
    }
    const materialization = rawMaterialization == null
        ? undefined
        : PluginMachineMaterializationRefV1Schema.safeParse(rawMaterialization);
    if (materialization !== undefined && (
        !materialization.success || materialization.data.pluginId !== seed.plugin.id
    )) {
        return null;
    }
    const occurrenceId = typeof seed.occurrenceId === 'string' && seed.occurrenceId.trim().length > 0
        ? seed.occurrenceId.trim()
        : undefined;
    if (seed.occurrenceId !== undefined && occurrenceId === undefined) return null;
    const sourceCustody = seed.sourceCustody === undefined
        ? undefined
        : PluginSourceCustodyV1Schema.safeParse(seed.sourceCustody);
    if (sourceCustody !== undefined && !sourceCustody.success) return null;
    const eventOrigin = pluginEventActionOrigin.getStore();
    let initiatingCaller: ActionCaller | undefined = eventOrigin ? eventOrigin.caller : seed.initiatingActionCaller;
    // The plugin sees its Workflow Run's Automation occurrence; the host keeps the Run itself, with who saved the step.
    if (eventOrigin === undefined && seed.caller?.kind === 'automationRun'
        && !(initiatingCaller?.kind === 'workflowRun' && initiatingCaller.runId === seed.caller.runId)) {
        // SDK declarations are brand-free; canonical parsing owns the host representation.
        const cause = AutomationRunCauseSchema.safeParse(seed.caller.cause);
        if (!cause.success) return null;
        initiatingCaller = {
            kind: 'automationRun',
            runId: seed.caller.runId,
            automationId: seed.caller.automationId,
            cause: cause.data,
        };
    }
    const originSurface = seed.surface === 'plugin'
        ? seed.caller?.kind === 'plugin' ? seed.caller.originSurface : undefined
        : seed.surface;
    return Object.freeze({
        kind: 'plugin' as const,
        pluginId: seed.plugin.id,
        ...(seed.contribution ? { contributionLocalId: seed.contribution.id } : {}),
        ...(seed.contribution?.qualifiedId ? { contributionQualifiedId: seed.contribution.qualifiedId } : {}),
        ...(originSurface ? { originSurface } : {}),
        ...(occurrenceId === undefined ? {} : { occurrenceId }),
        ...(sourceCustody === undefined ? {} : { sourceCustody: sourceCustody.data }),
        ...(materialization?.success === true ? { materialization: materialization.data } : {}),
        ...(initiatingCaller ? { initiatingCaller } : {}),
        // An explicit admitting caller, including Automation cause, takes precedence over a transported display fact.
        ...(!initiatingCaller && seed.startedBy ? { startedBy: seed.startedBy } : {}),
    });
}
