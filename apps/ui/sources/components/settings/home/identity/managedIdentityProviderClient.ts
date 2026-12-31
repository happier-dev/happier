import type { z } from 'zod/mini';
import { homeDomainActionInputSchemaV1, homeDomainActionOutputSchemaV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { type ManagedIdentityProviderActionIdV1, type ManagedOidcProviderConfigV1, ManagedIdentityProviderCreateInputV1Schema, ManagedIdentityProviderErrorV1Schema, ManagedIdentityProviderLifecycleInputV1Schema, ManagedIdentityProviderRemovePreflightInputV1Schema, ManagedIdentityProviderRemovePreflightResultV1Schema, ManagedIdentityProviderRemoveResultV1Schema, ManagedIdentityProviderSecretReplaceInputV1Schema, ManagedIdentityProviderTestConsumeInputV1Schema, ManagedIdentityProviderTestConsumeResultV1Schema, ManagedIdentityProviderTestStartInputV1Schema, ManagedIdentityProviderTestStartResultV1Schema, ManagedIdentityProvidersListInputV1Schema, ManagedIdentityProvidersListResultV1Schema, ManagedIdentityProviderUpdateInputV1Schema, ManagedIdentityProviderUpdateResultV1Schema, ManagedIdentityProviderV1Schema, ManagedOidcIdentityProviderV1Schema } from '@happier-dev/protocol/identity/providers';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { createHomeDomainActionExecutorForScope, homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import {
    MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1, MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1, MANAGED_IDENTITY_PROVIDER_UPDATE_ACTION_ID_V1,
} from '@happier-dev/protocol/identity/providersActionIdsV1';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { prepareManagedOidcBrokerCredential } from '@/sync/ops/connectedAccounts/managedOidcBrokerAdministration';
import { classifyHomeActionOutcome, type HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import { resolveApprovalSettledReadFailure, resolveIdentityAdministrationFailureRetryable } from '@/components/settings/identity/identityAdministrationFailure';
import {
    awaitActionApprovalResult,
    createHomeActionApprovalContinuation,
    type ActionApprovalContinuation,
    type ActionApprovalRegistration,
} from '@/components/approvals/actionApprovalContinuation';

type ManagedIdentityProviderActionInputMap = Readonly<{
    'identity.providers.list': z.infer<typeof ManagedIdentityProvidersListInputV1Schema>;
    'identity.providers.create': z.infer<typeof ManagedIdentityProviderCreateInputV1Schema>;
    'identity.providers.update': z.infer<typeof ManagedIdentityProviderUpdateInputV1Schema> & Readonly<{ clientSecret?: string }>;
    'identity.providers.secret.replace': z.infer<typeof ManagedIdentityProviderSecretReplaceInputV1Schema>;
    'identity.providers.validate': z.infer<typeof ManagedIdentityProviderLifecycleInputV1Schema>;
    'identity.providers.test.start': z.infer<typeof ManagedIdentityProviderTestStartInputV1Schema>;
    'identity.providers.test.consume': z.infer<typeof ManagedIdentityProviderTestConsumeInputV1Schema>;
    'identity.providers.enable': z.infer<typeof ManagedIdentityProviderLifecycleInputV1Schema>;
    'identity.providers.disable': z.infer<typeof ManagedIdentityProviderLifecycleInputV1Schema>;
    'identity.providers.remove.preview': z.infer<typeof ManagedIdentityProviderRemovePreflightInputV1Schema>;
    'identity.providers.remove': z.infer<typeof ManagedIdentityProviderRemovePreflightInputV1Schema>;
}>;

type ManagedIdentityProviderActionOutputMap = Readonly<{
    'identity.providers.list': z.infer<typeof ManagedIdentityProvidersListResultV1Schema>;
    'identity.providers.create': z.infer<typeof ManagedOidcIdentityProviderV1Schema>;
    'identity.providers.update': z.infer<typeof ManagedIdentityProviderUpdateResultV1Schema>;
    'identity.providers.secret.replace': z.infer<typeof ManagedOidcIdentityProviderV1Schema>;
    'identity.providers.validate': z.infer<typeof ManagedOidcIdentityProviderV1Schema>;
    'identity.providers.test.start': z.infer<typeof ManagedIdentityProviderTestStartResultV1Schema>;
    'identity.providers.test.consume': z.infer<typeof ManagedIdentityProviderTestConsumeResultV1Schema>;
    'identity.providers.enable': z.infer<typeof ManagedIdentityProviderV1Schema>;
    'identity.providers.disable': z.infer<typeof ManagedIdentityProviderV1Schema>;
    'identity.providers.remove.preview': z.infer<typeof ManagedIdentityProviderRemovePreflightResultV1Schema>;
    'identity.providers.remove': z.infer<typeof ManagedIdentityProviderRemoveResultV1Schema>;
}>;

export type ManagedIdentityProviderActionOutput<TActionId extends ManagedIdentityProviderActionIdV1> =
    ManagedIdentityProviderActionOutputMap[TActionId];

export type ManagedIdentityProviderFailure = Readonly<{
    code: string;
    retryable: boolean;
    withdrawsObservation?: true;
    current?: z.infer<typeof ManagedIdentityProviderV1Schema>;
}>;

export function managedIdentityProviderFailure(failure: HomeActionFailure): ManagedIdentityProviderFailure {
    const code = homeDomainFailureCode(failure);
    const error = code === 'identity_provider_revision_conflict'
        ? ManagedIdentityProviderErrorV1Schema.safeParse(failure.details)
        : null;
    return {
        code,
        retryable: code !== 'team_authentication_unavailable'
            && resolveIdentityAdministrationFailureRetryable(failure, code),
        ...(isAuthoritativeScopedSnapshotRefusalKind(failure.kind) ? { withdrawsObservation: true } : {}),
        ...(error?.success && error.data.current ? { current: error.data.current } : {}),
    };
}

export type ManagedIdentityProviderActionResult<TValue> =
    | Readonly<{ kind: 'succeeded'; value: TValue }>
    | Readonly<{ kind: 'approval_pending'; artifactId: string; approval: ActionApprovalContinuation }>
    | Readonly<{ kind: 'failed'; failure: ManagedIdentityProviderFailure }>;

export type ManagedIdentityProviderExecuteOptions<TValue> = Readonly<{
    signal?: AbortSignal;
    localCreateAllow?: ManagedOidcProviderConfigV1['allow'];
    currentProvider?: z.infer<typeof ManagedOidcIdentityProviderV1Schema>;
    onApprovalPending?: (registration: ActionApprovalRegistration) => void;
    onApprovalSucceeded?: (value: TValue) => void | Promise<void>;
    onApprovalFailed?: (code: string, failure?: ActionExecuteFailure) => void;
}>;

export type ManagedIdentityProviderSettledResult<TValue> = Exclude<
    ManagedIdentityProviderActionResult<TValue>,
    Readonly<{ kind: 'approval_pending' }>
>;

export type ManagedIdentityProviderClient = Readonly<{
    execute: <TActionId extends ManagedIdentityProviderActionIdV1>(
        actionId: TActionId,
        input: ManagedIdentityProviderActionInputMap[TActionId],
        options?: ManagedIdentityProviderExecuteOptions<ManagedIdentityProviderActionOutputMap[TActionId]>,
    ) => Promise<ManagedIdentityProviderActionResult<ManagedIdentityProviderActionOutputMap[TActionId]>>;
}>;

export type ManagedOidcCreate = (
    client: ManagedIdentityProviderClient,
    input: ManagedIdentityProviderActionInputMap['identity.providers.create'],
    options: ManagedIdentityProviderExecuteOptions<ManagedIdentityProviderActionOutput<'identity.providers.create'>>,
) => Promise<ManagedIdentityProviderActionResult<ManagedIdentityProviderActionOutput<'identity.providers.create'>>>;

export function createManagedIdentityProviderClient(scope: ServerAccountScope): ManagedIdentityProviderClient {
    const executeHomeAction = scopedHomeActionExecutor(scope);
    return Object.freeze({
        execute: async <TActionId extends ManagedIdentityProviderActionIdV1>(
            actionId: TActionId,
            input: ManagedIdentityProviderActionInputMap[TActionId],
            options?: ManagedIdentityProviderExecuteOptions<ManagedIdentityProviderActionOutputMap[TActionId]>,
        ): Promise<ManagedIdentityProviderActionResult<ManagedIdentityProviderActionOutputMap[TActionId]>> => {
            // A re-entered update secret is local to this invocation and never enters Action input or review.
            let actionInput: unknown = input;
            let updateSecret: string | undefined;
            if (actionId === MANAGED_IDENTITY_PROVIDER_UPDATE_ACTION_ID_V1 && input && typeof input === 'object' && 'clientSecret' in input) {
                const { clientSecret, ...nonSecretInput } = input;
                if (clientSecret !== undefined && (typeof clientSecret !== 'string' || clientSecret.length === 0)) {
                    return { kind: 'failed', failure: { code: 'invalid_parameters', retryable: false } };
                }
                updateSecret = clientSecret;
                actionInput = nonSecretInput;
            }
            const parsedInput = homeDomainActionInputSchemaV1(actionId).safeParse(actionInput);
            if (!parsedInput.success) {
                return { kind: 'failed', failure: { code: 'invalid_parameters', retryable: false } };
            }
            // The Action owner settles confirmation before a private credential changes.
            const execute = actionId === MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1
                || actionId === MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1
                || updateSecret !== undefined
                ? scopedHomeActionExecutor(scope, {
                    homeDomainAction: async (args) => {
                        const dispatch = createHomeDomainActionExecutorForScope(scope);
                        let wireInput = args.input;
                        try {
                            if (args.actionId === MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1) {
                                const local = ManagedIdentityProviderCreateInputV1Schema.parse(args.input);
                                const { owner, config, clientSecret, displayName } = local;
                                if (clientSecret !== undefined) {
                                    const prepared = await prepareManagedOidcBrokerCredential({
                                        scope, owner, config, clientSecret, signal: args.signal,
                                    });
                                    if (prepared) wireInput = { owner, config, displayName, ...prepared };
                                    else if (options?.localCreateAllow) {
                                        wireInput = { ...local, config: { ...config, allow: options.localCreateAllow } };
                                    }
                                }
                            } else if (args.actionId === MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1) {
                                const local = ManagedIdentityProviderSecretReplaceInputV1Schema.parse(args.input);
                                const { owner, id, expectedRevision, clientSecret } = local;
                                const current = options?.currentProvider?.id === id && options.currentProvider.revision === expectedRevision
                                    ? options.currentProvider : undefined;
                                const previous = current?.brokerCredential ? { id, credential: current.brokerCredential, mode: 'replace' as const } : undefined;
                                if (clientSecret !== undefined) {
                                    const prepared = await prepareManagedOidcBrokerCredential({
                                        scope, owner, config: previous ? current?.config : undefined, clientSecret, previous, signal: args.signal,
                                    });
                                    if (prepared) wireInput = { owner, id, expectedRevision, brokerCredential: prepared.brokerCredential };
                                }
                            } else if (args.actionId === MANAGED_IDENTITY_PROVIDER_UPDATE_ACTION_ID_V1 && updateSecret !== undefined) {
                                const local = ManagedIdentityProviderUpdateInputV1Schema.parse(args.input);
                                const { owner, id, expectedRevision, config } = local;
                                if (!config || local.brokerCredential) {
                                    return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
                                }
                                const current = options?.currentProvider;
                                if (current?.id !== id || current.revision !== expectedRevision || !current.brokerCredential) {
                                    return { ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' };
                                }
                                const prepared = await prepareManagedOidcBrokerCredential({
                                    scope, owner, config, clientSecret: updateSecret, signal: args.signal,
                                    previous: { id, credential: current.brokerCredential, mode: 'fresh' },
                                });
                                if (!prepared) {
                                    return { ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' };
                                }
                                wireInput = { ...local, brokerCredential: prepared.brokerCredential };
                            }
                        } catch (error) {
                            const failure = parseActionExecuteFailure(error);
                            return failure ?? { ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' };
                        }
                        return await dispatch({ ...args, input: wireInput });
                    },
                })
                : executeHomeAction;
            const actionResult = await execute(actionId, parsedInput.data, {
                surface: 'ui',
                authority: 'present_user',
                serverId: scope.serverId,
                ...(options?.signal ? { signal: options.signal } : {}),
            });
            const outcome = classifyHomeActionOutcome(actionResult, actionId);
            if (outcome.kind === 'failed') {
                return { kind: 'failed', failure: managedIdentityProviderFailure(outcome.failure) };
            }
            if (outcome.kind === 'approval_pending') {
                const approval = createHomeActionApprovalContinuation<ManagedIdentityProviderActionOutputMap[TActionId], TActionId>({
                    artifactId: outcome.artifactId,
                    actionId,
                    scope,
                    expectedInput: parsedInput.data,
                    ...(options?.signal ? { signal: options.signal } : {}),
                    onSucceeded: async (value) => await options?.onApprovalSucceeded?.(value),
                    onFailed: (code, failure) => options?.onApprovalFailed?.(code, failure),
                });
                options?.onApprovalPending?.(approval);
                return {
                    ...outcome,
                    approval,
                };
            }
            const parsedOutput = homeDomainActionOutputSchemaV1(actionId).safeParse(outcome.result);
            if (!parsedOutput.success) {
                return { kind: 'failed', failure: { code: 'invalid_action_output', retryable: false } };
            }
            return {
                kind: 'succeeded',
                value: parsedOutput.data as ManagedIdentityProviderActionOutputMap[TActionId],
            };
        },
    });
}

/**
 * Join immediate and approval-deferred reads without issuing the read again.
 * The shared approval owner supplies once-only settlement and abort fencing;
 * this adapter only maps the managed-provider result envelope.
 * Callers name `TValue` (or pass an already typed reader): contextually typing
 * the `options` lambda parameter would otherwise fix it to `unknown`.
 */
export function executeManagedIdentityProviderRead<TValue>(
    execute: (options: ManagedIdentityProviderExecuteOptions<TValue>) => Promise<ManagedIdentityProviderActionResult<TValue>>,
    options: Readonly<{
        signal?: AbortSignal;
        onApprovalPending?: (registration: ActionApprovalRegistration) => void;
    }> = {},
): Promise<ManagedIdentityProviderSettledResult<TValue>> {
    return awaitActionApprovalResult<TValue, ManagedIdentityProviderSettledResult<TValue>>({
        execute: async (callbacks) => {
            const result = await execute({
                ...callbacks,
                ...(options.onApprovalPending ? { onApprovalPending: options.onApprovalPending } : {}),
            });
            return result.kind === 'approval_pending' ? { approvalPending: true } : result;
        },
        succeeded: (value) => ({ kind: 'succeeded', value }),
        failed: (code, actionFailure) => {
            const failure = resolveApprovalSettledReadFailure(code, actionFailure);
            return {
                kind: 'failed',
                failure: failure.domainFailure ? managedIdentityProviderFailure(failure.domainFailure) : {
                    code: failure.code,
                    retryable: failure.code !== 'team_authentication_unavailable' && failure.retryable,
                },
            };
        },
        aborted: () => ({ kind: 'failed', failure: { code: 'aborted', retryable: false } }),
        ...(options.signal ? { signal: options.signal } : {}),
    });
}
