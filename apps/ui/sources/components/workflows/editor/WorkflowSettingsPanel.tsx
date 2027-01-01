import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { DefaultBackButton } from '@/components/navigation/Header';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FieldValueInsetContext, FieldValueText } from '@/components/ui/forms/FieldValueText';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { useWorkflowEditorSelector } from './workflowEditorDraftStore';
import { WorkflowDocumentGridContext } from './workflowEditorStyles';
import { WorkflowHowAndWhereCard, WorkflowInputsGroup } from './WorkflowHowAndWhereCard';
import { WorkflowKindCard } from './WorkflowKindCard';
import { renderWorkflowDescriptionRow, renderWorkflowLastRunRow, WorkflowRolesEditorHost } from './WorkflowMoreSettings';
import { WorkflowResultFoot } from './WorkflowResultFoot';
import { WORKFLOW_SETTINGS_PART_TAB, WORKFLOW_SETTINGS_TAB_IDS, type WorkflowSettingsReveal, type WorkflowSettingsTabId } from './workflowSettingsReveal';
import { WORKFLOW_STACKED_LABEL_TRACK, WorkflowKindCardLabelTrack } from './WorkflowStepDataEditor';

/** A link as a row's value: level with the row's name, as its other values are. */
function SettingsLinkValue(props: Readonly<{ label: string; onPress: () => void; testID: string }>): React.ReactElement {
  return (
    <View style={{ alignItems: 'flex-start', paddingVertical: React.useContext(FieldValueInsetContext) }}>
      <TextLinkButton presentation="inline" size="label" {...props} />
    </View>
  );
}

const readName = (draft: WorkflowEditorDraft) => draft.name;

/**
 * Workflow settings (lab `io-wfset`): Inputs, Defaults, Roles and Details, one tab at a time. Beside the editor
 * it is a pane; without room for one it is a page of its own, as a step is. A tab once opened stays mounted, so
 * what is half typed in it is still there after a look at another.
 */
