import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type {
    ComposerAttachmentRuntime,
    PluginScopedInvocationContextV1,
} from '@happier-dev/plugin-sdk';
import { COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { ComposerAttachmentDraftV1Schema, ComposerAttachmentInputV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { ComposerAttachmentMessageAcceptedV1Schema, ComposerAttachmentPrepareRequestV1Schema, ComposerAttachmentPrepareResultV1Schema, ComposerAttachmentResolveRequestV1Schema, ComposerAttachmentResolveRequestV2Schema, ComposerAttachmentResolveResultV1Schema } from '@happier-dev/protocol/plugins/contributions/composerAttachmentRuntimeV1';
import { readComposerAttachmentRuntimeRegistrationFieldsV1 } from '@happier-dev/protocol/plugins/contributions/composer-attachments';
import type { ComposerAttachmentDraftV1, ComposerAttachmentInputV1, ComposerAttachmentMessageAcceptedV1, ComposerAttachmentPrepareRequestV1, ComposerAttachmentPrepareResultV1, ComposerAttachmentResolveRequestV1, ComposerAttachmentResolveRequestV2, ComposerAttachmentResolveResultV1, PluginJsonSchemaV2, PluginLocalizedStringV2, PluginContributionIdentityV1, PluginExecutionScopeV1 } from '@happier-dev/protocol';

import type { ContributionRuntimeRegistration } from '@/plugins/runtime/api/registrationRightsHost';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

type TargetRegistration = Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}>;

type OccurrenceLifecycle = Readonly<{
    isCurrent(): boolean;
    retirementSignal: AbortSignal;
}>;

export type TargetComposerAttachmentInvocationContextFactory = (
    input: Readonly<{
        attachment: PluginContributionIdentityV1;
        occurrenceId: string;
        scope: PluginExecutionScopeV1;
        /** Null is explicit withheld custody. Omission retains ordinary registry custody. */
        requesterAccount?: SavedSecretOperationContextV1 | null;
        signal: AbortSignal;
        isCurrent(): boolean;
    }>,
) => Readonly<{
    context: PluginScopedInvocationContextV1;
    complete(): void;
}>;

export type TargetComposerAttachmentPhase =
    | 'prepareForSend'
    | 'resolveForDispatch'
    | 'afterMessageAccepted';

export const COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE = Object.freeze({
    code: COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE,
    message: 'The admitted Session requester Account is unavailable',
});

export type WithAttachmentRequesterAccount = <T>(
    run: (requesterAccount: SavedSecretOperationContextV1 | null) => Promise<T>,
) => Promise<T>;

type AttachmentInvocation<TResult> = Readonly<{
    attachment: PluginContributionIdentityV1;
    phase: TargetComposerAttachmentPhase;
    scope: PluginExecutionScopeV1;
    expectedAccountId?: string;
    requesterAccount?: SavedSecretOperationContextV1;
    withRequesterAccount?: WithAttachmentRequesterAccount;
    signal: AbortSignal;
    operation(
        runtime: ComposerAttachmentRuntime,
        context: PluginScopedInvocationContextV1,
        requesterAccount: SavedSecretOperationContextV1 | null | undefined,
    ): Promise<TResult>;
}>;

type TargetComposerAttachmentAdmissionInput =
    | Readonly<{
        phase: 'draft';
        attachments: readonly ComposerAttachmentDraftV1[];
    }>
    | Readonly<{
        phase: 'prepared';
        attachments: readonly ComposerAttachmentInputV1[];
    }>;

type ComposerAttachmentRegistration = TargetRegistration & Readonly<{
    registration: Extract<ContributionRuntimeRegistration, { family: 'composerAttachments' }>;
}>;

type ComposerAttachmentDeclaration = Readonly<{
    attachment: PluginContributionIdentityV1;
    title: PluginLocalizedStringV2;
    cardinality: 'one' | 'many';
    valueSchema: PluginJsonSchemaV2;
    preparedValueSchema?: PluginJsonSchemaV2;
    runtime?: unknown;
}>;

type CompiledComposerAttachmentDeclaration = ComposerAttachmentDeclaration & Readonly<{
    typeLabel: string;
    getValueValidator(): ReturnType<typeof compilePluginJsonSchema>;
    getPreparedValueValidator(): ReturnType<typeof compilePluginJsonSchema>;
}>;

function requiresDeclaredPhase(declaration: ComposerAttachmentDeclaration, phase: TargetComposerAttachmentPhase): boolean {
    const fields = readComposerAttachmentRuntimeRegistrationFieldsV1(declaration.runtime);
    return fields.includes(phase)
        || (phase === 'resolveForDispatch' && fields.includes('resolveForDispatchV2'));
}

function unavailableError(attachment: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_attachment_unavailable',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' is unavailable`,
    });
}

function callbackUnavailableError(
    attachment: PluginContributionIdentityV1,
    phase: TargetComposerAttachmentPhase,
): PluginError {
    return new PluginError({
        code: 'composer_attachment_callback_unavailable',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' does not provide '${phase}'`,
    });
}

