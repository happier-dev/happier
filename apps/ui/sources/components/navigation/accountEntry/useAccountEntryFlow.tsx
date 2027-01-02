import { OrganizationPolicyDiagnostic, OrganizationPolicyFieldNotice } from '@/components/organizationPolicy/OrganizationPolicyFieldNotice';
import * as React from 'react';
import { accountDirectoryAuthClient, createVerifiedAccountServiceAuthority, type AccountDirectoryAuthMethodDiscovery, type AccountDirectoryAuthMethodDiscoveryResult, type AccountDirectoryAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import type { HomeAuthEntryRefusal } from '@/auth/entry/authEntryClient';
import { AccountServiceAuthenticationFlow } from '@/components/account/auth/AccountServiceAuthenticationFlow';
import type { AccountDirectoryKeyLoginOutcome } from '@/components/account/auth/AccountDirectoryKeyLoginForm';
import { AccountServiceContinuation } from '@/components/account/auth/AccountServiceContinuation';
import { useAccountServiceDisplayName } from '@/components/account/auth/accountServiceDisplayName';
import { AccountServiceHomeAuthenticationAdapter } from '@/components/account/auth/AccountServiceHomeAuthenticationAdapter';
import { describeHomeAuthEntryRefusal } from '@/components/account/auth/homeAuthenticationActionPresentation';
import { EmptyPersonalHomeOption, useEmptyPersonalHomeChoice } from '@/components/homes/journeys/reconcile/EmptyPersonalHomeOption';
import {
    areServerProfileIdentifiersEquivalent,
    findPersonalHomeBootstrapCompletedProfile,
    getActiveServerSnapshot,
    listServerProfiles,
    resolveServerProfileForPortableIdentity,
    resolveServerProfileScopeId,
} from '@/sync/domains/server/serverProfiles';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { consumeAccountServiceOAuthReturn } from '@/sync/ops/accountDirectory/consumeAccountServiceOAuthReturn';
import { isCompletedAccountPostAuthResult, shouldDismissAccountPostAuthContinuation, type AccountPostAuthInput, type AccountPostAuthResult, type CompletedAccountPostAuthResult } from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';

import { AUTHENTICATED_ACCOUNT_ENTRY_ROUTE, type AuthenticatedAccountEntryRequest } from './authenticatedAccountEntryRoute';
import { moveAccountCredentialJourneyToMain } from '@/auth/flows/accountCredentialJourney';

type State =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'unavailable'; refusal?: HomeAuthEntryRefusal; unsupported?: true }>
    | Readonly<{ kind: 'organization_policy_locked' }>
    | Readonly<{ kind: 'organization_policy_invalid' }>
    | Readonly<{ kind: 'methods'; discovery: AccountDirectoryAuthMethodDiscovery; intent: AccountPostAuthInput['intent'] }>
    | Readonly<{ kind: 'continuation'; input: AccountPostAuthInput; result: AccountPostAuthResult }>
    | Readonly<{ kind: 'home_auth'; input: AccountPostAuthInput; previous: AccountPostAuthResult; homeServerIdentityId: string }>;

export type AccountEntryFlowStage = State['kind'];

export type AccountEntryFlow = Readonly<{
    stage: AccountEntryFlowStage;
    /** The service's name from its one name owner, as a heading of its own (or "Sign-in service"). */
    serviceName: string;
    /** What the current step asks for, where that is not a way in: the frame's title instead of its own. */
    stepTitle: string | undefined;
    content: React.ReactNode;
    /** Leaves the flow (aborting any in-flight step) for the request's `returnTo`. */
    exit: () => void;
}>;

type RouteParams = Readonly<Record<string, string | string[] | undefined>>;

const NO_ROUTE_PARAMS: RouteParams = Object.freeze({});

function accountServiceDiscoveryFailure(
    result: Exclude<AccountDirectoryAuthMethodDiscoveryResult, { kind: 'supported_account_service' }>,
): State {
    switch (result.kind) {
        case 'organization_policy_locked':
        case 'organization_policy_invalid':
            return { kind: result.kind };
        case 'not_account_service':
            return { kind: 'unavailable', unsupported: true };
        case 'authentication_unavailable':
            return { kind: 'unavailable', refusal: result.refusal };
        default:
            return { kind: 'unavailable' };
    }
}

