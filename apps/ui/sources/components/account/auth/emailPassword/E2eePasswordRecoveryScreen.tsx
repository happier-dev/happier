import { canonicalizeKeyChallengeV2AudienceOrigin } from '@happier-dev/protocol/auth/keyChallenge';
import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';
import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import { useAuth } from '@/auth/context/AuthContext';
import { readOriginalRecoveryContentKey } from '@/auth/encryption/readOriginalRecoveryContentKey';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { resolveHomeAuthenticationTarget, type ResolvedHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { withHomeAuthenticationTransport } from '@/auth/flows/withHomeAuthenticationTransport';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { presentFirstKeyCredentialLifecycle } from '@/components/account/presentFirstKeyCredentialLifecycle';
import { SecretKeyEntryForm, type SecretKeyEntrySubmitResult } from '@/components/account/restore/SecretKeyEntryForm';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { usePortableHomeLinkTarget } from '@/components/teams/join/teamJoinTarget';
import { Text } from '@/components/ui/text/Text';
import { AuthRouteStepFrame } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { StepFieldHelp, StepForm, stepFieldLabelStyle } from '@/components/onboarding/unauthShell/StepFormParts';
import { StepMark } from '@/components/onboarding/unauthShell/StepMark';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';
import { HomeContextLine } from '@/components/onboarding/ui/ActiveRelaySummary';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import { encodeBase64 } from '@/encryption/base64';
import {
    fetchAccountSecurity,
    prepareE2eeAccountPasswordChange,
    submitAccountPasswordChange,
} from '@/sync/api/auth/accountSecurity';
import { useExactHomeDestination } from '@/components/account/auth/useExactHomeDestination';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { createServerFetchAtEndpoint, type ServerFetch } from '@/sync/http/client';
import { assertSameHomeAnswers } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { t } from '@/text';
import { trackAccountRestored } from '@/track';
import { HappyError } from '@/utils/errors/errors';
import { parseToken } from '@/utils/auth/parseToken';

import { PasswordField } from './PasswordField';
import {
    createEmailPasswordDraft,
    describeEmailPasswordFailure,
    requiresAccountSecurityReconciliation,
    resolveEmailPasswordProblemMessage,
    validateEmailPasswordDraft,
    type EmailPasswordDraft,
    type EmailPasswordProblem,
} from './emailPasswordFormModel';

type RecoveryTargetState =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'unavailable'; retry?: () => void }>
    | Readonly<{ kind: 'ready'; target: ResolvedHomeAuthenticationTarget }>;

const RECOVERY_TARGET_LOADING: RecoveryTargetState = Object.freeze({ kind: 'loading' as const });
const RECOVERY_TARGET_UNAVAILABLE: RecoveryTargetState = Object.freeze({ kind: 'unavailable' as const });

type RecoveryContext = Readonly<{
    accountId: string;
    credentials: AuthCredentials;
    normalizedNativeEmail: string | null;
    credentialRevision: number;
    expectedAudience: Readonly<{ origin: string; serverIdentityId: string }>;
    secret: Uint8Array;
    /** A replaced recovery key: the Account it names, and the content key its earlier content needs. */
    rotated?: Readonly<{ locator: Uint8Array; legacyContentKey: string }>;
}>;

async function readRecoveryPasswordSecurity(request: ServerFetch) {
    const security = await fetchAccountSecurity(request);
    if (security.encryptionMode !== 'e2ee' || security.password.status !== 'enrolled') {
        throw new HappyError('Recovery key cannot replace this password', false, {
            kind: 'auth', code: 'credential_inconsistent',
        });
    }
    return {
        normalizedNativeEmail: normalizeVerifiedEmail(security.nativeEmail ?? '')?.normalizedEmail ?? null,
        credentialRevision: security.password.revision,
    };
}

function clearRecoveryContext(ref: React.MutableRefObject<RecoveryContext | null>): void {
    ref.current?.secret.fill(0);
    ref.current = null;
}

/**
 * Public, bearer-free E2EE password recovery. The recovery key first proves the
 * exact Account on the exact Home; only then can the existing password-mutation
 * owner replace the wrapper around that same secret.
 */