function staleError(attachment: PluginContributionIdentityV1, phase?: TargetComposerAttachmentPhase): PluginError {
    return new PluginError({
        code: 'plugin_generation_stale',
        retryable: phase === 'resolveForDispatch',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' is no longer current`,
    });
}

function notCurrentError(attachment: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_attachment_not_current',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' result is no longer current`,
    });
}

function invalidRequestError(attachment: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_attachment_request_invalid',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' received an invalid request`,
    });
}

function invalidResultError(attachment: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_attachment_result_invalid',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' returned an invalid result`,
    });
}

function invalidValueError(attachment: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_attachment_value_invalid',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' value does not satisfy its declared schema`,
    });
}

function invalidCardinalityError(attachment: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_attachment_cardinality_invalid',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' exceeds its declared cardinality`,
    });
}

function invalidDeclarationError(attachment: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_attachment_declaration_invalid',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' has an invalid declaration`,
    });
}

function resultMismatchError(attachment: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_attachment_result_mismatch',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' did not return one outcome per requested instance`,
    });
}

function duplicateRegistrationError(attachment: PluginContributionIdentityV1): PluginError {
    return new PluginError({
        code: 'composer_attachment_registration_duplicate',
        message: `Composer attachment '${attachment.pluginId}/${attachment.localId}' registered more than once`,
    });
}

function isComposerAttachmentRegistration(
    registration: ContributionRuntimeRegistration,
): registration is Extract<ContributionRuntimeRegistration, { family: 'composerAttachments' }> {
    return registration.family === 'composerAttachments';
}

function hasPhase(
    runtime: ComposerAttachmentRuntime,
    phase: TargetComposerAttachmentPhase,
): boolean {
    if (phase === 'resolveForDispatch') {
        return typeof runtime.resolveForDispatch === 'function'
            || typeof runtime.resolveForDispatchV2 === 'function';
    }
    return typeof runtime[phase] === 'function';
}

function correlateOutcomes<T extends Readonly<{ instanceId: string }>>(input: Readonly<{
    attachment: PluginContributionIdentityV1;
    requested: readonly Readonly<{ instanceId: string }>[];
    outcomes: readonly T[];
}>): readonly T[] {
    if (input.outcomes.length !== input.requested.length) {
        throw resultMismatchError(input.attachment);
    }
    const requestedIds = new Set(input.requested.map((attachment) => attachment.instanceId));
    const outcomesById = new Map<string, T>();
    for (const outcome of input.outcomes) {
        if (!requestedIds.has(outcome.instanceId) || outcomesById.has(outcome.instanceId)) {
            throw resultMismatchError(input.attachment);
        }
        outcomesById.set(outcome.instanceId, outcome);
    }
    const ordered: T[] = [];
    for (const requested of input.requested) {
        const outcome = outcomesById.get(requested.instanceId);
        if (!outcome) throw resultMismatchError(input.attachment);
        ordered.push(outcome);
    }
    return Object.freeze(ordered);
}

/**
 * Family adapter over activation's authoritative registrations. It validates
 * the frozen callback boundary and the declaration-backed semantic admission
 * that runs before persistence. Invocation context is created by the resolved
 * runtime registry so callers supply only the public lifecycle DTO and
 * cancellation signal; persistence and binary custody remain outside this
 * adapter.
 */
export function createTargetComposerAttachmentRegistry(params: Readonly<{
    targetRegistrations: readonly TargetRegistration[];
    /**
     * The activated static contribution catalog is authoritative for whether a
     * lifecycle callback is required. A missing runtime descriptor means the
     * contentless attachment is direct for that phase; it never grants an
     * undeclared callback registration authority.
     */
    declaredAttachments?: readonly ComposerAttachmentDeclaration[];
    resolveOccurrenceLifecycle(pluginId: string): OccurrenceLifecycle;
    selectRequesterAccount?(
        requesterAccount: SavedSecretOperationContextV1 | null | undefined,
        expectedAccountId?: string,
    ): SavedSecretOperationContextV1 | null | undefined;
    createInvocationContext: TargetComposerAttachmentInvocationContextFactory;
    /**
     * Composer attachments are demand-ready: a plugin that only contributes
     * them stays dormant through daemon cold start and is activated here, by
     * the exact attachment a composer staged. Activation publishes into the
     * generation-owned `targetRegistrations` array this adapter already reads.
     */
    activateAttachmentOnDemand(attachment: PluginContributionIdentityV1): Promise<void>;
}>): Readonly<{
    list(): readonly PluginContributionIdentityV1[];
    isDeclared(attachment: PluginContributionIdentityV1): boolean;
    requires(input: Readonly<{
        attachment: PluginContributionIdentityV1;
        phase: TargetComposerAttachmentPhase;
    }>): boolean;
    supports(input: Readonly<{
        attachment: PluginContributionIdentityV1;
        phase: TargetComposerAttachmentPhase;
    }>): Promise<boolean>;
    admit(input: Extract<TargetComposerAttachmentAdmissionInput, { phase: 'draft' }>): readonly ComposerAttachmentDraftV1[];
    admit(input: Extract<TargetComposerAttachmentAdmissionInput, { phase: 'prepared' }>): readonly ComposerAttachmentInputV1[];
    prepareForSend(input: Readonly<{
        attachment: PluginContributionIdentityV1;
        request: ComposerAttachmentPrepareRequestV1;
        withRequesterAccount?: WithAttachmentRequesterAccount;
        signal: AbortSignal;
    }>): Promise<ComposerAttachmentPrepareResultV1>;
    resolveForDispatch(input: Readonly<{
        attachment: PluginContributionIdentityV1;
        request: ComposerAttachmentResolveRequestV1 | ComposerAttachmentResolveRequestV2;
        /** Account held by the sender's existing runtime, never supplied on the wire. */
        expectedAccountId?: string;
        /** Retained by authenticated Session admission, never supplied on the wire. */
        requesterAccount?: SavedSecretOperationContextV1;
        /** Opens requester custody only when the declared callback is available. */
        withRequesterAccount?: WithAttachmentRequesterAccount;
        signal: AbortSignal;
    }>): Promise<ComposerAttachmentResolveResultV1>;
    afterMessageAccepted(input: Readonly<{
        attachment: PluginContributionIdentityV1;
        event: ComposerAttachmentMessageAcceptedV1;
        withRequesterAccount?: WithAttachmentRequesterAccount;
        signal: AbortSignal;
    }>): Promise<void>;
}> {
    const declarationKey = (attachment: PluginContributionIdentityV1): string => (
        `${attachment.pluginId}\u0000${attachment.localId}`
    );
    const declarationsByKey = new Map<string, CompiledComposerAttachmentDeclaration>();
    for (const candidate of params.declaredAttachments ?? []) {
        const key = declarationKey(candidate.attachment);
        if (declarationsByKey.has(key)) {
            throw duplicateRegistrationError(candidate.attachment);
        }
        const typeLabel = typeof candidate.title === 'string'
            ? candidate.title
            : candidate.title?.fallback;
        if (typeof typeLabel !== 'string') {
            throw invalidDeclarationError(candidate.attachment);
        }
        let compiledValueValidator: ReturnType<typeof compilePluginJsonSchema> | undefined;
        let compiledPreparedValueValidator: ReturnType<typeof compilePluginJsonSchema> | undefined;
        const compileDeclaredSchema = (schema: PluginJsonSchemaV2): ReturnType<typeof compilePluginJsonSchema> => {
            try {
                return compilePluginJsonSchema(schema);
            } catch {
                throw invalidDeclarationError(candidate.attachment);
            }
        };
        const getValueValidator = (): ReturnType<typeof compilePluginJsonSchema> => (
            compiledValueValidator ??= compileDeclaredSchema(candidate.valueSchema)
        );
        const getPreparedValueValidator = (): ReturnType<typeof compilePluginJsonSchema> => (
            candidate.preparedValueSchema === undefined
                ? getValueValidator()
                : (compiledPreparedValueValidator ??= compileDeclaredSchema(candidate.preparedValueSchema))
        );
        declarationsByKey.set(key, Object.freeze({
            ...candidate,
            typeLabel,
            getValueValidator,
            getPreparedValueValidator,
        }));
    }

    const attachmentRegistrationKeys = new Set<string>();
    for (const candidate of params.targetRegistrations) {
        if (!isComposerAttachmentRegistration(candidate.registration)) continue;
        const attachment = Object.freeze({
            pluginId: candidate.pluginId,
            localId: candidate.registration.localId,
        });
        const key = declarationKey(attachment);
        if (attachmentRegistrationKeys.has(key)) {
            throw duplicateRegistrationError(attachment);
        }
        attachmentRegistrationKeys.add(key);
    }

    function find(attachment: PluginContributionIdentityV1): ComposerAttachmentRegistration | null {
        const entry = [...params.targetRegistrations].reverse().find((candidate) => (
            candidate.pluginId === attachment.pluginId
            && isComposerAttachmentRegistration(candidate.registration)
            && candidate.registration.localId === attachment.localId
        ));
        return entry && isComposerAttachmentRegistration(entry.registration)
            ? entry as ComposerAttachmentRegistration
            : null;
    }

    function findDeclaration(
        attachment: PluginContributionIdentityV1,
    ): CompiledComposerAttachmentDeclaration | null {
        return declarationsByKey.get(declarationKey(attachment)) ?? null;
    }

    function isEntryCurrent(entry: ComposerAttachmentRegistration, lifecycle: OccurrenceLifecycle): boolean {
        return lifecycle.isCurrent() && params.targetRegistrations.includes(entry);
    }

    /**
     * Reaches the attachment's runtime registration, activating its dormant
     * plugin when this generation has not registered it yet. An already
     * current registration is used directly so a staged draft never re-enters
     * the registry-wide demand refresh on the send path.
     */
    async function ensureActivated(attachment: PluginContributionIdentityV1): Promise<void> {
        const entry = find(attachment);
        if (entry && isEntryCurrent(entry, params.resolveOccurrenceLifecycle(attachment.pluginId))) return;
        await params.activateAttachmentOnDemand(attachment);
    }

    async function invoke<TResult>(paramsForCall: AttachmentInvocation<TResult>): Promise<TResult> {
        await ensureActivated(paramsForCall.attachment);
        const entry = find(paramsForCall.attachment);
        if (!entry) {
            if (paramsForCall.phase === 'resolveForDispatch' && params.declaredAttachments) {
                throw callbackUnavailableError(paramsForCall.attachment, paramsForCall.phase);
            }
            throw unavailableError(paramsForCall.attachment);
        }
        const lifecycle = params.resolveOccurrenceLifecycle(paramsForCall.attachment.pluginId);
        if (!isEntryCurrent(entry, lifecycle)) throw staleError(paramsForCall.attachment, paramsForCall.phase);
        if (!hasPhase(entry.registration.value, paramsForCall.phase)) {
            throw callbackUnavailableError(paramsForCall.attachment, paramsForCall.phase);
        }

        if (paramsForCall.withRequesterAccount) {
            return await paramsForCall.withRequesterAccount(
                (requesterAccount) => invokeCallback(paramsForCall, entry, lifecycle, requesterAccount),
            );
        }
        return await invokeCallback(paramsForCall, entry, lifecycle, paramsForCall.requesterAccount);
    }

    async function invokeCallback<TResult>(
        paramsForCall: AttachmentInvocation<TResult>,
        entry: ComposerAttachmentRegistration,
        lifecycle: OccurrenceLifecycle,
        admittedRequesterAccount: SavedSecretOperationContextV1 | null | undefined,
    ): Promise<TResult> {
        const signal = AbortSignal.any([
            paramsForCall.signal,
            lifecycle.retirementSignal,
        ]);
        const abortError = (): PluginError => {
            if (lifecycle.retirementSignal.aborted || !isEntryCurrent(entry, lifecycle)) {
                return staleError(paramsForCall.attachment, paramsForCall.phase);
            }
            return notCurrentError(paramsForCall.attachment);
        };
        let invocation: ReturnType<TargetComposerAttachmentInvocationContextFactory> | null = null;
        let removeAbortListener = () => {};
        try {
            if (signal.aborted) throw abortError();
            const requesterAccount = params.selectRequesterAccount
                ? params.selectRequesterAccount(admittedRequesterAccount, paramsForCall.expectedAccountId)
                : admittedRequesterAccount;
            const createdInvocation = params.createInvocationContext({
                attachment: paramsForCall.attachment,
                occurrenceId: entry.occurrenceId,
                scope: paramsForCall.scope,
                ...(requesterAccount === undefined ? {} : { requesterAccount }),
                signal,
                isCurrent: () => !signal.aborted && isEntryCurrent(entry, lifecycle),
            });
            invocation = createdInvocation;
            if (signal.aborted) throw abortError();
            if (!isEntryCurrent(entry, lifecycle)) throw staleError(paramsForCall.attachment, paramsForCall.phase);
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
                paramsForCall.operation(entry.registration.value, createdInvocation.context, requesterAccount),
                aborted,
            ]);
            if (signal.aborted) throw abortError();
            if (!isEntryCurrent(entry, lifecycle)) throw staleError(paramsForCall.attachment, paramsForCall.phase);
            return result;
        } catch (error) {
            if (signal.aborted) throw abortError();
            if (!isEntryCurrent(entry, lifecycle)) throw staleError(paramsForCall.attachment, paramsForCall.phase);
            if (paramsForCall.phase === 'afterMessageAccepted') {
                try {
                    invocation?.context.services.logger.diagnostic({
                        code: 'plugin_composer_attachment_after_message_accepted_failed',
                        severity: 'error',
                        message: 'Composer attachment post-acceptance callback failed',
                    });
                } catch {
                    // Diagnostic delivery is observational and cannot replace the callback failure.
                }
            }
            throw error;
        } finally {
            removeAbortListener();
            invocation?.complete();
        }
    }

    function admitAttachments<TAttachment extends ComposerAttachmentDraftV1 | ComposerAttachmentInputV1>(
        input: Readonly<{
            phase: 'draft' | 'prepared';
            attachments: readonly TAttachment[];
        }>,
        parse: (value: unknown) => TAttachment | null,
    ): readonly TAttachment[] {
        const admitted: TAttachment[] = [];
        const cardinalityOneAttachmentKeys = new Set<string>();
        for (const attachment of input.attachments) {
            const declaration = findDeclaration(attachment.attachment);
            if (!declaration) throw unavailableError(attachment.attachment);
            const lifecycle = params.resolveOccurrenceLifecycle(attachment.attachment.pluginId);
            if (!lifecycle.isCurrent() || lifecycle.retirementSignal.aborted) {
                throw staleError(attachment.attachment);
            }
            const attachmentKey = declarationKey(attachment.attachment);
            if (declaration.cardinality === 'one') {
                if (cardinalityOneAttachmentKeys.has(attachmentKey)) {
                    throw invalidCardinalityError(attachment.attachment);
                }
                cardinalityOneAttachmentKeys.add(attachmentKey);
            }
            const validator = input.phase === 'draft'
                ? declaration.getValueValidator()
                : declaration.getPreparedValueValidator();
            if (!isValidPluginJsonSchemaValue(validator, attachment.value)) {
                throw invalidValueError(attachment.attachment);
            }
            // Presentation type identity is declaration-owned. The authored
            // instance supplies only its item label; persisting an arbitrary
            // per-instance typeLabel would let direct/headless sends diverge
            // from the Composer and transcript declaration contract.
            const normalized = parse({
                ...attachment,
                presentation: {
                    ...attachment.presentation,
                    typeLabel: declaration.typeLabel,
                },
            });
            if (!normalized) {
                throw invalidDeclarationError(attachment.attachment);
            }
            admitted.push(normalized);
        }
        return Object.freeze(admitted);
    }

    function admit(input: Extract<TargetComposerAttachmentAdmissionInput, { phase: 'draft' }>): readonly ComposerAttachmentDraftV1[];
    function admit(input: Extract<TargetComposerAttachmentAdmissionInput, { phase: 'prepared' }>): readonly ComposerAttachmentInputV1[];
    function admit(input: TargetComposerAttachmentAdmissionInput): readonly ComposerAttachmentDraftV1[] | readonly ComposerAttachmentInputV1[] {
        if (input.phase === 'draft') {
            return admitAttachments(input, (value) => {
                const parsed = ComposerAttachmentDraftV1Schema.safeParse(value);
                return parsed.success ? parsed.data : null;
            });
        }
        return admitAttachments(input, (value) => {
            const parsed = ComposerAttachmentInputV1Schema.safeParse(value);
            return parsed.success ? parsed.data : null;
        });
    }

    return Object.freeze({
        /**
         * Currently ACTIVATED attachment registrations only. Because attachments
         * are demand-ready, a declared attachment whose plugin is still dormant
         * is absent here, so this is not a declaration-discovery oracle: use
         * `isDeclared`/`requires` (declaration-backed) or the static contribution
         * projection for that. Treating an absence here as "the plugin does not
         * contribute this attachment" turns cold start into a false negative.
         */
        list() {
            const identities: PluginContributionIdentityV1[] = [];
            const seen = new Set<string>();
            for (const candidate of params.targetRegistrations) {
                if (
                    !isComposerAttachmentRegistration(candidate.registration)
                ) continue;
                const identity = { pluginId: candidate.pluginId, localId: candidate.registration.localId };
                const key = `${identity.pluginId}\u0000${identity.localId}`;
                if (seen.has(key)) continue;
                const lifecycle = params.resolveOccurrenceLifecycle(identity.pluginId);
                if (!isEntryCurrent(candidate as ComposerAttachmentRegistration, lifecycle)) continue;
                seen.add(key);
                identities.push(Object.freeze(identity));
            }
            return Object.freeze(identities);
        },
        isDeclared(attachment) {
            return findDeclaration(attachment) !== null;
        },
        requires(input) {
            const declaration = findDeclaration(input.attachment);
            return declaration !== null && requiresDeclaredPhase(declaration, input.phase);
        },
        async supports(input) {
            await ensureActivated(input.attachment);
            const entry = find(input.attachment);
            if (!entry) return false;
            const lifecycle = params.resolveOccurrenceLifecycle(input.attachment.pluginId);
            return isEntryCurrent(entry, lifecycle) && hasPhase(entry.registration.value, input.phase);
        },
        admit,
        async prepareForSend(input) {
            const request = ComposerAttachmentPrepareRequestV1Schema.safeParse(input.request);
            if (!request.success) throw invalidRequestError(input.attachment);
            const result = await invoke({
                attachment: input.attachment,
                phase: 'prepareForSend',
                scope: { kind: 'session', sessionId: request.data.sessionId },
                withRequesterAccount: input.withRequesterAccount,
                signal: input.signal,
                operation: async (runtime, context) => {
                    const callback = runtime.prepareForSend;
                    if (!callback) {
                        throw callbackUnavailableError(input.attachment, 'prepareForSend');
                    }
                    if (context.scope.kind !== 'session') throw invalidRequestError(input.attachment);
                    return await callback.call(runtime, request.data, context);
                },
            });
            const parsed = ComposerAttachmentPrepareResultV1Schema.safeParse(result);
            if (!parsed.success) throw invalidResultError(input.attachment);
            return Object.freeze({
                ...parsed.data,
                attachments: correlateOutcomes({
                    attachment: input.attachment,
                    requested: request.data.attachments,
                    outcomes: parsed.data.attachments,
                }),
            });
        },
        async resolveForDispatch(input) {
            const requestV2 = ComposerAttachmentResolveRequestV2Schema.safeParse(input.request);
            const requestV1 = ComposerAttachmentResolveRequestV1Schema.safeParse(input.request);
            if (!requestV2.success && !requestV1.success) throw invalidRequestError(input.attachment);
            const requestV1Data = requestV1.success ? requestV1.data : null;
            const requested = requestV2.success ? requestV2.data.attachments : requestV1Data!.attachments;
            const declaration = findDeclaration(input.attachment);
            if (!declaration && params.declaredAttachments) throw unavailableError(input.attachment);
            if (declaration && !requiresDeclaredPhase(declaration, 'resolveForDispatch')) {
                return Object.freeze({
                    attachments: Object.freeze(requested.map(({ instanceId }) => Object.freeze({
                        instanceId,
                        status: 'ready' as const,
                    }))),
                });
            }
            const scope: PluginExecutionScopeV1 = requestV2.success
                ? requestV2.data.scope
                : { kind: 'session', sessionId: requestV1Data!.sessionId };
            return await invoke({
                attachment: input.attachment,
                phase: 'resolveForDispatch',
                scope,
                ...(input.expectedAccountId ? { expectedAccountId: input.expectedAccountId } : {}),
                requesterAccount: input.requesterAccount,
                withRequesterAccount: input.withRequesterAccount,
                signal: input.signal,
                operation: async (runtime, context, requesterAccount) => {
                    let result: unknown;
                    try {
                        if (requestV2.success) {
                            const callback = runtime.resolveForDispatchV2;
                            if (!callback) throw callbackUnavailableError(input.attachment, 'resolveForDispatch');
                            result = await callback.call(runtime, requestV2.data, context);
                        } else {
                            if (!requestV1Data || context.scope.kind !== 'session') {
                                throw invalidRequestError(input.attachment);
                            }
                            if (runtime.resolveForDispatch) {
                                result = await runtime.resolveForDispatch(requestV1Data, context);
                            } else {
                                const callback = runtime.resolveForDispatchV2;
                                if (!callback) throw callbackUnavailableError(input.attachment, 'resolveForDispatch');
                                result = await callback.call(runtime, {
                                    scope: context.scope, localId: requestV1Data.localId, attachments: requestV1Data.attachments,
                                }, context);
                            }
                        }
                    } catch (error) {
                        if (isPluginError(error)) throw error;
                        throw new PluginError({
                            code: 'composer_attachment_callback_failed',
                            message: 'Composer attachment dispatch callback failed',
                            retryable: false,
                        });
                    }

                    const parsed = ComposerAttachmentResolveResultV1Schema.safeParse(result);
                    if (!parsed.success) throw invalidResultError(input.attachment);
                    const attachments = correlateOutcomes({
                        attachment: input.attachment,
                        requested,
                        outcomes: parsed.data.attachments,
                    });
                    if (requesterAccount === null && attachments.some((outcome) => outcome.status === 'unavailable')) {
                        throw new PluginError(COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE);
                    }
                    return Object.freeze({ ...parsed.data, attachments });
                },
            });
        },
        async afterMessageAccepted(input) {
            const event = ComposerAttachmentMessageAcceptedV1Schema.safeParse(input.event);
            if (!event.success) throw invalidRequestError(input.attachment);
            const result = await invoke<unknown>({
                attachment: input.attachment,
                phase: 'afterMessageAccepted',
                scope: { kind: 'session', sessionId: event.data.sessionId },
                withRequesterAccount: input.withRequesterAccount,
                signal: input.signal,
                operation: async (runtime, context) => {
                    const callback = runtime.afterMessageAccepted;
                    if (!callback) {
                        throw callbackUnavailableError(input.attachment, 'afterMessageAccepted');
                    }
                    if (context.scope.kind !== 'session') throw invalidRequestError(input.attachment);
                    return await callback.call(runtime, event.data, context);
                },
            });
            if (result !== undefined) throw invalidResultError(input.attachment);
        },
    });
}
