import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionScmReviewDetailsTab, SESSION_DETAILS_SCM_REVIEW_TAB_KEY } from './details/sessionDetailsTabBuilders';

export function isSessionReviewActive(details: Readonly<{ isOpen: boolean; activeTabKey: string | null }> | null | undefined): boolean {
    return details?.isOpen === true && details.activeTabKey === SESSION_DETAILS_SCM_REVIEW_TAB_KEY;
}

export function toggleSessionReview(pane: Pick<AppPaneScopeApi, 'openDetailsTab' | 'closeDetails'>, active: boolean) {
    if (active) {
        pane.closeDetails();
    } else {
        pane.openDetailsTab(createSessionScmReviewDetailsTab(), { intent: 'pinned' });
    }
}