// The key-login form reports its own non-authenticated outcomes alongside the
// post-auth results; only the shared dismissal rule exits immediately.
function isTerminalResult(result: AccountDirectoryKeyLoginOutcome): result is CompletedAccountPostAuthResult {
    return isCompletedAccountPostAuthResult(result) && shouldDismissAccountPostAuthContinuation(result);
}

/**
 * Signing in to an account service while already in a Home: its advertised methods, the
 * post-auth continuation (`completeAccountServicePostAuth`) and a Home's own sign-in when the
 * continuation asks for it. The one owner of that sequence; the `/homes/sign-in`
 * route frames it in the wizard shell, and "Already use Happier?" hosts it in place on Home.
 *
 * `routeParams` are the route's own params, where an OAuth return lands (OAuth always returns to
 * the account-entry route). An in-place host passes none: it only ever starts a sign-in.
 */
export function useAccountEntryFlow(props: Readonly<{
    request: AuthenticatedAccountEntryRequest;
    routeParams?: RouteParams;
    transport?: AccountDirectoryAuthTransport;
    oauthReturnNotice?: React.ReactNode;
    /** Completed post-auth result is present only after success; Back supplies no completion. */
    onExit: (returnTo: string, completion?: CompletedAccountPostAuthResult) => void;
}>): AccountEntryFlow {
    const routeParams = props.routeParams ?? NO_ROUTE_PARAMS;
    const [retryGeneration, setRetryGeneration] = React.useState(0);
    const [state, setState] = React.useState<State>({ kind: 'loading' });
    const operationSequenceRef = React.useRef(0);
    const activeOperationRef = React.useRef(0);
    const recoveryAbortRef = React.useRef<AbortController | null>(null);
    // Hosts pass an inline onExit; reading the latest one keeps the consume
    // effect (whose cleanup aborts a visible continuation) off its identity.
    const onExitRef = React.useRef(props.onExit);
    React.useLayoutEffect(() => {
        onExitRef.current = props.onExit;
    });
    const exit = React.useCallback(() => {
        recoveryAbortRef.current?.abort();
        onExitRef.current(props.request.returnTo);
    }, [props.request.returnTo]);
    const completeAndExit = React.useCallback((result: CompletedAccountPostAuthResult) => {
        recoveryAbortRef.current?.abort();
        onExitRef.current(props.request.returnTo, result);
    }, [props.request.returnTo]);
    const { request, transport } = props;
    const effectInput = React.useRef({ routeParams, request, transport });
    React.useLayoutEffect(() => {
        effectInput.current = { routeParams, request, transport };
    });
    const returnMarker = routeParams.accountServiceReturn;
    const returnPath = routeParams.accountEntryReturnTo;
    const { endpointUrl, serverIdentityId } = request.service;
    const intent = JSON.stringify(request.intent);
    // A verified return owns the transport it acquired. Its own Home opening
    // can change the active Home and the transport offered to a new journey.
    const discoveryTransport = returnMarker === '1' ? undefined : transport;

    React.useEffect(() => () => recoveryAbortRef.current?.abort(), []);

    React.useEffect(() => {
        const operation = ++operationSequenceRef.current;
        activeOperationRef.current = operation;
        const controller = new AbortController();
        recoveryAbortRef.current?.abort();
        recoveryAbortRef.current = controller;
        setState({ kind: 'loading' });
        const { routeParams, request, transport } = effectInput.current;
        void (async () => {
            if (await moveAccountCredentialJourneyToMain({ kind: 'account_directory', request })) {
                if (!controller.signal.aborted) onExitRef.current(request.returnTo);
                return;
            }
            if (controller.signal.aborted) return;
            const returned = await consumeAccountServiceOAuthReturn(routeParams, {
                invokingSurface: AUTHENTICATED_ACCOUNT_ENTRY_ROUTE,
                signal: controller.signal,
                transport,
            });
            if (controller.signal.aborted || operation !== activeOperationRef.current) return;
            if (returned.kind === 'retryable') {
                setState({ kind: 'unavailable' });
                return;
            }
            // `invalid` is a consumed or unrecognised one-shot return (a reload
            // after custody was claimed). Retrying the same params can never
            // succeed, so it falls through to read-only discovery exactly like
            // `absent`, inferring no link, enrollment or focus from them.
            if (returned.kind === 'consumed') {
                if (isTerminalResult(returned.result)) {
                    completeAndExit(returned.result);
                    return;
                }
                setState({ kind: 'continuation', input: returned.input, result: returned.result });
                return;
            }
            const discovery = await accountDirectoryAuthClient.discoverAuthenticationMethods({
                endpointUrl: request.service.endpointUrl,
                expectedServerIdentityId: request.service.serverIdentityId,
                ...transport,
                signal: controller.signal,
            });
            if (controller.signal.aborted || operation !== activeOperationRef.current) return;
            if (discovery.kind !== 'supported_account_service') {
                setState(accountServiceDiscoveryFailure(discovery));
                return;
            }
            setState({ kind: 'methods', discovery, intent: request.intent });
        })().catch(() => {
            if (!controller.signal.aborted && operation === activeOperationRef.current) setState({ kind: 'unavailable' });
        });
        return () => {
            controller.abort();
            if (activeOperationRef.current === operation) activeOperationRef.current = 0;
        };
    }, [returnMarker, returnPath, completeAndExit, endpointUrl, serverIdentityId, intent, discoveryTransport, retryGeneration]);

    const showExactServiceMethods = React.useCallback(async (input: AccountPostAuthInput) => {
        recoveryAbortRef.current?.abort();
        const controller = new AbortController();
        recoveryAbortRef.current = controller;
        const operation = ++operationSequenceRef.current;
        activeOperationRef.current = operation;
        setState({ kind: 'loading' });
        try {
            const discovery = await accountDirectoryAuthClient.discoverAuthenticationMethods({
                endpointUrl: input.service.endpointUrl,
                expectedServerIdentityId: input.service.serverIdentityId,
                ...props.transport,
                signal: controller.signal,
            });
            if (controller.signal.aborted || operation !== activeOperationRef.current) return;
            if (discovery.kind !== 'supported_account_service') {
                setState(accountServiceDiscoveryFailure(discovery));
                return;
            }
            setState({ kind: 'methods', discovery, intent: input.intent });
        } catch {
            if (!controller.signal.aborted && operation === activeOperationRef.current) setState({ kind: 'unavailable' });
        }
    }, [props.transport]);

    const discovery = state.kind === 'methods' ? state.discovery : null;
    const serviceDisplayName = useAccountServiceDisplayName({
        url: discovery?.endpointUrl ?? props.request.service.endpointUrl,
        serverIdentityId: discovery?.serverIdentityId ?? props.request.service.serverIdentityId,
        advertisedName: discovery?.accountServiceDisplayName,
    });

    const serviceEnrollment = state.kind === 'continuation' && state.result.kind === 'home_enrolled'
        && state.input.intent.kind === 'enroll'
        && state.input.intent.homeServerIdentityId === state.input.service.serverIdentityId
        && state.result.homeServerIdentityId === state.input.service.serverIdentityId
        ? state.result : null;
    const serviceHomeIdentity = serviceEnrollment?.homeServerIdentityId;
    const personal = React.useMemo(() => {
        if (!serviceHomeIdentity) return null;
        const profile = findPersonalHomeBootstrapCompletedProfile(listServerProfiles());
        return profile?.serverIdentityId === serviceHomeIdentity ? null : profile;
    }, [serviceHomeIdentity]);
    const removePersonal = useEmptyPersonalHomeChoice(personal, false);
    const setRemovePersonal = removePersonal.setRemove;
    React.useLayoutEffect(() => {
        setRemovePersonal(false);
    }, [serviceEnrollment, setRemovePersonal]);

    let content: React.ReactNode;
    if (state.kind === 'loading') {
        // Directory discovery, adoption, assertion mint and approval polling all
        // sit behind this one wait. The contract names it, so it is announced
        // rather than left as an unlabeled spinner.
        content = <SurfaceStateCard testID="authenticated-account-entry-loading" kind="loading"
            title={t('settingsAccount.accountServiceOAuth.stages.findingHomes')} accessibilitySemantics="status" />;
    } else if (state.kind === 'organization_policy_locked' || state.kind === 'organization_policy_invalid') {
        content = state.kind === 'organization_policy_locked'
            ? <OrganizationPolicyFieldNotice field="accountService" />
            : <OrganizationPolicyDiagnostic />;
    } else if (state.kind === 'unavailable') {
        const refusal = state.refusal ? describeHomeAuthEntryRefusal(state.refusal)
            : state.unsupported ? {
                title: t('welcome.signInServiceUnsupportedTitle'), reason: t('welcome.signInServiceUnsupportedBody'),
            } : undefined;
        content = <SurfaceStateCard testID="authenticated-account-entry-unavailable" kind="error"
            title={refusal?.title ?? t('welcome.signInServiceUnavailableTitle')}
            reason={refusal ? refusal.reason : t('settingsAccount.accountServiceDiscoveryUnavailableDescription')}
            accessibilitySemantics="alert"
            action={refusal ? undefined : { label: t('common.retry'), onPress: () => setRetryGeneration((value) => value + 1) }} />;
    } else if (state.kind === 'home_auth') {
        content = <AccountServiceHomeAuthenticationAdapter
            input={state.input}
            previous={state.previous}
            homeServerIdentityId={state.homeServerIdentityId}
            returnTo={AUTHENTICATED_ACCOUNT_ENTRY_ROUTE}
            accountEntryReturnTo={props.request.returnTo}
            oauthReturnNotice={props.oauthReturnNotice}
            onResult={async (result) => {
                if (isTerminalResult(result)) {
                    completeAndExit(result);
                    return;
                }
                setState({ kind: 'continuation', input: state.input, result });
            }}
            onBack={() => setState({ kind: 'continuation', input: state.input, result: state.previous })}
        />;
    } else if (state.kind === 'continuation') {
        const currentResult = state.result;
        const finishServiceEnrollment = serviceEnrollment ? async () => {
            const signal = recoveryAbortRef.current?.signal;
            const target = resolveServerProfileForPortableIdentity(serviceEnrollment.homeServerIdentityId);
            const isCurrent = () => signal?.aborted !== true && target.kind === 'resolved'
                && areServerProfileIdentifiersEquivalent(getActiveServerSnapshot().serverId, resolveServerProfileScopeId(target.profile));
            try {
                await removePersonal.commit(isCurrent);
            } finally {
                if (!signal?.aborted) completeAndExit(serviceEnrollment);
            }
        } : undefined;
        content = <AccountServiceContinuation input={state.input} result={state.result}
            openHomeOption={serviceEnrollment ? <EmptyPersonalHomeOption choice={removePersonal}
                detail={t('homesJourneys.removeEmptyOfferedDetail')} /> : undefined}
            onHomeOpened={finishServiceEnrollment}
            onResult={async (result, input) => {
                if (isTerminalResult(result)) {
                    completeAndExit(result);
                    return;
                }
                setState({ kind: 'continuation', input: input ?? state.input, result });
            }} onReauthenticate={showExactServiceMethods}
            onOpenHomeAuthentication={(input, homeServerIdentityId, previous) => {
                setState({ kind: 'home_auth', input, previous, homeServerIdentityId });
            }}
            onBack={isCompletedAccountPostAuthResult(currentResult) ? () => completeAndExit(currentResult) : exit} />;
    } else {
        content = <AccountServiceAuthenticationFlow service={{
            authority: createVerifiedAccountServiceAuthority(state.discovery),
            displayName: serviceDisplayName ?? t('welcome.yourSignInService'),
            authenticationActions: state.discovery.authenticationActions,
            transport: props.transport,
        }} intent={state.intent} returnTo={AUTHENTICATED_ACCOUNT_ENTRY_ROUTE}
            accountEntryReturnTo={props.request.returnTo}
            oauthReturnNotice={props.oauthReturnNotice}
            onResult={(result) => {
                if (isTerminalResult(result)) completeAndExit(result);
            }}
            onPostAuthContinuation={(input, result) => setState({ kind: 'continuation', input, result })}
            onReauthenticate={showExactServiceMethods}
            onOpenHomeAuthentication={(input, homeServerIdentityId, previous) => {
                setState({ kind: 'home_auth', input, previous, homeServerIdentityId });
            }}
            signal={recoveryAbortRef.current?.signal}
            onExternalAuthStarted={() => undefined} onBack={exit} isCurrent={() => activeOperationRef.current > 0} />;
    }

    return {
        stage: state.kind,
        serviceName: serviceDisplayName ?? t('settingsAccount.accountServiceSignInService'),
        stepTitle: state.kind === 'continuation' && state.result.kind === 'home_material_required'
            ? t('welcome.certificateUnlockTitle') : undefined,
        content,
        exit,
    };
}