export const E2eePasswordRecoveryScreen = React.memo(function E2eePasswordRecoveryScreen(
    props: Readonly<{ homeTarget: string | null; returnToWelcome?: () => void }>,
) {
    const auth = useAuth();
    const router = useRouter();
    const returnTo = React.useContext(WizardAuthReturnRouteContext)?.returnTo;
    const leaveRecovery = () => {
        if (router.canGoBack()) {
            router.back();
        } else if (!auth.isAuthenticated && props.returnToWelcome) {
            props.returnToWelcome();
        } else {
            const href = admitInternalRouteHref(returnTo || '/');
            router.replace(href);
        }
    };
    // Acquiring the Home a recovery link names — observing it and proving its
    // stable identity before this device records it — belongs to the portable
    // Home link owner. This screen consumes the result and owns nothing about it.
    const portableTarget = usePortableHomeLinkTarget(props.homeTarget);
    const targetState = React.useMemo<RecoveryTargetState>(() => {
        if (portableTarget.kind === 'acquiring') return RECOVERY_TARGET_LOADING;
        if (portableTarget.kind === 'acquisition_failed') {
            return { kind: 'unavailable', retry: portableTarget.retry };
        }
        if (portableTarget.kind !== 'resolved') return RECOVERY_TARGET_UNAVAILABLE;
        const target = resolveHomeAuthenticationTarget(portableTarget.target);
        return target ? { kind: 'ready', target } : RECOVERY_TARGET_UNAVAILABLE;
    }, [portableTarget]);
    // The Home is named by the Home label owner: its name, "This Home", or its address only when
    // an unnamed Home has nothing else to tell it apart.
    const targetProfile = React.useMemo(
        () => (targetState.kind === 'ready' ? getServerProfileById(targetState.target.serverId) : null),
        [targetState],
    );
    const targetHomeLabel = useHomeDisplayLabel(targetProfile);
    const homeName = targetState.kind === 'ready' && !targetProfile
        ? toServerUrlDisplay(targetState.target.canonicalServerUrl) : targetHomeLabel;
    const homeContext = targetState.kind === 'ready' ? (
        <HomeContextLine
            testID="e2ee-password-recovery-home"
            label={homeName}
        />
    ) : undefined;
    const plainHttpNotice = targetProfile && isPrivateHttpHomeApplicationUrl(resolveHomeConnectionAddress(targetProfile))
        ? <StepFieldHelp>{t('errors.privateHomeHttpNotice')}</StepFieldHelp> : null;
    const destination = useExactHomeDestination({
        refreshAuth: auth.refreshFromActiveServer,
        onFocused: React.useCallback(() => resolvePostAuthLanding({ replace: router.replace, returnTo }), [returnTo, router]),
    });
    const [phase, setPhase] = React.useState<'key' | 'password' | 'sign_in'>('key');
    const [draft, setDraft] = React.useState<EmailPasswordDraft>(() => createEmailPasswordDraft());
    const [problem, setProblem] = React.useState<EmailPasswordProblem | null>(null);
    const [busy, setBusy] = React.useState(false);
    const mountedRef = React.useRef(true);
    const [targetAbortRef] = React.useState(() => ({ current: new AbortController() }));
    const contextRef = React.useRef<RecoveryContext | null>(null);
    const passwordRef = React.useRef<{ focus: () => void } | null>(null);
    const confirmRef = React.useRef<{ focus: () => void } | null>(null);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            targetAbortRef.current.abort();
            clearRecoveryContext(contextRef);
        };
    }, []);

    // A different Home retires everything proven against the previous one. The
    // in-flight proof is aborted and its secret is zeroed before any new target
    // can be reached.
    React.useEffect(() => {
        targetAbortRef.current.abort();
        targetAbortRef.current = new AbortController();
        clearRecoveryContext(contextRef);
        setPhase('key');
        setDraft(createEmailPasswordDraft());
        setProblem(null);
        setBusy(false);
        return () => {
            targetAbortRef.current.abort();
            clearRecoveryContext(contextRef);
        };
    }, [targetState]);

    const handleKey = React.useCallback(async (input: Readonly<{
        secret: Uint8Array;
        locator?: Uint8Array;
    }>): Promise<SecretKeyEntrySubmitResult> => {
        if (targetState.kind !== 'ready') return { kind: 'failed' };
        const { target } = targetState;
        const signal = targetAbortRef.current.signal;
        const isCurrent = () => mountedRef.current && !signal.aborted;
        try {
            return await withHomeAuthenticationTransport(target, async (transport) => {
                const credentials = await authGetTokenAtEndpoint({
                    proofSuite: 'discover',
                    ...target,
                    ...transport,
                    secret: input.secret,
                    ...(input.locator ? { locator: input.locator } : {}),
                    requireExistingAccount: true,
                    signal,
                    isCurrent,
                });
                const accountId = parseToken(credentials.token);
                if (!isCurrent()) return { kind: 'cancelled' };
                const request = createServerFetchAtEndpoint({ ...target, ...transport, credentials, signal });
                const security = await readRecoveryPasswordSecurity(request);
                const audienceOrigin = canonicalizeKeyChallengeV2AudienceOrigin(target.canonicalServerUrl);
                if (!audienceOrigin) {
                    throw new HappyError('Recovery target is unavailable', false, {
                        kind: 'auth', code: 'challenge_unavailable',
                    });
                }
                const rotated = input.locator ? {
                    locator: input.locator.slice(),
                    legacyContentKey: await readOriginalRecoveryContentKey({
                        request, homeId: target.serverIdentityId, accountId, locator: input.locator, secret: input.secret,
                        assertCurrent: () => signal.throwIfAborted(),
                    }),
                } : undefined;
                if (!isCurrent()) return { kind: 'cancelled' };
                clearRecoveryContext(contextRef);
                contextRef.current = {
                    accountId,
                    credentials,
                    ...security,
                    expectedAudience: {
                        origin: audienceOrigin,
                        serverIdentityId: target.serverIdentityId,
                    },
                    secret: input.secret.slice(),
                    ...(rotated ? { rotated } : {}),
                };
                if (!isCurrent()) {
                    clearRecoveryContext(contextRef);
                    return { kind: 'cancelled' };
                }
                setPhase('password');
                setProblem(null);
                return { kind: 'completed' };
            }, signal);
        } catch (error) {
            return isCurrent()
                ? { kind: 'failed', error, home: target.canonicalServerUrl }
                : { kind: 'cancelled' };
        }
    }, [targetState]);

    const submitRecovery = React.useCallback(async () => {
        if (busy || targetState.kind !== 'ready') return;
        const context = contextRef.current;
        if (!context) {
            setPhase('key');
            return;
        }
        setProblem(null);
        setBusy(true);
        const signal = targetAbortRef.current.signal;
        const isCurrent = () => mountedRef.current && !signal.aborted && contextRef.current === context;
        try {
            const { target } = targetState;
            if (phase === 'password') {
                const validated = validateEmailPasswordDraft({ purpose: 'recover', draft });
                if (!validated.ok) {
                    setProblem(validated.problem);
                    if (validated.problem.field === 'password') passwordRef.current?.focus();
                    if (validated.problem.field === 'confirmPassword') confirmRef.current?.focus();
                    return;
                }
                const request: ServerFetch = (path, init, options) => withHomeAuthenticationTransport(target, async (transport) => {
                    // Before each step: another machine may have this address by now.
                    if (!transport.homeCarrier) await assertSameHomeAnswers({
                        serverUrl: target.canonicalServerUrl, runtimeOrigin: transport.runtimeOrigin ?? target.endpointUrl, serverIdentityId: target.serverIdentityId, signal,
                    });
                    return await createServerFetchAtEndpoint({ ...target, ...transport, credentials: context.credentials, signal })(path, init, options, bufferResponse);
                }, signal);
                try {
                    const prepared = await prepareE2eeAccountPasswordChange(request, {
                        accountId: context.accountId,
                        action: 'recover',
                        expectedCredentialRevision: context.credentialRevision,
                        normalizedNativeEmail: context.normalizedNativeEmail,
                        newPassword: validated.password,
                        secret: context.secret,
                        ...(context.rotated ? { recoveryLocator: context.rotated.locator } : {}),
                        expectedAudience: context.expectedAudience,
                        signal,
                    });
                    if (!isCurrent()) return;
                    await submitAccountPasswordChange(request, prepared);
                } catch (error) {
                    if (!isCurrent()) return;
                    const problem = describeEmailPasswordFailure(error, { credentialField: 'accountKey', homeLabel: homeName });
                    if (!requiresAccountSecurityReconciliation(problem)) {
                        setProblem(problem);
                        return;
                    }
                    const current = await readRecoveryPasswordSecurity(request).catch(() => null);
                    if (!isCurrent()) return;
                    if (current) {
                        contextRef.current = { ...context, ...current };
                    } else {
                        clearRecoveryContext(contextRef);
                        setDraft(createEmailPasswordDraft());
                        setPhase('key');
                    }
                    setProblem(!current && problem.messageKey === 'settingsAccount.nativePassword.outcomeUnconfirmed'
                        ? { field: 'form', messageKey: 'settingsAccount.nativePassword.recoveryUnconfirmed' }
                        : problem);
                    return;
                }
                if (!isCurrent()) return;
                setDraft(createEmailPasswordDraft());
                setPhase('sign_in');
            }
            let completed = false;
            await presentFirstKeyCredentialLifecycle({
                run: async () => await auth.loginWithCredentials({
                    token: context.credentials.token,
                    secret: encodeBase64(context.secret, 'base64url'),
                    ...(context.rotated ? { recoveryLocator: encodeBase64(context.rotated.locator, 'base64url'),
                        legacyContentKey: context.rotated.legacyContentKey } : {}),
                }, {
                    target: { serverUrl: target.canonicalServerUrl, serverId: target.serverId },
                    signInMethodId: 'email_password',
                }),
                onCompleted: () => { completed = true; },
            });
            if (!completed || !mountedRef.current || signal.aborted) return;
            clearRecoveryContext(contextRef);
            trackAccountRestored();
            // The recovered credential belongs to this exact Home, which need not
            // be the focused one. Sending the person to the previous Home's
            // content would read as recovery having quietly done nothing.
            await destination.continueToHome(target.serverId);
        } catch (error) {
            if (!mountedRef.current || signal.aborted) return;
            setProblem(describeEmailPasswordFailure(error, { credentialField: 'accountKey', homeLabel: homeName }));
        } finally {
            if (mountedRef.current && !signal.aborted) setBusy(false);
        }
    }, [auth, busy, destination, draft, homeName, phase, targetState]);

    const problemMessage = problem ? resolveEmailPasswordProblemMessage(problem) : null;
    const formProblem = problem?.field === 'form' && problemMessage ? (
        <Text testID="e2ee-password-recovery-error" accessibilityRole="alert" style={styles.error}>
            {problemMessage}
        </Text>
    ) : null;
    const embedded = props.returnToWelcome !== undefined;

    // The password is already replaced and the credential persisted. Only
    // reaching that Home is left, so a device that cannot get there keeps the
    // visible retry rather than being dropped back onto the previous Home.
    if (destination.state.kind !== 'idle') {
        const destinationState = destination.state;
        return <AuthRouteStepFrame
            embedded={embedded}
            testID="e2ee-password-recovery"
            progress={{ index: 1, count: 2 }}
            title={t('settingsAccount.nativePassword.resetTitle')}
            onBack={leaveRecovery}
            primary={destinationState.kind === 'blocked'
                ? { label: t('common.retry'), onPress: destinationState.retry }
                : undefined}
        >
            <Text
                testID="e2ee-password-recovery-destination-home"
                accessibilityRole={destinationState.kind === 'blocked' ? 'alert' : undefined}
                accessibilityLiveRegion="polite"
            >
                {destinationState.kind === 'focusing'
                    ? t('settingsAccount.nativePassword.working')
                    : t('settingsAccount.nativePassword.serverUnavailable')}
            </Text>
        </AuthRouteStepFrame>;
    }

    if (targetState.kind !== 'ready') {
        const retryTarget = targetState.kind === 'unavailable' ? targetState.retry : undefined;
        // The Home has not answered yet: a door-width notice (with Try again once it failed) above the next step,
        // which waits until the Home is ready (lab direction A "Recover · Home unavailable").
        return <AuthRouteStepFrame
            embedded={embedded}
            testID="e2ee-password-recovery"
            progress={{ index: 0, count: 2 }}
            onBack={leaveRecovery}
            mark={<StepMark iconName="lifebuoy" />}
            title={t('settingsAccount.nativePassword.forgotTitle')}
            primary={{ label: t('settingsAccount.nativePassword.useRecoveryKey'), onPress: () => {}, disabled: true, iconName: 'key' }}
        >
            <SurfaceStateCard
                testID="e2ee-password-recovery-target-state"
                size="line"
                lineLayout="notice"
                kind={targetState.kind === 'loading' ? 'loading' : 'warning'}
                title={targetState.kind === 'loading'
                    ? t('settingsAccount.nativePassword.working')
                    : t('settingsAccount.nativePassword.serverUnavailable')}
                accessibilitySemantics={targetState.kind === 'unavailable' ? 'alert' : 'status'}
                actionGlyph={retryTarget ? 'retry' : undefined}
                action={retryTarget ? { testID: 'e2ee-password-recovery-retry', label: t('common.retry'), onPress: retryTarget } : undefined}
            />
        </AuthRouteStepFrame>;
    }

    if (phase === 'key') {
        return <AuthRouteStepFrame
            embedded={embedded}
            testID="e2ee-password-recovery"
            progress={{ index: 0, count: 2 }}
            onBack={leaveRecovery}
            title={t('settingsAccount.nativePassword.useRecoveryKey')}
            subtitle={t('connect.restoreWithSecretKeyDescription')}
            context={homeContext}
        >
            {plainHttpNotice || formProblem ? <StepForm>{plainHttpNotice}{formProblem}</StepForm> : null}
            <SecretKeyEntryForm
                submitTitle={t('settingsAccount.nativePassword.continue')}
                onSubmit={handleKey}
            />
        </AuthRouteStepFrame>;
    }

    return <AuthRouteStepFrame
        embedded={embedded}
        testID="e2ee-password-recovery"
        progress={{ index: 1, count: 2 }}
        title={t('settingsAccount.nativePassword.resetTitle')}
        subtitle={phase === 'password' ? t('settingsAccount.nativePassword.resetChooseNew') : undefined}
        context={homeContext}
        onBack={phase === 'sign_in' ? leaveRecovery : () => {
            clearRecoveryContext(contextRef);
            setDraft(createEmailPasswordDraft());
            setProblem(null);
            setPhase('key');
        }}
        primary={phase === 'sign_in' && busy ? undefined : {
            label: t(phase === 'sign_in' ? 'common.retry' : 'settingsAccount.nativePassword.setNewPassword'),
            onPress: () => { void submitRecovery(); },
            disabled: busy,
        }}
    >
        <StepForm>
            {phase === 'password' ? <>
                <PasswordField
                    testID="e2ee-password-recovery-password"
                    label={t('settingsAccount.nativePassword.newPassword')}
                    labelStyle={stepFieldLabelStyle()}
                    value={draft.password}
                    onChangeText={(password) => setDraft((current) => ({ ...current, password }))}
                    autoComplete="new-password"
                    inputRef={passwordRef}
                    supportingText={t('settingsAccount.nativePassword.passwordRequirements')}
                    error={problem?.field === 'password' ? problemMessage : null}
                    editable={!busy}
                    returnKeyType="next"
                    onSubmitEditing={() => confirmRef.current?.focus()}
                />
                <PasswordField
                    testID="e2ee-password-recovery-confirm"
                    label={t('settingsAccount.nativePassword.confirmPassword')}
                    labelStyle={stepFieldLabelStyle()}
                    value={draft.confirmPassword}
                    onChangeText={(confirmPassword) => setDraft((current) => ({ ...current, confirmPassword }))}
                    autoComplete="new-password"
                    inputRef={confirmRef}
                    error={problem?.field === 'confirmPassword' ? problemMessage : null}
                    editable={!busy}
                    returnKeyType="done"
                    onSubmitEditing={() => { void submitRecovery(); }}
                />
            </> : null}
            {plainHttpNotice}
            {formProblem}
            {busy ? <Text accessibilityLiveRegion="polite">{t('settingsAccount.nativePassword.working')}</Text> : null}
        </StepForm>
    </AuthRouteStepFrame>;
});

const styles = StyleSheet.create((theme) => ({
    error: { color: theme.colors.status.error },
}));
