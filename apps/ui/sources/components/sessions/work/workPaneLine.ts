import type { PaneHeaderLineSegment } from '@/components/appShell/panes/paneHeaderSlot';
import { t } from '@/text';

import { readWorkWorkingCount, type WorkSummary } from './workProjection';

/**
 * The Work pane header's live line ("1 question · 3 working"): what waits on the
 * person first, in the attention ink, questions by their own name, then what is still working. Once everything has settled it
 * counts what this Session leads ("4 sessions · 3 runs"), then what was archived ("2 archived"), so a
 * Session whose only work was archived never reads as having started nothing. Stalled work is said by
 * its own row, not here.
 */
export function describeWorkPaneLine(summary: WorkSummary, archived = 0): PaneHeaderLineSegment[] {
    const working = readWorkWorkingCount(summary);
    const live: PaneHeaderLineSegment[] = [];
    const questions = summary.questions ?? 0;
    // How far it is comes first, but a count alone never makes settled work read as going on.
    if (summary.ready && summary.outstanding > 0) live.push(t('stepIn.ready', summary.ready));
    if (questions > 0) live.push({ text: t('sessionWork.needsYou.questions', { count: questions }), attention: true });
    if (summary.needsYou > questions) live.push({ text: t('sessionWork.strip.needsYou', { count: summary.needsYou - questions }), attention: true });
    if (working > 0) live.push(t('sessionWork.list.reportsWorking', { count: working }));
    if (live.length > 0) return live;
    const counts: PaneHeaderLineSegment[] = [];
    if (summary.sessions > 0) counts.push(t('sessionWork.subtitle.sessions', { count: summary.sessions }));
    if (summary.runs > 0) counts.push(t('sessionWork.subtitle.runs', { count: summary.runs }));
    if (archived > 0) counts.push(t('sessionWork.subtitle.archived', { count: archived }));
    return counts;
}
