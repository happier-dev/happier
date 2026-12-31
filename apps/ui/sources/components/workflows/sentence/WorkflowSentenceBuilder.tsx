import * as React from 'react';
import { Platform, View, type TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet } from 'react-native-unistyles';

import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useActionFieldOptionsForMachine } from '@/components/sessions/actions/useSessionActionFieldOptions';
import {
  RoundButton,
  RoundButtonSizeScope,
} from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { OverlayPortalHost, OverlayPortalProvider } from '@/components/ui/popover/OverlayPortal';
import { Popover } from '@/components/ui/popover/Popover';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { getStorage, useServerScopedMachine } from '@/sync/domains/state/storage';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { firstBlockingWorkflowIssue, readWorkflowApprovalProfileId, readWorkflowBlockShape, toWorkflowRunDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { EMPTY_WORKFLOW_EDITOR_VIEW_STATE, selectWorkflowBlock, setWorkflowInspectorGroupExpanded } from '@/sync/domains/workflows/workflowEditorDraft';
import { isWorkflowTriggerProject, type WorkflowAuthoringTarget, type WorkflowConversation } from '@/sync/domains/workflows/workflowProjectTarget';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';

import { useWorkflowSentenceDraft } from '../authoring/useWorkflowSentenceDraft';
import { isExactTurnWorkflowTrigger, type ExactTurnWorkflowTrigger } from '../triggers/exactTurnWorkflowTrigger';
import { readEnvironmentScheduleAuthoring } from '../triggers/environmentScheduleAuthoring';
import type { WorkflowSentenceEditorIntent } from '../authoring/workflowSentenceAuthoring';
import { announceWorkflowCommandRefused } from '../accessibility/useWorkflowAnnouncements';
import { useWorkflowEditorComposerCustody } from '../editor/useWorkflowEditorComposerCustody';
import { useWorkflowPromptFocus } from '../editor/useWorkflowPromptFocus';
import { useWorkflowSessionBinding } from '../editor/useWorkflowSessionBinding';
import { WorkflowBlockListEditor } from '../editor/WorkflowBlockListEditor';
import { WorkflowEventValueContext } from '../editor/WorkflowEventValueContext';
import { WorkflowInspector } from '../editor/WorkflowInspector';
import { WorkflowStepIoOverlay, type WorkflowTestStepRequest, type WorkflowTestStepSource } from '../editor/stepIo/WorkflowStepIoOverlay';
import { workflowStepIoEditorTab } from '../editor/stepIo/WorkflowStepIoBlockTab';
import { draftForWorkflowTestStep } from '../editor/stepIo/workflowStepOccurrence';
import { formatWorkflowIssueText } from '../editor/workflowIssueText';
import { useWorkflowEditorRun } from '../editor/useWorkflowEditorRun';
import { useWorkflowComposerStart } from '../run/useWorkflowComposerStart';
import { useWorkflowRunComposerModal } from '../run/useWorkflowRunComposerModal';
import { useWorkflowEditorSelector } from '../editor/workflowEditorDraftStore';
import { renderWorkflowCardFieldRow } from '../editor/workflowCardFieldRow';
import { WorkflowDocumentGridContext } from '../editor/workflowEditorStyles';
import { useWorkflowPlace } from '../editor/WorkflowProjectTargetControl';
import { readWorkflowActionFieldRequests } from '../presentation/workflowActionFieldRequests';
import { useWorkflowAuthoringHost } from '../screens/useWorkflowAuthoringHost';
import { readWorkflowCommandFacts, validateWorkflowEditorPage } from '../screens/WorkflowEditorBody';
import { useWorkflowApprovalStarts } from '../triggers/useWorkflowApprovalStarts';
import { WorkflowTriggerSection } from '../triggers/WorkflowTriggerSection';
import { WorkflowSentenceRowsContext } from './WorkflowSentenceChip';
import { WorkflowSentenceView } from './WorkflowSentenceView';

/** The lab's builder width (05 S3): the sentence reads on one or two lines beside its verb body. */
const BUILDER_WIDTH_PX = 600;
const BUILDER_MAX_HEIGHT_PX = 720;
const TEST_ID = 'workflow-builder';

const NO_INPUTS: readonly never[] = [];
const noRunSelection = () => {};
const readBlocks = (draft: { blocks: readonly WorkflowBlock[] }) =>
  draft.blocks;
const readConversation = (draft: { defaults: { conversation?: WorkflowConversation } }) => draft.defaults.conversation;
const readName = (draft: { name: string }) => draft.name;
const sameRetainedValue = <T,>(left: T, right: T): boolean =>
  retainDeep(left, right) === left;

export type WorkflowSentenceBuilderProps = Readonly<{
  anchorRef: React.RefObject<View | React.ComponentRef<typeof View> | null>;
  /** A view the builder never covers (its host's header line): it opens beyond it, still hanging from the anchor. */
  clearanceRef?: React.RefObject<View | React.ComponentRef<typeof View> | null>;
  /** The source the sentence starts from (a resource's place, an event, a starter's trigger). One per mount. */
  intent: WorkflowSentenceEditorIntent;
  /** What is being automated, named in the title ("Automate Production · happier-web"); absent: "Automate this". */
  resourceName?: string;
  accountLifetime: ServerAccountScopeLifetime;
  onLinkExisting?: (trigger: ExactTurnWorkflowTrigger) => void;
  onRequestClose: () => void;
}>;

/**
 * "Automate this…" (lab round 1116c host): the editor's own Sentence view on a new draft pre-filled from the
 * resource — When ⟨its event⟩, on ⟨Machine⟩ in ⟨folder⟩, "Add a first step" (none is preselected), "→ reports" once
 * there is a step — with the host's title naming the resource, "Saves as a workflow" (named from the sentence),
 * and a foot of Open in the editor (the same draft, every view) and Cancel/Save. Anchored on wide, the shared
 * sheet on a phone.
 */
export function WorkflowSentenceBuilder(
  props: WorkflowSentenceBuilderProps,
): React.ReactElement {
  return (
    <Popover
      open
      anchorRef={props.anchorRef}
      {...(props.clearanceRef === undefined ? {} : { clearanceRef: props.clearanceRef })}
      boundaryRef={null}
      placement="auto-vertical"
      phonePresentation="sheet"
      // The builder's own title is the one heading on a phone too (lab 1116c pop-v-*-390): no second header band.
      sheetHeader="none"
      sheetMaterial="solid"
      accessibilityLabel={builderTitle(props.resourceName)}
      edgePadding={{ horizontal: 12, vertical: 12 }}
      portal={{
        web: { target: 'body' },
        native: true,
        matchAnchorWidth: false,
        anchorAlign: 'end',
      }}
      maxWidthCap={BUILDER_WIDTH_PX}
      maxHeightCap={BUILDER_MAX_HEIGHT_PX}
      onRequestClose={props.onRequestClose}
    >
      {({ maxHeight, maxWidth, presentation }) => (
        <WorkflowSentenceBuilderBody
          {...props}
          maxHeight={maxHeight}
          width={Math.min(maxWidth, BUILDER_WIDTH_PX)}
          sheet={presentation === 'sheet'}
        />
      )}
    </Popover>
  );
}

function WorkflowSentenceBuilderBody(
  props: WorkflowSentenceBuilderProps &
    Readonly<{ maxHeight: number; width: number; sheet: boolean }>,
) {
  const router = useRouter();
  const lifetime = props.accountLifetime;
  const serverId = lifetime.scope.serverId;
  const sentence = useWorkflowSentenceDraft(props.intent, lifetime, props.onRequestClose);
  const { draftStore, onChange, project } = sentence;
  const blocks = useWorkflowEditorSelector(draftStore, readBlocks);
  const { blockIds } = useWorkflowEditorSelector(draftStore, readWorkflowBlockShape, sameRetainedValue);
  const name = useWorkflowEditorSelector(draftStore, readName);
  const step = blocks[0] ?? null;
  const [view, setView] = React.useState(EMPTY_WORKFLOW_EDITOR_VIEW_STATE);
  const { selectedBlockId, inspectorGroupDisclosure } = view;
  const [stepOptions, setStepOptions] = React.useState<{
    blockId: string;
    anchorRef: React.RefObject<View | null>;
  } | null>(null);
  const closeStepOptions = React.useCallback(() => setStepOptions(null), []);
  const openStepOptions = React.useCallback((blockId: string, anchorRef: React.RefObject<View | null>) => {
    setView(current => selectWorkflowBlock(current, blockId));
    setStepOptions({ blockId, anchorRef });
  }, []);
  const [testRun, setTestRun] = React.useState<Readonly<{
    runId: string;
    definition: WorkflowDefinitionV1;
    source: WorkflowTestStepSource;
  }> | null>(null);
  const inspected = useWorkflowEditorRun(stepOptions === null ? null : testRun?.runId ?? null, lifetime);
  const startTest = useWorkflowComposerStart({
    project, accountLifetime: lifetime,
    onStarted: (result, _serverId, definition, source) => {
      if (source !== undefined) setTestRun({ runId: result.run.id, definition, source });
    },
  });
  useWorkflowRunComposerModal({ open: startTest.composerProps !== null, props: startTest.composerProps,
    accountLifetime: lifetime, anchorRef: stepOptions?.anchorRef });
  const selectSentenceBlock = React.useCallback((blockId: string | null) => {
    setStepOptions(null);
    setView(current => selectWorkflowBlock(current, blockId));
  }, []);
  const machine = useServerScopedMachine(serverId, project?.machineId ?? null);
  const machineName = machine ? getMachineDisplayName(machine) : null;
  const host = useWorkflowAuthoringHost({ projectTarget: project, serverId });
  useWorkflowSessionBinding({
    context: { get scope() { return lifetime.isCurrent() ? host.sessionBindingScope : null; },
      get draft() { return draftStore.get(); }, editable: true,
      whereMachineId: project?.machineId ?? null, candidates: host.sessionDropCandidates },
    onChange, whereName: machineName, machineName: id => {
      const candidate = resolveServerScopedMachine(getStorage().getState(), serverId, id);
      return candidate ? getMachineDisplayName(candidate) : id;
    }, draftActions: sentence.draftActions,
  });
  const readDraft = draftStore.get;
  const composerCustody = useWorkflowEditorComposerCustody({
    readDraft,
    draftId: readDraft().draftId,
    blockIds,
    scope: host.composerScope,
    editable: true,
    onChange,
    onSelect: selectSentenceBlock,
    focusPrompt: () => {},
  });
  const actionFieldRequests = useWorkflowEditorSelector(
    draftStore,
    readWorkflowActionFieldRequests,
    sameRetainedValue,
  );
  const resolveActionFieldOptions = useActionFieldOptionsForMachine({
    machineId: project?.machineId ?? null,
    serverId,
    enabled: actionFieldRequests.hasActionBlocks,
    requests: actionFieldRequests.requests,
  });
  const triggers = sentence.triggers;
  const sourceTrigger = props.intent.trigger;
  const linkExactTurn = props.onLinkExisting && isExactTurnWorkflowTrigger(sourceTrigger)
    ? triggers.draft.adds.map(row => row.trigger).find((trigger): trigger is ExactTurnWorkflowTrigger =>
        isExactTurnWorkflowTrigger(trigger) && trigger.subject.sessionId === sourceTrigger.subject.sessionId
          && trigger.subject.serverId === sourceTrigger.subject.serverId)
    : undefined;
  const scheduleNotice = triggers.draft.adds.some(row => row.trigger.kind === 'schedule')
    ? readEnvironmentScheduleAuthoring(props.intent.scheduleEnvironment, 'schedule', triggers.set,
        triggers.draft.adds.some(row => row.trigger.kind !== 'schedule')).notice : undefined;
  const approvals = useWorkflowApprovalStarts({ triggers, workflow: useWorkflowEditorSelector(draftStore, readWorkflowApprovalProfileId),
    machineId: project?.machineId ?? null, scope: lifetime.scope });
  const eventValueContext = React.useMemo(() => ({ triggerEvents: triggers.triggerEvents, triggerNeedsSetup: triggers.valuesNeedSetup }),
    [triggers.triggerEvents, triggers.valuesNeedSetup]);
  const conversation = useWorkflowEditorSelector(draftStore, readConversation);
  const { summary: whereSummary } = useWorkflowPlace({ target: project, machineName, conversation });
  const whenClause = (
    <WorkflowTriggerSection
      presentation="sentence"
      accountLifetime={lifetime}
      startContext={sentence.startContext}
      testIDPrefix={TEST_ID}
      set={triggers.set}
      draft={triggers.draft}
      scheduleModes={triggers.scheduleModes}
      onChangeDraft={triggers.setDraft}
      status={triggers.status}
      onRetry={triggers.retry}
      whereTarget={project}
      whereSummary={whereSummary}
      inputs={NO_INPUTS}
      stepsUnsaved
      incomplete={{
        state: triggers.incomplete,
        onChange: triggers.updateIncomplete,
        onChangeWithDraft: sentence.changeTriggerDraft,
      }}
    />
  );
  const readValidation = (draft: ReturnType<typeof readDraft>) => validateWorkflowEditorPage(draft, {
    stagedAttachments: composerCustody.readStagedAttachments(),
    authoringFacts: host.authoringFacts,
    triggerEvents: triggers.triggerEvents,
  });
  const onTestStep = useEventCallback((request: WorkflowTestStepRequest) => {
    const draft = draftForWorkflowTestStep(readDraft(), request);
    const validation = readValidation(draft);
    const issue = firstBlockingWorkflowIssue(validation);
    if (issue !== null) announceWorkflowCommandRefused(formatWorkflowIssueText(issue, draft));
    if (!validation.valid || validation.normalizedDefinition === undefined) return;
    startTest.startStep({ name: draft.name, description: '', definition: toWorkflowRunDefinition(validation.normalizedDefinition) }, request);
  });
  const validation = readValidation(readDraft());
  const close = props.onRequestClose;
  const openEditor = () => {
    const route = sentence.openInEditor();
    if (route === null) return false;
    close();
    router.push(route);
    return true;
  };
  useCurrentUiContextLocalCommands([{
    key: 'open-in-editor',
    title: t('workflows.sentence.builder.openInEditor'),
    invoke: openEditor,
  }], { foregroundOverlay: true, contextKey: draftStore.get().draftId });
  const { registerPromptRef, requestPromptFocus } = useWorkflowPromptFocus();
  const nameInputRef = React.useRef<TextInput | null>(null);
  // A new sentence is incomplete by design, so what it misses stays quiet until Save asks for it, as on the editor page.
  // Each refused press is a new object: pressing again leads there again.
  const [refusedSave, setRefusedSave] = React.useState<Readonly<{ blockId: string | null; hadStep: boolean }> | null>(null);
  const command = readWorkflowCommandFacts(readDraft(), validation, { documentEditable: true, targetResolved: true, runPending: undefined });
  const saveReason = step === null ? t('workflows.editor.stepsRequired') : command.saveReason;
  // Choosing the first step answers a refusal that asked for one; that new step starts quiet again.
  const revealIssues = refusedSave !== null && saveReason !== null && refusedSave.hadStep === (step !== null);
  React.useEffect(() => {
    if (saveReason === null) setRefusedSave(null);
  }, [saveReason]);
  React.useEffect(() => {
    if (refusedSave !== null && refusedSave.blockId !== null) requestPromptFocus(refusedSave.blockId);
  }, [refusedSave, requestPromptFocus]);
  const save = () => {
    if (sentence.saving) return;
    if (saveReason === null) {
      void sentence.saveFromUi();
      return;
    }
    announceWorkflowCommandRefused(saveReason);
    const blockId = command.saveBlockedReason === 'definition_invalid' ? command.blockingIssueBlockId : null;
    if (blockId !== null) selectSentenceBlock(blockId);
    else if (command.saveBlockedReason === 'name_required' && step !== null) nameInputRef.current?.focus();
    setRefusedSave({ blockId, hadStep: step !== null });
  };
  // A step says what it misses on its own card; the foot says only what has no card.
  const footReason = !revealIssues || (command.saveBlockedReason === 'definition_invalid' && command.blockingIssueBlockId !== null)
    ? sentence.failed : saveReason;
  const nameField = (
    <FieldTextInput
      ref={nameInputRef}
      testID={`${TEST_ID}-name`}
      value={name}
      onChangeText={(next) => onChange({ ...draftStore.get(), name: next })}
      accessibilityLabel={t('workflows.sentence.builder.savesAs')}
      placeholder={t('workflows.sentence.builder.namePlaceholder')}
    />
  );
  // On the sheet "Saves as" is one more labelled row, on the same label track as When and Machine: the short label
  // keeps that track on one line at phone width, and the field's placeholder finishes the thought.
  const savesAs = props.sheet ? renderWorkflowCardFieldRow('saves-as', t('workflows.sentence.builder.savesAsShort'), nameField) : (
    <View style={styles.name}>
      <Text style={styles.nameLabel}>{t('workflows.sentence.builder.savesAs')}</Text>
      <View style={styles.nameField}>{nameField}</View>
    </View>
  );
  const changeProject = useEventCallback((target: WorkflowAuthoringTarget) => {
    if (isWorkflowTriggerProject(target)) sentence.changeProject(target);
  });
  const stepPlace = {
    target: project,
    machineName,
    accountLifetime: lifetime,
    approvals,
  } satisfies NonNullable<React.ComponentProps<typeof WorkflowInspector>['place']>;
  const inspector = {
    presentation: 'pane' as const, onChange, documentEditable: true, validation,
    authoringFacts: host.authoringFacts, place: stepPlace, testIDPrefix: `${TEST_ID}-inspector`,
    groupDisclosure: inspectorGroupDisclosure,
    onChangeGroupDisclosure: (groupId: string, expanded: boolean) => {
      setView(current => setWorkflowInspectorGroupExpanded(current, groupId, expanded));
    },
  };
  return (
    <FloatingOverlay
      maxHeight={props.maxHeight}
      scrollEnabled
      surfaceChrome="theme"
      containerStyle={{ width: props.width }}
      footer={
        <RoundButtonSizeScope size="small" presentation="uniform">
          <View style={styles.foot}>
            {footReason === null ? null : (
              <Text
                testID={`${TEST_ID}-failed`}
                accessibilityLiveRegion="polite"
                style={styles.failed}
              >
                {footReason}
              </Text>
            )}
            {sentence.recovery ? (
              <RoundButton size="small" display="inverted" testID={`${TEST_ID}-use-current-turn`}
                title={sentence.recovery.label} onPress={sentence.recovery.onPress} />
            ) : null}
            {scheduleNotice ? <Text>{scheduleNotice}</Text> : null}
            <RoundButton
              size="small"
              display="inverted"
              leading={<Icon name="arrow-square-out" size={ICON_SIZE.xs} />}
              testID={`${TEST_ID}-open-editor`}
              title={t('workflows.sentence.builder.openInEditor')}
              onPress={openEditor}
            />
            {linkExactTurn && props.onLinkExisting ? (
              <RoundButton
                size="small"
                display="inverted"
                testID={`${TEST_ID}-link-existing`}
                title={t('workflows.triggers.section.link')}
                onPress={() => props.onLinkExisting?.(linkExactTurn)}
              />
            ) : null}
            <View style={styles.footEnd}>
              <RoundButton
                size="small"
                display="inverted"
                testID={`${TEST_ID}-cancel`}
                title={t('common.cancel')}
                onPress={sentence.discardFromUi}
              />
              <RoundButton
                size="small"
                testID={`${TEST_ID}-save`}
                title={t('common.save')}
                loading={sentence.saving}
                onPress={save}
              />
            </View>
          </View>
        </RoundButtonSizeScope>
      }
    >
      <View testID={TEST_ID} style={styles.body}>
        <BuilderOverlayLayer own={Platform.OS === 'web' && !props.sheet}>
        {/* The title names what is automated, on a phone's sheet too (lab round 1116c pop-v-*-390). */}
        <Text testID={`${TEST_ID}-title`} style={styles.title}>
          {builderTitle(props.resourceName)}
        </Text>
        <WorkflowEventValueContext.Provider value={eventValueContext}>
        <WorkflowSentenceRowsContext.Provider value={props.sheet}>
        <WorkflowDocumentGridContext.Provider value="compact">
          <WorkflowSentenceView
            draftStore={draftStore}
            onChange={onChange}
            documentEditable
            selectedBlockId={selectedBlockId}
            onSelectBlock={selectSentenceBlock}
            onOpenNestedStep={openStepOptions}
            whenClause={whenClause}
            place={{ target: project, machineName, accountLifetime: lifetime, onChange: changeProject }}
            {...(project === null && props.intent.project === null ? { placeNote: t('workflows.sentence.remoteWorkspaceProject') } : {})}
            composerScope={host.composerScope}
            renderStepCard={(blockId) => (
              <WorkflowBlockListEditor
                draft={draftStore.get()}
                readDraft={readDraft}
                list={{ kind: 'root' }}
                blocks={blocks}
                depth={0}
                selectedBlockId={selectedBlockId ?? blockId}
                validation={validation}
                composerScope={host.composerScope}
                composerCustody={composerCustody}
                onChange={onChange}
                onSelect={selectSentenceBlock}
                onCustomize={openStepOptions}
                editingBlockId={stepOptions === null ? undefined : null}
                onlyBlockId={blockId}
                revealIssues={revealIssues}
                registerPromptRef={registerPromptRef}
                authoringFacts={host.authoringFacts}
                resolveActionFieldOptions={resolveActionFieldOptions}
                testIDPrefix={TEST_ID}
              />
            )}
            testIDPrefix={TEST_ID}
          />
        </WorkflowDocumentGridContext.Provider>
        </WorkflowSentenceRowsContext.Provider>
        </WorkflowEventValueContext.Provider>
        {savesAs}
        <WorkflowEventValueContext.Provider value={eventValueContext}>
          {stepOptions === null ? null : (
            <WorkflowStepIoOverlay
              key={stepOptions.blockId}
              draftStore={draftStore}
              blockId={stepOptions.blockId}
              initialTab="settings"
              onChange={onChange}
              onInsertPromptValue={composerCustody.insertPromptValue}
              editable
              compact={props.sheet}
              anchorRef={stepOptions.anchorRef}
              renderStepTab={workflowStepIoEditorTab(findWorkflowBlock(readDraft(), stepOptions.blockId)?.kind ?? null, {
                draftStore,
                blockId: stepOptions.blockId,
                onChange,
                readValidation,
                revealIssues,
                composerCustody,
                composerScope: host.composerScope,
                readInspector: () => inspector,
                projectTarget: project,
                machineLabel: machineName,
                resolveActionFieldOptions,
                editable: true,
                testIDPrefix: `${TEST_ID}-step-io`,
              })}
              settings={({ onShowResult }) => <WorkflowInspector
                {...inspector}
                onShowResult={onShowResult}
                subject={{ kind: 'block', blockId: stepOptions.blockId }}
                draft={readDraft()}
              />}
              valueContext={eventValueContext}
              runId={testRun?.runId ?? null}
              runChoices={NO_INPUTS}
              onSelectRun={noRunSelection}
              runDefinition={inspected.detail?.definition ?? testRun?.definition ?? null}
              runDetail={inspected.detail}
              runHistory={inspected.history}
              runLifetime={lifetime}
              debugCut={null}
              canSeedRun={false}
              pinScope={{ scope: lifetime.scope, workflowId: readDraft().draftId }}
              {...(project === null ? {} : { onTestStep })}
              testStepPending={startTest.composerProps !== null}
              testStepSource={testRun?.source}
              onClose={closeStepOptions}
              testIDPrefix={TEST_ID}
            />
          )}
        </WorkflowEventValueContext.Provider>
        </BuilderOverlayLayer>
      </View>
    </FloatingOverlay>
  );
}

/**
 * On wide web the builder hangs from its anchor in the document body, above the screen's overlay host, so a
 * trigger's options would open beneath it. There the builder hosts its own nested surfaces, in the box the step
 * options use. A phone sheet (a dialog layer) and native popovers (in the screen's host) already stack them above.
 */
function BuilderOverlayLayer(props: Readonly<{ own: boolean; children: React.ReactNode }>): React.ReactElement {
  if (!props.own) return <>{props.children}</>;
  return (
    <OverlayPortalProvider>
      {props.children}
      <OverlayPortalHost />
    </OverlayPortalProvider>
  );
}

/** The host names what it automates; without one the builder says "Automate this". */
function builderTitle(resourceName: string | undefined): string {
  return resourceName === undefined || resourceName.trim().length === 0
    ? t('workflows.sentence.builder.title')
    : t('workflows.sentence.builder.titleFor', { resource: resourceName });
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.space.s16,
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s16,
  },
  title: {
    ...Typography.variant('heading', 'semiBold'),
    color: theme.colors.text.primary,
  },
  name: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  nameLabel: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  nameField: {
    flex: 1,
    minWidth: 0,
  },
  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.space.s8,
    // The lab's hairline between the sentence and its actions (1116c pop-v).
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s12,
    paddingBottom: theme.space.s16,
  },
  footEnd: {
    marginLeft: 'auto',
    flexDirection: 'row',
    gap: theme.space.s8,
  },
  failed: {
    ...Typography.variant('meta'),
    color: theme.colors.state.danger.textForeground,
    width: '100%',
  },
}));
