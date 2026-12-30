import * as React from 'react';
import type { Href } from 'expo-router';


import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { FIRST_RUN_WORKFLOW_LAYER } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { runStepMove } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';
import { WelcomeRoute } from './WelcomeHost';

const LazyE2eePasswordRecoveryScreen = retryableLazy<React.ComponentProps<typeof import('@/components/account/auth/emailPassword/E2eePasswordRecoveryScreen')['E2eePasswordRecoveryScreen']>>(
    () => import('@/components/account/auth/emailPassword/E2eePasswordRecoveryScreen').then((module) => ({ default: module.E2eePasswordRecoveryScreen })),
);

export const PASSWORD_RECOVERY_ROUTE = '/auth/password/recover';

export const HostedSignedOutRouteContext = React.createContext<typeof PASSWORD_RECOVERY_ROUTE | '/' | null>(null);

/** A public, cold recovery can go back to Welcome without changing the workflow's shell. */
export function SignedOutRecoveryWorkflow(props: Readonly<{
    children: React.ReactNode;
    pathname: string;
    homeTarget: string | null;
    signedIn: boolean;
    navigation: Readonly<{ replace: (href: Href) => void }>;
}>) {
    const [enteredSignedOutRecovery, setEnteredSignedOutRecovery] = React.useState(false);
    const [returning, setReturning] = React.useState(false);
    const recoveryRoute = props.pathname === PASSWORD_RECOVERY_ROUTE;
    const recoveryHosted = recoveryRoute && (!props.signedIn || enteredSignedOutRecovery);
    const welcomeHosted = props.pathname === '/' && returning && !props.signedIn;

    React.useLayoutEffect(() => {
        if (recoveryRoute) {
            if (!props.signedIn) setEnteredSignedOutRecovery(true);
            setReturning(false);
        } else {
            setEnteredSignedOutRecovery(false);
            if (!welcomeHosted) setReturning(false);
        }
    }, [props.signedIn, recoveryRoute, welcomeHosted]);

    const navigation = props.navigation;
    const returnTo = React.useContext(WizardAuthReturnRouteContext)?.returnTo;
    const returnToWelcome = React.useCallback(() => runStepMove({
        layer: FIRST_RUN_WORKFLOW_LAYER,
        kind: 'back',
        toWelcome: true,
        commit: () => {
            setReturning(true);
            const href = admitInternalRouteHref(returnTo || '/');
            navigation.replace(href);
        },
    }), [navigation, returnTo]);

    const recovery = React.useMemo(() => recoveryHosted
        ? <LazyE2eePasswordRecoveryScreen homeTarget={props.homeTarget} returnToWelcome={returnToWelcome} /> : undefined,
    [props.homeTarget, recoveryHosted, returnToWelcome]);
    const hosted = recoveryHosted ? PASSWORD_RECOVERY_ROUTE : welcomeHosted ? '/' : null;
    return (
        <HostedSignedOutRouteContext.Provider value={hosted}>
            {props.children}
            {hosted !== null ? (
                <WelcomeRoute recovery={recovery} onRecoveryBack={returnToWelcome} returnedFromPasswordRecovery={welcomeHosted} />
            ) : null}
        </HostedSignedOutRouteContext.Provider>
    );
}
