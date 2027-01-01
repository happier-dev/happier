import * as React from 'react';
import { Platform, ScrollView, View, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { Link } from '@/components/appShell/workspace/destinationRoute';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { SCREEN_OVERLAY_Z_INDEX } from '@/components/ui/overlays/overlayLayers';
import { SEARCHABLE_CANDIDATE_THRESHOLD } from '@/components/ui/forms/dropdown/MultiSelectField';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { useLayerOverlayPortal, useOverlayPortal } from '@/components/ui/popover/OverlayPortal';
import { tryRenderWebPortal, useNativeOverlayPortalNode } from '@/components/ui/popover/portal';
import { useRetainedPluginSurfaceFocusNode } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { useModalLayerZIndex, useModalPortalTarget } from '@/modal/portal/ModalPortalTarget';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';

import {
  WorkflowSentenceChip,
  WorkflowSentenceRowsContext,
  WorkflowSentenceWhenHeadingContext,
  WorkflowSentenceUnit,
  WorkflowSentenceWord,
} from '../sentence/WorkflowSentenceChip';
import { listWorkflowEventPayloadFields } from '../editor/workflowConditionValueOptions';
import { WorkflowFieldPair } from '../editor/WorkflowStepDataEditor';
import { workflowEditorStyles } from '../editor/workflowEditorStyles';
import { WorkflowStepIoFrame } from '../editor/stepIo/WorkflowStepIoOverlay';
import { WorkflowStepIoPaneHeading, WorkflowStepIoPaneNote } from '../editor/stepIo/WorkflowStepIoPane';
import { workflowSentenceStyles } from '../sentence/workflowSentenceStyles';
import { TriggerEventStepContext, type TriggerEventStep } from './TriggerPluginEventRows';
import { TRIGGER_POPOVER_WIDTH, TriggerAnchoredPopoverShell } from './TriggerPopover';
import type { TriggerEditorHref } from './triggerEditorDestination';
import { lowerTriggerSentenceStart } from './lowerTriggerSentenceStart';
import { readWorkflowTriggerStartDetailGlyph, type WorkflowTriggerStartOption } from './workflowTriggerStarts';

/** One trigger of the workflow, as `WorkflowTriggerSection` already models and writes it. */
export type WorkflowTriggerSentenceLine = Readonly<{
  key: string;
  /** The chosen start's id in the start menu; `null` for a trigger the card lists but does not author. */
  startId: string | null;
  /** The start as a menu names it ("A pull request opens"). */
  startTitle: string;
  startIsClause?: boolean;
  /** The trigger's whole sentence (`formatTriggerSummary`), which heads its editor; absent while it is not set up. */
  sentence?: string;
  /** The trigger's own sentence (`formatTriggerSummary`), when it says more than its start. */
  detail: string | null;
  /** A selected source name keeps its original capitalization. */
  detailIsSourceName?: boolean;
  /** The settled schedule sentence is read as supplied by its presenter. */
  outcome?: string;
  /** The word before the detail chip when it names a scope ("in" any session, "on" this Machine). */
  detailWord?: string;
  enabled: boolean;
  /** The When is not complete yet: its detail chip is a placeholder. */
  incomplete: boolean;
  onSelectStart: (id: string) => void;
  onRemove: () => void;
  /** The trigger's own rows from the When card (`WorkflowTriggerBlock`), opened from its detail chip. */
  renderRows: () => React.ReactNode;
  payloadless?: boolean;
  bringsSession?: boolean;
  folderSetup?: boolean;
  readInputSchema?: () => PluginJsonSchemaV2 | null;
  renderOutput?: () => React.ReactNode;
  historyHref?: TriggerEditorHref;
}>;

type TriggerPanelProps = React.ComponentProps<typeof WorkflowTriggerInspector> & { folderSetup?: boolean };
type OpenTriggerPanel = Readonly<{ key: string; panel: TriggerPanelProps | null }>;
type CanvasTriggerSelection = Readonly<{
  key: string | null;
  hasPanel: boolean;
  open: (key: string) => void;
  close: (key: string) => void;
  attach: (key: string, panel: TriggerPanelProps) => void;
}>;

const CanvasTriggerInspectorContext = React.createContext<CanvasTriggerSelection | null>(null);
const CanvasTriggerChipsContext = React.createContext(false);

/** The editor owns the open panel while only the Canvas owns its trigger chips. */
export function WorkflowCanvasTriggerInspectorHost({ canvasAvailable, children }: React.PropsWithChildren<{ canvasAvailable: boolean }>) {
  const [selection, setSelection] = React.useState<OpenTriggerPanel | null>(null);
  const open = React.useCallback((key: string) => {
    setSelection(previous => previous?.key === key ? previous : { key, panel: null });
  }, []);
  const close = React.useCallback((key: string) => {
    setSelection(previous => previous?.key === key ? null : previous);
  }, []);
  const attach = React.useCallback((key: string, panel: TriggerPanelProps) => {
    setSelection(previous => previous?.key === key ? { key, panel } : previous);
  }, []);
  React.useEffect(() => {
    if (!canvasAvailable) setSelection(null);
  }, [canvasAvailable]);
  const key = canvasAvailable ? selection?.key ?? null : null;
  const hasPanel = key !== null && selection?.panel != null;
  const value = React.useMemo(() => ({ key, hasPanel, open, close, attach }), [key, hasPanel, open, close, attach]);
  return <CanvasTriggerInspectorContext.Provider value={value}>
    {children}
    {key !== null && selection?.panel ? <TriggerPanel key={key} {...selection.panel} retained /> : null}
  </CanvasTriggerInspectorContext.Provider>;
}

export function WorkflowCanvasTriggerChips({ children }: React.PropsWithChildren) {
  return <CanvasTriggerChipsContext.Provider value>{children}</CanvasTriggerChipsContext.Provider>;
}

const REMOVE_ID = 'sentence:remove';

/** A start as it reads after "When": as the menu option it was chosen from reads there, else lowered. */
function formatSentenceStart(line: WorkflowTriggerSentenceLine, startOptions: readonly WorkflowTriggerStartOption[]): string {
  if (line.startIsClause) return line.startTitle;
  // A start with its own title ("studio went offline") is not the option's.
  const option = startOptions.find((candidate) => candidate.id === line.startId && candidate.title === line.startTitle);
  return option?.sentenceTitle ?? lowerTriggerSentenceStart(line.startTitle);
}

/**
 * The sentence's When clause (round 1116c): one line per trigger (its start chip and, when it has rows,
 * the chip that opens them), then a quiet "or…" that adds one through the same grouped start menu. With
 * no trigger it reads "When you press Run now" with "or when…". Every chip opens the When card's own
 * picker; `WorkflowTriggerSection` keeps the state and every write.
 */
export function WorkflowTriggerSentenceLines(
  props: Readonly<{
    testIDPrefix: string;
    lines: readonly WorkflowTriggerSentenceLine[];
    hideEmptyPrompt?: boolean;
    startOptions: readonly WorkflowTriggerStartOption[];
    onAdd: (id: string, openSettings: (key: string) => void) => void;
    /** A start menu opened or closed: the plugin Event catalog is read while one is open. */
    onStartsOpenChange: (open: boolean) => void;
    /** The menu's foot: where plugin triggers come from. */
    addFooter?: React.ReactNode;
    /** One line under the clause while the triggers could not be read (the card's own line). */
    status?: React.ReactNode;
    editable: boolean;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const rows = React.useContext(WorkflowSentenceRowsContext);
  const headed = React.useContext(WorkflowSentenceWhenHeadingContext);
  // The canvas keeps the clause as a sentence on a phone, but the trigger it opens still reads label over value there.
  const phone = useViewportClass() === 'compact';
  const [openLineKey, setOpenLineKey] = React.useState<string | null>(null);
  const canvas = React.useContext(CanvasTriggerChipsContext);
  const canvasSelection = React.useContext(CanvasTriggerInspectorContext);
  const selection = canvas ? canvasSelection : null;
  React.useLayoutEffect(() => {
    // These Canvas chips only mount while shown. An Add can open a key before its line commits.
    if (!selection || selection.key === null || !selection.hasPanel) return;
    if (!props.lines.some(line => line.key === selection.key)) selection.close(selection.key);
  }, [props.lines, selection]);
  const add = (id: string) => props.onAdd(id, selection?.open ?? setOpenLineKey);
  const items = React.useCallback(
    (currentId: string | null): DropdownMenuItem[] =>
      props.startOptions.map((option) => ({
        id: option.id,
        testID: `${props.testIDPrefix}-sentence-start:${option.id}`,
        title: option.title,
        subtitle: option.description,
        searchText: option.searchText,
        category: option.group,
        checked: option.id === currentId,
        icon: option.glyph ? (
          <Icon
            name={option.glyph}
            size={ICON_SIZE.xs}
            color={theme.colors.text.secondary}
          />
        ) : undefined,
      })),
    [props.startOptions, props.testIDPrefix, theme.colors.text.secondary],
  );
  const last = props.lines.length - 1;
  const search = props.startOptions.length > SEARCHABLE_CANDIDATE_THRESHOLD;
  const addTrigger = (label: string) => (
    <WorkflowSentenceStartMenu
      testID={`${props.testIDPrefix}-sentence-add-trigger`}
      label={label}
      search={search}
      items={items(null)}
      onSelect={add}
      onOpenChange={props.onStartsOpenChange}
      footer={props.addFooter}
      sheetTitle={t('workflows.triggers.card.add')}
    />
  );
  return (
    <View style={workflowSentenceStyles.sentence}>
      {props.lines.length === 0 ? props.hideEmptyPrompt ? null : (
        <View style={workflowSentenceStyles.line}>
          {/* As labelled rows (the phone builder sheet) "Run now" sits on the When row like every other slot. */}
          <WorkflowSentenceUnit rowLabel={t('workflows.sentence.rows.when')}>
            <View style={[workflowSentenceStyles.line, workflowSentenceStyles.lineInUnit]}>
              <WorkflowSentenceWord>
                {rows || headed
                  ? t('workflows.editor.runNow')
                  : t('workflows.triggers.card.manualSentence')}
              </WorkflowSentenceWord>
              {props.editable ? addTrigger(t(headed ? 'workflows.sentence.orMore' : 'workflows.sentence.orWhen')) : null}
            </View>
          </WorkflowSentenceUnit>
        </View>
      ) : (
        props.lines.map((line, index) => (
          <View
            key={line.key}
            style={workflowSentenceStyles.line}
            testID={`${props.testIDPrefix}-sentence-trigger:${line.key}`}
          >
            <WorkflowSentenceUnit
              word={
                index > 0
                  ? t('workflows.sentence.or')
                  : line.startIsClause || headed ? undefined : t('workflows.sentence.when')
              }
              rowLabel={
                index === 0
                  ? t('workflows.sentence.rows.when')
                  : t('workflows.sentence.rows.or')
              }
            >
              {line.startId === null || !props.editable ? (
                <WorkflowSentenceChip
                  kind="option"
                  label={formatSentenceStart(line, props.startOptions)}
                  struck={!line.enabled}
                  disabled
                  onPress={() => {}}
                  testID={`${props.testIDPrefix}-sentence-trigger:${line.key}-start`}
                />
              ) : (
                <WorkflowSentenceStartMenu
                  testID={`${props.testIDPrefix}-sentence-trigger:${line.key}-start`}
                  label={formatSentenceStart(line, props.startOptions)}
                  kind="option"
                  struck={!line.enabled}
                  selectedId={line.startId}
                  search={search}
                  items={[
                    ...items(line.startId),
                    {
                      id: REMOVE_ID,
                      title: t('workflows.sentence.removeTrigger'),
                      // Its own untitled section, last: no heading above "Remove this trigger" (lab `.ft2`).
                      category: '',
                      destructive: true,
                      icon: (
                        <Icon
                          name="trash"
                          size={ICON_SIZE.xs}
                          color={theme.colors.state.danger.foreground}
                        />
                      ),
                      testID: `${props.testIDPrefix}-sentence-trigger:${line.key}-remove`,
                    },
                  ]}
                  onSelect={(id) =>
                    id === REMOVE_ID ? line.onRemove() : line.onSelectStart(id)
                  }
                  onOpenChange={props.onStartsOpenChange}
                  sheetTitle={t('workflows.sentence.changeTrigger')}
                />
              )}
            </WorkflowSentenceUnit>
            <WorkflowSentenceUnit word={line.incomplete ? undefined : line.detailWord} rowLabel={t('workflows.sentence.rows.details')}>
              <WorkflowSentenceRowsChip
                testID={`${props.testIDPrefix}-sentence-trigger:${line.key}-detail`}
                label={
                  line.incomplete
                    ? t('workflows.triggers.card.setUp')
                    : line.outcome ?? (line.detailIsSourceName && line.detail !== null ? line.detail
                      : lowerTriggerSentenceStart(line.detail ?? t('workflows.page.inspector.options')))
                }
                labelIsPath={!line.incomplete && line.outcome == null && line.detailIsSourceName}
                placeholder={line.incomplete}
                struck={!line.enabled}
                title={line.startTitle}
                sentence={line.sentence}
                glyph={readWorkflowTriggerStartDetailGlyph(props.startOptions.find((option) => option.id === line.startId)) ?? 'lightning'}
                renderRows={line.renderRows}
                lineKey={line.key}
                selection={selection}
                open={(selection ? selection.key : openLineKey) === line.key}
                onOpenChange={open => setOpenLineKey(current => open ? line.key : current === line.key ? null : current)}
                compact={rows || phone}
                payloadless={line.payloadless}
                bringsSession={line.bringsSession}
                folderSetup={line.folderSetup}
                readInputSchema={line.readInputSchema}
                renderOutput={line.renderOutput}
              />
            </WorkflowSentenceUnit>
            {line.historyHref ? (
              <WorkflowSentenceUnit>
                <Link href={line.historyHref} testID={`${props.testIDPrefix}-sentence-trigger:${line.key}-open-history`}>
                  <Text variant="meta" style={styles.historyLink}>{t('workflows.destination.history.title')}</Text>
                </Link>
              </WorkflowSentenceUnit>
            ) : null}
            {index === last && props.editable ? addTrigger(t('workflows.sentence.orMore')) : null}
          </View>
        ))
      )}
      {props.status ?? null}
    </View>
  );
}

/** A chip that opens the grouped start menu: changing a trigger's start, or adding one ("or…"). */
function WorkflowSentenceStartMenu(
  props: Readonly<{
    testID: string;
    label: string;
    kind?: 'option' | 'add';
    struck?: boolean;
    items: readonly DropdownMenuItem[];
    onSelect: (id: string) => void;
    onOpenChange: (open: boolean) => void;
    footer?: React.ReactNode;
    sheetTitle: string;
    /** Off where every start is in view. */
    search?: boolean;
    /** The current trigger's start: checked, and the open menu scrolls to it. */
    selectedId?: string | null;
  }>,
) {
  const [open, setOpen] = React.useState(false);
  const anchorRef = React.useRef<View>(null);
  const { onOpenChange } = props;
  const changeOpen = React.useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange(next);
    },
    [onOpenChange],
  );
  const add = (props.kind ?? 'add') === 'add';
  return (
    <DropdownMenu
      testID={`${props.testID}-menu`}
      open={open}
      onOpenChange={changeOpen}
      {...(props.selectedId === undefined ? {} : { selectedId: props.selectedId })}
      items={props.items}
      showCategoryTitles
      showEdgeIndicators={false}
      search={props.search !== false}
      searchPlaceholder={t('workflows.triggers.card.searchTriggers')}
      emptyLabel={t('workflows.triggers.card.noTriggersFound')}
      placement="bottom"
      matchTriggerWidth={false}
      popoverPhonePresentation="sheet"
      popoverAccessibilityLabel={props.sheetTitle}
      {...(props.footer === undefined ? {} : { footer: props.footer })}
      onSelect={(id) => {
        changeOpen(false);
        props.onSelect(id);
      }}
      trigger={({ toggle }) => (
        <WorkflowSentenceChip
          anchorRef={anchorRef}
          kind={add ? 'add' : 'option'}
          label={props.label}
          {...(add ? { icon: 'plus' as const, selected: open } : { open })}
          {...(props.struck ? { struck: true } : {})}
          hasPopup="menu"
          onPress={toggle}
          testID={props.testID}
        />
      )}
    />
  );
}

