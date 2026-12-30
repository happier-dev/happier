import * as React from 'react';
import { View } from 'react-native';
import type { SessionRowCustomLayout, SessionRowLayoutSlot } from '@happier-dev/protocol/account/settings/accountSettings';
import { CollectionRowBadges, CollectionRowContent } from '@/components/ui/lists/collection/CollectionRowContent';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';

/** The slots that only count: neither ever takes a line of its own. */
const isCountSlot = (slot: SessionRowLayoutSlot) => slot === 'agents' || slot === 'progress';

export function projectSessionRowStatus(
    layout: SessionRowCustomLayout | undefined,
    status: WorkStatusPresentation,
    words: boolean,
    actionable: boolean,
) {
    const visible = layout?.hidden.includes('status') !== true;
    return {
        visible,
        showMark: actionable || (visible && layout?.statusForm !== 'hideDecoration'),
        showWord: status.quietManualStanding === true || (words && Boolean(status.word) && Boolean(status.glyph || status.informativeWord)),
    };
}

/** Sets the count off from the status after it by more than the count's own gaps. */
const COUNT_BEFORE_STATUS = { flexDirection: 'row', alignItems: 'center', marginRight: 4 } as const;

type Chrome = React.ComponentProps<typeof CollectionRowContent>;
type Parts = Readonly<Partial<Record<Exclude<SessionRowLayoutSlot, 'title' | 'spacer'>, React.ReactNode>>>;

export type SessionRowLayoutBodyProps = Omit<Chrome, 'title' | 'lines' | 'trailing'> & Readonly<{
    layout?: SessionRowCustomLayout;
    title: React.ReactNode;
    status?: React.ReactNode;
    parts?: Parts;
    /**
     * A compact detail with no slot of its own (a plugin's declared row mark). It ends the layout's last detail line,
     * as the line's compact details do (lab ideas-1118-shell scene 7), and a one-line layout leaves it to its title.
     */
    detailEnd?: React.ReactNode;
    trailing?: React.ReactNode;
    fallbackLines?: Chrome['lines'];
}>;

/** Place the host's already available facts in the selected lanes. Shared Collection paints the geometry. */
export function SessionRowLayoutBody({
    layout, title, status, parts, detailEnd, trailing, fallbackLines, sidebar, ...chrome
}: SessionRowLayoutBodyProps) {
    if (!layout) return <CollectionRowContent {...chrome} sidebar={sidebar} title={title} trailing={trailing} lines={fallbackLines} />;

    const statusAtEnd = layout.top.at(-1) === 'status';
    const detailEndLane = detailEnd == null ? null : layout.bottom.length ? 'bottom' : layout.middle.length ? 'middle' : null;
    const renderSlot = (slot: SessionRowLayoutSlot, index: number) => {
        const node = slot === 'title' ? title : slot === 'spacer' ? <View style={{ flex: 1 }} />
            : slot === 'status' ? status : parts?.[slot];
        return node == null ? null : <React.Fragment key={slot === 'spacer' ? `spacer-${index}` : slot}>{node}</React.Fragment>;
    };
    // A count never takes a line of its own: a line whose only present parts are counts would wrap them under the
    // title, so they end the title row instead (owner 2026-12-10: a single-line title row, the count in the trailing slot).
    // A layout that keeps its lines (`keepLines`) holds the line anyway, so the count stays on it.
    const countsAlone = (lane: 'middle' | 'bottom') => {
        if (layout.keepLines || lane === detailEndLane) return [];
        return layout[lane].every((slot) => slot === 'spacer' || isCountSlot(slot) || renderSlot(slot, 0) === null)
            ? layout[lane].filter(isCountSlot).map(renderSlot).filter(Boolean) : [];
    };
    // At larger text a count on the title line gives way whole, before it squeezes the title until a word breaks.
    const countYields = (chrome.textScale ?? 1) > 1.1;
    const liftedCounts = [...countsAlone('middle'), ...countsAlone('bottom')];
    // A spacer only aligns the parts beside it; a line with no other part present stays empty.
    const renderLine = (lane: 'middle' | 'bottom') => {
        const slots = layout[lane];
        const nodes = slots.map(renderSlot);
        const present = nodes.filter(Boolean);
        if (lane === detailEndLane) return [...present, <React.Fragment key="detail-end">{detailEnd}</React.Fragment>];
        return slots.some((slot, index) => slot !== 'spacer' && (layout.keepLines || !isCountSlot(slot)) && nodes[index] !== null) ? present : [];
    };
    const middle = renderLine('middle');
    const bottom = renderLine('bottom');
    const lines: NonNullable<Chrome['lines']> = [
        ...(middle.length || (layout.keepLines && (layout.middle.length || layout.bottom.length))
            ? [{ key: 'middle', start: middle }] : []),
        ...(bottom.length || (layout.keepLines && layout.bottom.length)
            ? [{ key: 'bottom', start: bottom }] : []),
    ];
    return <CollectionRowContent
        {...chrome}
        sidebar={sidebar && lines.length === 0}
        title={<>
            {layout.top.map((slot, index) => statusAtEnd && slot === 'status' ? null
                : countYields && isCountSlot(slot) && renderSlot(slot, index) ? <CollectionRowBadges key={slot}>{renderSlot(slot, index)}</CollectionRowBadges>
                : renderSlot(slot, index))}
            {countYields && liftedCounts.length ? <CollectionRowBadges>{liftedCounts}</CollectionRowBadges> : null}
        </>}
        trailingHoldsCount={!countYields && liftedCounts.length > 0}
        trailing={<>{countYields || !liftedCounts.length ? null
            : statusAtEnd && status ? <View style={COUNT_BEFORE_STATUS}>{liftedCounts}</View> : liftedCounts}{statusAtEnd ? status : null}{trailing}</>}
        lines={lines}
    />;
}