export function WorkflowSettingsPanel(props: Readonly<{
  presentation: 'pane' | 'page';
  /** How and where the workflow runs, in the card's own words and writers. */
  settings: Omit<React.ComponentProps<typeof WorkflowHowAndWhereCard>,
    'expanded' | 'onExpandedChange' | 'whereStaysOpen' | 'flat' | 'gutter' | 'reveal' | 'testIDPrefix'>;
  /** What a press elsewhere asked for; it opens that part's tab. */
  reveal: WorkflowSettingsReveal | null;
  /** Why Run now still needs something from the Defaults. */
  defaultsNotice?: React.ReactNode;
  onRename: (name: string) => void;
  onCommitName?: () => void;
  /** This saved workflow's own Runs. */
  onOpenRuns?: () => void;
  onClose: () => void;
  /** On a phone each row's label stands above its value. */
  stackedLabels: boolean;
  /** Where the editor's own band ends, when the page opens under it. */
  topInsetPx?: number;
  testIDPrefix: string;
}>): React.ReactElement {
  const { settings, reveal, testIDPrefix: id } = props;
  const { theme } = useUnistyles();
  const page = props.presentation === 'page';
  const editable = settings.documentEditable;
  const name = useWorkflowEditorSelector(settings.draftStore, readName);
  const statusBarInset = useChromeSafeAreaInsets().top;
  const chromeClearance = useFloatingChromeClearance();
  const initialTab: WorkflowSettingsTabId = reveal === null ? 'inputs' : WORKFLOW_SETTINGS_PART_TAB[reveal.part];
  const [tab, setTab] = React.useState(initialTab);
  const [opened, setOpened] = React.useState<readonly WorkflowSettingsTabId[]>([initialTab]);
  const [shownReveal, setShownReveal] = React.useState(reveal);
  const selectTab = (next: WorkflowSettingsTabId) => {
    setTab(next);
    setOpened((current) => current.includes(next) ? current : [...current, next]);
  };
  // In the same render as the request, so the part is on screen when it is scrolled to.
  if (reveal !== shownReveal) {
    setShownReveal(reveal);
    if (reveal !== null) selectTab(WORKFLOW_SETTINGS_PART_TAB[reveal.part]);
  }
  useEscapeLayer({
    enabled: page,
    priority: ESCAPE_LAYER_PRIORITIES.overlay,
    onEscape: () => { props.onClose(); return true; },
  });

  const tabs = [
    { id: 'inputs', label: t('workflows.canvas.inputs') },
    { id: 'defaults', label: t('workflows.canvas.defaults') },
    { id: 'roles', label: t('workflows.canvas.roles') },
    { id: 'details', label: t('common.details') },
  ] as const;
  const readTab = (tabId: WorkflowSettingsTabId): React.ReactNode => {
    switch (tabId) {
      case 'inputs':
        return <View style={styles.inset}><WorkflowInputsGroup draftStore={settings.draftStore} onChange={settings.onChange}
          editable={editable} presentation="cards" testIDPrefix={id} /></View>;
      case 'defaults':
        return <>
          {props.defaultsNotice == null ? null : <View style={styles.inset}>{props.defaultsNotice}</View>}
          <WorkflowHowAndWhereCard {...settings} gutter={false} flat reveal={reveal} testIDPrefix={id} />
        </>;
      case 'roles':
        return <View style={styles.inset}><WorkflowRolesEditorHost draftStore={settings.draftStore} onChange={settings.onChange}
          editable={editable} prefix={`${id}-roles`} /></View>;
      case 'details':
        return (
          <WorkflowKindCard testID={`${id}-details`} title={t('common.details')} flat header={false}>
            {renderWorkflowCardFieldRow('name', t('workflows.inputs.nameColumn'), editable ? (
              <FieldTextInput testID={`${id}-details-name`} value={name} accessibilityLabel={t('workflows.page.nameLabel')}
                placeholder={t('workflows.page.untitled')} onChangeText={props.onRename}
                {...(props.onCommitName === undefined ? {} : { onBlur: props.onCommitName })} />
            ) : <FieldValueText testID={`${id}-details-name`}>{name || t('workflows.page.untitled')}</FieldValueText>)}
            {renderWorkflowDescriptionRow({ ...settings, testIDPrefix: `${id}-details` })}
            <WorkflowResultFoot draftStore={settings.draftStore} onChange={settings.onChange} editable={editable}
              presentation="settings" reveal={reveal} testIDPrefix={id} />
            {renderWorkflowLastRunRow({ ...settings, testIDPrefix: `${id}-details` })}
            {props.onOpenRuns === undefined ? null
              : renderWorkflowCardFieldRow('runs', t('workflows.page.inspector.recentRuns'),
                <SettingsLinkValue label={t('workflows.destination.allRuns')} onPress={props.onOpenRuns} testID={`${id}-details-runs`} />)}
          </WorkflowKindCard>
        );
    }
  };

  const panel = <>
    {page ? (
      <View style={[styles.backLine, { paddingTop: theme.space.s8 + (props.topInsetPx ? 0 : statusBarInset) }]}>
        <DefaultBackButton label={name.length > 0 ? name : t('workflows.page.untitled')} tintColor={theme.colors.text.primary}
          onPress={props.onClose} testID={`${id}-header.back`} />
      </View>
    ) : null}
    <PaneHeader testID={`${id}-header`} title={t('workflows.run.stepIo.workflowSettings')}
      subtitle={editable ? t('workflows.page.settingsSubtitle') : t('session.sharing.viewOnly')}
      leading={<Icon name="sliders-horizontal" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
      {...(page ? {} : { onClose: props.onClose })} />
    <View style={styles.tabs}>
      <SegmentedTabBar<WorkflowSettingsTabId>
        tabs={tabs}
        activeTabId={tab}
        onSelectTab={selectTab}
        accessibilityLabel={t('workflows.run.stepIo.workflowSettings')}
        testIDPrefix={`${id}-tabs`}
      />
    </View>
    <WorkflowDocumentGridContext.Provider value="compact">
      <WorkflowKindCardLabelTrack.Provider value={props.stackedLabels ? WORKFLOW_STACKED_LABEL_TRACK : null}>
        {WORKFLOW_SETTINGS_TAB_IDS.map((tabId) => !opened.includes(tabId) ? null : (
          <View key={tabId} testID={`${id}-tab-${tabId}`} style={tabId === tab ? styles.fill : styles.hidden}
            {...(tabId === tab ? {} : {
              accessibilityElementsHidden: true,
              importantForAccessibility: 'no-hide-descendants' as const,
              pointerEvents: 'none' as const,
            })}>
            <ItemList containerStyle={[styles.list, page && chromeClearance > 0 ? { paddingBottom: chromeClearance } : null]}>
              {readTab(tabId)}
            </ItemList>
          </View>
        ))}
      </WorkflowKindCardLabelTrack.Provider>
    </WorkflowDocumentGridContext.Provider>
  </>;
  return page ? <View testID={id} style={[styles.page, props.topInsetPx ? { top: props.topInsetPx } : null]}>{panel}</View> : panel;
}

const styles = StyleSheet.create((theme) => ({
  page: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 10, backgroundColor: theme.colors.surface.base },
  backLine: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space.s12 },
  tabs: {
    paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx,
    paddingVertical: theme.space.s8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  fill: { flex: 1, minHeight: 0 },
  hidden: { display: 'none' },
  // The panel's text edge, shared with its header: the flat card keeps its own padding, so the list gives the rest.
  list: { paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx - HAPPIER_PAGE_METRICS.cardPaddingPx },
  inset: { paddingHorizontal: HAPPIER_PAGE_METRICS.cardPaddingPx, paddingTop: theme.space.s8 },
}));
