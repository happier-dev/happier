import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE, SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { readSessionAgentCloudPresentation } from '@/agents/registry/agentCloudDeclarationPresentation';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';

import type { TranscriptMarker } from '@/components/sessions/chatListItems';
import { formatActiveStepElapsed } from '@/components/projects/deployments/DeploymentStepStrip';
import { ManagedRunReadyLine } from '@/components/sessions/pending/ManagedRunTranscriptSurface';
import { presentSessionRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { TranscriptFailureNotice } from '@/components/sessions/transcript/events/TranscriptEventRow';
import { TurnFailureRecovery } from '@/components/sessions/transcript/events/TurnFailureRecovery';
import { formatTranscriptNavigationDuration } from '@/components/sessions/transcript/navigation/transcriptNavigationTimeFormat';
import { TranscriptSeparatorRow } from '@/components/sessions/transcript/separators/TranscriptSeparatorRow';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { AnswerResults } from './AnswerResultsRow';
import { TranscriptQuietLine, TranscriptQuietLineName } from './TranscriptQuietLine';

/**
 * Quiet transcript furniture between rows (ideas-1118-shell scene 2): the centred "New" divider at the read
 * cursor, a cut-off answer's failure notice, or a settled turn's "Worked for 1m 12s" / "Stopped after 40s" in the reply column. The duration line
 * is meta, not a heading: tertiary ink, tabular figures, the same length format as the Navigate pane.
 */
export const TranscriptMarkerRow = React.memo(function TranscriptMarkerRow(
  props: Readonly<{ marker: TranscriptMarker }>,
) {
  const columnStyle = useLayoutMaxWidthStyle();
  const { marker } = props;
  if (marker.type === 'new') {
    return (
      <View style={[styles.column, columnStyle]}>
        <TranscriptSeparatorRow
          testID="transcript-new-divider"
          title={t('session.transcriptTurnEnd.newDivider')}
          accessibilityLabel={t('session.transcriptTurnEnd.newDividerA11y')}
          chipChrome="minimal"
          tone="unread"
          padding="none"
          containerStyle={styles.newDivider}
        />
      </View>
    );
  }
  if (marker.type === 'machine-ready') {
    return (
      <View style={[styles.column, columnStyle]}>
        <ManagedRunReadyLine text={t('managedMachines.creation.readyIn', {
          name: marker.machineName,
          time: formatActiveStepElapsed(marker.durationMs),
        })} />
      </View>
    );
  }
  if (marker.type === 'screen-changed') {
    return (
      <View style={[styles.column, columnStyle]}>
        <View style={styles.quietLine}>
          <TranscriptQuietLine testID="transcript-screen-changed" icon="desktop">
            {t('session.transcriptLines.screenChanged')}{' · '}
            <TranscriptQuietLineName>{marker.from}</TranscriptQuietLineName>
            {' → '}
            <TranscriptQuietLineName>{marker.to}</TranscriptQuietLineName>
          </TranscriptQuietLine>
        </View>
      </View>
    );
  }
  if (marker.type === 'turn-cut-off') {
    return (
      <View style={[styles.column, columnStyle]}>
        {marker.issue.code === SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE
          || marker.issue.code === SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE
          ? <CloudAnswerNotice issue={marker.issue} />
          : <CutOffAnswerNotice issue={marker.issue} />}
      </View>
    );
  }
  if (marker.type === 'results') {
    return (
      <View style={[styles.column, columnStyle]}>
        <View style={styles.results}><AnswerResults results={marker.results} newest={marker.newest} /></View>
      </View>
    );
  }
  const duration = formatTranscriptNavigationDuration(marker.durationMs);
  if (duration === null) return null;
  const text =
    marker.outcome === 'worked' || marker.outcome === 'limited'
      ? t('session.transcriptTurnEnd.workedFor', { duration })
      : marker.outcome === 'failed'
        ? t('session.transcriptTurnEnd.failedAfter', { duration })
        : t('session.transcriptTurnEnd.stoppedAfter', { duration });
  return (
    <View style={[styles.column, columnStyle]}>
      <Text
        testID="transcript-turn-duration"
        style={[styles.duration, marker.joinsChanges ? styles.durationAboveChanges : styles.durationClosingTurn]}
        accessibilityRole="text"
        numberOfLines={1}
      >
        {text}
      </Text>
    </View>
  );
});

/** The failure notice and recovery every failed turn has; this turn's host could not write the row that carries them. */
function CutOffAnswerNotice({ issue }: Readonly<{ issue: SessionRuntimeIssueV1 }>) {
  const { serverId, sessionId } = useSessionTranscriptSource();
  return (
    <TranscriptFailureNotice
      text={presentSessionRuntimeIssue(issue).summary ?? ''}
      issue={issue}
      recovery={<TurnFailureRecovery issue={issue} address={normalizeSessionAddress(serverId, sessionId)} />}
    />
  );
}

function CloudAnswerNotice({ issue }: Readonly<{ issue: SessionRuntimeIssueV1 }>) {
  const source = useSessionTranscriptSource();
  const accountLifetime = useSessionViewerSourceAccountLifetime();
  const metadata = source.useMetadata();
  const navigation = source.kind === 'app'
    ? readSessionAgentCloudPresentation(metadata, accountLifetime?.scope).header?.navigation
    : undefined;
  return <TranscriptFailureNotice
    text={presentSessionRuntimeIssue(issue).summary ?? ''}
    issue={issue}
    tone="warning"
    vendorLink={navigation ? { ...navigation, serverId: source.serverId ?? undefined } : undefined}
  />;
}

const styles = StyleSheet.create((theme) => ({
  // The reply column every message row uses: the full row up to the layout's max width, centred.
  column: {
    width: '100%',
    alignSelf: 'center',
    minWidth: 0,
  },
  newDivider: {
    marginHorizontal: theme.space.s16,
    paddingTop: theme.space.s8,
    paddingBottom: theme.space.s16,
  },
  quietLine: {
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s16,
  },
  // The sheet keeps its own space above.
  results: {
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s16,
  },
  // Sits in the turn's reply column; the space after it closes the turn (or meets its changes card).
  duration: {
    ...Typography.variant('meta'),
    ...Typography.tabular(),
    color: theme.colors.text.tertiary,
    marginHorizontal: theme.space.s16,
  },
  // The line closes its turn: the space below it is larger than the message band above it, so it reads as
  // the end of this turn rather than the start of the next.
  durationClosingTurn: {
    paddingBottom: theme.space.s24,
  },
  // Directly above its turn's changes card, as one turn-end block.
  durationAboveChanges: {
    paddingBottom: theme.space.s8,
  },
}));
