import * as React from 'react';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useMarkLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { useSessionRouteQualification, type SessionRouteQualification } from '@/hooks/session/useSessionRouteQualification';
import type { DestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { useDestinationFocus, useDestinationNavigation, useDestinationVisibility, type DestinationNavigation } from '@/components/appShell/workspace/destinationInstanceContext';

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

/** Keep presentation reads in the pending leaf so they do not render the mounted page or its chrome. */
function QualifyDestination({ destination, href, navigation, serverId }: Readonly<{
    destination: DestinationRef;
    href: QualifiedHref;
    navigation: DestinationNavigation;
    serverId: string;
}>): null {
    const visible = useDestinationVisibility();
    const focused = useDestinationFocus();
    const isFocused = useDestinationNavigation()?.isFocused;
    React.useEffect(() => {
        if (navigation.setCurrentParams) {
            if (visible) navigation.setCurrentParams(destination, { serverId });
        } else if (focused && isFocused?.()) {
            navigation.replace(href);
        }
    }, [destination, focused, href, isFocused, navigation, serverId, visible]);
    return null;
}

/**
 * A hosted Session destination opened without a Home qualifies its own tab once its sole Home is known,
 * through its navigation owner. The page mounts after the qualified address is committed, so leaf redirects
 * carry the right Home. Without a sole known Home the page waits for the person to choose one.
 */
export function HostedSessionRouteQualification(props: Readonly<{
    destination: DestinationRef;
    pathname: string;
    navigation: DestinationNavigation;
    children: React.ReactNode;
}>): React.ReactNode {
    const { homeQuestion, awaitingHome, qualifiedHref, resolvedServerId } = useSessionRouteQualification({
        params: props.destination.params, pathname: props.pathname, enabled: true,
    });
    if (homeQuestion) {
        return <React.Suspense fallback={null}><HostedSessionHomeQuestion pathname={props.pathname} question={homeQuestion} /></React.Suspense>;
    }
    if (qualifiedHref && resolvedServerId !== null) return <QualifyDestination destination={props.destination}
        href={qualifiedHref} navigation={props.navigation} serverId={resolvedServerId} />;
    return awaitingHome ? null : props.children;
}
