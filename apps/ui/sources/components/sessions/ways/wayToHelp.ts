import type { AccountNoticeArtifactHeaderV1, WorkSuggestionNoticeFactsV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { t } from '@/text';

/** How one connected place was read. Whatever was read of the others still counts, so a place that wasn't is only named. */
export type WayToHelpRead = Readonly<{ pluginId: string; coverage: 'complete' | 'partial' | 'refused' }>;

/** One private suggestion, as its card draws it: what is stuck, why now, and where that was seen. */
export type WayToHelp = WorkSuggestionNoticeFactsV1 & Readonly<{
    observedAtMs: number;
    read: WayToHelpRead | null;
    /** `linked`: its work was started, so the card opens that. `settled`: nothing is left to do about it. */
    state: 'open' | 'linked' | 'settled';
}>;

export function readWayToHelp(notice: Pick<AccountNoticeArtifactHeaderV1, 'suggestion' | 'status' | 'resolved'>): WayToHelp | null {
    const { suggestion } = notice;
    if (!suggestion) return null;
    const { itemTitle, sessionTitle, reason, observedAtMs, sourceCoverage, linkedWork } = suggestion;
    const action = sourceCoverage && parseQualifiedPluginActionId(sourceCoverage.actionId);
    return { itemTitle, sessionTitle, reason, observedAtMs, read: action ? { pluginId: action.pluginId, coverage: sourceCoverage.kind } : null,
        state: linkedWork ? 'linked' : notice.status === 'open' && !notice.resolved ? 'open' : 'settled' };
}

/** The one question about it, wherever it stands. */
export function wayQuestion({ reason, itemTitle }: Pick<WayToHelp, 'reason' | 'itemTitle'>): string {
    return t(reason.kind === 'item_completed' ? 'waysToHelp.questionDone' : 'waysToHelp.question', { item: itemTitle });
}

/** What may be looked into: work that isn't over, what is stuck first. The device holds it already; listing it reads nothing. */
export function listOpenWork(items: readonly SessionWorkStateItem[]): readonly SessionWorkStateItem[] {
    const open = items.filter(item => item.status !== 'complete' && item.status !== 'cancelled');
    return [...open.filter(item => item.status === 'blocked'), ...open.filter(item => item.status !== 'blocked')];
}
