import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierPressable,
  HAPPIER_PRESS_FEEDBACK_V1,
} from '@happier-dev/plugin-ui/presentation';

import {
  applyWorkflowDefinitionEditsV1,
  setWorkflowDefaultField,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { AutomationV3RuleMaxConcurrentRunsSchema, type AutomationV3RulePriority } from '@happier-dev/protocol/automations/automationApiV3';

import {
  SessionAuthoringControls,
  useSessionAuthoringFieldSummary,
} from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import type {
  SessionAuthoringControlFacts,
  SessionAuthoringFieldId,
} from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { SESSION_COMPOSER_CHIP_FIELDS } from '@/components/sessions/new/sessionComposerChipFields';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FieldValueInsetContext, FieldValueText } from '@/components/ui/forms/FieldValueText';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { findRoleDisplayName, resolveRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { workflowDefaultsChooseAgent } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readSuiteRepairAgentPlace } from '@/sync/domains/workflows/workflowSuiteRepairAgent';
import { t } from '@/text';

import {
  useWorkflowEditorSelector,
  type WorkflowEditorDraftStore,
} from './workflowEditorDraftStore';
import { WorkflowLastRun } from './WorkflowRecentRuns';
import { WorkflowRolesEditor } from './WorkflowRolesEditor';
import { WorkflowObservationFingerprintField } from './WorkflowObservationFingerprintField';
import { WorkflowSuiteSettingsFields } from './WorkflowSuiteSettingsFields';
import { WorkflowTestFilesField } from './WorkflowTestFilesField';
import { useWorkflowSettingsReveal, type WorkflowSettingsReveal } from './workflowSettingsReveal';
import { WORKFLOW_SESSION_FIELD_IDS_BESIDE_ENGINE } from './WorkflowStepInspector';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { describeWorkflowPullRequestChoices } from './useWorkflowPullRequestChoices';

/** What "Who runs it" shows, the Preset included. */
export const WORKFLOW_WHO_SESSION_FIELDS: readonly SessionAuthoringFieldId[] = Object.freeze([...SESSION_COMPOSER_CHIP_FIELDS, 'profileId']);

/** The long tail every step inherits, in the registry's order: every Session field beside the engine that "Who runs it" leaves. */
const MORE_SESSION_FIELDS: readonly SessionAuthoringFieldId[] = Object.freeze(
  WORKFLOW_SESSION_FIELD_IDS_BESIDE_ENGINE.filter((field) => !WORKFLOW_WHO_SESSION_FIELDS.includes(field)),
);

const styles = StyleSheet.create((theme) => ({
  root: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
    paddingTop: theme.space.s8,
    gap: theme.space.s8,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minHeight: theme.space.s24,
  },
  headLabel: {
    ...Typography.variant('label'),
    color: theme.colors.text.secondary,
  },
  headLabelOpen: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
  },
  summary: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    flexShrink: 1,
    marginLeft: 'auto',
    textAlign: 'right',
  },
  body: { gap: theme.space.s4 },
  destination: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    alignSelf: 'flex-start',
  },
  destinationValue: {
    ...Typography.variant('label'),
    color: theme.colors.text.primary,
  },
  rolesSheet: { padding: theme.space.s12 },
  note: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
  dispatchField: { gap: theme.space.s4 },
}));

/**
 * How the workflow's automatic Runs queue for an automation slot: the trigger set's Priority and optional
 * Concurrency limit, read from the trigger draft owner. Absent `onChange` reads them without changing them.
 */
export type WorkflowTriggerDispatchControl = Readonly<{
  priority: AutomationV3RulePriority;
  /** `null`: no cap of its own. */
  maxActiveRuns: number | null;
  onChange?: (next: Readonly<{ priority?: AutomationV3RulePriority; maxActiveRuns?: number | null }>) => void;
}>;

/** `chosen` leaves the queueing defaults out: only a raised priority or a limit is the person's own. */
function formatDispatchSummary(dispatch: WorkflowTriggerDispatchControl, only?: 'chosen'): readonly string[] {
  return [
    ...(dispatch.priority === 'high'
      ? [t('workflows.page.sections.prioritySummaryHigh')]
      : only === 'chosen' ? [] : [t('workflows.page.sections.prioritySummaryNormal')]),
    ...(dispatch.maxActiveRuns !== null
      ? [t('workflows.page.sections.concurrencySummary', { count: dispatch.maxActiveRuns })]
      : only === 'chosen' ? [] : [t('workflows.page.sections.concurrencySummaryNone')]),
  ];
}

