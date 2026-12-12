import * as React from 'react';
import { useCurrentRoutePathname } from '@/components/appShell/workspace/currentRouteLocation';

import { useAuth } from '@/auth/context/AuthContext';
import { isHomeArrivalSettled, subscribeHomeArrival } from '@/components/hub/homeArrival';
import { getCurrentReleaseId } from '@/changelog/releaseNotes/manifestRuntime';
import { setLastSeenReleaseId } from '@/changelog/releaseNotes/storage';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { OnboardingShowcaseStorySurfaceProps } from '@/components/onboarding/showcase/OnboardingShowcaseStorySurface';
import { Modal, useModal } from '@/modal';

const LazyOnboardingShowcaseStorySurface = retryableLazy(() =>
    import('@/components/onboarding/showcase/OnboardingShowcaseStorySurface').then((module) => ({
        default: module.OnboardingShowcaseStorySurface,
    })),
);

function OnboardingShowcaseStoryModalSurface(props: OnboardingShowcaseStorySurfaceProps) {
    return (
        <React.Suspense fallback={null}>
            <LazyOnboardingShowcaseStorySurface {...props} />
        </React.Suspense>
    );
}
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';
import { usePendingSetupIntent } from '@/components/onboarding/state/usePendingSetupIntent';

import { isShowcaseAwaitingSignIn, markShowcaseAwaitingSignIn } from './storage';
import { useOnboardingShowcaseState, type UseOnboardingShowcaseStateResult } from './useOnboardingShowcaseState';

function markCurrentReleaseNotesSeen(): void {
    const releaseId = getCurrentReleaseId();
    if (releaseId) setLastSeenReleaseId(releaseId);
}

/**
 * Shows the evergreen tour once, right after the first sign-in or account creation on this device: the
 * device was seen signed out with the tour unread (kept across a reload, so an OAuth return or a refresh
 * between sign-in and Home still gets it), then signs in. The signed-out doorway stays clear: welcome-1115 draws it with no sheet
 * (LABPARITY-ACCEPT-D-1118). An app that opens already signed in is an existing user, silently seeded as
 * seen. After sign-in the tour waits for Home and for any open modal, never covering a task the person
 * came to do (a Team invitation, a terminal connect link).
 */
export function OnboardingShowcaseAutoShowMount(): React.ReactElement | null {
    const [completed, setCompleted] = React.useState(false);
    return completed ? null : <ShowcaseSignInObserver setCompleted={setCompleted} />;
}

function ShowcaseSignInObserver({ setCompleted }: Readonly<{ setCompleted: (value: boolean) => void }>): React.ReactElement | null {
    const auth = useAuth();
    const showcase = useOnboardingShowcaseState();
    const shouldWaitForHome = auth.isAuthenticated && showcase.hasUnread && isShowcaseAwaitingSignIn();

    React.useEffect(() => {
        if (!showcase.hasUnread) {
            setCompleted(true);
        } else if (!auth.isAuthenticated) {
            if (!isShowcaseAwaitingSignIn()) markShowcaseAwaitingSignIn();
        } else if (!shouldWaitForHome) {
            showcase.markSeen();
            setCompleted(true);
        }
    }, [auth.isAuthenticated, setCompleted, shouldWaitForHome, showcase]);

    return shouldWaitForHome ? <ShowcaseHomeObserver showcase={showcase} setCompleted={setCompleted} /> : null;
}

function ShowcaseHomeObserver({ showcase, setCompleted }: Readonly<{
    showcase: UseOnboardingShowcaseStateResult;
    setCompleted: (value: boolean) => void;
}>): null {
    const modal = useModal();
    const modalStackActive = modal.state.modals.length > 0;
    const pathname = useCurrentRoutePathname();
    const homeActive = pathname === '/' || pathname === '/home';
    const arrivalSettled = React.useSyncExternalStore(subscribeHomeArrival, isHomeArrivalSettled);
    const setupPending = usePendingSetupIntent() !== null;
    const ranRef = React.useRef(false);
    // The tour opens by itself over a page in use, so it opens once it can be drawn: a dialog still waiting for its
    // code is an empty layer that takes every press. A failed load leaves the tour unread for the next launch.
    const [storyLoaded, setStoryLoaded] = React.useState(false);
    React.useEffect(() => {
        let mounted = true;
        void LazyOnboardingShowcaseStorySurface.preload().then((loaded) => { if (mounted && loaded) setStoryLoaded(true); });
        return () => { mounted = false; };
    }, []);

    React.useEffect(() => {
        if (ranRef.current || !storyLoaded) return;
        // A layout effect in the same commit may begin the move or withdraw Home's ready content.
        if (modalStackActive || !homeActive || !isHomeArrivalSettled() || setupPending || getPendingTerminalConnect()) return;

        ranRef.current = true;
        let modalId: string | null = null;
        const close = () => {
            if (!modalId) return;
            Modal.hide(modalId);
            modalId = null;
        };
        const markSeenAndClose = () => {
            showcase.markSeen();
            markCurrentReleaseNotesSeen();
            close();
        };

        modalId = Modal.show({
            component: OnboardingShowcaseStoryModalSurface,
            phonePresentation: 'sheet',
            onRequestClose: markSeenAndClose,
            props: {
                manifest: showcase.manifest,
                onComplete: markSeenAndClose,
                onDismiss: markSeenAndClose,
                onAskHappier: () => {
                    markSeenAndClose();
                    fireAndForget(import('@/components/sessions/bots/askHappierEntry')
                        .then(({ startAskHappier }) => startAskHappier({ lifetime: null })), { tag: 'Showcase.askHappier' });
                },
            },
        });
        setCompleted(true);
    }, [arrivalSettled, homeActive, modalStackActive, setCompleted, setupPending, showcase, storyLoaded]);

    return null;
}
