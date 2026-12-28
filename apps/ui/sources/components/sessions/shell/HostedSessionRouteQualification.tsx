import * as React from 'react';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useMarkLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { useSessionRouteQualification, type SessionRouteQualification } from '@/hooks/session/useSessionRouteQualification';
import { useDestinationFocus, useDestinationNavigation } from '@/components/appShell/workspace/destinationInstanceContext';

// The shell loads with every page; the chooser and its navigation load only for an unclear link.
const LazySessionInvalidLinkFallback = retryableLazy<NonNullable<React.ComponentProps<typeof import('@/components/sessions/shell/SessionInvalidLinkFallback')['SessionInvalidLinkFallback']>>>(
    () => import('@/components/sessions/shell/SessionInvalidLinkFallback').then((module) => ({ default: module.SessionInvalidLinkFallback })),
);

type QualifiedHref = NonNullable<SessionRouteQualification['qualifiedHref']>;

/** The page behind a cold link never mounts while its Home is unclear, so this question takes the launch curtain. */
function HostedSessionHomeQuestion(props: Readonly<{ pathname: string; question: NonNullable<SessionRouteQualification['homeQuestion']> }>) {
    useMarkLaunchDestinationBodyMounted(useDestinationFocus(), props.pathname);
    return <LazySessionInvalidLinkFallback {...props.question} />;
}

/** Focus is read here, so neither the chrome around this leaf nor the page beside it renders on a tab switch. */
function QualifyFocusedDestination(props: Readonly<{ href: QualifiedHref; replace: (href: QualifiedHref) => void }>): null {
    const focused = useDestinationFocus();
    const isFocused = useDestinationNavigation()?.isFocused;
    const { href, replace } = props;
    React.useEffect(() => {
        if (focused && isFocused?.()) replace(href);
    }, [focused, href, isFocused, replace]);
    return null;
}

/**
 * A hosted Session destination opened without a Home qualifies its own tab once its sole Home is known,
 * through its navigation owner. The page mounts after the qualified address is committed, so leaf redirects
 * carry the right Home. Without a sole known Home the page waits for the person to choose one.
 */
export function HostedSessionRouteQualification(props: Readonly<{
    params: Readonly<Record<string, string>>;
    pathname: string;
    replace: (href: QualifiedHref) => void;
    children: React.ReactNode;
}>): React.ReactNode {
    const { homeQuestion, awaitingHome, qualifiedHref } = useSessionRouteQualification({
        params: props.params, pathname: props.pathname, enabled: true,
    });
    if (homeQuestion) {
        return <React.Suspense fallback={null}><HostedSessionHomeQuestion pathname={props.pathname} question={homeQuestion} /></React.Suspense>;
    }
    if (qualifiedHref) return <QualifyFocusedDestination href={qualifiedHref} replace={props.replace} />;
    return awaitingHome ? null : props.children;
}