/** A trigger's detail chip opens the same Step I/O frame as a workflow step. */
function WorkflowSentenceRowsChip(
  props: Readonly<{
    testID: string;
    label: string;
    title: string;
    sentence?: string;
    labelIsPath?: boolean;
    glyph: IconName;
    placeholder: boolean;
    struck: boolean;
    renderRows: () => React.ReactNode;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    lineKey: string;
    selection: CanvasTriggerSelection | null;
    compact: boolean;
    payloadless?: boolean;
    bringsSession?: boolean;
    folderSetup?: boolean;
    readInputSchema?: () => PluginJsonSchemaV2 | null;
    renderOutput?: () => React.ReactNode;
  }>,
) {
  const anchorRef = React.useRef<View | null>(null);
  const { lineKey, selection, open, onOpenChange, testID, title, sentence, glyph, compact,
    renderRows, readInputSchema, renderOutput, payloadless, bringsSession, folderSetup } = props;
  const close = React.useCallback(() => {
    if (selection) selection.close(lineKey);
    else onOpenChange(false);
  }, [selection, lineKey, onOpenChange]);
  const panel: TriggerPanelProps = {
    testID, title, sentence, glyph, compact, renderRows, readInputSchema, renderOutput, payloadless,
    bringsSession, folderSetup, anchorRef, onClose: close,
  };
  const attach = selection?.attach;
  React.useLayoutEffect(() => {
    if (open && attach) attach(lineKey, panel);
  });
  return (
    <>
      <WorkflowSentenceChip
        anchorRef={anchorRef}
        kind={props.placeholder ? 'placeholder' : 'option'}
        label={props.label}
        labelIsPath={props.labelIsPath}
        title={props.title}
        struck={props.struck}
        open={props.open}
        hasPopup="dialog"
        onPress={() => {
          if (open) close();
          else if (selection) selection.open(lineKey);
          else onOpenChange(true);
        }}
        testID={props.testID}
      />
      {open && !selection ? <TriggerPanel {...panel} /> : null}
    </>
  );
}

