import * as React from 'react';
import { HappierWorkRowShell, HappierWorkSummary, isHappierWorkSummaryMultiline, joinHappierFacts, useHappierPageSection, type HappierWorkRowShellProps, type HappierWorkSummaryProps } from '@happier-dev/plugin-ui/presentation';
import { WORK_HOST, useWorkTheme } from '@/components/work/workTheme';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { ListSelectionMark } from '@/components/ui/selection/SelectionCheckGlyph';
import { InboxRowControls, useInboxRowSelection } from './InboxRowSelection';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';

/**
 * Inbox binds the Work anatomy; request classification and answer controls remain with their owners.
 *
 * Every Inbox row needs the person, so none draws the attention dot in its mark's corner: being in the
 * Inbox says it, and the strong title and the state word carry it (lab `inbox-I1`/`inbox-I2`). On the
 * Inbox page (a page sheet) the rows take the page density and its row hairlines; the rail popover
 * keeps the compact Work density. A wide row's date closes the row in its own column, so every date in
 * a sheet lines up whatever its row's state word and control are.
 */
export const InboxWorkRow = React.memo(function InboxWorkRow(props: Readonly<{
    testID: string; title: string; facts?: readonly React.ReactNode[]; mark?: React.ReactNode;
    /** Who it involves, under the facts. */
    byline?: HappierWorkSummaryProps['byline'];
    phase?: HappierWorkSummaryProps['phase']; status?: HappierWorkSummaryProps['trailingState']; time?: React.ReactNode;
    /**
     * A narrow row (a phone, the rail popover; labs `phone-P4`, `inbox-I2`) has no state column: the
     * line beneath the title says what it is and how long it has waited ("Workflow run · 8m"). Every
     * Inbox row needs the person, so the state word is left to the wide page's column and to the row's
     * accessible label; a failure is said by the row's mark.
     */
    narrow?: boolean;
    wrapNoticeCopy?: true;
    /** The row heads a card with a picture under it (a number's notice); `phone` takes the smaller title. */
    cardHead?: HappierWorkSummaryProps['cardHead'];
    /** The title names a card of its own and reads strong, also where nothing waits for the person. */
    strongTitle?: HappierWorkSummaryProps['strongTitle'];
    /** The row's press opens and closes what stands under it; a caret at its end shows which. */
    expanded?: boolean;
    accessibilityLabel?: string; selected?: boolean; onPress: () => void; trailingAccessory?: React.ReactNode;
    /** Actions beneath the row's text, on its text column: a phone row's answer (lab coordination `P4-Ap`). */
    belowAccessory?: React.ReactNode;
    accessibilityLiveRegion?: 'none' | 'polite' | 'assertive';
    accessibilityActions?: HappierWorkRowShellProps['accessibilityActions'];
    onAccessibilityAction?: HappierWorkRowShellProps['onAccessibilityAction'];
    /** A picked row that goes on below this one: its host fills all of it. */
    hostFill?: boolean;
    /** Passed by the page sheet: the hairline under every row but the last. */
    showDivider?: boolean;
    /** The page the row's press opens (a Session): open-in-tab/split and drag carry it while the row is not selecting. */
    href?: string | null;
}>) {
    const theme = useWorkTheme();
    const density = useHappierPageSection() ? 'page' : 'pane';
    const label = props.accessibilityLabel ?? joinHappierFacts(props.title, props.status?.word,
        ...(props.facts ?? []).filter((fact): fact is string => typeof fact === 'string'));
    // A narrow row's age is the line's tail: a long fact truncates before the age does.
    const facts = props.facts ?? [];
    // A failure is said once, by the row's rose mark: its state word keeps the quiet ink (UI refinements
    // ruling 2026-11-21, contrast Decision C).
    const status = props.status?.tone === 'danger' ? { word: props.status.word, tone: 'neutral' as const } : props.status;
    // The Inbox selection draws as every Collection row's does: the selected fill, and a checkbox in the mark's
    // slot only while a set is being built (a modifier click, a long press or Space starts one).
    const selection = useInboxRowSelection();
    const selecting = selection.isSelectionMode;
    const onPress = (event?: unknown) => { if (!selection.selectOnPress(event)) props.onPress(); };
    return <WorkspaceDestinationRow href={props.href ?? null} dragSource={!selecting}><HappierWorkRowShell testID={props.testID} accessibilityLabel={label} selected={props.selected} expanded={props.expanded}
        checked={selecting ? selection.isSelected : undefined} hostFill={props.hostFill} controlRef={selection.pressableRef}
        onLongPress={selection.onLongPress} onKeyDown={selection.onPressableKeyDown}
        onFocusChange={focused => { if (focused) selection.onFocus(); }}
        onPress={onPress} trailingAccessory={props.trailingAccessory ? <InboxRowControls trailing>{props.trailingAccessory}</InboxRowControls> : undefined} trailingMeta={density === 'page' && !props.narrow && !props.cardHead ? props.time : undefined}
        belowAccessory={props.belowAccessory ? <InboxRowControls>{props.belowAccessory}</InboxRowControls> : undefined} accessibilityActions={props.accessibilityActions}
        onAccessibilityAction={props.onAccessibilityAction} density={density} showDivider={props.showDivider}
        multiline={isHappierWorkSummaryMultiline({ facts, factsTail: props.narrow ? props.time : undefined, byline: props.byline })} theme={theme} host={WORK_HOST}>
        <HappierWorkSummary testID={`${props.testID}.summary`} title={props.title} strongTitle={props.strongTitle} phase={props.phase ?? 'attention'}
            mark={selecting ? <ListSelectionMark selected={selection.isSelected} /> : props.mark} facts={facts} factsTail={props.narrow ? props.time : undefined} byline={props.byline} trailingState={props.narrow ? null : status} trailingTime={(density === 'pane' || props.cardHead) && !props.narrow ? props.time : undefined}
            accessibilityLabel={label} accessibilityLiveRegion={props.accessibilityLiveRegion} density={density} attentionMark={false}
            titleLines={props.wrapNoticeCopy || (props.narrow && density === 'page') ? 2 : 1}
            wrapFacts={props.wrapNoticeCopy} cardHead={props.cardHead} trailingMark={props.expanded === undefined ? undefined : <DisclosureCaret expanded={props.expanded} />} theme={theme} host={WORK_HOST} />
    </HappierWorkRowShell></WorkspaceDestinationRow>;
});
