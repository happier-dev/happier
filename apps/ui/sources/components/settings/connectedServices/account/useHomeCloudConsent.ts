import * as React from 'react';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { SharedHostedCredentialListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { isHostedWorkerConsentAllowedOnE2eeAccount } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readHomeSentenceName } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { randomUUID } from '@/platform/randomUUID';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { createSavedSecretResourcesWithCatalogMutation, updateSavedSecretResource, type SavedSecretAdmittedMutationExecute } from '@/sync/ops/settings/savedSecretResourceOperations';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t, tLoose } from '@/text';

const HOME_CLOUD_SESSION_CONSENT = { service: 'always_on', purpose: 'cloud_session' } as const;

type HomeCloudConsentPin = Readonly<{ resourceId: string; revision: number }>;

function showHomeCloudConsentFailure(failure?: { code: string; actionFailure?: ActionExecuteFailure }, reason?: string) {
    const code = failure?.code ?? reason ?? null;
    if (isActionApprovalDeclinedErrorCode(code)) return;
    if (code === 'account_mode_mismatch') {
        alertActionFailure({ code, reason: t('connectedServicesSettings.homeCloudConsentEncrypted') });
        return;
    }
    alertActionFailure({
        code,
        reason: t('secrets.catalog.operationFailed'),
        requestId: failure?.actionFailure?.requestId,
        failureCause: failure?.actionFailure?.failureCause,
    });
}

export function useHomeCloudConsent(
    scopeOrHome: ServerAccountScope | string | null | undefined,
    account: QualifiedConnectedAccountRef | null,
) {
    const presented = useLayoutPresentationActive();
    const execution = useMountedActionExecution(account ? scopeOrHome : null);
    const { binding, executeCaptured } = execution;
    const mode = usePluginSurfaceAccountEncryptionMode({ accountLifetime: binding });
    const permitted = mode.status === 'ready' && (mode.mode === 'plain'
        || isHostedWorkerConsentAllowedOnE2eeAccount(HOME_CLOUD_SESSION_CONSENT));
    const [attempt, retry] = React.useReducer((count: number) => count + 1, 0);
    const [loaded, setLoaded] = React.useState<{
        binding: NonNullable<typeof binding>;
        account: QualifiedConnectedAccountRef;
        attempt: number;
        pins: readonly HomeCloudConsentPin[] | null;
        cloudSelection?: 'ambiguous';
    }>();
    const snapshot = loaded && loaded.binding === binding && loaded.account === account && loaded.attempt === attempt ? loaded : null;
    const signalRef = React.useRef<AbortSignal | null>(null);
    const pending = React.useRef<AbortSignal | null>(null);
    const [busy, setBusy] = React.useState<AbortSignal | null>(null);

    React.useEffect(() => {
        if (!account || !binding || !presented || !permitted
            || (scopeOrHome && typeof scopeOrHome !== 'string' && !areServerAccountScopesEqual(binding.scope, scopeOrHome))) return;
        const controller = new AbortController();
        const { signal } = controller;
        signalRef.current = signal;
        const retirement = binding.onRetire(() => controller.abort());
        void (async () => {
            const result = await executeCaptured(binding, SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1,
                { purpose: HOME_CLOUD_SESSION_CONSENT.purpose, ref: account }, { signal });
            if (!signal.aborted && binding.isCurrent()) {
                const parsed = result.ok ? SharedHostedCredentialListOutputV1Schema.safeParse(result.result) : null;
                setLoaded({ binding, account, attempt, pins: parsed?.success ? parsed.data.resources : null,
                    cloudSelection: parsed?.success ? parsed.data.cloudSelection : undefined });
            }
        })().catch(() => {
            if (!signal.aborted && binding.isCurrent()) setLoaded({ binding, account, attempt, pins: null });
        });
        return () => {
            retirement.dispose();
            controller.abort();
            if (signalRef.current === signal) signalRef.current = null;
        };
    }, [account, attempt, binding, executeCaptured, permitted, presented, scopeOrHome]);

    async function change() {
        const signal = signalRef.current;
        if (!account || !snapshot?.pins || !binding || !signal || signal.aborted || pending.current === signal || !binding.isCurrent()) return;
        const current = () => !signal.aborted && binding.isCurrent();
        const executeAdmittedMutation: SavedSecretAdmittedMutationExecute = async params => {
            const result = await executeCaptured(binding, params.actionId, params.input, { signal });
            const outcome = classifyHomeActionOutcome(result, params.actionId);
            if (outcome.kind === 'failed') return outcome;
            if (outcome.kind === 'completed') {
                const parsed = params.outputSchema ? params.outputSchema.parse(outcome.result) : params.parse(outcome.result);
                return { kind: 'succeeded', value: parsed };
            }
            return { kind: 'failed', failure: { kind: 'invalid', code: null, retryable: false } };
        };
        pending.current = signal;
        setBusy(signal);
        try {
            if (snapshot.pins.length > 0) {
                for (const pin of snapshot.pins) {
                    const result = await updateSavedSecretResource({ scope: binding.scope, resourceId: pin.resourceId,
                        expectedRevision: pin.revision, withdrawHostedWorkerConsent: HOME_CLOUD_SESSION_CONSENT, executeAdmittedMutation });
                    if (!current()) return;
                    if (!result.ok) {
                        showHomeCloudConsentFailure(result.failure, result.reason);
                        retry();
                        return;
                    }
                }
                setLoaded({ binding, account, attempt, pins: [] });
                return;
            }

            const resource = {
                id: randomUUID(), name: t('connectedServicesSettings.homeCloudConsentTitle'), kind: 'token' as const,
                source: { kind: 'qualified-connected-account' as const, ref: account },
                hostedWorkerConsents: [HOME_CLOUD_SESSION_CONSENT],
            };
            const save = (acceptedTerms = false) => createSavedSecretResourcesWithCatalogMutation({
                scope: binding.scope, referenceScope: 'resources', resources: [resource], executeAdmittedMutation,
                ...(acceptedTerms ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
            });
            let result = await save();
            if (!current()) return;
            if (!result.ok && result.failure?.code === 'terms_acceptance_required') {
                const accepted = await requestHostedTermsAcceptance(signal, tLoose('settingsAccount.nativePassword.cloudHostedSecretTermsConsent'));
                if (!accepted || !current()) return;
                result = await save(true);
            }
            if (!current()) return;
            if (!result.ok && result.reason === 'outcome_unknown' && result.verifyOutcome) {
                result = await result.verifyOutcome();
                if (!current()) return;
            }
            if (result.ok) {
                setLoaded({ binding, account, attempt, pins: [{ resourceId: resource.id, revision: 1 }] });
                return true;
            }
            if (result.reason === 'changed') {
                retry();
                return;
            }
            showHomeCloudConsentFailure(result.failure, result.reason);
            if (result.reason === 'outcome_unknown') retry();
        } catch {
            if (current()) showHomeCloudConsentFailure();
        } finally {
            if (pending.current === signal) pending.current = null;
            setBusy(previous => previous === signal ? null : previous);
        }
    }

    return {
        execution, mode, permitted, snapshot, retry, change,
        pending: busy !== null && busy === signalRef.current,
        home: binding ? readHomeSentenceName(binding.scope.serverId) : '',
    };
}