const readDefaults = (draft: WorkflowEditorDraft) => draft.defaults;
const readRoles = (draft: WorkflowEditorDraft) => draft.roles;
const readPullRequests = (draft: WorkflowEditorDraft) => draft.purpose === undefined ? undefined : draft.pullRequests;
/** The rows of More settings that read the draft itself, named while they hold a choice (one stable string). */
const readChosenDraftFields = (draft: WorkflowEditorDraft): string => [
  ...(draft.observationFingerprint === undefined ? [] : ['observation']),
  ...(draft.purpose === 'test' && (draft.pathPatterns?.length ?? 0) > 0 ? ['testFiles'] : []),
  ...(draft.purpose === 'suite' && draft.automaticLocatorRepair === false ? ['noRepair'] : []),
  ...(readSuiteRepairAgentPlace(draft) === 'repairs' && workflowDefaultsChooseAgent(draft.defaults) ? ['repairAgent'] : []),
].join(' ');

/** The workflow's Roles by name; only one the workflow doesn't name itself reads the Account's list. */
function useWorkflowRoleNames(roles: WorkflowEditorDraft['roles']): string {
  const catalog = useRoleCatalog(undefined, undefined, (roles ?? []).some((role) => findRoleDisplayName(role.roleId, roles) === null));
  return (roles ?? [])
    .map(({ roleId }) => resolveRoleDisplayName(roleId, roles, { ...catalog, entry: catalog.entries.find((entry) => entry.roleId === roleId) ?? null }))
    .join(', ');
}

/** What the workflow sets in More settings, as its closed line says it: `chosen` without the queueing defaults, `all` with them. */
export function useWorkflowMoreSettingsSummary(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    authoringFacts: SessionAuthoringControlFacts | undefined;
    triggerDispatch?: WorkflowTriggerDispatchControl;
    description?: string;
    inSettingsPanel?: boolean;
  }>,
): Readonly<{ all: string; chosen: readonly string[]; roleNames: string }> {
  const defaults = useWorkflowEditorSelector(props.draftStore, readDefaults);
  const roles = useWorkflowEditorSelector(props.draftStore, readRoles);
  const chosenFields = useWorkflowEditorSelector(props.draftStore, readChosenDraftFields);
  const pullRequests = useWorkflowEditorSelector(props.draftStore, readPullRequests);
  const values = React.useMemo(
    () => resolveWorkflowStepSelectionV1({ defaults, purpose: 'authoring' }).selection,
    [defaults],
  );
  const setFields = React.useMemo(
    () => MORE_SESSION_FIELDS.filter((field) => Object.hasOwn(defaults, field)),
    [defaults],
  );
  const fieldSummary = useSessionAuthoringFieldSummary({
    fields: setFields,
    values,
    namesOthers: true,
    ...(props.authoringFacts === undefined ? {} : { facts: props.authoringFacts }),
  });
  const names = useWorkflowRoleNames(roles);
  const { triggerDispatch } = props;
  const settings = [
    ...fieldSummary,
    ...(names.length === 0 || props.inSettingsPanel === true ? [] : [t('workflows.page.sections.rolesRow') + ': ' + names]),
    ...(chosenFields.includes('observation') ? [t('workflows.page.sections.observationFingerprint')] : []),
    ...(chosenFields.includes('testFiles') ? [t('workflows.page.sections.testFiles')] : []),
    ...describeWorkflowPullRequestChoices(pullRequests),
    ...(chosenFields.includes('noRepair') ? [`${t('workflowSuites.settings.repair')}: ${t('common.off')}`] : []),
    ...(chosenFields.includes('repairAgent') ? [t('workflowSuites.settings.repairAgent')] : []),
    ...(props.description?.trim() && props.inSettingsPanel !== true ? [t('workflows.page.descriptionLabel')] : []),
  ];
  return {
    all: [...(triggerDispatch === undefined ? [] : formatDispatchSummary(triggerDispatch)), ...settings].join(' · '),
    chosen: [...(triggerDispatch === undefined ? [] : formatDispatchSummary(triggerDispatch, 'chosen')), ...settings],
    roleNames: names,
  };
}

