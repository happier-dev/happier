import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { t } from '@/text';

import { WorkflowReviewValue } from './WorkflowReviewCard';
import {
  readWorkflowRunReportDecision,
  type WorkflowRunReport,
} from './workflowRunReport';

type ReportFormat = 'fields' | 'json';

/**
 * A finished Run's Report (Plan D `UD4`, lab `journeys › control › Finished`): the workflow's authored final
 * output, read in the person's terms right under the outcome. Markdown reads as formatted text and structured
 * values as their named fields (both through the result reading owner, `WorkflowReviewValue`); a Decision is
 * its chosen value with the reason the step gave, when it gave one. **Raw JSON** shows the value as stored and **Copy** copies it. A Run whose report is a
 * Review keeps `WorkflowRunReview` in this place instead; the host decides which one draws.
 */
export function WorkflowRunReportCard(
  props: Readonly<{
    report: WorkflowRunReport;
    /** The reported reference in the person's words ("Draft release notes · Sections"). */
    referenceLabel: string | null;
    testIDPrefix: string;
    style?: StyleProp<ViewStyle>;
  }>,
): React.ReactElement {
  const [format, setFormat] = React.useState<ReportFormat>('fields');
  const writeClipboard = useClipboardWrite();
  const { value, contract } = props.report;
  const prefix = props.testIDPrefix;
  const raw =
    typeof value === 'string' && contract?.kind !== 'json'
      ? value
      : JSON.stringify(value, null, 2);
  const decision = readWorkflowRunReportDecision(props.report);
  // A Decision or a plain answer has no second reading: only a structured value offers its stored form.
  const structured =
    decision === null && typeof value === 'object' && value !== null;
  const action = (
    <View style={styles.actions}>
      {structured ? (
        <SegmentedTabBar<ReportFormat>
          compact
          testIDPrefix={`${prefix}-format`}
          tabs={[
            { id: 'fields', label: t('workflows.run.report.fields') },
            { id: 'json', label: t('workflows.run.report.rawJson') },
          ]}
          activeTabId={format}
          onSelectTab={setFormat}
        />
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
    </View>
  );
  return (
    <View
      testID={prefix}
      style={props.style}
      accessibilityLabel={t('workflows.run.report.title')}
    >
      <ListPresentationProvider value="page">
        <ItemGroup
          title={t('workflows.run.report.title')}
          {...(props.referenceLabel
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
          ) : structured && format === 'json' ? (
            <SectionContentRow>
              <Text selectable testID={`${prefix}-raw`} style={styles.raw}>
                {raw}
              </Text>
            </SectionContentRow>
          ) : (
            <WorkflowReviewValue
              value={value}
              contract={contract}
              testIDPrefix={`${prefix}-fields`}
            />
          )}
        </ItemGroup>
      </ListPresentationProvider>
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
