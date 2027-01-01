import * as React from 'react';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { SharedHostedCredentialListOutputV1AnswerSchema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { isHostedWorkerConsentAllowedOnE2eeAccount } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { isActionApprovalDeclinedErrorCode, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readHomeName, readHomeSentenceName } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { createSavedSecretResource, updateSavedSecretResource, type SavedSecretAdmittedMutationExecute } from '@/sync/ops/settings/savedSecretResourceOperations';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccountCustody, createUiConnectedAccountBroker } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t, tLoose } from '@/text';

const HOME_CLOUD_SESSION_CONSENT = { service: 'always_on', purpose: 'cloud_session' } as const;

type HomeCloudConsentPin = Readonly<{ resourceId: string; revision: number }>;
type HomeCloudEmailEndpoint = NonNullable<Parameters<typeof updateSavedSecretResource>[0]['cloudSessionEmailEndpoint']>;
type HomeCloudEmailConsent = ReturnType<typeof SharedHostedCredentialListOutputV1AnswerSchema.parse>['cloudSessionEmail'];

function sameEmailAddresses(first: Pick<HomeCloudEmailEndpoint, 'mailbox' | 'receivingAddress'> | undefined, second: HomeCloudEmailEndpoint) {
    return first?.mailbox === second.mailbox && first.receivingAddress === second.receivingAddress;
}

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
    emailEndpoint?: HomeCloudEmailEndpoint,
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
        emailEndpointId?: string;
        cloudEmail?: HomeCloudEmailConsent;
        pins: readonly HomeCloudConsentPin[] | null;
        ambiguous?: boolean;
        ready?: boolean;
        broker?: boolean;
        /** The Allow was there when this page last looked, and somebody else than this page ended it. */
        ended?: boolean;
    }>();
    const emailEndpointId = emailEndpoint?.endpointId;
    const snapshot = loaded && loaded.binding === binding && loaded.account === account && loaded.attempt === attempt
        && loaded.credentialRevision === credentialRevision && loaded.emailEndpointId === emailEndpointId ? loaded : null;
    const allowAgain = encrypted && snapshot?.ended === true;
    const availableEmail = snapshot?.cloudEmail?.kind === 'available' ? snapshot.cloudEmail : undefined;
    const emailAllowed = emailEndpoint && availableEmail && (!encrypted || snapshot?.ready)
        && sameEmailAddresses(availableEmail.endpoint, emailEndpoint);
    const canGrant = Boolean(snapshot?.pins && !snapshot.ambiguous
        && (emailEndpoint ? availableEmail && !emailAllowed
            : snapshot.broker ? !snapshot.ready : encrypted ? surface === 'start' || allowAgain : !snapshot.pins[0]));
    const canWithdraw = surface === 'settings' && Boolean(snapshot?.pins?.length && (!emailEndpoint || emailAllowed || (availableEmail && snapshot.ambiguous)));
    const signalRef = React.useRef<AbortSignal | null>(null);
    const pending = React.useRef<AbortSignal | null>(null);
    const [busy, setBusy] = React.useState<AbortSignal | null>(null);

    const readConsent = React.useCallback(async (
        binding: NonNullable<typeof execution.binding>,
        account: QualifiedConnectedAccountRef,
        endpointId: string | undefined,
        signal: AbortSignal,
        brokerCredentialRevision?: string,
    ) => {
        const result = await executeCaptured(binding, SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1,
            { purpose: HOME_CLOUD_SESSION_CONSENT.purpose, ref: account, brokerCredentialRevision,
                ...(endpointId === undefined ? {} : { cloudSessionEmailEndpointId: endpointId }) }, { signal });
        return result.ok ? SharedHostedCredentialListOutputV1AnswerSchema.safeParse(result.result) : null;
    }, [executeCaptured]);

    // A press ends with its Account, its sign-in or this page. A page that reads again must not end it.
    React.useEffect(() => {
        if (!account || !binding) return;
        return followSignal(presentation, presented => {
            if (!presented) return;
            const controller = new AbortController();
            const { signal } = controller;
            signalRef.current = signal;
            const retirement = binding.onRetire(() => controller.abort());
            return () => {
                retirement.dispose();
                controller.abort();
                if (signalRef.current === signal) signalRef.current = null;
            };
        });
    }, [account, binding, presentation]);

    React.useEffect(() => {
        if (!account || !binding || !permitted
            || (scopeOrHome && typeof scopeOrHome !== 'string' && !areServerAccountScopesEqual(binding.scope, scopeOrHome))) return;
        return followSignal(presentation, presented => {
            if (!presented) return;
            const controller = new AbortController();
            const { signal } = controller;
            const retirement = binding.onRetire(() => controller.abort());
            void (async () => {
                const broker = encrypted && emailEndpointId === undefined ? await (async () => {
                    const context = await captureLazyActionAccountContext(binding.scope.serverId, signal, undefined, binding.scope);
                    try {
                        const bound = bindUiBrokerAccountCustody(context, signal);
                        return bound ? await bound.persistence.readBrokerCredentialSnapshot(account) : null;
                    } finally {
                        context.dispose();
                    }
                })() : null;
                const parsed = broker?.credentialRevision === null ? null
                    : await readConsent(binding, account, emailEndpointId, signal, broker?.credentialRevision);
                if (!signal.aborted && binding.isCurrent()) {
                    const pins = parsed?.success ? parsed.data.resources : null;
                    setLoaded(previous => ({ binding, account, attempt, credentialRevision, emailEndpointId, pins, broker: broker !== null,
                        cloudEmail: parsed?.success ? parsed.data.cloudSessionEmail : undefined,
                        ambiguous: parsed?.success && parsed.data.cloudSelection === 'ambiguous',
                        ready: parsed?.success && parsed.data.cloudSelection === 'ready',
                        ended: surface === 'settings' && pins?.length === 0 && previous?.binding === binding
                            && Boolean(previous.pins?.length || previous.ended) }));
                }
            })().catch(() => {
                if (!signal.aborted && binding.isCurrent()) setLoaded({ binding, account, attempt, credentialRevision, emailEndpointId, pins: null });
            });
            return () => {
                retirement.dispose();
                controller.abort();
            };
        });
    }, [account, attempt, binding, credentialRevision, emailEndpointId, encrypted, permitted, presentation, readConsent, scopeOrHome, surface]);

    async function change(intent: 'grant' | 'withdraw' | 'renew', savedEmailEndpoint?: HomeCloudEmailEndpoint) {
        const signal = signalRef.current;
        if (!account || !binding || !signal || signal.aborted || pending.current === signal || !binding.isCurrent()) return;
        if (intent === 'grant' && !canGrant || intent === 'withdraw' && !canWithdraw) return;
        if (intent === 'renew' && (!savedEmailEndpoint || savedEmailEndpoint.endpointId !== emailEndpointId)) return;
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
            if (intent === 'renew' && savedEmailEndpoint) {
                // A setup can finish while the scoped Allow is still loading.
                const read = snapshot?.pins ? null : await readConsent(binding, account, emailEndpointId, signal);
                if (!current()) return;
                const latest = read?.success ? read.data : null;
                if (!snapshot?.pins && !latest) {
                    showHomeCloudConsentFailure();
                    retry();
                    return;
                }
                const consent = latest ? latest.cloudSessionEmail : availableEmail;
                const renewPin = (latest?.resources ?? snapshot?.pins)?.[0];
                if (!renewPin || consent?.kind !== 'available' || !consent.endpoint
                    || sameEmailAddresses(consent.endpoint, savedEmailEndpoint)) return;
                const result = await updateSavedSecretResource({ scope: binding.scope, resourceId: renewPin.resourceId,
                    expectedRevision: renewPin.revision, signal, executeAdmittedMutation,
                    cloudSessionEmailEndpoint: savedEmailEndpoint });
                if (!current()) return;
                if (!result.ok) showHomeCloudConsentFailure(result.failure, result.reason);
                retry();
                return result.ok;
            }
            if (!snapshot?.pins) return;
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
                setLoaded({ binding, account, attempt, credentialRevision, emailEndpointId, pins: [],
                    broker: snapshot.broker, cloudEmail: availableEmail ? { kind: 'available' } : undefined });
                if (!emailEndpoint && snapshot.broker) {
                    const context = await captureLazyActionAccountContext(binding.scope.serverId, signal, undefined, binding.scope);
                    try {
                        await createUiConnectedAccountBroker(context, signal)?.computerPermissions.end(account);
                    } finally {
                        context.dispose();
                    }
                }
                return;
            }

            const existing = snapshot.pins[0];
            const transfer = !emailEndpoint && (snapshot.broker || !existing) ? await (async () => {
                const context = await captureLazyActionAccountContext(binding.scope.serverId, signal, undefined, binding.scope);
                try {
                    const broker = createUiConnectedAccountBroker(context, signal);
                    if (snapshot.broker) {
                        await broker?.computerPermissions.allowExisting(account);
                        return undefined;
                    }
                    return await broker?.prepareCloudSessionCredentialTransfer(account, credentialRevision);
                } finally {
                    context.dispose();
                }
            })() : undefined;
            if (!current()) return;
            const copy = encrypted && !snapshot.broker && !transfer
                ? await (await import('@/sync/ops/connectedAccounts/prepareHomeCloudConsentCredentialCopy'))
                    .prepareHomeCloudConsentCredentialCopy({ scope: binding.scope, ref: account,
                        requireFieldSelection: Boolean(emailEndpoint), signal })
                : null;
            if (!current()) return;
            if (copy && !copy.ok) {
                showHomeCloudConsentFailure({ code: copy.code });
                return;
            }
            const save = (acceptedTerms = false) => {
                const mutation = { scope: binding.scope, executeAdmittedMutation, signal,
                    ...(acceptedTerms ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}) };
                if (existing && (copy?.ok || emailEndpoint)) return updateSavedSecretResource({
                    ...mutation, resourceId: existing.resourceId, expectedRevision: existing.revision,
                    cloudSessionCredential: copy?.ok ? copy.credentialCopy : undefined,
                    cloudSessionEmailEndpoint: emailEndpoint,
                });
                return createSavedSecretResource({
                    ...mutation, name: t('connectedServicesSettings.homeCloudConsentTitle'), kind: 'token',
                    source: { kind: 'qualified-connected-account', ref: account },
                    accountGrants: [], teamGrants: [], groupGrants: [],
                    hostedWorkerConsents: [HOME_CLOUD_SESSION_CONSENT], createdForCloudSession: true,
                    brokerCredentialTransfer: transfer,
                    cloudSessionCredential: copy?.ok ? copy.credentialCopy : undefined,
                    cloudSessionEmailEndpoint: emailEndpoint,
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
        } catch (error) {
            if (current()) {
                const actionFailure = parseActionExecuteFailure(error);
                showHomeCloudConsentFailure(actionFailure ? { code: actionFailure.errorCode, actionFailure } : undefined);
            }
        } finally {
            if (pending.current === signal) pending.current = null;
            setBusy(previous => previous === signal ? null : previous);
        }
    }

    // The encrypted sentences open with the Home's name; the plain ones name it mid-sentence.
    const readHomeLabel = encrypted ? readHomeName : readHomeSentenceName;
    return {
        execution, mode, encrypted, snapshot, retry,
        change: (intent: 'grant' | 'withdraw') => change(intent),
        renewEmailEndpoint: (saved: HomeCloudEmailEndpoint) => change('renew', saved),
        canGrant, canWithdraw, allowAgain, emailAllowed,
        pending: busy !== null && busy === signalRef.current,
        home: binding ? readHomeLabel(binding.scope.serverId) : '',
    };
}