/** A closed group of this card: its caret and name, then what is set in it on one line. */
export function WorkflowSettingsFoldHead(
  props: Readonly<{ title: string; summary: string; open: boolean; onToggle: () => void; testID: string }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const { open, summary } = props;
  return (
    <HappierPressable
      testID={`${props.testID}-toggle`}
      accessibilityRole="button"
      accessibilityLabel={props.title}
      {...(open || summary.length === 0 ? {} : { accessibilityHint: summary })}
      expanded={open}
      onPress={props.onToggle}
      style={(state) => [
        styles.head,
        state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
      ]}
    >
      <Icon name={open ? 'caret-down' : 'caret-right'} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
      <Text style={open ? styles.headLabelOpen : styles.headLabel}>{props.title}</Text>
      {open || summary.length === 0 ? null : (
        <Text testID={`${props.testID}-summary`} numberOfLines={1} style={styles.summary}>{summary}</Text>
      )}
    </HappierPressable>
  );
}

/**
 * "More settings" at the foot of How and where it runs (WF-REDESIGN-1116 change e, version C): closed,
 * one line of what the workflow sets beyond the card; open, those Session fields as the same field
 * selects, then Allowed tools, Roles, the description and the last run.
 */
export function WorkflowMoreSettings(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    documentEditable: boolean;
    authoringFacts: SessionAuthoringControlFacts | undefined;
    /** Saved source only; an unsaved draft has no runs. */
    workflowDefinitionId?: string;
    /** Present while the workflow runs automatically and the trigger set is this person's to read. */
    triggerDispatch?: WorkflowTriggerDispatchControl;
    description?: string;
    onChangeDescription?: (next: string) => void;
    /** A press on the Starts card's Roles opens this group and brings Roles into view. */
    reveal?: WorkflowSettingsReveal | null;
    /** In Workflow settings, Roles, the description and the last run stand on tabs of their own. */
    inSettingsPanel?: boolean;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const { reveal } = props;
  React.useEffect(() => {
    if (reveal?.part === 'roles' || reveal?.part === 'suite') setOpen(true);
  }, [reveal]);
  const defaults = useWorkflowEditorSelector(props.draftStore, readDefaults);
  const values = React.useMemo(
    () =>
      resolveWorkflowStepSelectionV1({ defaults, purpose: 'authoring' })
        .selection,
    [defaults],
  );
  const { all: summary, roleNames: names } = useWorkflowMoreSettingsSummary(props);
  const readDraft = props.draftStore.get;
  const { onChange } = props;
  const readOnly = !props.documentEditable;
  const changeField = React.useCallback<
    React.ComponentProps<typeof SessionAuthoringControls>['onChangeField']
  >(
    (field, value) => {
      if (!readOnly)
        onChange(setWorkflowDefaultField(readDraft(), field, value));
    },
    [onChange, readDraft, readOnly],
  );
  const id = `${props.testIDPrefix}-more-settings`;

  return (
    <View style={styles.root} testID={id}>
      <WorkflowSettingsFoldHead title={t(props.inSettingsPanel === true ? 'workflows.page.sections.moreDefaults' : 'workflows.page.sections.moreSettings')} summary={summary}
        open={open} onToggle={() => setOpen((current) => !current)} testID={id} />
      {!open ? null : (
        <View style={styles.body}>
          {props.triggerDispatch === undefined ? null : (
            <WorkflowTriggerDispatchRows dispatch={props.triggerDispatch} testIDPrefix={id} />
          )}
          {/* Each field on the card's label track, named by its canonical title (round 1116b review). */}
          <SessionAuthoringControls
            presentation={readOnly ? 'values' : 'selects'}
            renderFieldRow={renderWorkflowCardFieldRow}
            disabled={readOnly}
            fields={MORE_SESSION_FIELDS}
            values={values}
            // The engine these fields wait on is "Who runs it" or a step's header chip, never this list.
            engineChipBeside
            onChangeField={changeField}
            {...(props.authoringFacts === undefined
              ? {}
              : { facts: props.authoringFacts })}
            testIDPrefix={`${id}-session`}
          />
          {props.inSettingsPanel === true ? null : renderWorkflowCardFieldRow('roles', t('workflows.page.sections.rolesRow'),
            <WorkflowRolesValue draftStore={props.draftStore} names={names} onChange={onChange}
              editable={!readOnly} reveal={reveal} testID={`${id}-roles`} />)}
          <WorkflowObservationFingerprintField draftStore={props.draftStore} onChange={onChange}
            editable={!readOnly} testID={`${id}-observation`} />
          <WorkflowTestFilesField draftStore={props.draftStore} onChange={onChange}
            editable={!readOnly} testID={`${id}-test-files`} />
          <WorkflowSuiteSettingsFields draftStore={props.draftStore} onChange={onChange} authoringFacts={props.authoringFacts}
            editable={!readOnly} reveal={reveal} testIDPrefix={id} />
          {props.inSettingsPanel === true ? null : <>
            {renderWorkflowDescriptionRow({ ...props, testIDPrefix: id })}
            {renderWorkflowLastRunRow({ ...props, testIDPrefix: id })}
          </>}
        </View>
      )}
    </View>
  );
}

