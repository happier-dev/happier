import { PluginError } from '@happier-dev/plugin-sdk';
import type { ComposerReferenceRuntime, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { ComposerReferenceCandidatePageV1Schema, ComposerReferenceResolutionV1Schema, normalizeComposerReferenceQueryV1 } from '@happier-dev/protocol/plugins/contributions/composer-reference-providers';
import type { ComposerReferenceCandidatePageV1, ComposerReferenceResolutionV1, ComposerReferenceTriggerV1, PluginContributionIdentityV1 } from '@happier-dev/protocol';

import type { ContributionRuntimeRegistration } from '@/plugins/runtime/api/registrationRightsHost';
import type { ResolvedComposerReferenceContribution } from '@/plugins/projection/registry/types';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { WithComposerRequesterAccount } from './composerRequesterAccount';

type TargetRegistration = Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}>;

type OccurrenceLifecycle = Readonly<{
    isCurrent(): boolean;
    retirementSignal: AbortSignal;
}>;

export type TargetComposerReferenceInvocationContextFactory = (
    input: Readonly<{
        reference: PluginContributionIdentityV1;
        occurrenceId: string;
        sessionId?: string;
        /** Null is explicit withheld custody. Omission retains ordinary registry custody. */
        requesterAccount?: SavedSecretOperationContextV1 | null;
        approvalContext?: RpcActionExecutorContext;
        signal: AbortSignal;
        isCurrent(): boolean;
    }>,
) => Readonly<{
    context: PluginInvocationContext;
    complete(): void;
}>;

type ComposerReferenceRegistration = TargetRegistration & Readonly<{
    registration: Extract<ContributionRuntimeRegistration, { family: 'composerReferences' }>;
}>;

function unavailableError(reference: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_reference_unavailable',
        message: `Composer reference '${reference.pluginId}/${reference.localId}' is unavailable`,
    });
}

function staleError(reference: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'plugin_generation_stale',
        message: `Composer reference '${reference.pluginId}/${reference.localId}' is no longer current`,
    });
}

function notCurrentError(reference: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_reference_not_current',
        message: `Composer reference '${reference.pluginId}/${reference.localId}' result is no longer current`,
    });
}

function invalidResultError(reference: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_reference_result_invalid',
        message: `Composer reference '${reference.pluginId}/${reference.localId}' returned an invalid result`,
    });
}

function candidateMismatchError(reference: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_reference_candidate_mismatch',
        message: `Composer reference '${reference.pluginId}/${reference.localId}' resolved a different candidate`,
    });
}

function isComposerReferenceRegistration(
    registration: ContributionRuntimeRegistration,
): registration is Extract<ContributionRuntimeRegistration, { family: 'composerReferences' }> {
    return registration.family === 'composerReferences';
}

/**
 * Family adapter over activation's authoritative registrations. Manifest rights
 * are enforced before a registration enters this list, so this adapter adds no
 * second declaration registry; it binds only the exact qualified identity that
 * activation admitted. A retained registration's generation is contributor
 * provenance, not the public projection revision; lifecycle plus exact entry
 * membership are the currentness authority below.
 */
