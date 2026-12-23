import * as React from 'react';

import { useAuth } from '@/auth/context/AuthContext';
import { useStepOpenOverApp } from '@/components/appShell/runtime/useStepOpenOverApp';
import { useOnboardingShowcaseState } from '@/onboarding/showcase/useOnboardingShowcaseState';

import { isReleaseNotesStoryCardsEnabled } from './featureGate';
import { getCurrentReleaseId } from './manifestRuntime';
import { runReleaseNotesMigrationSeeding } from './migration';
import { revalidateRemoteManifest } from './remoteManifest';
import { getLastSeenReleaseId, setLastSeenReleaseId } from './storage';
import { useReleaseNotesLauncher } from './useReleaseNotesLauncher';

/**
 * Headless mount that runs once per cold launch:
 *   1. Seed release-notes seen-state migration so existing users do not get
 *      retroactive notes.
 *   2. Best-effort revalidate the remote manifest from `happier-assets`.
 *   3. Auto-show the release-notes story modal if the launch policy allows.
 *
 * Auto-show gates (per plan §1.3 #11):
 *   - User is authenticated (no auth/setup redirect pending).
 *   - Nothing else is in front of the person (`useStepOpenOverApp`).
 *   - The person has used this device before: on a new one nothing is new yet, so the installed
 *     release counts as seen and the next one is the first to show.
 *   - There is a current release with curated cards.
 *   - That release has not been seen yet.
 *
 * Place once near other runtime mounts in `(app)/_layout.tsx`.
 */
export function ReleaseNotesAutoShowMount(): React.ReactElement | null {
    const [completed, setCompleted] = React.useState(false);
    if (completed || !isReleaseNotesStoryCardsEnabled()) return null;
    return <ReleaseNotesLaunchObserver setCompleted={setCompleted} />;
}

function ReleaseNotesLaunchObserver({ setCompleted }: Readonly<{ setCompleted: (value: boolean) => void }>): null {
    const { credentials } = useAuth();
    const { open, preload } = useReleaseNotesLauncher();
    const onboarding = useOnboardingShowcaseState();
    const stepOpen = useStepOpenOverApp();
    const ranRef = React.useRef(false);

    React.useEffect(() => {
        if (ranRef.current) {
            setCompleted(true);
            return;
        }
        if (!credentials) return; // wait for auth/setup to resolve.
        if (stepOpen) return;
        ranRef.current = true;
        if (onboarding.hasUnread && getLastSeenReleaseId() === null) {
            const releaseId = getCurrentReleaseId();
            if (releaseId) setLastSeenReleaseId(releaseId);
            setCompleted(true);
            return;
        }

        // 1) Seed migration baseline before evaluating launch policy.
        try {
            runReleaseNotesMigrationSeeding();
        } catch {
            // migration is best-effort; never block UI on it.
        }

        // 2) Best-effort revalidation; failure is non-fatal.
        void revalidateRemoteManifest().catch(() => undefined);

        // 3) Schedule auto-show after a tick so the route is settled.
        //    The story opens over a page in use, so only once it can be drawn: a dialog still waiting for its
        //    code is an empty layer that takes every press. A failed load leaves it unread for the next launch.
        let current = true;
        const timer = setTimeout(() => {
            void preload().then((loaded) => {
                if (current && loaded) open();
            }).catch(() => {
                // ignore — fall back to user tapping the update tag.
            }).finally(() => {
                if (current) setCompleted(true);
            });
        }, 800);

        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [
        credentials,
        open,
        onboarding.hasUnread,
        preload,
        setCompleted,
        stepOpen,
    ]);

    return null;
}