/** The workflow's description, edited in place; absent where the host has none. */
export function renderWorkflowDescriptionRow(props: Readonly<{
  description?: string;
  onChangeDescription?: (next: string) => void;
  documentEditable: boolean;
  testIDPrefix: string;
}>): React.ReactNode {
  if (props.description === undefined && props.onChangeDescription === undefined) return null;
  const testID = `${props.testIDPrefix}-description`;
  return renderWorkflowCardFieldRow('description', t('workflows.page.descriptionLabel'),
    !props.documentEditable || props.onChangeDescription === undefined
      ? <FieldValueText testID={testID}>{props.description?.trim() || t('workflows.page.blocks.notSet')}</FieldValueText>
      : <FieldTextInput
        value={props.description ?? ''}
        multiline
        placeholder={t('workflows.page.descriptionPlaceholder')}
        accessibilityLabel={t('workflows.page.descriptionLabel')}
        onChangeText={props.onChangeDescription}
        testID={testID}
      />);
}

/** A saved workflow's last run; an unsaved draft has none. */
export function renderWorkflowLastRunRow(props: Readonly<{ workflowDefinitionId?: string; testIDPrefix: string }>): React.ReactNode {
  return props.workflowDefinitionId === undefined ? null
    : renderWorkflowCardFieldRow('last-run', t('workflows.page.sections.lastRun'),
      <WorkflowLastRun definitionId={props.workflowDefinitionId} testID={`${props.testIDPrefix}-last-run`} />);
}

const PRIORITY_IDS: readonly AutomationV3RulePriority[] = ['normal', 'high'];

/**
 * Priority, Concurrency limit, and Q11 Post a summary (when triggered by an authorized connected source).
 * The limit commits once, when the field is left or submitted; the Protocol owner's schema decides
 * what a limit may be, so a blank field clears it.
 */
function WorkflowTriggerDispatchRows(
  props: Readonly<{ dispatch: WorkflowTriggerDispatchControl; testIDPrefix: string }>,
): React.ReactElement {
  const { dispatch } = props;
  const savedText = dispatch.maxActiveRuns === null ? '' : String(dispatch.maxActiveRuns);
  // An edit in progress belongs to the value it started from; Undo or a saved change replaces it.
  const [edit, setEdit] = React.useState<Readonly<{ base: number | null; text: string }> | null>(null);
  const text = edit !== null && edit.base === dispatch.maxActiveRuns ? edit.text : savedText;
  const trimmed = text.trim();
  const parsed = trimmed === '' ? null : /^\d+$/.test(trimmed)
    ? AutomationV3RuleMaxConcurrentRunsSchema.safeParse(Number(trimmed)) : null;
  const invalid = trimmed !== '' && parsed?.success !== true;
  const tabs = React.useMemo(
    () => PRIORITY_IDS.map((id) => ({
      id,
      label: id === 'high' ? t('workflows.page.sections.priorityHigh') : t('workflows.page.sections.priorityNormal'),
    })),
    [],
  );
  const commit = () => {
    if (invalid || dispatch.onChange === undefined) return;
    const next = parsed?.success === true ? parsed.data : null;
    setEdit(null);
    if (next !== dispatch.maxActiveRuns) dispatch.onChange({ maxActiveRuns: next });
  };
  const id = `${props.testIDPrefix}-dispatch`;
  return (
    <>
      {renderWorkflowCardFieldRow('priority', t('workflows.page.sections.priorityRow'), dispatch.onChange === undefined ? (
        <FieldValueText testID={`${id}-priority-readonly`}>
          {dispatch.priority === 'high' ? t('workflows.page.sections.priorityHigh') : t('workflows.page.sections.priorityNormal')}
        </FieldValueText>
      ) : (
        <View style={styles.dispatchField}>
          <SegmentedTabBar<AutomationV3RulePriority>
            tabs={tabs}
            activeTabId={dispatch.priority}
            onSelectTab={(next) => { if (next !== dispatch.priority) dispatch.onChange?.({ priority: next }); }}
            segmentSizing="content"
            accessibilityLabel={t('workflows.page.sections.priorityRow')}
            role="radiogroup"
            testIDPrefix={`${id}-priority`}
          />
          <Text style={styles.note}>{t('workflows.page.sections.priorityNote')}</Text>
        </View>
      ))}
      {renderWorkflowCardFieldRow('concurrency', t('workflows.page.sections.concurrencyRow'), dispatch.onChange === undefined ? (
        <FieldValueText testID={`${id}-concurrency`}>{savedText || t('workflows.page.sections.concurrencyNoLimit')}</FieldValueText>
      ) : (
        <View style={styles.dispatchField}>
          <FieldTextInput
            value={text}
            placeholder={t('workflows.page.sections.concurrencyNoLimit')}
            accessibilityLabel={t('workflows.page.sections.concurrencyRow')}
            keyboardType="number-pad"
            inputMode="numeric"
            returnKeyType="done"
            error={invalid ? t('workflows.page.sections.concurrencyInvalid') : null}
            onChangeText={(next) => setEdit({ base: dispatch.maxActiveRuns, text: next })}
            onBlur={commit}
            onSubmitEditing={commit}
            testID={`${id}-concurrency`}
          />
          <Text style={styles.note}>{t('workflows.page.sections.concurrencyNote')}</Text>
        </View>
      ))}
    </>
  );
}

