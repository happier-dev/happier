import * as React from 'react';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { SharedHostedCredentialListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { isHostedWorkerConsentAllowedOnE2eeAccount } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readHomeName, readHomeSentenceName } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { createSavedSecretResource, updateSavedSecretResource, type SavedSecretAdmittedMutationExecute } from '@/sync/ops/settings/savedSecretResourceOperations';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccountCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t, tLoose } from '@/text';

const HOME_CLOUD_SESSION_CONSENT = { service: 'always_on', purpose: 'cloud_session' } as const;

type HomeCloudConsentPin = Readonly<{ resourceId: string; revision: number }>;

function showHomeCloudConsentFailure(failure?: { code: string; actionFailure?: ActionExecuteFailure }, reason?: string) {
    const code = failure?.code ?? reason ?? null;
    if (isActionApprovalDeclinedErrorCode(code)) return;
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
    surface: 'start' | 'settings',
    /** A changed sign-in reads the Allow again: on an encrypted Account the Home ends it with the old key. */
    credentialRevision?: string | null,
) {
    const presentation = useLayoutPresentationSignal();
    const execution = useMountedActionExecution(account ? scopeOrHome : null);
    const { binding, executeCaptured } = execution;
    const mode = usePluginSurfaceAccountEncryptionMode({ accountLifetime: binding });
    const encrypted = mode.status === 'ready' && mode.mode === 'e2ee';
    const permitted = mode.status === 'ready' && (mode.mode === 'plain'
        || isHostedWorkerConsentAllowedOnE2eeAccount(HOME_CLOUD_SESSION_CONSENT));
    const [attempt, retry] = React.useReducer((count: number) => count + 1, 0);
    const [loaded, setLoaded] = React.useState<{
        binding: NonNullable<typeof binding>;
        account: QualifiedConnectedAccountRef;
        attempt: number;
        credentialRevision: typeof credentialRevision;
        pins: readonly HomeCloudConsentPin[] | null;
        ambiguous?: boolean;
        ready?: boolean;
        broker?: boolean;
        /** The Allow was there when this page last looked, and somebody else than this page ended it. */
        ended?: boolean;
    }>();
    const snapshot = loaded && loaded.binding === binding && loaded.account === account && loaded.attempt === attempt
        && loaded.credentialRevision === credentialRevision ? loaded : null;
    const allowAgain = encrypted && snapshot?.ended === true;
    const canGrant = Boolean(snapshot?.pins && !snapshot.ambiguous
        && (snapshot.broker ? !snapshot.ready : encrypted ? surface === 'start' || allowAgain : !snapshot.pins[0]));
    const canWithdraw = surface === 'settings' && Boolean(snapshot?.pins?.length);
    const signalRef = React.useRef<AbortSignal | null>(null);
    const pending = React.useRef<AbortSignal | null>(null);
    const [busy, setBusy] = React.useState<AbortSignal | null>(null);

    React.useEffect(() => {
        if (!account || !binding || !permitted
            || (scopeOrHome && typeof scopeOrHome !== 'string' && !areServerAccountScopesEqual(binding.scope, scopeOrHome))) return;
        return followSignal(presentation, presented => {
            if (!presented) return;
            const controller = new AbortController();
            const { signal } = controller;
            signalRef.current = signal;
            const retirement = binding.onRetire(() => controller.abort());
            void (async () => {
                const broker = encrypted ? await (async () => {
                    const context = await captureLazyActionAccountContext(binding.scope.serverId, signal, undefined, binding.scope);
                    try {
                        const bound = bindUiBrokerAccountCustody(context, signal);
                        return bound ? await bound.persistence.readBrokerCredentialSnapshot(account) : null;
                    } finally {
                        context.dispose();
                    }
                })() : null;
                const result = broker?.credentialRevision === null ? null : await executeCaptured(binding,
                    SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1,
                    { purpose: HOME_CLOUD_SESSION_CONSENT.purpose, ref: account,
                        brokerCredentialRevision: broker?.credentialRevision }, { signal });
                if (!signal.aborted && binding.isCurrent()) {
                    const parsed = result?.ok ? SharedHostedCredentialListOutputV1Schema.safeParse(result.result) : null;
                    const pins = parsed?.success ? parsed.data.resources : null;
                    setLoaded(previous => ({ binding, account, attempt, credentialRevision, pins, broker: broker !== null,
                        ambiguous: parsed?.success && parsed.data.cloudSelection === 'ambiguous',
                        ready: parsed?.success && parsed.data.cloudSelection === 'ready',
                        ended: surface === 'settings' && pins?.length === 0 && previous?.binding === binding
                            && Boolean(previous.pins?.length || previous.ended) }));
                }
            })().catch(() => {
                if (!signal.aborted && binding.isCurrent()) setLoaded({ binding, account, attempt, credentialRevision, pins: null });
            });
            return () => {
                retirement.dispose();
                controller.abort();
                if (signalRef.current === signal) signalRef.current = null;
            };
        });
    }, [account, attempt, binding, credentialRevision, encrypted, executeCaptured, permitted, presentation, scopeOrHome, surface]);

    async function change(intent: 'grant' | 'withdraw') {
        const signal = signalRef.current;
        if (!account || !snapshot?.pins || !binding || !signal || signal.aborted || pending.current === signal || !binding.isCurrent()
            || (intent === 'grant' ? !canGrant : !canWithdraw)) return;
        const current = () => !signal.aborted && binding.isCurrent();
        const executeAdmittedMutation: SavedSecretAdmittedMutationExecute = async params => {
            const result = await executeCaptured(binding, params.actionId, params.input, { signal });
            const outcome = classifyHomeActionOutcome(result, params.actionId);
            if (outcome.kind === 'failed') return outcome;
            if (outcome.kind === 'completed') {
                return { kind: 'succeeded', value: params.parse(outcome.result) };
            }
            return { kind: 'failed', failure: { kind: 'invalid', code: null, retryable: false } };
        };
        pending.current = signal;
        setBusy(signal);
        try {
            if (intent === 'withdraw') {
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
                setLoaded({ binding, account, attempt, credentialRevision, pins: [], broker: snapshot.broker });
                return;
            }

            const copy = encrypted && !snapshot.broker
                ? await (await import('@/sync/ops/connectedAccounts/prepareHomeCloudConsentCredentialCopy'))
                    .prepareHomeCloudConsentCredentialCopy({ scope: binding.scope, ref: account, signal })
                : null;
            if (!current()) return;
            if (copy && !copy.ok) {
                showHomeCloudConsentFailure({ code: copy.code });
                return;
            }
            const existing = snapshot.pins[0];
            const save = (acceptedTerms = false) => {
                const mutation = { scope: binding.scope, executeAdmittedMutation, signal,
                    ...(acceptedTerms ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}) };
                if (existing && copy?.ok) return updateSavedSecretResource({
                    ...mutation, resourceId: existing.resourceId, expectedRevision: existing.revision,
                    cloudSessionCredential: copy.credentialCopy,
                });
                return createSavedSecretResource({
                    ...mutation, name: t('connectedServicesSettings.homeCloudConsentTitle'), kind: 'token',
                    source: { kind: 'qualified-connected-account', ref: account },
                    accountGrants: [], teamGrants: [], groupGrants: [],
                    hostedWorkerConsents: [HOME_CLOUD_SESSION_CONSENT], createdForCloudSession: true,
                    cloudSessionCredential: copy?.ok ? copy.credentialCopy : undefined,
                });
            };
            let result = await save();
            if (!current()) return;
            if (!result.ok && result.failure?.code === 'terms_acceptance_required') {
                const accepted = await requestHostedTermsAcceptance(signal, tLoose('settingsAccount.nativePassword.cloudHostedSecretTermsConsent'));
                if (!accepted || !current()) return;
                result = await save(true);
            }
            if (!current()) return;
            if (result.ok) {
                retry();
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

    // The encrypted sentences open with the Home's name; the plain ones name it mid-sentence.
    const readHomeLabel = encrypted ? readHomeName : readHomeSentenceName;
    return {
        execution, mode, encrypted, snapshot, retry, change, canGrant, canWithdraw, allowAgain,
        pending: busy !== null && busy === signalRef.current,
        home: binding ? readHomeLabel(binding.scope.serverId) : '',
    };
}