export function createTargetComposerReferenceRegistry(params: Readonly<{
    composerReferences: readonly ResolvedComposerReferenceContribution[];
    targetRegistrations: readonly TargetRegistration[];
    activateReferenceOnDemand(reference: PluginContributionIdentityV1): Promise<void>;
    resolveOccurrenceLifecycle(pluginId: string): OccurrenceLifecycle;
    createInvocationContext: TargetComposerReferenceInvocationContextFactory;
}>): Readonly<{
    list(): readonly PluginContributionIdentityV1[];
    search(input: Readonly<{
        reference: PluginContributionIdentityV1;
        query: string;
        trigger: ComposerReferenceTriggerV1;
        signal: AbortSignal;
        sessionId?: string;
        approvalContext?: RpcActionExecutorContext;
    }>): Promise<ComposerReferenceCandidatePageV1>;
    resolve(input: Readonly<{
        reference: PluginContributionIdentityV1;
        candidateId: string;
        signal: AbortSignal;
        sessionId?: string;
        withRequesterAccount?: WithComposerRequesterAccount;
    }>): Promise<ComposerReferenceResolutionV1>;
}> {
    const declarations = new Map(params.composerReferences.flatMap((declaration) => (
        declaration.pluginId === declaration.identity.pluginId
        && declaration.identity.localId === declaration.definition.id
            ? [[`${declaration.pluginId}/${declaration.identity.localId}`, declaration] as const]
            : []
    )));

    function findDeclaration(
        reference: PluginContributionIdentityV1,
    ): ResolvedComposerReferenceContribution | null {
        return declarations.get(`${reference.pluginId}/${reference.localId}`) ?? null;
    }

    function find(reference: PluginContributionIdentityV1): ComposerReferenceRegistration | null {
        if (!findDeclaration(reference)) return null;
        const entry = [...params.targetRegistrations].reverse().find((candidate) => (
            candidate.pluginId === reference.pluginId
            && isComposerReferenceRegistration(candidate.registration)
            && candidate.registration.localId === reference.localId
        ));
        return entry && isComposerReferenceRegistration(entry.registration)
            ? entry as ComposerReferenceRegistration
            : null;
    }

    function isEntryCurrent(entry: ComposerReferenceRegistration, lifecycle: OccurrenceLifecycle): boolean {
        return lifecycle.isCurrent() && params.targetRegistrations.includes(entry);
    }

    type ReferenceInvocation<TResult> = Readonly<{
        reference: PluginContributionIdentityV1;
        signal: AbortSignal;
        sessionId?: string;
        approvalContext?: RpcActionExecutorContext;
        withRequesterAccount?: WithComposerRequesterAccount;
        operation(runtime: ComposerReferenceRuntime, context: PluginInvocationContext): Promise<TResult>;
    }>;

    async function invoke<TResult>(paramsForCall: ReferenceInvocation<TResult>): Promise<TResult> {
        if (!findDeclaration(paramsForCall.reference)) throw unavailableError(paramsForCall.reference);
        const lifecycle = params.resolveOccurrenceLifecycle(paramsForCall.reference.pluginId);
        if (!lifecycle.isCurrent()) throw staleError(paramsForCall.reference);
        if (paramsForCall.signal.aborted) throw notCurrentError(paramsForCall.reference);
        try {
            await params.activateReferenceOnDemand(paramsForCall.reference);
        } catch (error) {
            if (!lifecycle.isCurrent()) throw staleError(paramsForCall.reference);
            if (paramsForCall.signal.aborted) throw notCurrentError(paramsForCall.reference);
            throw error;
        }
        if (!lifecycle.isCurrent()) throw staleError(paramsForCall.reference);
        if (paramsForCall.signal.aborted) throw notCurrentError(paramsForCall.reference);
        const entry = find(paramsForCall.reference);
        if (!entry) throw unavailableError(paramsForCall.reference);
        if (!isEntryCurrent(entry, lifecycle)) throw staleError(paramsForCall.reference);

        if (paramsForCall.withRequesterAccount) {
            return await paramsForCall.withRequesterAccount(
                requesterAccount => invokeCallback(paramsForCall, entry, lifecycle, requesterAccount),
            );
        }
        return await invokeCallback(paramsForCall, entry, lifecycle, undefined);
    }

    async function invokeCallback<TResult>(
        paramsForCall: ReferenceInvocation<TResult>,
        entry: ComposerReferenceRegistration,
        lifecycle: OccurrenceLifecycle,
        requesterAccount: SavedSecretOperationContextV1 | null | undefined,
    ): Promise<TResult> {
        const signal = AbortSignal.any([
            paramsForCall.signal,
            lifecycle.retirementSignal,
        ]);
        const abortError = (): PluginError => {
            if (lifecycle.retirementSignal.aborted || !isEntryCurrent(entry, lifecycle)) {
                return staleError(paramsForCall.reference);
            }
            return notCurrentError(paramsForCall.reference);
        };
        let removeAbortListener = () => {};
        let invocation: ReturnType<TargetComposerReferenceInvocationContextFactory> | null = null;
        try {
            if (signal.aborted) throw abortError();
            if (!isEntryCurrent(entry, lifecycle)) throw staleError(paramsForCall.reference);
            const createdInvocation = params.createInvocationContext({
                reference: paramsForCall.reference,
                occurrenceId: entry.occurrenceId,
                ...(paramsForCall.sessionId ? { sessionId: paramsForCall.sessionId } : {}),
                ...(paramsForCall.approvalContext ? { approvalContext: paramsForCall.approvalContext } : {}),
                ...(requesterAccount === undefined ? {} : { requesterAccount }),
                signal,
                isCurrent: () => !signal.aborted && isEntryCurrent(entry, lifecycle),
            });
            invocation = createdInvocation;
            const aborted = new Promise<never>((_resolve, reject) => {
                const rejectAbort = () => reject(abortError());
                if (signal.aborted) {
                    rejectAbort();
                    return;
                }
                signal.addEventListener('abort', rejectAbort, { once: true });
                removeAbortListener = () => signal.removeEventListener('abort', rejectAbort);
            });
            const result = await Promise.race([
                paramsForCall.operation(entry.registration.value, createdInvocation.context),
                aborted,
            ]);
            if (signal.aborted) throw abortError();
            if (!isEntryCurrent(entry, lifecycle)) throw staleError(paramsForCall.reference);
            return result;
        } catch (error) {
            if (signal.aborted) throw abortError();
            if (!isEntryCurrent(entry, lifecycle)) throw staleError(paramsForCall.reference);
            throw error;
        } finally {
            removeAbortListener();
            invocation?.complete();
        }
    }

    return Object.freeze({
        list() {
            const identities: PluginContributionIdentityV1[] = [];
            for (const declaration of declarations.values()) {
                const identity = { pluginId: declaration.identity.pluginId, localId: declaration.identity.localId };
                const lifecycle = params.resolveOccurrenceLifecycle(identity.pluginId);
                if (!lifecycle.isCurrent()) continue;
                identities.push(Object.freeze(identity));
            }
            return Object.freeze(identities);
        },
        async search(input) {
            const query = normalizeComposerReferenceQueryV1(input.query);
            const declaration = findDeclaration(input.reference);
            if (!declaration || !declaration.definition.triggers.includes(input.trigger)) {
                throw unavailableError(input.reference);
            }
            const result = await invoke({
                reference: input.reference,
                signal: input.signal,
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.approvalContext ? { approvalContext: input.approvalContext } : {}),
                operation: async (runtime, context) => await runtime.search(query, context),
            });
            const parsed = ComposerReferenceCandidatePageV1Schema.safeParse(result);
            if (!parsed.success) throw invalidResultError(input.reference);
            return parsed.data;
        },
        async resolve(input) {
            const result = await invoke({
                reference: input.reference,
                signal: input.signal,
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.withRequesterAccount ? { withRequesterAccount: input.withRequesterAccount } : {}),
                operation: async (runtime, context) => await runtime.resolve(input.candidateId, context),
            });
            const parsed = ComposerReferenceResolutionV1Schema.safeParse(result);
            if (!parsed.success) throw invalidResultError(input.reference);
            if (parsed.data.id !== input.candidateId) throw candidateMismatchError(input.reference);
            return parsed.data;
        },
    });
}