/** Roles as a value and a chevron: the roles editor opens anchored to it. */
function WorkflowRolesValue(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    names: string;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    reveal: WorkflowSettingsReveal | null | undefined;
    testID: string;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
  useWorkflowSettingsReveal(anchorRef, 'roles', props.reveal);
  const valueInset = React.useContext(FieldValueInsetContext);
  return (
    <>
      <View
        ref={anchorRef}
        testID={`${props.testID}-row`}
        collapsable={false}
        // Level with its name, as every other value on the card.
        style={{ alignSelf: 'flex-start', paddingVertical: valueInset }}
      >
        <HappierPressable
          testID={props.testID}
          accessibilityRole="button"
          accessibilityLabel={`${t('workflows.page.sections.rolesRow')}: ${props.names || t('workflows.page.inspector.none')}`}
          hasPopup="dialog"
          expanded={open}
          onPress={() => setOpen((current) => !current)}
          style={(state) => [
            styles.destination,
            state.pressed
              ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle }
              : null,
            focusRingStyle({
              focused: state.focused,
              color: theme.colors.border.focus,
            }),
          ]}
        >
          <Text style={styles.destinationValue}>
            {props.names || t('workflows.page.inspector.none')}
          </Text>
          <Icon
            name="caret-right"
            size={ICON_SIZE.xs}
            color={theme.colors.text.secondary}
          />
        </HappierPressable>
      </View>
      {open ? (
        <Popover
          open
          anchorRef={anchorRef}
          boundaryRef={null}
          placement="auto-vertical"
          phonePresentation="sheet"
          sheetHeader="none"
          accessibilityLabel={t('workflows.page.sections.rolesTitle')}
          edgePadding={{ horizontal: 12, vertical: 12 }}
          portal={{
            web: { target: 'body' },
            native: true,
            matchAnchorWidth: false,
          }}
          maxWidthCap={420}
          onRequestClose={() => setOpen(false)}
        >
          {({ maxHeight, maxWidth }) => (
            <FloatingOverlay
              maxHeight={maxHeight}
              surfaceChrome="theme"
              containerStyle={{ width: Math.min(maxWidth, 420) }}
            >
              <View style={styles.rolesSheet}>
                <WorkflowRolesEditorHost
                  draftStore={props.draftStore}
                  onChange={props.onChange}
                  editable={props.editable}
                  prefix={props.testID}
                />
              </View>
            </FloatingOverlay>
          )}
        </Popover>
      ) : null}
    </>
  );
}

/** Mounted only while roles are on screen (the popover, Workflow settings' Roles tab): the editor reads the whole draft it edits. */
export function WorkflowRolesEditorHost(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    prefix: string;
  }>,
): React.ReactElement {
  const draft = useWorkflowEditorSelector(
    props.draftStore,
    (current) => current,
  );
  return (
    <WorkflowRolesEditor
      draft={draft}
      editable={props.editable}
      prefix={props.prefix}
      onEdit={(ops) => {
        if (!props.editable) return;
        const result = applyWorkflowDefinitionEditsV1(
          props.draftStore.get(),
          ops,
        );
        if (result.ok) props.onChange(result.draft);
      }}
    />
  );
}
