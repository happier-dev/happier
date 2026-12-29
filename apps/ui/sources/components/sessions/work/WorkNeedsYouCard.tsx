import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_WORK_PANE_METRICS,
  HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX,
  HappierPressable,
  HappierWorkUpdateCard,
  joinHappierFacts,
} from '@happier-dev/plugin-ui/presentation';

import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { QuestionGroupAsker } from '@/components/tools/renderers/workflow/QuestionSendGroup';
import { Icon } from '@/components/ui/icons/Icon';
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

import { WorkerPendingPrompts } from './WorkerUpdateCard';
import { WORKER_KIND_GLYPHS } from './workerKindGlyphs';
import type { WorkItem } from './workProjection';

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

/**
 * One worker that needs the person, as one card under Work › Needs you (lab session-orchestration W1): its
 * mark and name, what it asks ("1 question · 1 permission") and the way to its chat, then each waiting
 * request answered in place through the worker's own approval custody (the same prompt owners the
 * composer, the peek and the Inbox use). Questions join the section's one Send (`QuestionSendGroup`).
 *
 * It reads the worker's requests only while mounted, and the section mounts it only while the worker
 * needs the person.
 */
export const WorkNeedsYouCard = React.memo(function WorkNeedsYouCard(
  props: Readonly<{
    item: WorkItem;
    onOpen: (item: WorkItem) => void;
    runId?: string;
  }> & SessionAddress,
) {
  const { theme } = useUnistyles();
  const workTheme = useWorkTheme();
  const { item, onOpen } = props;
  const address = React.useMemo<SessionAddress>(
    () => ({ serverId: props.serverId, sessionId: props.sessionId }),
    [props.serverId, props.sessionId],
  );
  const { session, prompts, unanswered } = useSessionPendingPrompts(address, props.runId);
  // Everything answered already: the cards below show the answers, and the heading asks for nothing.
  const asks = unanswered ? describeWorkerAsks(unanswered) : prompts ? null : item.status.word;
  const open = React.useCallback(() => onOpen(item), [item, onOpen]);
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
  return (
    <View style={styles.frame}>
      <HappierWorkUpdateCard
        testID={`session-work-needs-you:${item.key}`}
        tone="neutral"
        theme={workTheme}
        host={WORK_HOST}
        renderSurface={renderWorkUpdateCardSurface}
        mark={mark}
        // Name, then what it asks beneath it, at every width (lab W1); the way to its chat stays on the right.
        title={
          <View style={styles.heading}>
            <Text numberOfLines={1} style={styles.title}>
              {item.title}
            </Text>
            {asks === null ? null : (
              <Text numberOfLines={1} style={styles.asks}>
                {asks || item.status.word}
              </Text>
            )}
          </View>
        }
        meta={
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
            <Text numberOfLines={1} style={styles.openText}>
              {t('sessionWork.needsYou.showInChat')}
            </Text>
            <Icon
              name="arrow-up-right"
              size={12}
              color={theme.colors.text.secondary}
            />
          </HappierPressable>
        }
      >
        {session && prompts ? (
          <QuestionGroupAsker.Provider value={item.title}>
            <WorkerPendingPrompts
              testID={`session-work-needs-you-prompts:${item.key}`}
              address={address}
              session={session}
              prompts={prompts}
            />
          </QuestionGroupAsker.Provider>
        ) : null}
      </HappierWorkUpdateCard>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  // On the section title's edge (lab W1), one row inset in from the pane's column.
  frame: {
    marginTop: theme.space.s4,
    marginBottom: theme.space.s8,
    marginHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx,
  },
  heading: {
    minWidth: 0,
    gap: theme.space.s2,
  },
  title: {
    ...workTextStyle('cardTitle'),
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
