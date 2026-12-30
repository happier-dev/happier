import * as React from 'react';

import type { OnboardingShowcaseStorySurfaceProps } from '@/components/onboarding/showcase/OnboardingShowcaseStorySurface';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import { useAskHappierOpener } from '@/components/sessions/bots/useAskHappierOffer';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';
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
export async function openOnboardingTour(askHappier: () => Promise<unknown>): Promise<void> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    // A dialog still waiting for its code is an empty layer that takes every press.
    while (!await LazyOnboardingShowcaseStorySurface.preload()) {
        if (lifetime?.isCurrent() === false || !await Modal.confirm(t('settings.takeTourFailed'),
            t('sessionConversation.discussion.errorReason'), { confirmText: t('common.retry'), cancelText: t('common.cancel') })) return;
    }
    if (lifetime?.isCurrent() === false) return;
    const modalId = Modal.show({
        component: OnboardingTourSurface,
        phonePresentation: 'sheet',
        props: {
            manifest: ONBOARDING_SHOWCASE_MANIFEST,
            onComplete: () => Modal.hide(modalId),
            onDismiss: () => Modal.hide(modalId),
            onAskHappier: () => {
                Modal.hide(modalId);
                if (lifetime?.isCurrent() === false) return;
                fireAndForget(askHappier(), { tag: 'OnboardingTour.askHappier' });
            },
        },
    });
    setShowcaseSeenVersion(ONBOARDING_SHOWCASE_MANIFEST.showcaseVersion);
}

/** Settles once the tour is open or was let go, so the control that asked for it can show that it is loading. */
export function useOnboardingTourLauncher(): () => Promise<void> {
    const askHappier = useAskHappierOpener();
    return React.useCallback(() => openOnboardingTour(askHappier), [askHappier]);
}
