import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { buildSessionExecutionRunRouteHref } from '@/components/sessions/agents/navigation/buildSessionExecutionRunRouteHref';

import { buildBulkSessionResultRowData } from '@/components/sessions/authoring/bulk/bulkSessionResultRows';
import {
  bulkChangeTargetKey,
  type BulkSessionChangeRow,
} from '@/components/sessions/authoring/bulk/executeBulkSessionChanges';
import { SessionAskTargetRow } from '@/components/sessions/transcript/askRecord/SessionAskRecord';
import {
  UserMessageBubble,
  userMessageBubbleAlignerStyle,
} from '@/components/sessions/transcript/UserMessageBubble';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider, useListPresentation } from '@/components/ui/lists/listPresentation';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { Text } from '@/components/ui/text/Text';
import { resolveTranscriptPaint } from '@/components/sessions/transcript/transcriptPaint';
import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import { useActionOperationByRequestId } from '@/sync/domains/actionOperations/useActionOperations';
import { t } from '@/text';

import {
  describeBulkRowReason,
  describeBulkRowState,
  formatBulkSummary,
  summarizeBulkRows,
} from './bulkSessionComposePresentation';

const RESULTS_COLUMN_MAX_WIDTH = 760;
const INLINE_RESULTS_MAX_HEIGHT = 320;

/**
 * The same page after Send (lab bc results): what was sent, then one row per session, failures first, with the
 * skipped ones in their own group. Rows update as each target's result arrives (BC-A's per-target event).
 */
export function BulkSessionResults(
  props: Readonly<{
    rows: readonly BulkSessionChangeRow[];
    text: string | null;
    submitting: boolean;
    compact: boolean;
    /** Under the list its sessions were chosen in: as tall as its rows, within half a pane. */
    inline?: boolean;
    onRetry: (target: BulkSessionChangeRow['target']) => void;
    onRetryFailed: () => void;
    onDone: () => void;
    onOpenSession: (href: string) => void;
    /** The catalog's Agent titles for a switch's reason line. */
    agentTitles?: ReadonlyMap<string, string>;
  }>,
) {
  const { theme } = useUnistyles();
  const summary = summarizeBulkRows(props.rows);
  const delivered = props.rows.filter((row) => row.state !== 'skipped');
  const skipped = props.rows.filter((row) => row.state === 'skipped');
  const presentation = useListPresentation();
  const footer = (
    <View style={styles.footer}>
      {summary.failed > 1 ? (
        <RoundButton
          testID="bulk-compose-retry-failed"
          size="normal"
          title={t('session.participants.bulk.retryFailed')}
          leading={
            <Icon
              name="arrows-clockwise"
              size={16}
              color={theme.colors.button.primary.tint}
            />
          }
          disabled={props.submitting}
          onPress={props.onRetryFailed}
        />
      ) : (
        <View />
      )}
      <TextLinkButton
        testID="bulk-compose-done"
        label={t('common.done')}
        tone="strong"
        onPress={props.onDone}
      />
    </View>
  );
  return (
    <View style={props.inline ? undefined : styles.screen}>
    <ScrollView
      testID="bulk-compose-results"
      style={props.inline ? { maxHeight: INLINE_RESULTS_MAX_HEIGHT } : styles.screen}
      contentContainerStyle={[styles.scroll, props.inline ? styles.inlineScroll : null]}
    >
      <View style={styles.column}>
        <View style={styles.header}>
          <Icon
            name="chat-circle"
            size={18}
            color={theme.colors.text.secondary}
          />
          <Text
            variant="label"
            testID="bulk-compose-results-summary"
            accessibilityRole="header"
            emphasis="semiBold"
            style={[styles.headline, { color: theme.colors.text.primary }]}
          >
            {formatBulkSummary(summary)}
          </Text>
        </View>
        {props.text ? (
          <View style={styles.bubbleRow}>
            <View style={userMessageBubbleAlignerStyle}>
              <UserMessageBubble>
                <Text
                  variant="reading"
                  selectable
                  style={{ color: resolveTranscriptPaint(theme, 'user-bubble', 'text').foreground.color }}
                >
                  {props.text}
                </Text>
              </UserMessageBubble>
            </View>
          </View>
        ) : null}
        {/* The column owns its gutters: the record card stands on the header's and the bubble's edges. */}
        <ListPresentationProvider value={presentation} pageInsets="contained">
        {delivered.length > 0 ? (
          <ItemGroup testID="bulk-compose-results-rows">
            {delivered.map((row) => (
              <ResultRow
                key={bulkChangeTargetKey(row.target)}
                row={row}
                compact={props.compact}
                onRetry={props.onRetry}
                onOpenSession={props.onOpenSession}
                busy={props.submitting}
                agentTitles={props.agentTitles}
              />
            ))}
          </ItemGroup>
        ) : null}
        {skipped.length > 0 ? (
          <ItemGroup
            testID="bulk-compose-results-skipped"
            title={t('session.participants.skippedGroupTitle')}
          >
            {skipped.map((row) => (
              <ResultRow
                key={bulkChangeTargetKey(row.target)}
                row={row}
                compact={props.compact}
                onRetry={props.onRetry}
                onOpenSession={props.onOpenSession}
                busy={props.submitting}
                agentTitles={props.agentTitles}
              />
            ))}
          </ItemGroup>
        ) : null}
        </ListPresentationProvider>
        {/* Desktop: the actions close the column. A phone pins them as the page's foot (lab results on phone). */}
        {props.compact ? null : footer}
      </View>
    </ScrollView>
    {props.compact && props.inline ? <View style={styles.inlineFooter}>{footer}</View>
      : props.compact ? <PagePinnedBar testID="bulk-compose-results-foot">{footer}</PagePinnedBar> : null}
    </View>
  );
}

