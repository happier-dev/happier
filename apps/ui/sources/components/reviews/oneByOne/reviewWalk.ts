import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';
import { reviewFindingSeverityGroup, type ReviewFindingSeverityGroup } from '@happier-dev/protocol/reviews/reviewFindingSeverityGroup';

import type { ReviewFindingDecision } from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { REVIEW_SEVERITY_RANK } from '@/components/sessions/reviews/findings/reviewFindingPresentation';

export type ReviewWalkFinding = Readonly<{
    rowId: string;
    finding: ReviewFinding;
    decision: ReviewFindingDecision | 'undecided' | null;
    decisionEditable?: boolean;
    /** Its saved comment is there, so a decision can be stored. */
    decidable: boolean;
    fixed: boolean;
    undoDecisionRevision: number | null;
}>;

/** `stop` stands after the blockers, `small` holds the nits once there are two, `send` is the message at the end. */
export type ReviewWalkStep = Readonly<{ key: string }> & (
    | Readonly<{ kind: 'finding'; rowId: string }>
    | Readonly<{ kind: 'stop' | 'small' | 'send' }>);

const waits = (row: ReviewWalkFinding, decision: ReviewWalkFinding['decision']) =>
    row.decision === decision && row.decidable && row.decisionEditable !== false && !row.fixed;

export const isUndecidedReviewFinding = (row: ReviewWalkFinding) => waits(row, 'undecided');

/** What a walk goes through: what nobody decided yet, and when that is done, what was put off until later. */
export function reviewWalkRowIds(rows: readonly ReviewWalkFinding[]): readonly string[] {
    const undecided = rows.filter(isUndecidedReviewFinding);
    return (undecided.length > 0 ? undecided : rows.filter(row => waits(row, 'defer'))).map(row => row.rowId);
}

/** The findings of a walk by severity group, most severe first within each; one that has gone is left out. */
export function groupReviewWalk<Row extends ReviewWalkFinding>(rows: readonly Row[], rowIds: ReadonlySet<string>) {
    const inWalk = rows.filter(row => rowIds.has(row.rowId))
        .sort((left, right) => REVIEW_SEVERITY_RANK[left.finding.severity] - REVIEW_SEVERITY_RANK[right.finding.severity]);
    const of = (group: ReviewFindingSeverityGroup) => inWalk.filter(row => reviewFindingSeverityGroup(row.finding.severity) === group);
    return { blockers: of('blockers'), should: of('shouldFix'), small: of('nits') };
}

export function reviewWalkSteps(groups: Readonly<Record<'blockers' | 'should' | 'small', readonly ReviewWalkFinding[]>>): readonly ReviewWalkStep[] {
    const card = (row: ReviewWalkFinding) => ({ key: `finding:${row.rowId}`, kind: 'finding' as const, rowId: row.rowId });
    return [
        ...groups.blockers.map(card),
        ...(groups.blockers.length > 0 && groups.should.length + groups.small.length > 0 ? [{ key: 'stop', kind: 'stop' as const }] : []),
        ...groups.should.map(card),
        // One small remark is a card like any other. It keeps the group's key, so its place holds when a second one joins.
        ...(groups.small.length === 1 ? [{ ...card(groups.small[0]!), key: 'small' }] : groups.small.length > 1 ? [{ key: 'small', kind: 'small' as const }] : []),
        { key: 'send', kind: 'send' },
    ];
}
