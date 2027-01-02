import * as React from 'react';
import type { AccountContinuationIntent } from '@happier-dev/cli-common/accountService';

import type { AccountDirectoryAuthenticationAction, AccountDirectoryAuthTransport, VerifiedAccountServiceAuthority } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { selectAccountServiceEntryActions } from '@/auth/capabilities/authMethodCapabilities';
import { WelcomeActionCard } from '@/components/onboarding/preAuth/WelcomeActionCard';
import { WelcomeActionList } from '@/components/onboarding/preAuth/WelcomeActionList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { AccountDirectoryKeyLoginForm, type AccountDirectoryKeyLoginOutcome } from './AccountDirectoryKeyLoginForm';
import { t } from '@/text';
import { describeAccountServiceAuthenticationAction, launchAccountServiceCertificateAuthentication, launchAccountServiceOAuthAuthentication, type AccountServiceBrowserHandoff } from './accountServiceAuthenticationActions';
import type { AccountServiceFailurePresentation } from './accountServiceFailurePresentation';
import { OAuthBrowserWaitStep, type OAuthBrowserWait } from './OAuthBrowserWaitStep';
import type { AccountPostAuthInput, AccountPostAuthResult } from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';

export type AccountServiceAuthenticationFlowProps = Readonly<{
    service: Readonly<{
        authority: VerifiedAccountServiceAuthority;
        displayName: string;
        authenticationActions: readonly AccountDirectoryAuthenticationAction[];
        transport?: AccountDirectoryAuthTransport;
    }>;
    intent: AccountContinuationIntent;
    returnTo: string;
    accountEntryReturnTo?: string;
    oauthReturnNotice?: React.ReactNode;
    onResult: (result: AccountDirectoryKeyLoginOutcome) => Promise<void> | void;
    /**
     * The host adopts a key sign-in's post-auth card as its own continuation
     * step, so the card's Done/Back and the step indicator belong to the host.
     */
    onPostAuthContinuation: (input: AccountPostAuthInput, result: AccountPostAuthResult) => void;
    onExternalAuthStarted: () => Promise<void> | void;
    onBack: () => void;
    onReauthenticate?: (input: AccountPostAuthInput) => void | Promise<void>;
    onOpenHomeAuthentication?: (
        input: AccountPostAuthInput,
        homeServerIdentityId: string,
        previous: AccountPostAuthResult,
    ) => void | Promise<void>;
    isCurrent?: () => boolean;
    signal?: AbortSignal;
}>;