function TriggerPanel({ folderSetup, retained, ...panel }: TriggerPanelProps & { retained?: boolean }) {
  return folderSetup
    ? <FolderWatchDraftPopover {...panel} retained={retained} />
    : <WorkflowTriggerInspector {...panel} />;
}

const TriggerInspectorBoundaryContext = React.createContext<HTMLElement | null>(null);

/** The wide Sentence builder's inspector fills the builder's existing overlay box. */
export function WorkflowTriggerInspectorBoundary({ children }: React.PropsWithChildren) {
  const [target, setTarget] = React.useState<HTMLDivElement | null>(null);
  const attach = React.useCallback((node: HTMLDivElement | null) => {
    // Activity disconnects refs. The same DOM target remains mounted until the boundary goes away.
    if (node !== null) setTarget(node);
  }, []);
  return <TriggerInspectorBoundaryContext.Provider value={target}>
    {children}
    <div ref={attach} style={{ display: 'contents' }} />
  </TriggerInspectorBoundaryContext.Provider>;
}

const webWindowInspectorLayer: ViewStyle = {
  position: 'fixed' as ViewStyle['position'],
  zIndex: SCREEN_OVERLAY_Z_INDEX,
};
const webBuilderInspectorLayer: ViewStyle = { zIndex: SCREEN_OVERLAY_Z_INDEX };

