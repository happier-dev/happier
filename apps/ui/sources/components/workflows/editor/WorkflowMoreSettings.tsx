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
import { SESSION_COMPOSER_CHIP_FIELDS } from '@/components/sessions/new/sessionComposerChipFields';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Switch } from '@/components/ui/forms/Switch';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { findRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import {
  useWorkflowEditorSelector,
  type WorkflowEditorDraftStore,
} from './workflowEditorDraftStore';
import { WorkflowLastRun } from './WorkflowRecentRuns';
import { WorkflowRolesEditor } from './WorkflowRolesEditor';
import { WorkflowObservationFingerprintField } from './WorkflowObservationFingerprintField';
import { useWorkflowSettingsReveal, type WorkflowSettingsReveal } from './workflowSettingsReveal';
import { WORKFLOW_SESSION_FIELD_IDS_BESIDE_ENGINE } from './WorkflowStepInspector';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';

/**
 * The long tail every step inherits, in the registry's order: every Session field beside the engine
 * except the four "Who runs it" shows.
 */
const MORE_SESSION_FIELDS: readonly SessionAuthoringFieldId[] = Object.freeze(
  WORKFLOW_SESSION_FIELD_IDS_BESIDE_ENGINE.filter((field) => !SESSION_COMPOSER_CHIP_FIELDS.includes(field)),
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
  rolesSheet: { paddingVertical: theme.space.s8 },
  note: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
  readOnlyValue: {
    ...Typography.variant('label'),
    color: theme.colors.text.primary,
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
  /**
   * Q11: present ONLY when the workflow has an authorized connected source trigger
   * (GitHub issue/PR). Omitted on pure internal Task / schedule / session triggers.
   */
  postSummaryToSource?: boolean;
  onChange?: (next: Readonly<{ priority?: AutomationV3RulePriority; maxActiveRuns?: number | null; postSummaryToSource?: boolean }>) => void;
}>;

function formatDispatchSummary(dispatch: WorkflowTriggerDispatchControl): readonly string[] {
  return [
    dispatch.priority === 'high'
      ? t('workflows.page.sections.prioritySummaryHigh')
      : t('workflows.page.sections.prioritySummaryNormal'),
    dispatch.maxActiveRuns === null
      ? t('workflows.page.sections.concurrencySummaryNone')
      : t('workflows.page.sections.concurrencySummary', { count: dispatch.maxActiveRuns }),
    ...(dispatch.postSummaryToSource === true ? [t('workflows.page.sections.postSummarySummaryOn')] : []),
  ];
}

const readDefaults = (draft: WorkflowEditorDraft) => draft.defaults;
const readRoles = (draft: WorkflowEditorDraft) => draft.roles;

function roleNames(roles: WorkflowEditorDraft['roles']): string {
  return (roles ?? [])
    .map((role) => findRoleDisplayName(role.roleId, roles) ?? role.roleId)
    .join(', ');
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
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const { reveal } = props;
  React.useEffect(() => {
    if (reveal?.part === 'roles') setOpen(true);
  }, [reveal]);
  const defaults = useWorkflowEditorSelector(props.draftStore, readDefaults);
  const roles = useWorkflowEditorSelector(props.draftStore, readRoles);
  const values = React.useMemo(
    () =>
      resolveWorkflowStepSelectionV1({ defaults, purpose: 'authoring' })
        .selection,
    [defaults],
  );
  const setFields = React.useMemo(
    () => MORE_SESSION_FIELDS.filter((field) => Object.hasOwn(defaults, field)),
    [defaults],
  );
  const fieldSummary = useSessionAuthoringFieldSummary({
    fields: setFields,
    values,
    ...(props.authoringFacts === undefined
      ? {}
      : { facts: props.authoringFacts }),
  });
  const names = roleNames(roles);
  const summary = [
    ...(props.triggerDispatch === undefined ? [] : formatDispatchSummary(props.triggerDispatch)),
    ...fieldSummary,
    ...(names.length === 0
      ? []
      : [t('workflows.page.sections.rolesRow') + ': ' + names]),
  ].join(' · ');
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
      <HappierPressable
        testID={`${id}-toggle`}
        accessibilityRole="button"
        accessibilityLabel={t('workflows.page.sections.moreSettings')}
        expanded={open}
        onPress={() => setOpen((current) => !current)}
        style={(state) => [
          styles.head,
          state.pressed
            ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle }
            : null,
          focusRingStyle({
            focused: state.focused,
            color: theme.colors.border.focus,
          }),
        ]}
      >
        <Icon
          name={open ? 'caret-down' : 'caret-right'}
          size={ICON_SIZE.xs}
          color={theme.colors.text.secondary}
        />
        <Text style={open ? styles.headLabelOpen : styles.headLabel}>
          {t('workflows.page.sections.moreSettings')}
        </Text>
        {open || summary.length === 0 ? null : (
          <Text
            testID={`${id}-summary`}
            numberOfLines={1}
            style={styles.summary}
          >
            {summary}
          </Text>
        )}
      </HappierPressable>
      {!open ? null : (
        <View style={styles.body}>
          {props.triggerDispatch === undefined ? null : (
            <WorkflowTriggerDispatchRows dispatch={props.triggerDispatch} testIDPrefix={id} />
          )}
          {/* Each field on the card's label track, named by its canonical title (round 1116b review). */}
          <SessionAuthoringControls
            presentation="selects"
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
          {renderWorkflowCardFieldRow('roles', t('workflows.page.sections.rolesRow'),
            <WorkflowRolesValue draftStore={props.draftStore} names={names} onChange={onChange}
              editable={!readOnly} reveal={reveal} testID={`${id}-roles`} />)}
          <WorkflowObservationFingerprintField draftStore={props.draftStore} onChange={onChange}
            editable={!readOnly} testID={`${id}-observation`} />
          {props.description === undefined && props.onChangeDescription === undefined ? null
            : renderWorkflowCardFieldRow('description', t('workflows.page.descriptionLabel'),
              <FieldTextInput
                value={props.description ?? ''}
                multiline
                editable={!readOnly && props.onChangeDescription !== undefined}
                placeholder={t('workflows.page.descriptionPlaceholder')}
                accessibilityLabel={t('workflows.page.descriptionLabel')}
                onChangeText={(next) => props.onChangeDescription?.(next)}
                testID={`${id}-description`}
              />)}
          {props.workflowDefinitionId === undefined ? null
            : renderWorkflowCardFieldRow('last-run', t('workflows.page.sections.lastRun'),
              <WorkflowLastRun definitionId={props.workflowDefinitionId} testID={`${id}-last-run`} />)}
        </View>
      )}
    </View>
  );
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
        <Text testID={`${id}-priority-readonly`} style={styles.readOnlyValue}>
          {dispatch.priority === 'high' ? t('workflows.page.sections.priorityHigh') : t('workflows.page.sections.priorityNormal')}
        </Text>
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
      {renderWorkflowCardFieldRow('concurrency', t('workflows.page.sections.concurrencyRow'), (
        <View style={styles.dispatchField}>
          <FieldTextInput
            value={text}
            editable={dispatch.onChange !== undefined}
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
      {dispatch.postSummaryToSource === undefined ? null : renderWorkflowCardFieldRow('post-summary', t('workflows.page.sections.postSummaryRow'), dispatch.onChange === undefined ? (
        <Text testID={`${id}-post-summary-readonly`} style={styles.readOnlyValue}>
          {dispatch.postSummaryToSource ? t('workflows.page.sections.postSummaryOn') : t('workflows.page.sections.postSummaryOff')}
        </Text>
      ) : (
        <View style={styles.dispatchField}>
          {/* One yes-or-no choice is one switch (lab rule:v:finish). */}
          <Switch
            testID={`${id}-post-summary`}
            accessibilityLabel={t('workflows.page.sections.postSummaryRow')}
            value={dispatch.postSummaryToSource}
            onValueChange={(enabled) => {
              if (enabled !== dispatch.postSummaryToSource) dispatch.onChange?.({ postSummaryToSource: enabled });
            }}
          />
          <Text style={styles.note}>{t('workflows.page.sections.postSummaryNote')}</Text>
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
  return (
    <>
      <View
        ref={anchorRef}
        testID={`${props.testID}-row`}
        collapsable={false}
        style={{ alignSelf: 'flex-start' }}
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

/** Mounted only while the roles popover is open: the editor reads the whole draft it edits. */
function WorkflowRolesEditorHost(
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