export function AccountServiceAuthenticationFlow(props: AccountServiceAuthenticationFlowProps): React.ReactElement {
    const inFlightRef = React.useRef(false);
    const [pendingActionId, setPendingActionId] = React.useState<string | null>(null);
    const [keySelection, setKeySelection] = React.useState<'login' | 'provision' | null>(null);
    const [passwordSelection, setPasswordSelection] = React.useState<'sign_in' | 'create' | null>(null);
    const [launchFailure, setLaunchFailure] = React.useState<AccountServiceFailurePresentation | null>(null);
    const [browserWait, setBrowserWait] = React.useState<OAuthBrowserWait | null>(null);
    const actions = selectAccountServiceEntryActions(props.service.authenticationActions);
    const admission = React.useMemo(() => ({
        pendingActionId,
        run: async (actionId: string, action: () => Promise<void> | void) => {
            if (inFlightRef.current || props.signal?.aborted || props.isCurrent?.() === false) return;
            inFlightRef.current = true;
            setPendingActionId(actionId);
            try {
                await action();
            } finally {
                inFlightRef.current = false;
                setPendingActionId(null);
            }
        },
    }), [pendingActionId, props]);
    if (browserWait) {
        return <OAuthBrowserWaitStep wait={browserWait} onBack={async () => {
            await browserWait.cancel();
            setBrowserWait(null);
        }} />;
    }
    if (passwordSelection) {
        const login = actions.find(({ execution }) => execution.kind === 'email_password' && execution.action === 'login')?.execution;
        return <AccountDirectoryKeyLoginForm
            service={props.service.authority}
            serviceName={props.service.displayName}
            intent={props.intent}
            returnTo={props.accountEntryReturnTo ?? props.returnTo}
            mode="password"
            password={{ login: login?.kind === 'email_password' ? login : null, view: passwordSelection }}
            transport={props.service.transport}
            onResult={props.onResult}
            onPostAuthContinuation={props.onPostAuthContinuation}
            onBack={() => setPasswordSelection(null)}
            onReauthenticate={props.onReauthenticate}
            onOpenHomeAuthentication={props.onOpenHomeAuthentication}
            isCurrent={props.isCurrent}
            signal={props.signal}
        />;
    }
    if (keySelection) {
        return <AccountDirectoryKeyLoginForm
            service={props.service.authority}
            serviceName={props.service.displayName}
            intent={props.intent}
            returnTo={props.accountEntryReturnTo ?? props.returnTo}
            mode={keySelection}
            transport={props.service.transport}
            onResult={props.onResult}
            onPostAuthContinuation={props.onPostAuthContinuation}
            onBack={() => setKeySelection(null)}
            onReauthenticate={props.onReauthenticate}
            onOpenHomeAuthentication={props.onOpenHomeAuthentication}
            isCurrent={props.isCurrent}
            signal={props.signal}
        />;
    }
    if (launchFailure) {
        return <SurfaceStateCard testID="account-service-auth-launch-failed" kind="error"
            title={launchFailure.title} reason={launchFailure.body}
            accessibilitySemantics="alert"
            action={{ label: t(launchFailure.anotherWay ? 'common.back' : 'common.retry'), onPress: () => setLaunchFailure(null) }} />;
    }
    return <WelcomeActionList admission={admission}>
        {actions.map((entry) => {
            const { execution } = entry;
            const presentation = describeAccountServiceAuthenticationAction(entry, props.service.displayName);
            const testID = `account-service-auth-${presentation.slug}`;
            return <WelcomeActionCard key={testID} testID={testID} title={presentation.title}
                subtitle={presentation.subtitle} iconName={presentation.iconName}
                accentColor={presentation.accentColor} onPress={async () => {
                    if (execution.kind === 'email_password') {
                        setPasswordSelection(execution.action === 'provision' ? 'create' : 'sign_in');
                        return;
                    }
                    if (execution.kind === 'key_entry' || execution.kind === 'generated_key') {
                        setKeySelection(execution.kind === 'generated_key' ? 'provision' : 'login');
                        return;
                    }
                    const launchInput = {
                        authority: props.service.authority,
                        intent: props.intent,
                        returnTo: props.returnTo,
                        accountEntryReturnTo: props.accountEntryReturnTo,
                        transport: props.service.transport,
                        signal: props.signal,
                        isCurrent: props.isCurrent,
                        onBrowserHandoff: (handoff: AccountServiceBrowserHandoff) => setBrowserWait({
                            ...handoff,
                            destination: { kind: 'find_homes' },
                        }),
                    };
                    const outcome = execution.kind === 'mtls'
                        ? await launchAccountServiceCertificateAuthentication({ ...launchInput, execution, authenticationActions: props.service.authenticationActions })
                        : await launchAccountServiceOAuthAuthentication({ ...launchInput, execution, presentation: entry.method.presentation });
                    if (outcome.kind === 'opened') await props.onExternalAuthStarted();
                    else if (outcome.kind === 'failed') setLaunchFailure(outcome.presentation);
                }} />;
        })}
        {props.oauthReturnNotice && actions.some(({ execution }) => execution.kind === 'oauth')
            ? props.oauthReturnNotice : null}
        <WelcomeActionCard testID="account-service-auth-back" title={t('common.back')} iconName="arrow-left" escape onPress={props.onBack} />
    </WelcomeActionList>;
}