const ResultRow = React.memo(function ResultRow(
  props: Readonly<{
    row: BulkSessionChangeRow;
    compact: boolean;
    busy: boolean;
    onRetry: (target: BulkSessionChangeRow['target']) => void;
    onOpenSession: (href: string) => void;
    agentTitles?: ReadonlyMap<string, string>;
    /** Injected by the group: another row follows this one. */
    showDivider?: boolean;
  }>,
) {
  const sendRequest = props.row.state === 'applying' ? props.row.sendRequest : undefined;
  const operation = useActionOperationByRequestId(sendRequest?.requestId ?? null, props.row.target.serverId, sendRequest?.accountId);
  // A Send's managed-machine operation is the Home's Start for that request.
  const waking = operation?.domainRef?.kind === 'managedMachine' && !isActionOperationTerminal(operation.state);
  const row = React.useMemo((): BulkSessionChangeRow => waking ? { ...props.row, state: 'waking' } : props.row, [props.row, waking]);
  const data = React.useMemo(
    () =>
      buildBulkSessionResultRowData(
        row,
        `bulk:${bulkChangeTargetKey(row.target)}`,
      ),
    [row],
  );
  const { runId, sessionId, serverId, title } = row.target;
  const targetId = runId ?? sessionId;
  const runHref = runId === undefined ? null : buildSessionExecutionRunRouteHref({ sessionId, serverId, runId });
  const destination = runId && runHref ? { name: title ?? runId, href: runHref } : undefined;
  const action =
    data.canRetry ? (
      <RoundButton
        testID={`bulk-compose-retry:${targetId}`}
        size="small"
        display="secondary"
        title={t('common.retry')}
        disabled={props.busy}
        onPress={() => props.onRetry(row.target)}
      />
    ) : row.state === 'approval_pending' ? (
      <RoundButton
        testID={`bulk-compose-review:${targetId}`}
        size="small"
        display="secondary"
        title={t('session.participants.bulk.review')}
        onPress={() => props.onOpenSession('/inbox')}
      />
    ) : null;
  return (
    <View style={styles.rowInset}>
      <SessionAskTargetRow
        testID={`bulk-compose-result:${targetId}`}
        target={data.target}
        destination={destination}
        serverId={row.target.serverId}
        reply="none"
        state={describeBulkRowState(row)}
        reason={describeBulkRowReason(row, props.agentTitles)}
        action={action}
        reserveActionColumn
        compact={props.compact}
        navigate={props.onOpenSession}
        followed={props.showDivider === true}
      />
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
  },
  scroll: {
    alignItems: 'center',
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s32,
    paddingBottom: theme.space.s32,
  },
  inlineScroll: {
    paddingTop: theme.space.s12,
    paddingBottom: theme.space.s8,
  },
  inlineFooter: {
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s12,
  },
  column: {
    width: '100%',
    maxWidth: RESULTS_COLUMN_MAX_WIDTH,
    gap: theme.space.s12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: theme.space.s10,
    rowGap: theme.space.s4,
  },
  headline: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 190,
  },
  bubbleRow: {
    alignSelf: 'stretch',
  },
  rowInset: {
    paddingHorizontal: theme.space.s16,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: theme.space.s4,
  },
}));
