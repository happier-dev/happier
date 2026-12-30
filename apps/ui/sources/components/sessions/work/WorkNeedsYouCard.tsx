import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX,
  HappierPressable,
  HappierWorkUpdateCard,
  joinHappierFacts,
} from '@happier-dev/plugin-ui/presentation';

import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ResultSheet } from '@/components/results/ReturnedResults';
import { isComposerTrayQuestion } from '@/components/tools/renderers/workflow/askUserQuestionCardState';
import { QuestionGroupAsker, UngroupedQuestion } from '@/components/tools/renderers/workflow/QuestionSendGroup';
import type { QuestionWaits } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { Icon } from '@/components/ui/icons/Icon';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { Text } from '@/components/ui/text/Text';
import { useSessionPendingPrompts } from '@/components/voice/presence/VoiceNeedsYouPrompts';
import {
  renderWorkUpdateCardSurface,
  useWorkTheme,
  WORK_HOST,
} from '@/components/work/workTheme';
import { workTextStyle } from '@/components/work/workTextStyle';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { WorkerPendingPrompts } from './WorkerUpdateCard';
import { WORKER_KIND_GLYPHS } from './workerKindGlyphs';
import type { WorkItem } from './workProjection';

/** A long question scrolls inside its card, so the message field and the last answer stay on screen. */
const PROMPTS_WINDOW_SHARE = 0.4;

/** How many questions one waiting ask carries: an AskUserQuestion can ask several at once. */
function countAskedQuestions(request: PendingPermissionRequest): number {
  const args = request.arguments;
  const questions =
    args && typeof args === 'object'
      ? (args as { questions?: unknown }).questions
      : undefined;
  return Array.isArray(questions) && questions.length > 0
    ? questions.length
    : 1;
}

/** "1 question · 1 permission": what the worker waits on, in the order its card draws them. */
export function describeWorkerAsks(
  prompts: Readonly<{
    permissions: readonly PendingPermissionRequest[];
    userActions: readonly PendingPermissionRequest[];
  }>,
): string {
  const questions = prompts.userActions.reduce(
    (sum, request) => sum + countAskedQuestions(request),
    0,
  );
  return joinHappierFacts(
    questions > 0
      ? t('sessionWork.needsYou.questions', { count: questions })
      : null,
    prompts.permissions.length > 0
      ? t('sessionWork.needsYou.permissions', {
          count: prompts.permissions.length,
        })
      : null,
  );
}

const renderHeadAlone = ({ children }: Readonly<{ children: React.ReactNode }>) => children;

/**
 * A helper that needs the person, above its lead's message field (`SessionWorkerQuestion`): its mark and
 * name, what it asks ("1 question · 1 permission") and the way to its chat, then each waiting request
 * answered in place through the worker's own approval custody (the same prompt owners the composer, the
 * peek and the Inbox use). Pressing the name folds it to one line, so the conversation can be read. One question alone
 * is its own card (lab agents-at-work, stories 2 and 6): its head names the helper, and no heading stands above it.
 *
 * It reads the worker's requests only while mounted, and is mounted only while the worker needs the person.
 */