/** Canvas, Sentence and List show the same trigger editor and Input/Output owners. */
export function WorkflowTriggerInspector(props: Pick<WorkflowTriggerSentenceLine, 'sentence' | 'renderRows' | 'readInputSchema' | 'renderOutput' | 'payloadless' | 'bringsSession'> & Readonly<{
  testID: string;
  title: string;
  glyph: IconName;
  compact: boolean;
  anchorRef: React.RefObject<View | null>;
  onClose: () => void;
}>) {
  const [stepping, setStepping] = React.useState(false);
  const web = Platform.OS === 'web';
  const boundary = React.useContext(TriggerInspectorBoundaryContext);
  const modalTarget = useModalPortalTarget();
  const modalLayer = useModalLayerZIndex();
  // A trigger that declares no fields (a schedule, or one not set up yet) has no Input column to show.
  const fields = !props.payloadless ? listWorkflowEventPayloadFields(props.readInputSchema?.() ?? null) : [];
  const output = props.renderOutput?.() ?? null;
  const overlay = (
    <WorkflowStepIoFrame
      testID={`${props.testID}-step-io`}
      layerStyle={web ? (boundary ? webBuilderInspectorLayer : webWindowInspectorLayer) : undefined}
      label={stepping ? t('workflows.triggers.popover.configureEvent') : props.sentence ?? props.title}
      glyph={props.glyph}
      kindLine={t('workflows.destination.columns.trigger')}
      initialTab="settings"
      compact={props.compact}
      anchorRef={props.anchorRef}
      onClose={props.onClose}
      inputPane={fields.length === 0 ? null : <WorkflowTriggerInputPane fields={fields} />}
      outputPane={output === null
        ? <WorkflowStepIoPaneNote title={t('workflows.run.stepIo.output')} note={t('workflows.run.stepIo.noRunValue')} />
        : <>
          <WorkflowStepIoPaneHeading title={t('workflows.run.stepIo.output')} />
          <View style={styles.output}>{output}</View>
        </>}
      settings={<ScrollView style={styles.fill} contentContainerStyle={styles.settings} keyboardShouldPersistTaps="handled">
        <TriggerEventStepProvider editing={stepping} onEditingChange={setStepping}>
          {props.renderRows()}
        </TriggerEventStepProvider>
        {stepping ? null : (
          <View testID={`${props.testID}-destination`} style={workflowEditorStyles.actionFieldRow}>
            <WorkflowFieldPair
              label={t('workflows.sentence.rows.do')}
              trackKey="destination"
              note={props.payloadless ? <Text variant="meta" style={styles.note}>
                {t(props.bringsSession ? 'automations.detail.trigger.sourceSession' : 'workflows.run.stepIo.triggerNoPayload')}
              </Text> : undefined}
            >
              <Text variant="body">{t('workflows.inputs.runSheetTitle')}</Text>
            </WorkflowFieldPair>
          </View>
        )}
      </ScrollView>}
    />
  );
  if (!web) return <NativeTriggerInspectorPortal>{overlay}</NativeTriggerInspectorPortal>;

  const body = typeof document === 'undefined' ? null : document.body;
  // The screen's body-level popover host is above the inspector. Stay inside a dialog's local
  // host when present so its own popovers and the inspector share the dialog's stacking context.
  const target = boundary ?? (modalLayer === null ? body : modalTarget ?? body);
  return tryRenderWebPortal({
    shouldPortalWeb: true,
    portalTargetOnWeb: 'boundary',
    modalPortalTarget: null,
    getBoundaryDomElement: () => target,
    content: overlay,
  }) ?? overlay;
}

