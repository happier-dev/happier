import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierField, HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { WorkflowMachinePresetReviewContext, type WorkflowMachinePresetReview } from '@/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers';
import type { WorkflowRunEndEffect } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { Text } from '@/components/ui/text/Text';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from './workflowEditorDraftStore';

type WorkflowRunEndEffectFieldProps = Parameters<NonNullable<WorkflowMachinePresetReview['renderEndEffect']>>[0];

const TITLE = { delete: 'cloudComputers.runEndDelete', stop: 'cloudComputers.runEndStop', keep: 'cloudComputers.runEndKeep' } as const;

/** What happens to the computer a Run made for itself: one choice, and only the chosen one says what it means. */
function WorkflowRunEndEffectField(props: WorkflowRunEndEffectFieldProps): React.ReactElement {
  const { theme } = useUnistyles();
  const fieldTheme = usePluginUiTheme(theme);
  const label = t('cloudComputers.runEnd');
  const means: Readonly<Record<WorkflowRunEndEffect, string>> = {
    delete: t('cloudComputers.runEndDeleteMeans'),
    stop: props.stopMeans,
    keep: t('cloudComputers.runEndKeepMeans', { costs: props.costs }),
  };
  return (
    <HappierField label={label} theme={fieldTheme} testID="workflow-run-end-effect">
      <HappierRadioChoiceList presentation="rows" theme={fieldTheme} accessibilityLabel={label}
        testIDPrefix="workflow-run-end-effect" value={props.value} disabled={props.disabled} onChange={props.onChange}
        options={props.effects.map(effect => ({
          id: effect,
          title: t(TITLE[effect]),
          ...(effect === props.value ? { detail: (
            <Text variant="meta" accessibilityLiveRegion="polite" style={{ color: theme.colors.text.secondary }}
              testID={`workflow-run-end-effect-means:${effect}`}>{means[effect]}</Text>
          ) } : {}),
        }))} />
    </HappierField>
  );
}

const renderEndEffect: NonNullable<WorkflowMachinePresetReview['renderEndEffect']> = field => <WorkflowRunEndEffectField {...field} />;
const readName = (draft: WorkflowEditorDraft) => draft.name;

/** Around a Workflow's Where: a new computer chosen there is saved under the Workflow's name, with what its Runs leave. */
export function WorkflowMachinePresetReviewProvider(props: Readonly<{ draftStore: WorkflowEditorDraftStore; children: React.ReactNode }>): React.ReactElement {
  const name = useWorkflowEditorSelector(props.draftStore, readName);
  const review = React.useMemo(() => ({ name, renderEndEffect }), [name]);
  return <WorkflowMachinePresetReviewContext.Provider value={review}>{props.children}</WorkflowMachinePresetReviewContext.Provider>;
}
