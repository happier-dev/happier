import type { SessionBoardViewProjection } from '@/sync/domains/session/board';
import { t } from '@/text';

/** Shared author titles are rendered as entered. The default Overview is localized for each viewer. */
export function resolveSessionBoardViewTitle(view: SessionBoardViewProjection | null | undefined): string {
    return view?.title?.trim() || t('sessionBoard.views.overview');
}