function NativeTriggerInspectorPortal({ children }: React.PropsWithChildren) {
  const portalId = React.useId();
  const layerPortal = useLayerOverlayPortal();
  const nearestPortal = useOverlayPortal();
  const portal = nearestPortal ?? layerPortal;
  const content = useRetainedPluginSurfaceFocusNode(children);
  useNativeOverlayPortalNode({ overlayPortal: portal, portalId, enabled: true, content });
  return portal === null ? children : null;
}

function FolderWatchDraftPopover(props: Pick<WorkflowTriggerSentenceLine, 'renderRows'> & Readonly<{
  testID: string;
  title: string;
  anchorRef: React.RefObject<View | null>;
  onClose: () => void;
  retained?: boolean;
}>) {
  return <TriggerAnchoredPopoverShell anchorRef={props.anchorRef} onRequestClose={props.onClose}
      open autoFocusOnOpen phonePresentation="sheet" accessibilityLabel={props.title}
      retainOnPageWithdrawal={props.retained}
      maxWidthCap={TRIGGER_POPOVER_WIDTH} maxHeightCap={640}>
      {({ maxHeight, presentation }) => <FloatingOverlay surfaceChrome="theme" maxHeight={maxHeight}>
        <View testID={`${props.testID}-folder-setup`} style={styles.settings}>
          {presentation === 'sheet' ? null : <WorkflowStepIoPaneHeading title={props.title} />}
          <TriggerEventStepProvider editing onEditingChange={(editing) => { if (!editing) props.onClose(); }}>
            {props.renderRows()}
          </TriggerEventStepProvider>
        </View>
      </FloatingOverlay>}
    </TriggerAnchoredPopoverShell>;
}

