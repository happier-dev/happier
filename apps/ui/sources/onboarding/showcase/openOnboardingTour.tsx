import * as React from 'react';

import type { OnboardingShowcaseStorySurfaceProps } from '@/components/onboarding/showcase/OnboardingShowcaseStorySurface';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { ONBOARDING_SHOWCASE_MANIFEST } from './manifest';
import { setShowcaseSeenVersion } from './storage';

const LazyOnboardingShowcaseStorySurface = retryableLazy(() =>
    import('@/components/onboarding/showcase/OnboardingShowcaseStorySurface').then((module) => ({
        default: module.OnboardingShowcaseStorySurface,
    })),
);

function OnboardingTourSurface(props: OnboardingShowcaseStorySurfaceProps) {
    return (
        <React.Suspense fallback={null}>
            <LazyOnboardingShowcaseStorySurface {...props} />
        </React.Suspense>
    );
}

/** The tour opens only when someone asks for it: Home offers it until it was opened, Settings › About always does. */
export async function openOnboardingTour(): Promise<void> {
    // A dialog still waiting for its code is an empty layer that takes every press.
    await LazyOnboardingShowcaseStorySurface.preload();
    const modalId = Modal.show({
        component: OnboardingTourSurface,
        phonePresentation: 'sheet',
        props: {
            manifest: ONBOARDING_SHOWCASE_MANIFEST,
            onComplete: () => Modal.hide(modalId),
            onDismiss: () => Modal.hide(modalId),
            onAskHappier: () => {
                Modal.hide(modalId);
                fireAndForget(import('@/components/sessions/bots/askHappierEntry')
                    .then(({ startAskHappier }) => startAskHappier({ lifetime: null })), { tag: 'OnboardingTour.askHappier' });
            },
        },
    });
    setShowcaseSeenVersion(ONBOARDING_SHOWCASE_MANIFEST.showcaseVersion);
}
