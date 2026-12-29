import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ACTIVITY_ITEM_GLYPH_ICON } from '@/activity/presentation/activityItemGlyphIcon';
import { formatActivitySentence, resolveActivityItemForm, resolveActivityItemHeadline, type ActivityItemForm } from '@/activity/presentation/activityItemForm';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';

import type { DesktopActivityOverlayItemRowModel } from '../presentation/model/desktopActivityOverlayModelTypes';
import { resolveDesktopActivityOverlayPanelInsets } from './desktopActivityOverlayPanelInsets';
import { DesktopActivityOverlayNeedsYouMark } from './DesktopActivityOverlayNeedsYouMark';
import {
  DESKTOP_ACTIVITY_OVERLAY_AGENT_MARK_SIZE,
  DESKTOP_ACTIVITY_OVERLAY_ROW_LEADING_SIZE,
  DesktopActivityOverlaySessionRow,
} from './DesktopActivityOverlaySessionRow';
import { NotchActivityBranch, NotchActivityQueue, NotchActivityQueueTail, NotchActivityRail, NotchActivitySeal } from './forms/NotchActivityForms';
import type { DesktopActivityOverlayVisualModeForTestID as DesktopActivityOverlayVisualMode } from './shared/desktopActivityOverlaySelectors';
import type { DesktopActivityOverlayActionHandler } from './shared/desktopActivityOverlayUiModel';

/**
 * The words an item row says, in the island's grammar (`HappierFocusLiveActivityView.swift` `whisper`, `title` and
 * `stateLineParts`). While it waits on you the ask leads: the title is the question when the owner sends one, and the
 * work's name steps down to a whisper with its measure in words. At rest the work's name leads over its state line.
 * A seal's or a queue's words already say what waits ("3 findings, 1 blocking"), so the owner's word does not repeat them.
 */
function resolveItemWords(item: DesktopActivityOverlayItemRowModel, form: ActivityItemForm | null): Readonly<{
  title: string;
  whisper: string | null;
  identity: string | null;
  stateWord: string | null;
  detail: string | null;
}> {
  const waiting = item.workStatus.bucket === 'needs_you';
  const statusOnly = item.privacyMode === 'status_only';
  const ownerWord = item.workStatus.word;
  const formWords = form?.words && form.words !== item.title ? form.words : null;
  if (waiting) {
    const ask = item.askHeadline ?? null;
    // Withheld content still says what waits, in the island's sentence for the kind ("A review needs your verdict").
    const title = ask ?? (statusOnly ? resolveActivityItemHeadline(item.glyph, form) : item.title);
    const measure = formWords !== title ? formWords : null;
    const countsWhatWaits = (form?.kind === 'seal' || form?.kind === 'queue') && measure !== null;
    const identity = ask && !title.toLocaleLowerCase().includes(item.title.toLocaleLowerCase()) ? item.title : null;
    const whisper = ask
      ? formatActivitySentence([identity, measure])
      : formatActivitySentence([statusOnly || countsWhatWaits || ownerWord === title ? null : ownerWord, measure]);
    return { title, whisper: whisper || null, identity, stateWord: null, detail: null };
  }
  // At rest under status only the owner's word is the title; say it once. A queue's depth is its state at rest
  // ("25+ in your queue"), so a generic update word beside it says nothing (LA-NOTCH-ACCEPT #12).
  return {
    title: item.title,
    whisper: null,
    identity: null,
    stateWord: ownerWord === item.title || (form?.kind === 'queue' && formWords) ? null : ownerWord,
    // The rest of the state line after the owner's word, as the island joins it ("Running · step 3 of 5 · Docs").
    detail: [formWords, item.subtitle].filter(Boolean).join(' · ') || null,
  };
}

/**
 * A Workflow Run, Review or Triage item on the island, in the Session row's anatomy so the list reads as one: its
 * glyph leads in the identity slot, then its words, then its one form (Quiet forms): the Workflow rail of steps, the
 * Review seal, the Triage queue. A form that fits a glyph (seal, queue) ends the title's line at rest; while the item
 * waits on you it stands left of the one action, which opens the exact item. The amber dot and the wait are its only
 * amber; nothing is decided in place.
 */
