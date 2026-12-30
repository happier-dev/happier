import * as React from 'react';
import { useRouter } from 'expo-router';

import { Modal } from '@/modal';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { ReleaseNotesStorySurfaceProps } from '@/components/changelog/releaseNotes/ReleaseNotesStorySurface';

const LazyReleaseNotesStorySurface = retryableLazy(() =>
    import('@/components/changelog/releaseNotes/ReleaseNotesStorySurface').then((module) => ({
        default: module.ReleaseNotesStorySurface,
    })),
);

function ReleaseNotesStoryModalSurface(props: ReleaseNotesStorySurfaceProps) {
    return React.createElement(
        React.Suspense,
        { fallback: null },
        React.createElement(LazyReleaseNotesStorySurface, props),
    );
}

import { isChangelogHistoryEnabled, isReleaseNotesStoryCardsEnabled } from './featureGate';
import { resolveReleaseNotesLaunchOutcome } from './launchPolicy';
import { setLastSeenReleaseId } from './storage';
import { useReleaseNotesUnread } from './useReleaseNotesUnread';

export type UseReleaseNotesLauncherResult = Readonly<{
    /** Open the release-notes modal if there is unread content for the current release. */
    open: () => boolean;
    /** Loads the story while one is unread; settles with whether `open` can draw it at once. */
    preload: () => Promise<boolean>;
    /**
     * What's new, wherever it is offered: the current release's story while it is unread, otherwise
     * the full release notes.
     */
    openWhatsNew: () => void;
    canOpenWhatsNew: boolean;
}>;

export function useReleaseNotesLauncher(): UseReleaseNotesLauncherResult {
    const router = useRouter();
    const historyEnabled = isChangelogHistoryEnabled();
    const { hasUnread } = useReleaseNotesUnread(!historyEnabled && isReleaseNotesStoryCardsEnabled());
    const canOpenWhatsNew = historyEnabled || hasUnread;

    const open = React.useCallback((): boolean => {
        if (!isReleaseNotesStoryCardsEnabled()) return false;
        const outcome = resolveReleaseNotesLaunchOutcome();
        if (outcome.kind !== 'open-story') return false;
        const release = outcome.release;

        let modalId: string | null = null;
        const close = () => {
            if (modalId) {
                Modal.hide(modalId);
                modalId = null;
            }
        };
        const markSeenAndClose = () => {
            setLastSeenReleaseId(release.releaseId);
            close();
        };

        modalId = Modal.show({
            component: ReleaseNotesStoryModalSurface,
            phonePresentation: 'sheet',
            onRequestClose: markSeenAndClose,
            props: {
                release,
                onComplete: markSeenAndClose,
                onDismiss: markSeenAndClose,
                ...(historyEnabled ? {
                    onViewFullChangelog: () => {
                        markSeenAndClose();
                        router.push('/changelog');
                    },
                } : {}),
            },
        });
        return true;
    }, [historyEnabled, router]);

    const preload = React.useCallback(async () => isReleaseNotesStoryCardsEnabled()
        && resolveReleaseNotesLaunchOutcome().kind === 'open-story'
        && await LazyReleaseNotesStorySurface.preload(), []);

    const openWhatsNew = React.useCallback(() => {
        if (open()) return;
        if (historyEnabled) router.push('/(app)/changelog');
    }, [historyEnabled, open, router]);

    return React.useMemo(() => ({ open, preload, openWhatsNew, canOpenWhatsNew }),
        [open, preload, openWhatsNew, canOpenWhatsNew]);
}
