import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { Encryption } from '@/sync/encryption/encryption';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { ServerFetch } from '@/sync/http/client';
import { resolveSettingsSecretsKeySet } from '@/sync/encryption/resolveSettingsSecretsKeySet';
import { readAccountSettingsBaseline } from '@/sync/engine/settings/accountSettingsBaseline';
import { readObservedAccountSettingsHeadVersion, readRetainedAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { runAccountSettingsMutation } from '@/sync/engine/settings/accountSettingsMutationOrder';
import { syncSettings, requireOneShotAccountSettingsMutationApplied, type AccountSettingsMutationCapture } from '@/sync/engine/settings/syncSettings';
import { storage } from '@/sync/domains/state/storageStore';
import { lendAccountEncryptionObservation } from '@/sync/http/accountEncryptionObservationBinding';
import { mergeAbortSignals, throwIfAborted } from '@/utils/runtime/abortSignals';
import { syncReliabilityTelemetry } from '@/sync/runtime/syncReliabilityTelemetry';
import type { SettingsAnalyticsSource } from '@/track/settingsAnalytics/types';


export type RawSettingsMutationOptions = Readonly<{
    signal?: AbortSignal;
    expectedProfileTransferRevision?: number | 'absent';
    expectedSettingsVersion?: number;
    rebaseOnConflict?: boolean;
    repairRemoteAlertPolicy?: Readonly<{ observedStaleVersion: number }>;
    observeOutcome?: boolean;
    /** For pure, idempotent intents that need only confirm the current preference. */
    confirmOnReadback?: boolean;
    /** Existing Action invocation identity, used in local diagnostics. */
    actionRequestId?: string;
    analyticsSource?: SettingsAnalyticsSource;
    capture?: (transition: AccountSettingsMutationCapture) => unknown;
}>;

/** Keeps admission, the raw baseline and CAS on one captured Account transport. */
export function createAccountSettingsMutation(params: Readonly<{
    scope: AccountSettingsScope;
    credentials: AuthCredentials;
    endpointUrl: string;
    request: ServerFetch;
    signal?: AbortSignal;
    scopeSignal: AbortSignal;
    assertCurrent: () => void;
    resolveAccountEncryption: (signal?: AbortSignal) => Promise<Readonly<{ accountMode: 'plain' | 'e2ee'; encryption: Encryption | null }>>;
}>) {
    return async (mutate: (raw: Readonly<Record<string, unknown>>) => Record<string, unknown> | Promise<Record<string, unknown>>,
        options?: RawSettingsMutationOptions) => {
        const cancellation = mergeAbortSignals([params.signal, options?.signal, params.scopeSignal]);
        const actionRequestId = options?.actionRequestId;
        const startedAtMs = actionRequestId ? Date.now() : null;
        const mutateInOrder = async () => {
            const assertMutationCurrent = () => {
                params.assertCurrent();
                throwIfAborted(cancellation.signal);
            };
            const mutationRequest: ServerFetch = lendAccountEncryptionObservation(async (path, init, requestOptions) => {
                const requestCancellation = mergeAbortSignals([cancellation.signal, init?.signal ?? undefined]);
                try {
                    assertMutationCurrent();
                    return await params.request(path, { ...init, signal: requestCancellation.signal }, requestOptions);
                } finally { requestCancellation.dispose(); }
            }, params.request);
            assertMutationCurrent();
            const { accountMode, encryption } = await params.resolveAccountEncryption(cancellation.signal);
            assertMutationCurrent();
            const settingsSecretsKeys = await resolveSettingsSecretsKeySet({ credentials: params.credentials, scope: params.scope });
            assertMutationCurrent();
            // Reuse the Sync-admitted raw snapshot when this Account's socket observation is live
            // and gap-free; the CAS write still binds `expectedVersion` and rebases on conflict.
            const observedHead = readObservedAccountSettingsHeadVersion(params.scope, {
                credentials: params.credentials,
                request: params.request,
            });
            const retainedSnapshot = observedHead !== null ? readRetainedAccountSettingsRawSnapshot(params.scope) : undefined;
            const baseline = retainedSnapshot
                && retainedSnapshot.version === observedHead
                && (options?.expectedSettingsVersion === undefined || options.expectedSettingsVersion === retainedSnapshot.version)
                ? {
                    api: 'v2' as const,
                    content: null,
                    version: retainedSnapshot.version,
                    raw: { ...retainedSnapshot.raw },
                    format: accountMode === 'plain' ? 'plain' as const : 'account_scoped_v1' as const,
                    remoteAlertPolicyStatus: storage.getState().settingsRemoteAlertPolicyStatus ?? undefined,
                    remoteAlertPolicyWriteSupported: retainedSnapshot.remoteAlertPolicyWriteSupported,
                }
                : await readAccountSettingsBaseline({ request: mutationRequest, credentials: params.credentials, encryption, accountMode });
            assertMutationCurrent();
            let preparation: { beforeVersion: number; capturedAtMs: number } | undefined;
            const result = await syncSettings({ credentials: params.credentials, encryption, signal: cancellation.signal, settingsScope: params.scope,
                settingsSecretsKey: settingsSecretsKeys?.writeKey ?? null,
                settingsSecretsReadKeys: settingsSecretsKeys?.readKeys ?? [],
                requestContext: { scope: params.scope, endpointUrl: params.endpointUrl, request: mutationRequest,
                    admittedBaseline: { accountMode, value: baseline } },
                pendingSettings: {}, clearPendingSettings: () => {},
                oneShotServerSettingsMutation: { expectedSettingsVersion: options?.expectedSettingsVersion ?? baseline.version,
                    rebaseOnConflict: options?.rebaseOnConflict ?? true,
                    ...(options?.confirmOnReadback ? { readbackIntent: mutate } : {}),
                    analyticsSource: options?.analyticsSource,
                    repairRemoteAlertPolicy: options?.repairRemoteAlertPolicy,
                    ...(actionRequestId ? { capture: (transition: AccountSettingsMutationCapture) => {
                        preparation = { beforeVersion: transition.beforeVersion, capturedAtMs: Date.now() };
                        return options?.capture?.(transition);
                    } } : options?.capture ? { capture: options.capture } : {}),
                    ...(options?.expectedProfileTransferRevision === undefined ? {} : { expectedProfileTransferRevision: options.expectedProfileTransferRevision }),
                    mutate: async raw => {
                        assertMutationCurrent();
                        const settings = await mutate(raw);
                        assertMutationCurrent();
                        return { settings, value: undefined };
                    } },
            });
            // A committed receipt survives retirement; syncSettings owns scope-safe publication.
            if (result?.status !== 'applied') params.assertCurrent();
            if (!result) throw new Error('Account Settings mutation did not run');
            if (result.status === 'invalid') return requireOneShotAccountSettingsMutationApplied(result);
            if (actionRequestId && startedAtMs !== null && preparation && result.status === 'applied'
                && result.settingsVersion > preparation.beforeVersion) {
                syncReliabilityTelemetry.record('ui.accountSettings.mutation_applied', {
                    actionRequestId, startedAtMs, ...preparation, settingsVersion: result.settingsVersion,
                });
            }
            if (!options?.observeOutcome) requireOneShotAccountSettingsMutationApplied(result);
            return result;
        };
        try {
            return await runAccountSettingsMutation(params.scope, mutateInOrder, cancellation.signal);
        } catch (error) {
            params.assertCurrent();
            throw error;
        } finally { cancellation.dispose(); }
    };
}