export function DesktopActivityOverlayItemRow(
  props: Readonly<{
    item: DesktopActivityOverlayItemRowModel;
    visualMode: DesktopActivityOverlayVisualMode;
    onAction?: DesktopActivityOverlayActionHandler;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const { item, onAction } = props;
  const testID = `desktop-activity-overlay-item-${item.key}`;
  const open = React.useCallback(() => {
    void onAction?.({
      id: `open:${item.key}`,
      label: item.openLabel ?? item.title,
      actionIdentifier: item.interactionTarget,
    });
  }, [item.interactionTarget, item.key, item.openLabel, item.title, onAction]);
  const form = React.useMemo(() => resolveActivityItemForm(item), [item]);
  const waiting = item.workStatus.bucket === 'needs_you';
  const words = resolveItemWords(item, form);
  const action = item.template === 'needs_you' && item.openLabel ? item.openLabel : null;
  const glyphForm = form?.kind === 'seal' ? (
    <NotchActivitySeal testID={`${testID}-seal`} form={form} />
  ) : form?.kind === 'queue' ? (
    // Its words say the depth ("25+ in your queue"); the bars stand alone so it is said once.
    <NotchActivityQueue testID={`${testID}-queue`} form={form} showsCount={!form.words} />
  ) : null;
  // Branches and rails sit under the words, beside the action when there is one.
  const formLine = form?.kind === 'branch' ? <NotchActivityBranch testID={`${testID}-branch`} form={form} />
    : form?.kind === 'rail' ? <NotchActivityRail testID={`${testID}-rail`} form={form} />
    : waiting ? glyphForm : null;
  const tail = form?.kind === 'queue' ? form.tail : [];

  return (
    <View testID={testID} style={styles.container}>
      <DesktopActivityOverlaySessionRow
        testID={`${testID}-row`}
        visualMode={props.visualMode}
        title={words.title}
        subtitle={null}
        whisper={words.whisper}
        accessibilityIdentity={words.identity}
        statusText={words.stateWord}
        previewText={words.detail}
        tone={item.workStatus.tone}
        waitSinceMs={waiting ? item.sinceMs ?? null : null}
        under={tail.length > 0 ? <NotchActivityQueueTail tail={tail} /> : null}
        leading={
          <DesktopActivityOverlayNeedsYouMark
            testID={`${testID}-mark`}
            slotSize={DESKTOP_ACTIVITY_OVERLAY_ROW_LEADING_SIZE}
            needsYou={waiting}
          >
            {/* Primary ink, as the Agent marks in the same column draw (their catalog icon keeps its own ink). */}
            <Icon
              name={ACTIVITY_ITEM_GLYPH_ICON[item.glyph]}
              size={DESKTOP_ACTIVITY_OVERLAY_AGENT_MARK_SIZE}
              color={theme.colors.text.primary}
            />
          </DesktopActivityOverlayNeedsYouMark>
        }
        trailing={!waiting ? glyphForm : null}
        onPress={open}
      />
      {formLine || action ? (
        // One decision row: the form on the title's edge, the one action at the trailing edge.
        <View testID={`${testID}-decision`} style={[styles.underText, styles.decision, action ? styles.withAction : null]}>
          <View style={styles.form}>{formLine}</View>
          {action ? (
            <RoundButton
              testID={`${testID}-open`}
              size="small"
              capsuleHeight={PAGE_LIST_METRICS.smallControlHeightPx}
              // Bordered: the open list keeps its one filled button for an ask's decision (LA-NOTCH-ACCEPT #11).
              display="secondary"
              title={action}
              onPress={open}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.space.s2,
  },
  // Under the title's edge: past the content inset, the identity slot and the row's own gap.
  underText: {
    marginLeft:
      resolveDesktopActivityOverlayPanelInsets(theme).content +
      DESKTOP_ACTIVITY_OVERLAY_ROW_LEADING_SIZE +
      theme.space.s10,
    marginRight: resolveDesktopActivityOverlayPanelInsets(theme).content,
    marginBottom: theme.space.s6,
  },
  decision: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  // A line that carries the one action is the action's height; a form alone keeps its own.
  withAction: {
    minHeight: PAGE_LIST_METRICS.smallControlHeightPx,
  },
  form: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
  },
}));