/** What the trigger passes to the steps after it, one row per declared field. */
function WorkflowTriggerInputPane({ fields }: Readonly<{ fields: ReturnType<typeof listWorkflowEventPayloadFields> }>) {
  return <>
    <WorkflowStepIoPaneHeading title={t('workflows.run.stepIo.input')} />
    <ItemGroup>
      {fields.map(field => <Item key={JSON.stringify(field.path)} title={field.title} detail={field.typeLabel ?? undefined} mode="info" />)}
    </ItemGroup>
  </>;
}

const styles = StyleSheet.create((theme) => ({
  historyLink: { textDecorationLine: 'underline' },
  fill: { flex: 1, minHeight: 0 },
  settings: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s16, gap: theme.space.s8 },
  output: { paddingHorizontal: theme.space.s16 },
  note: { color: theme.colors.text.secondary },
}));

function TriggerEventStepProvider(props: Readonly<TriggerEventStep & { children: React.ReactNode }>): React.ReactElement {
  const { editing, onEditingChange, maxHeight, children } = props;
  const step = React.useMemo<TriggerEventStep>(
    () => ({ editing, onEditingChange, maxHeight }),
    [editing, maxHeight, onEditingChange],
  );
  return <TriggerEventStepContext.Provider value={step}>{children}</TriggerEventStepContext.Provider>;
}