export const WorkNeedsYouCard = React.memo(function WorkNeedsYouCard(
  props: Readonly<{
    item: WorkItem;
    onOpen: (item: WorkItem) => void;
    runId?: string;
    /** Several helpers wait: which one this is, and the way to the next. */
    pager?: Readonly<{ position: number; total: number; onNext: () => void }>;
    /** On a page that scrolls by itself the questions take their whole height; above the message field they scroll. */
    onPage?: boolean;
    /** Folded until the person opens it: one of several that wait on a page. */
    startsFolded?: boolean;
  }> & SessionAddress,
) {
  const { theme } = useUnistyles();
  const workTheme = useWorkTheme();
  const { item, onOpen, pager } = props;
  // Beside a name, a phone has room for the way to its chat, not for its words; they stay its spoken name.
  const phone = useDeviceType() === 'phone';
  const [chosenFold, setChosenFold] = React.useState<boolean | null>(null);
  const folded = chosenFold ?? props.startsFolded === true;
  const maxPromptsHeight = Math.round(useWindowDimensions().height * PROMPTS_WINDOW_SHARE);
  const address = React.useMemo<SessionAddress>(
    () => ({ serverId: props.serverId, sessionId: props.sessionId }),
    [props.serverId, props.sessionId],
  );
  const { session, prompts, unanswered } = useSessionPendingPrompts(address, props.runId);
  // Everything answered already: the cards below show the answers, and the heading asks for nothing.
  const asks = unanswered ? describeWorkerAsks(unanswered) : prompts ? null : item.status.word;
  const open = React.useCallback(() => onOpen(item), [item, onOpen]);
  const title = item.title;
  const alone = !folded && prompts?.permissions.length === 0 && prompts.userActions.length === 1
    && isComposerTrayQuestion(prompts.userActions[0]!);
  const fold = React.useCallback(() => setChosenFold(!folded), [folded]);
  const next = pager ? (
    <HappierPressable
      testID="session-work-needs-you-next"
      accessibilityLabel={joinHappierFacts(t('common.next'), t('sessionWork.progress', { completed: pager.position, total: pager.total }))}
      hitSlop={8}
      onPress={pager.onNext}
      style={({ hovered }) => [styles.open, hovered ? styles.openHovered : null]}
    >
      <Text numberOfLines={1} style={styles.openText}>
        {t('sessionWork.progress', { completed: pager.position, total: pager.total })}
      </Text>
      <Icon name="caret-right" size={12} color={theme.colors.text.secondary} />
    </HappierPressable>
  ) : null;
  const waits: QuestionWaits | undefined = alone ? {
    askerName: title,
    onOpen: open,
    trailing: next,
    wrapTitle: (words) => (
      <HappierPressable
        testID={`session-work-needs-you-fold:${item.key}`}
        accessibilityLabel={joinHappierFacts(title, asks || item.status.word)}
        expanded
        onPress={fold}
        style={styles.name}
      >
        {words}
        <DisclosureCaret expanded />
      </HappierPressable>
    ),
  } : undefined;
  const mark =
    item.agentId && hasAgentIconMark(item.agentId, theme) ? (
      <AgentIcon
        agentId={item.agentId}
        size={HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX}
      />
    ) : (
      <Icon
        name={WORKER_KIND_GLYPHS[props.runId ? 'execution_run' : 'session']}
        size={HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX}
        color={theme.colors.text.secondary}
      />
    );
  const content = (
    <>
      {alone ? null : (
        <HappierWorkUpdateCard
          testID={`session-work-needs-you-head:${item.key}`}
          tone="neutral"
          theme={workTheme}
          host={WORK_HOST}
          renderSurface={renderHeadAlone}
          mark={mark}
          title={
            <HappierPressable
              testID={`session-work-needs-you-fold:${item.key}`}
              accessibilityLabel={joinHappierFacts(item.title, asks || item.status.word)}
              expanded={!folded}
              onPress={fold}
              style={styles.heading}
            >
              <View style={styles.name}>
                <Text numberOfLines={1} style={styles.title}>
                  {item.title}
                </Text>
                <DisclosureCaret expanded={!folded} />
              </View>
              {asks === null ? null : (
                <Text numberOfLines={1} style={styles.asks}>
                  {asks || item.status.word}
                </Text>
              )}
            </HappierPressable>
          }
          meta={
            <View style={styles.actions}>
            {next}
            <HappierPressable
              testID={`session-work-needs-you-open:${item.key}`}
              accessibilityRole="link"
              accessibilityLabel={t('sessionWork.needsYou.showInChat')}
              hitSlop={8}
              onPress={open}
              style={({ hovered }) => [
                styles.open,
                hovered ? styles.openHovered : null,
              ]}
            >
              {phone ? null : (
                <Text numberOfLines={1} style={styles.openText}>
                  {t('sessionWork.needsYou.showInChat')}
                </Text>
              )}
              <Icon
                name="arrow-up-right"
                size={phone ? 16 : 12}
                color={theme.colors.text.secondary}
              />
            </HappierPressable>
            </View>
          }
        />
      )}
        {session && prompts ? (
          // Folded keeps the prompts mounted: an answer begun in them is still there when it opens again.
          <ScrollView scrollEnabled={!props.onPage} style={{ maxHeight: props.onPage ? undefined : maxPromptsHeight, display: folded ? 'none' : 'flex' }}
            contentContainerStyle={alone ? props.onPage ? styles.pageQuestion : null : styles.prompts} keyboardShouldPersistTaps="handled">
          <QuestionGroupAsker.Provider value={item.title}>
            <UngroupedQuestion alone={alone}>
            <WorkerPendingPrompts
              testID={`session-work-needs-you-prompts:${item.key}`}
              address={address}
              session={session}
              prompts={prompts}
              questionWaits={waits}
              questionAnswersInFoot={alone && props.onPage}
            />
            </UngroupedQuestion>
          </QuestionGroupAsker.Provider>
          </ScrollView>
        ) : null}
    </>
  );
  const testID = `session-work-needs-you:${item.key}`;
  // On a page it stands on the page's own card; above the message field it keeps the field's tone.
  return props.onPage ? <ResultSheet testID={testID}>{content}</ResultSheet>
    : renderWorkUpdateCardSurface({ testID, toneStyle: styles.fieldTone, children: content });
});

const styles = StyleSheet.create((theme) => ({
  // The tray's, so a helper's question and the Session's own look the same above the field.
  fieldTone: { backgroundColor: theme.colors.surface.tray },
  prompts: { paddingHorizontal: theme.space.s16 },
  // With the inline prompt's own 12 these are the card's edges.
  pageQuestion: { paddingHorizontal: { xs: theme.space.s2, md: theme.space.s6 }, paddingTop: { xs: 0, md: theme.space.s2 } },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  name: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  heading: {
    minWidth: 0,
    gap: theme.space.s2,
  },
  title: {
    ...workTextStyle('cardTitle'),
    flexShrink: 1,
    color: theme.colors.text.primary,
  },
  asks: {
    ...workTextStyle('cardMeta'),
    color: theme.colors.text.secondary,
  },
  open: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    borderRadius: theme.borderRadius.sm,
  },
  openHovered: {
    opacity: 0.8,
  },
  openText: {
    ...workTextStyle('cardMeta'),
    color: theme.colors.text.secondary,
  },
}));
