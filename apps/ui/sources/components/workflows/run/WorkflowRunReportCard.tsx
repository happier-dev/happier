import { readWorkflowReturnedResultTextV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import * as React from 'react';
import { WorkflowReadingV1Schema } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { namesReturnedFile, readReturnedLines } from '@/components/results/returnedLines';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import type { WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';

import { ExperimentStart } from './ExperimentStart';
import { WorkflowReviewValue } from './WorkflowReviewCard';
import { useWorkflowRunResults, type WorkflowRunResultsAddress } from './WorkflowRunCameBack';
import { readWorkflowAnswerRounds } from './WorkflowRoundAnswers';
import {
  readWorkflowRunReportDecision,
  type WorkflowRunReport,
} from './workflowRunReport';

const NO_RESULTS: WorkflowRunResultsAddress = Object.freeze({ serverId: '', runId: '', enabled: false });

/**
 * A finished Run's Report (Plan D `UD4`, lab `journeys › control › Finished`): the workflow's authored final
 * output, read in the person's terms right under the outcome. Markdown reads as formatted text and structured
 * values as their named fields (both through the result reading owner, `WorkflowReviewValue`); a Decision is
 * its chosen value with the reason the step gave, when it gave one. The answers of a round are headed as answers.
 * **Raw JSON** in ⋯ shows the value as stored and **Copy** copies it. A Run whose report is a
 * Review keeps `WorkflowRunReview` in this place instead; the host decides which one draws.
 */
export function WorkflowRunReportCard(
  props: Readonly<{
    report: WorkflowRunReport;
    /** The reported reference in the person's words ("Draft release notes · Sections"). */
    referenceLabel: string | null;
    testIDPrefix: string;
    /** Wide, the page's column owns the edges; a phone gives a group the page's own. */
    phone: boolean;
    /** Where the Run ran: a measured result can be improved from there. Without it the number only stands here. */
    improve?: Readonly<{ serverId: string | null; target?: WorkflowAuthoringTarget }>;
    /** The page shows this Run's results itself, so the report doesn't name them again. */
    results?: WorkflowRunResultsAddress;
    style?: StyleProp<ViewStyle>;
  }>,
): React.ReactElement {
  const [showsRaw, setShowsRaw] = React.useState(false);
  const [improving, setImproving] = React.useState(false);
  const writeClipboard = useClipboardWrite();
  const reportText = readWorkflowReturnedResultTextV1(props.report.value);
  const value = reportText ?? props.report.value;
  const contract = reportText !== null && typeof props.report.value !== 'string' ? undefined : props.report.contract;
  const prefix = props.testIDPrefix;
  const namesFiles = typeof value === 'string' && namesReturnedFile(value);
  const { rows: results } = useWorkflowRunResults(namesFiles && props.results ? props.results : NO_RESULTS);
  const shownValue = React.useMemo(
    () => typeof value === 'string' && namesFiles ? readReturnedLines(value, new Set(results.map(({ key }) => key))) : reportText === null ? props.report.shown ?? value : value,
    [namesFiles, props.report.shown, reportText, results, value],
  );
  const measured = React.useMemo(() => {
    const reading = WorkflowReadingV1Schema.safeParse(value).data;
    return reading?.kind === 'value' ? { objective: `${reading.subject}: ${reading.measure}`, now: { value: reading.value, unit: reading.unit } } : null;
  }, [value]);
  const raw =
    typeof value === 'string' && contract?.kind !== 'json'
      ? value
      : JSON.stringify(value, null, 2);
  const decision = readWorkflowRunReportDecision(props.report);
  // A Decision or a plain answer has no second reading: only a structured value offers its stored form.
  const structured =
    decision === null && typeof value === 'object' && value !== null;
  const isAnswers = React.useMemo(
    () => structured && contract === undefined && readWorkflowAnswerRounds(value) !== null,
    [contract, structured, value],
  );
  const title = t(isAnswers ? 'workflows.run.report.answers' : 'workflows.run.report.title');
  const action = (
    <View style={styles.actions}>
      {measured && props.improve ? (
        <RoundButton testID={`${prefix}-improve`} size="small" display="secondary" title={t('experiments.improve')} onPress={() => setImproving(true)} />
      ) : null}
      <IconButton
        testID={`${prefix}-copy`}
        variant="plain"
        iconName="copy"
        accessibilityLabel={t('workflows.run.report.copy')}
        tooltip={t('workflows.run.report.copy')}
        onPress={() => {
          void writeClipboard(raw);
        }}
      />
      {structured ? (
        <PageHeaderMenu
          triggerTestID={`${prefix}-menu`}
          actions={[
            {
              id: 'raw-json',
              testID: `${prefix}-raw-json`,
              title: t('workflows.run.report.rawJson'),
              checked: showsRaw,
              onSelect: () => setShowsRaw((shown) => !shown),
            },
          ]}
        />
      ) : null}
    </View>
  );
  return (
    <View
      testID={prefix}
      style={props.style}
      accessibilityLabel={title}
    >
      <ListPresentationProvider value="page" pageInsets={props.phone ? 'standard' : 'contained'}>
        <ItemGroup
          title={title}
          constrainToContentWidth={false}
          {...(props.referenceLabel && !isAnswers
            ? { description: props.referenceLabel }
            : {})}
          action={action}
        >
          {decision !== null ? (
            <SectionContentRow>
              <View style={styles.decision}>
                <View style={styles.decisionChoice}>
                  <StatusPill
                    testID={`${prefix}-decision`}
                    variant="neutral"
                    label={decision.value}
                  />
                </View>
                {decision.reason !== null ? (
                  <Text
                    selectable
                    testID={`${prefix}-decision-reason`}
                    style={styles.decisionReason}
                  >
                    {decision.reason}
                  </Text>
                ) : null}
              </View>
            </SectionContentRow>
          ) : structured && showsRaw ? (
            <SectionContentRow>
              <Text selectable testID={`${prefix}-raw`} style={styles.raw}>
                {raw}
              </Text>
            </SectionContentRow>
          ) : (
            <WorkflowReviewValue
              value={shownValue}
              contract={contract}
              testIDPrefix={`${prefix}-fields`}
            />
          )}
        </ItemGroup>
      </ListPresentationProvider>
      {improving && measured && props.improve ? (
        <ExperimentStart {...props.improve} known={measured} onClose={() => setImproving(false)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  decision: {
    gap: theme.space.s8,
  },
  decisionChoice: {
    flexDirection: 'row',
  },
  decisionReason: {
    ...Typography.variant('body', 'regular'),
    color: theme.colors.text.secondary,
  },
  raw: {
    ...Typography.variant('label', 'regular'),
    ...Typography.mono(),
    color: theme.colors.text.primary,
  },
}));
