import { WorkflowPlanTaskPreview } from './WorkflowPlanTaskPreview';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { useWorkflowActionCatalog, useWorkflowActionCatalogScope } from '@/components/workflows/presentation/useWorkflowActionCatalog';
import { useAuthoredWorkflowAction } from '@/components/workflows/presentation/useAuthoredWorkflowAction';
import { WorkflowActionMissingNotice } from '@/components/workflows/presentation/WorkflowActionMissingNotice';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { projectNativeJsonValueForTransport, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { projectReviewRunnerOptionContextV1, readReviewEngineOptionsV1, ReviewEngineInputSchema, ReviewEngineInputsSchema,
    ReviewEngineReviewerSelectionV1Schema, ReviewReviewerSelectionV1Schema,
    ReviewStepV1Schema } from '@happier-dev/protocol/reviews/reviewStart';
import { ExecutionRunProfileOptionFields, ExecutionRunProfileOptionsDisclosure } from '@/components/sessions/runs/launcher/ExecutionRunLauncherOptions';
import { readReviewInventoryItemForReviewer, readReviewInventoryOptionsProfile } from '@/components/sessions/runs/launcher/reviewLauncherSelection';
import { useReviewEngineInventory } from '@/components/sessions/runs/launcher/useReviewEngineInventory';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { Item } from '@/components/ui/lists/Item';
import { readWorkflowActionFieldRequests } from '@/components/workflows/presentation/workflowActionFieldRequests';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/actions';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, isDatabaseActionIdV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { DatabaseConnectionTargetV1Schema } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import { isAutoCompletedFixedInputField } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import type { EffectiveActionInputField } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { WorkflowActionFieldBindingV1, WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { BoardDigestInputFields, BoardDigestInputText, boardDigestInputField, isBoardDigestCallerInput, readBoardDigestNamedInput } from '@/components/boards/digest/BoardDigestInputs';
import { isWorkflowActionLiteralFieldV1 } from '@happier-dev/protocol/workflows/stepActionsV1';

import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { ActionInputFields, formatActionInputFieldChoice } from '@/components/sessions/actions/ActionInputFields';
import { findWorkflowActionSpec, type WorkflowActionSpec } from '@/components/workflows/presentation/workflowActionCatalog';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { Text } from '@/components/ui/text/Text';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { resolvePluginContributedActionIconName } from '@/components/plugins/actions/pluginContributedActionPresentation';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { getPreferredLanguage, t } from '@/text';
import { resolveWorkflowUnnamedHeading, workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import { WorkflowBlockHeading, type WorkflowBlockNameEditor } from './WorkflowBlockHeading';
import { WorkflowStepOptionsMore } from './WorkflowStepOptionsChip';
import type { WorkflowDocumentStepSlots } from './workflowDocumentPresentation';
import { workflowEditorStyles } from './workflowEditorStyles';
import { WorkflowSettingsOpenerContext } from './workflowSettingsReveal';
import { WorkflowKindCard } from './WorkflowKindCard';
import { workflowValueHoldsSeveral } from './workflowConditionValueOptions';
import { formatWorkflowExecutionLiteral, formatWorkflowFieldLabel } from '../presentation/workflowValuePresentation';
import { WorkflowActionFieldTextValue, WorkflowBindingRow, type WorkflowBindingRowHandle, WorkflowValueReferenceEditor } from './WorkflowStepDataEditor';
import { WorkflowActionTextFieldEditor } from './WorkflowActionTextFieldEditor';
import { readNotificationSendTo, writeNotificationSendTo, type NotificationSendTo } from '../triggers/sessionTriggerForm';
import { formatNotificationSendTo, useNotificationSendToChoice } from '../triggers/useNotificationSendToChoice';
import { choosesWorkflowSeriesView, WORKFLOW_SERIES_VIEW_FIELDS, WorkflowSeriesViewField } from './WorkflowSeriesViewField';
import { WorkflowDataViewValue } from './WorkflowDataViewValue';
import { WorkflowDatabaseTargetValue } from './WorkflowDatabaseTargetValue';
import { asksWorkflowDeploymentTarget, choosesWorkflowDeploymentApp, useWorkflowDeploymentApp, WORKFLOW_DEPLOYMENT_APP_FIELDS, WorkflowDeploymentAppField, WorkflowDeploymentTargetField } from './WorkflowDeploymentAppValue';
import { WorkflowCheckoutField, WorkflowCheckoutValue } from './WorkflowCheckoutValue';
import { WorkflowProjectScriptValue } from './WorkflowProjectScriptValue';
import { readProjectScriptName } from '@/components/projects/projectSetup/projectScriptPresentation';

const NO_ROWS: readonly ActionFieldRow[] = Object.freeze([]);
const NO_OPEN_GROUPS: ReadonlySet<string> = new Set();
const readDataViewActionId = formatQualifiedPluginActionId({ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read });

/** Typed words, so values can sit inside them: a text, URL or long-text field a command does not take literally. */
function textCapable(hint: EffectiveActionInputField | null, literalOnly: boolean): boolean {
    return !literalOnly && hint !== null && (hint.widget === 'text' || hint.widget === 'url' || hint.widget === 'textarea');
}

/** Widgets that take exactly one value. A host long-text widget can also edit structured JSON. */
const ONE_VALUE_WIDGETS: ReadonlySet<EffectiveActionInputField['widget']> = new Set(['text', 'url', 'number', 'integer', 'boolean']);

/** The literal a newly set field starts from: a switch's only value or off, an empty selection for a multi-select, empty text otherwise. */
function initialActionFieldLiteral(hint: EffectiveActionInputField | null): WorkflowActionFieldBindingV1 {
    if (hint?.widget === 'boolean') return { kind: 'literal', value: hint.options?.[0]?.value ?? false };
    return { kind: 'literal', value: hint?.widget === 'multiselect' ? [] : '' };
}

const EMPTY_GROUP = { kind: 'literal', value: {} } as const satisfies WorkflowActionFieldBindingV1;

/** `items.[].serverId`, `sources.0.setup`: the path goes through a list's items rather than an object's members. */
function namesListItem(path: string): boolean {
    return path.split('.').some(segment => segment === '[]' || /^\d+$/.test(segment));
}

/** An optional group without its emptied fields, or `undefined` once nothing is left. Members no field declares stay as they are. */
function withoutEmptiedFields(value: unknown, path: string, fields: readonly EffectiveActionInputField[]): unknown {
    if (fields.some(field => field.path === path)) {
        return value === '' || (Array.isArray(value) && value.length === 0) ? undefined : value;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value) || !fields.some(field => field.path.startsWith(`${path}.`))) return value;
    const kept = Object.entries(value).map(([key, member]) => [key, withoutEmptiedFields(member, `${path}.${key}`, fields)] as const)
        .filter(([, member]) => member !== undefined);
    return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

const NO_SEND_TO: readonly NotificationSendTo[] = Object.freeze([]);

/**
 * Who a Notify me or Board digest step sends to, read from both inputs that can hold it, or `null` where that is not one choice here:
 * another Action, or channels taken from another step.
 */
function readStepSendTo({ actionId, input: { channels, channelDestinations } }: WorkflowActionLeafV1): readonly NotificationSendTo[] | null {
    if ((actionId !== NOTIFICATION_NOTIFY_ME_ACTION_ID && actionId !== REPORTS_BOARD_DIGEST_ACTION_ID_V1) || (channels !== undefined && channels.kind !== 'literal')
        || (channelDestinations !== undefined && channelDestinations.kind !== 'literal')) return null;
    return readNotificationSendTo({ channels: channels?.value, channelDestinations: channelDestinations?.value });
}

type ActionFieldRow = Readonly<{
    key: string;
    label: string;
    description?: string;
    required: boolean;
    /** The canonical hint, when the Action declares one: it draws a literal with its own widget. */
    hint: EffectiveActionInputField | null;
    nestedFields?: readonly EffectiveActionInputField[];
}>;

/**
 * One row per top-level binding. Nested controls edit their parent literal
 * together when the Action has no separate control for that parent; a group
 * with no required field is optional, so it waits and is removed like any
 * optional field. Previously bound input without a current declaration stays visible,
 * and so does an optional group that names list items: fields cannot edit a list in place.
 */
function resolveActionFieldRows(
    fields: readonly EffectiveActionInputField[],
    input: WorkflowActionLeafV1['input'],
    hints: WorkflowActionSpec['inputHints'],
): readonly ActionFieldRow[] {
    const rows: ActionFieldRow[] = [];
    const seen = new Set<string>();
    const nested = new Map<string, EffectiveActionInputField[]>();
    for (const field of fields) {
        const dot = field.path.indexOf('.');
        if (dot !== -1) {
            const root = field.path.slice(0, dot);
            const group = nested.get(root) ?? [];
            group.push(field);
            nested.set(root, group);
            continue;
        }
        if (seen.has(field.path)) continue;
        seen.add(field.path);
        rows.push({
            key: field.path,
            label: field.prompt ?? formatWorkflowFieldLabel(field.path, field.title),
            ...(field.description === undefined ? {} : { description: field.description }),
            required: field.required === true,
            hint: { ...field, title: formatWorkflowFieldLabel(field.path, field.title) },
        });
    }
    for (const [key, group] of nested) {
        const required = group.some(field => field.required === true);
        if (seen.has(key) || group.some(field => field.widget === 'secret' || (!required && namesListItem(field.path)))) continue;
        seen.add(key);
        rows.push({ key, label: formatWorkflowFieldLabel(key), required, hint: null, nestedFields: group });
    }
    const fixedPaths = new Set(hints?.fields.filter(isAutoCompletedFixedInputField).map(field => field.path));
    for (const key of Object.keys(input)) {
        if (seen.has(key) || fixedPaths.has(key)) continue;
        seen.add(key);
        rows.push({ key, label: formatWorkflowFieldLabel(key), required: false, hint: null });
    }
    return rows;
}

/** Which Session, request or turn the step is about, already answered by what started the Run: nothing left to ask the person. */
function isFilledByTrigger(block: WorkflowActionLeafV1, key: string): boolean {
    const kind = block.input[key]?.kind;
    if (kind !== 'origin_session_id' && kind !== 'trigger_event') return false;
    return key === 'sessionId' || findActionSpec(block.actionId)?.approvalPresentation?.technicalInputPaths?.includes(key) === true;
}

function WorkflowReviewOptionFields({ block, scope, editable, onChange }: Readonly<{
    block: WorkflowActionLeafV1;
    scope: ReturnType<typeof useWorkflowActionCatalogScope>;
    editable: boolean;
    onChange: (block: WorkflowActionLeafV1) => void;
}>) {
    const { reviewers, steps } = block.input;
    const draft = React.useMemo(() => {
        if (steps !== undefined && steps.kind !== 'literal') return null;
        const staged = steps?.kind === 'literal' && Array.isArray(steps.value) ? steps.value.map(step => ReviewStepV1Schema.safeParse(step)) : null;
        if (staged?.some(step => !step.success)) return null;
        if (staged) return { steps: staged.flatMap(step => step.success ? [step.data] : []),
            reviewers: undefined };
        if (reviewers?.kind !== 'literal' || !Array.isArray(reviewers.value)) return null;
        const flat = reviewers.value.map(reviewer => ReviewReviewerSelectionV1Schema.safeParse(reviewer));
        return flat.every(reviewer => reviewer.success) ? { reviewers: flat.map(reviewer => reviewer.data) } : null;
    }, [reviewers, steps]);
    const serverId = scope.serverId ?? null;
    const { binding } = useServerCredentialAccountScopeBinding(draft ? serverId : null);
    const inventory = useReviewEngineInventory({ enabled: draft !== null, actionInput: draft ?? undefined,
        sessionId: scope.sessionId, machineId: scope.machineId ?? undefined, serverId,
        accountBinding: binding, includeExecutionRunProfiles: true });
    if (inventory.status !== 'ready' || !draft) return null;
    const engineBinding = block.input.engines;
    const sharedOptions = ReviewEngineInputsSchema.safeParse(engineBinding?.kind === 'literal' ? engineBinding.value : undefined);
    const runnerBinding = block.input.runnerAgentTarget;
    const sharedRunner = ReviewEngineReviewerSelectionV1Schema.shape.runnerAgentTarget.safeParse(
        runnerBinding?.kind === 'literal' ? runnerBinding.value : undefined);
    const stages = draft.steps?.map(step => step.reviewers) ?? [draft.reviewers ?? []];
    return <>{stages.flatMap((roster, stageIndex) => roster.map((reviewer, reviewerIndex) => {
        if (reviewer.kind !== 'engine') return null;
        const item = readReviewInventoryItemForReviewer(inventory.inventory, reviewer);
        const profile = readReviewInventoryOptionsProfile(inventory.inventory, item);
        if (!item || !profile?.optionsInputHints?.fields.length) return null;
        const key = readBackendTargetKeyV2(item.value);
        const target = key ? parseBackendTargetKeyV2(key) : undefined;
        const options = readReviewEngineOptionsV1({ reviewers: [reviewer], engines: sharedOptions.success ? sharedOptions.data : {} }) ?? {};
        const runnerAgentTarget = reviewer.runnerAgentTarget ?? (sharedRunner.success ? sharedRunner.data : undefined);
        const patchOptions = (patch: Record<string, unknown>) => {
            const next = Object.assign({}, reviewer, { options: ReviewEngineInputSchema.parse(projectNativeJsonValueForTransport({ ...options, ...patch })) });
            const nextRoster = roster.map((current, index) => index === reviewerIndex ? next : current);
            const literal = (value: unknown) => ({ kind: 'literal' as const, value: projectNativeJsonValueForTransport(value) });
            const nextInput = draft.steps ? { ...block.input,
                steps: literal(draft.steps.map((step, index) => index === stageIndex ? { ...step, reviewers: nextRoster } : step)),
                ...(stageIndex === 0 && reviewers?.kind === 'literal' ? { reviewers: literal(nextRoster) } : {}),
            } : { ...block.input, reviewers: literal(nextRoster) };
            onChange({ ...block, input: nextInput });
        };
        const rowId = `${stageIndex}:${reviewerIndex}`;
        return <ExecutionRunProfileOptionsDisclosure key={rowId} testID={`workflow-review-options:${rowId}`}
            header={({ headerProps }) => <Item {...headerProps} testID={`workflow-review-options:${rowId}:header`} title={item.label} />}>
            <ExecutionRunProfileOptionFields profile={profile} options={options} editable={editable}
                predicateContext={projectReviewRunnerOptionContextV1({ ...reviewer, runnerAgentTarget },
                    !item.runnerAgents?.length && target && 'identity' in target ? target.identity : undefined)} onPatch={patchOptions} />
        </ExecutionRunProfileOptionsDisclosure>;
    }))}</>;
}

/**
 * An Action step (U4, 04 §4.3): the Action's name and "No agent turn", then one
 * row per input field, each bound on its own — a literal (drawn with the
 * Action's own field, options from the canonical options sources), a workflow
 * input, an earlier result, or the current item. The binding shape is the
 * leaf's (`WorkflowActionFieldBindingV1`); this owns only its presentation.
 */
export function WorkflowActionBlockEditor(props: Readonly<{
    block: WorkflowActionLeafV1;
    draft: WorkflowEditorDraft;
    ordinal: number;
    /** The block's visible number (`workflowBlockOrdinalV1`); `null` for a container. */
    visibleOrdinal?: string | null;
    /** Whether this step is the selected block: its ordinal fills. */
    selected?: boolean;
    nameEditor?: WorkflowBlockNameEditor;
    total: number;
    actions: readonly WorkflowBlockAction[];
    onSelect: () => void;
    onChangeBlock: (next: WorkflowActionLeafV1) => void;
    resolveFieldOptions?: ResolveSessionActionFieldOptions;
    composerScope?: AuthoringComposerScope;
    editable?: boolean;
    /** Registers the block's heading as its focus target (blocks without a prompt). */
    focusRegistration?: (focus: (() => void) | null) => void;
    /** Each field's revealed issue, by field key, in the editor's words (DESIGN-6 P3). */
    fieldIssues?: Readonly<Record<string, string>>;
    referenceLabels?: Readonly<Record<string, readonly string[]>>;
    slots?: WorkflowDocumentStepSlots | null;
    /** `false` on the Step page, whose head already names and numbers the block: only what it does is written here. */
    heading?: false;
    /** Opens this block's Step options, anchored beside its options control; absent when read-only. */
    onOpenOptions?: (anchorRef: React.RefObject<View | null>) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { block, testIDPrefix } = props;
    const { theme } = useUnistyles();
    const editable = props.editable !== false;
    const isPluginAction = parseQualifiedPluginActionId(block.actionId) !== null;
    const language = getPreferredLanguage();
    const authoredHostSpec = React.useMemo(
        () => (isPluginAction ? null : findWorkflowActionSpec(block.actionId, undefined, { authored: true })),
        [block.actionId, isPluginAction, language],
    );
    const needsCatalog = isPluginAction || authoredHostSpec === null;
    const catalogScope = useWorkflowActionCatalogScope(props.composerScope, { enabled: editable || needsCatalog });
    const catalog = useWorkflowActionCatalog(props.composerScope, 'workflowStep', { enabled: needsCatalog });
    const offeredSpec = React.useMemo(
        () => authoredHostSpec ?? findWorkflowActionSpec(block.actionId, catalog.specs, { authored: true }),
        [authoredHostSpec, block.actionId, catalog.specs],
    );
    const authored = useAuthoredWorkflowAction({ catalog, actionId: block.actionId, input: block.input, offered: offeredSpec });
    const { spec, state: actionState } = authored;
    const openSettings = React.useContext(WorkflowSettingsOpenerContext);
    const missesItsPlace = actionState === 'needsComputer' || actionState === 'computerUnreachable' || actionState === 'pluginOff';
    // Its fields have no names here, so the card says what it needs instead of the raw keys the step keeps.
    const namesNoFields = missesItsPlace || (spec === null && isPluginAction
        && (authored.title !== null || !catalog.machineId || actionState === 'loading'));
    // An optional group is open for its fields before any has a value, and stays open while its last one is retyped.
    const [openGroups, setOpenGroups] = React.useState<ReadonlySet<string>>(NO_OPEN_GROUPS);
    const shownInput = React.useMemo<WorkflowActionLeafV1['input']>(() => !props.selected || openGroups.size === 0 ? block.input
        : { ...Object.fromEntries([...openGroups].map(key => [key, EMPTY_GROUP])), ...block.input }, [block.input, openGroups, props.selected]);
    const sendTo = React.useMemo(() => readStepSendTo(block), [block]);
    const sendToBinding = React.useMemo<WorkflowActionFieldBindingV1 | undefined>(() => sendTo === null || sendTo.length === 0 ? undefined
        : { kind: 'literal', value: sendTo.map(({ channelId }) => channelId) }, [sendTo]);
    const choosesSeriesView = choosesWorkflowSeriesView(block);
    const readsSavedView = spec !== null && block.actionId === readDataViewActionId && block.input.definition === undefined;
    const appFields = React.useMemo<ReadonlySet<string>>(() => new Set(isPluginAction ? [] : spec?.inputHints?.fields.map(({ path }) => path)), [isPluginAction, spec]);
    const choosesApp = choosesWorkflowDeploymentApp(block, appFields);
    const app = useWorkflowDeploymentApp(block, choosesApp);
    const asksTarget = asksWorkflowDeploymentTarget(app, block.input.targetLinkId, spec?.inputHints?.fields.some(field => field.path === 'targetLinkId' && field.required === true) === true);
    const { requests, rows } = React.useMemo(() => {
        const fields = spec === null ? [] : readWorkflowActionFieldRequests({ blocks: [block] }, [spec]).requests;
        const allRows = resolveActionFieldRows(fields.map(({ field }) => field), block.input, spec?.inputHints)
            .filter(row => !(block.actionId === INTERNAL_TASK_CREATE_ACTION_ID_V1 && block.input.plan !== undefined && row.key === 'fields'))
            .filter(row => !namesNoFields || props.fieldIssues?.[row.key] !== undefined)
            .filter(row => !isBoardDigestCallerInput(block.actionId, row.key, block.input[row.key])).map(row => {
            const named = readBoardDigestNamedInput(block.actionId, row.key);
            if (named === null) return row;
            const hint = boardDigestInputField(named);
            return { ...row, label: hint.title, hint };
        });
        const viewRow: ActionFieldRow = { key: 'artifactId', label: t('workflows.triggers.hosted.view'), required: true, hint: null };
        const statementTyped = block.actionId === DATABASE_STATEMENT_RUN_ACTION_ID_V1
            && block.input.savedQuery === undefined && (block.input.statement ?? block.input.statements) !== undefined;
        const rows = readsSavedView ? [viewRow, ...allRows.filter(row => row.key !== viewRow.key)]
            : statementTyped ? allRows.filter(row => row.key !== 'savedQuery')
            : choosesSeriesView ? allRows.filter(row => !WORKFLOW_SERIES_VIEW_FIELDS.includes(row.key))
            // The app brings its Home and, unless it has several, its target.
            : choosesApp ? allRows.filter(row => row.key !== 'serverId' && (row.key !== 'targetLinkId' || asksTarget))
                .map(row => row.key === 'environmentId' ? { ...row, label: t('workflows.triggers.card.subjectKinds.app.label') } : row)
            : sendTo !== null ? allRows.filter(row => row.key !== 'channelDestinations') : allRows;
        const offeredOptions = new Set(rows.flatMap(row => {
            if (!row.nestedFields) return [row.key];
            if (!props.selected || shownInput[row.key]?.kind !== 'literal') return [];
            return row.nestedFields.filter(field => field.widget === 'select' || field.widget === 'multiselect' || field.inputType)
                .map(field => field.path);
        }));
        return { requests: fields.filter(({ field }) => offeredOptions.has(field.path)), rows };
    }, [asksTarget, block, choosesApp, choosesSeriesView, namesNoFields, readsSavedView, sendTo, spec, props.fieldIssues, props.selected, shownInput]);
    const fieldOptions = useInputFieldOptions({ machineId: catalogScope.machineId, sessionId: catalogScope.sessionId, serverId: catalogScope.serverId,
        enabled: editable && spec !== null && spec.projectionError === undefined,
        requests });
    const resolveFieldOptions = parseQualifiedPluginActionId(block.actionId) ? fieldOptions.resolveOptions
        : props.resolveFieldOptions ?? fieldOptions.resolveOptions;
    const sendToChoice = useNotificationSendToChoice({ selected: sendTo ?? NO_SEND_TO, machineId: catalogScope.machineId ?? null, onChange: next => {
        const { channels: _channels, channelDestinations: _destinations, ...rest } = block.input;
        const written = Object.entries(writeNotificationSendTo(next)).map(([key, value]) => [key, { kind: 'literal', value }]);
        props.onChangeBlock({ ...block, input: { ...rest, ...Object.fromEntries(written) } });
    } });
    const chooseSendTo = (next: unknown) => {
        const chosen = Array.isArray(next) ? next.filter(id => typeof id === 'string') : [];
        const before = (sendTo ?? NO_SEND_TO).map(({ channelId }) => channelId);
        const changed = before.find(id => !chosen.includes(id)) ?? chosen.find(id => !before.includes(id));
        if (changed !== undefined) void sendToChoice.toggle(changed);
    };
    // Each chosen channel reads with its recipient, wherever the Send to field names it.
    const resolveSendToOptions: ResolveSessionActionFieldOptions = Object.assign((...request: Parameters<ResolveSessionActionFieldOptions>) =>
        resolveFieldOptions(...request).map(option => ({ ...option, label: formatNotificationSendTo(option.label,
            sendTo?.find(entry => entry.channelId === option.value)?.destination) })), resolveFieldOptions);
    const actionTitle = spec?.title ?? authored.title ?? t('workflows.page.blocks.menuAction');
    const displayName = workflowBlockReferenceLabel(block, actionTitle);
    const rowPrefix = `${testIDPrefix}-action-${block.id}`;
    const actionGlyph = spec?.plugin ? resolvePluginContributedActionIconName(spec.plugin.icon) : WORKFLOW_BLOCK_KIND_GLYPH.action;
    // Unnamed, or named after its Action, the heading carries the card's identity and the card shows only its rows.
    const headingCarriesCard = props.heading !== false
        && (resolveWorkflowUnnamedHeading(block) === 'card' || displayName === actionTitle);
    const catalogReadLabel = actionState === 'failed' ? t('common.requestFailed') : actionState === 'loading' ? t('common.loading')
        : actionState === 'unavailable' ? t('common.unavailable') : null;
    // While the catalog cannot be read, the card's note says so once; the source line does not repeat it. Nor does it for an
    // Action the App has words for: its plugin stands there, and the note says that it isn't offered here.
    const actionSource = spec !== null ? spec.plugin?.title ?? 'Happier'
        : actionState === 'notInCatalog' && authored.title === null ? t('workflows.page.blocks.actionNotInCatalog')
        : missesItsPlace || actionState === 'notInCatalog' ? authored.plugin?.name ?? undefined : undefined;

    // Keep meaningful values, declared defaults and fields that need attention in view.
    // The selected step can disclose the other optional settings (owner 2026-11-06, lab round 1106 F1).
    const isDatabaseTargetField = (row: ActionFieldRow) => row.key === 'target' && isDatabaseActionIdV1(block.actionId);
    const isSavedQueryField = (key: string) => key === 'savedQuery' && block.actionId === DATABASE_STATEMENT_RUN_ACTION_ID_V1;
    // What is wrong with a value the app brings shows on the app, the one field that changes it.
    const readFieldIssue = (key: string): string | undefined => props.fieldIssues?.[key]
        ?? (choosesApp && key === 'environmentId' ? WORKFLOW_DEPLOYMENT_APP_FIELDS.filter(field => !rows.some(row => row.key === field))
            .map(field => props.fieldIssues?.[field]).find(issue => issue !== undefined) : undefined);
    const [allSettingsShown, setAllSettingsShown] = React.useState(false);
    const quietRows = !editable || allSettingsShown ? NO_ROWS : rows.filter((row) =>
        !isSavedQueryField(row.key) &&
        shownInput[row.key] === undefined && row.hint?.unsetLabel === undefined && !row.required
        && !isDatabaseTargetField(row) && readFieldIssue(row.key) === undefined
        || isFilledByTrigger(block, row.key) && readFieldIssue(row.key) === undefined);
    const shownRows = quietRows.length === 0 ? rows : rows.filter((row) => !quietRows.includes(row));
    const moreSettingsShown = quietRows.length > 0 && props.selected === true;
    // Taking focus leads to the first field to fix; a step with none takes it on its name.
    const issueFieldKey = shownRows.find((row) => readFieldIssue(row.key) !== undefined)?.key;
    const issueFieldRef = React.useRef<WorkflowBindingRowHandle>(null);
    const { focusRegistration } = props;
    const registerFocus = React.useMemo(() => focusRegistration === undefined ? undefined : (focusName: (() => void) | null) =>
        focusRegistration(focusName === null ? null : () => (issueFieldRef.current?.focus ?? focusName)()), [focusRegistration]);

    const setBinding = (key: string, binding: WorkflowActionFieldBindingV1 | undefined) => {
        // Send to is one field over two inputs: clearing or binding it leaves no recipients of an earlier choice behind.
        // An app taken from elsewhere leaves no target of the one chosen before; a cleared app takes its Home along.
        const replaced: readonly string[] = key === 'channels' && sendTo !== null ? [key, 'channelDestinations']
            : key === 'environmentId' && choosesApp ? binding === undefined ? WORKFLOW_DEPLOYMENT_APP_FIELDS : [key, 'targetLinkId'] : [key];
        const rest = Object.fromEntries(Object.entries(block.input).filter(([name]) => !replaced.includes(name)));
        if (isSavedQueryField(key)) {
            const { parameters, ...input } = rest;
            // A saved query brings its own database, so it replaces one chosen before. Imported operands stay intact until edited.
            const { target: _target, ...kept } = input;
            props.onChangeBlock({ ...block, input: binding === undefined ? input : {
                ...kept, [key]: binding, mode: { kind: 'literal', value: 'read' },
                parameters: parameters ?? { kind: 'literal', value: [] },
            } });
            return;
        }
        props.onChangeBlock({ ...block, input: binding === undefined ? rest : { ...rest, [key]: binding } });
    };
    const literalInput = Object.fromEntries(Object.entries(block.input).flatMap(([key, binding]) => binding.kind === 'literal' ? [[key, binding.value]] : []));
    const patchLiterals = (patch: Record<string, unknown>) => props.onChangeBlock({ ...block, input: Object.fromEntries([
        ...Object.entries(block.input).filter(([key]) => !(key in patch)),
        ...Object.entries(patch).flatMap(([key, value]): [string, WorkflowActionFieldBindingV1][] => value === undefined ? []
            : [[key, { kind: 'literal', value: value as Extract<WorkflowActionFieldBindingV1, { kind: 'literal' }>['value'] }]]),
    ]) });
    const setGroupOpen = (key: string, open: boolean) => setOpenGroups(current => {
        if (current.has(key) === open) return current;
        const next = new Set(current);
        if (open) next.add(key);
        else next.delete(key);
        return next;
    });
    const bindGroup = (key: string, value: unknown, fields: readonly EffectiveActionInputField[]) => {
        setGroupOpen(key, true);
        const kept = withoutEmptiedFields(value, key, fields);
        if (kept === undefined && block.input[key] === undefined) return;
        setBinding(key, kept === undefined ? undefined : { kind: 'literal', value: kept as Extract<WorkflowValueReference, { kind: 'literal' }>['value'] });
    };

    return (
        <View testID={rowPrefix} style={workflowEditorStyles.blockBody}>
            {props.slots?.occurrenceSelector ?? null}
            {props.heading === false ? null : <WorkflowBlockHeading
                nameEditor={props.nameEditor}
                kindMark={<Icon name={actionGlyph} size={ICON_SIZE.sm} />}
                ordinal={props.ordinal}
                selected={props.selected}
                unnamed={resolveWorkflowUnnamedHeading(block)}
                visibleOrdinal={props.visibleOrdinal ?? null}
                {...(registerFocus === undefined ? {} : { focusRegistration: registerFocus })}
                displayName={displayName}
                {...(headingCarriesCard && actionSource !== undefined ? { sourceLabel: actionSource } : {})}
                accessibilityLabel={t('workflows.a11y.stepContext', { block: displayName, position: props.ordinal, total: props.total })}
                actions={props.actions}
                accessory={props.slots?.state}
                onSelect={props.onSelect}
                testID={`${rowPrefix}-label`}
                actionsTestID={`${rowPrefix}-actions`}
            />}
            <WorkflowKindCard
                testID={`${rowPrefix}-card`}
                mark={<Icon name={actionGlyph} size={ICON_SIZE.sm} />}
                title={actionTitle}
                {...(actionSource === undefined ? {} : { source: actionSource })}
                header={!headingCarriesCard}
                flat={props.heading === false}
                note={spec === null && !missesItsPlace
                    ? catalogReadLabel ?? t('workflows.page.blocks.actionUnavailable', { action: displayName })
                    : props.heading === false ? undefined : t('workflows.page.blocks.actionSub')}
                footAccessory={props.onOpenOptions === undefined ? undefined : (
                    <WorkflowStepOptionsMore onOpen={props.onOpenOptions} blockLabel={displayName} testID={`${rowPrefix}-options`} />
                )}
            >
            <WorkflowPlanTaskPreview block={block} serverId={catalogScope.serverId} />
            <WorkflowActionMissingNotice action={authored} testID={`${rowPrefix}-missing`} onRetry={catalog.retry}
                {...(editable && openSettings !== null ? { onChooseComputer: () => openSettings('defaults') } : {})} />
            {choosesSeriesView ? <WorkflowSeriesViewField testID={`${rowPrefix}-data-view`} input={block.input} editable={editable}
                issue={WORKFLOW_SERIES_VIEW_FIELDS.map(key => props.fieldIssues?.[key]).find(issue => issue !== undefined)}
                onChange={bindings => props.onChangeBlock({ ...block, input: { ...block.input, ...bindings } })} /> : null}
            {spec?.projectionError ? <Text testID={`${rowPrefix}-projection-error`} accessibilityRole="alert"
                style={workflowEditorStyles.groupSummary}>{t('workflows.page.blocks.actionUnavailable', { action: displayName })}</Text> : rows.length === 0 ? spec === null || choosesSeriesView ? null : (
                <Text style={workflowEditorStyles.groupSummary}>{t('workflows.page.blocks.noFields')}</Text>
            ) : <>{shownRows.map((row) => {
                const choosesSendTo = sendTo !== null && row.key === 'channels';
                const resolveRowOptions = choosesSendTo ? resolveSendToOptions : resolveFieldOptions;
                const binding = choosesSendTo && sendToBinding !== undefined ? sendToBinding : shownInput[row.key];
                const initialLiteral = spec?.initialInput?.[row.key] ?? (row.nestedFields === undefined ? undefined : EMPTY_GROUP.value);
                const optionalGroup = row.required ? undefined : row.nestedFields;
                const fieldId = `${rowPrefix}-field-${row.key}`;
                const choosesSavedView = readsSavedView && row.key === 'artifactId';
                const choosesScript = block.actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1 && row.key === 'selection';
                const choosesCheckout = spec?.checkoutFields?.has(row.key) === true;
                const choosesAppHere = choosesApp && row.key === 'environmentId';
                const choosesTarget = choosesApp && row.key === 'targetLinkId' && app !== null;
                const literalOnly = isWorkflowActionLiteralFieldV1(block.actionId, row.key);
                const databaseTarget = isDatabaseTargetField(row);
                const digestInput = readBoardDigestNamedInput(block.actionId, row.key);
                const fixedConnection = databaseTarget && binding?.kind === 'literal'
                    && DatabaseConnectionTargetV1Schema.safeParse(binding.value).success;
                const choosesConnection = databaseTarget && (binding === undefined || fixedConnection
                    || (binding.kind === 'literal' && binding.value === ''));
                const typed = !choosesConnection && !choosesAppHere && !choosesTarget && binding !== undefined && textCapable(row.hint, literalOnly) && binding.kind !== 'list' && binding.kind !== 'object';
                const takesOneValue = !databaseTarget && row.hint !== null && row.nestedFields === undefined
                    && (ONE_VALUE_WIDGETS.has(row.hint.widget) || row.hint.widget === 'textarea'
                        && (isPluginAction || spec?.stringTextareaFields?.has(row.key) === true));
                const holdsSeveral = takesOneValue && binding !== undefined && binding.kind !== 'text' && binding.kind !== 'list'
                    && binding.kind !== 'object' && binding.kind !== 'origin_session_id' && workflowValueHoldsSeveral(props.draft, binding);
                const unsetLabel = (choosesConnection || choosesCheckout || choosesSavedView || choosesAppHere || choosesTarget || isSavedQueryField(row.key)) && editable ? t('common.choose') : row.hint?.unsetLabel;
                // A field with a declared default has nothing to clear to: an emptied choice is the default again.
                // A switch that can only be on is no longer set once it is off.
                const bindLiteral = (next: unknown) => choosesSendTo ? chooseSendTo(next) : optionalGroup !== undefined ? bindGroup(row.key, next, optionalGroup) : setBinding(row.key, row.hint?.widget === 'boolean' && next === undefined || unsetLabel !== undefined && (next === undefined || (Array.isArray(next) && next.length === 0) || (typeof next === 'string' && next.trim() === ''))
                    ? undefined : { kind: 'literal', value: next as Extract<WorkflowValueReference, { kind: 'literal' }>['value'] });
                // The field's own control for a literal. Unset, a field with a declared default reads that default as its
                // value; a chosen value never does, so one whose choices are still loading never reads as the default.
                const literalField = (readsDefault: boolean) => {
                    if (choosesConnection) return (value: unknown, onChange: (next: unknown) => void) => (
                        <WorkflowDatabaseTargetValue value={value} machineId={catalogScope.machineId}
                            picker={{ testID: `${fieldId}-connection`, label: row.label, onChange }} />
                    );
                    if (digestInput !== null) return (value: unknown) => (
                        <BoardDigestInputFields names={[digestInput]} input={{ ...literalInput, [row.key]: value }} editable={editable} frame="none"
                            onPatch={patchLiterals} testID={() => `${fieldId}-literal`} />
                    );
                    if (choosesSavedView) return (value: unknown, onChange: (next: unknown) => void) => (
                        <WorkflowDataViewValue artifactId={typeof value === 'string' && value !== '' ? value : null}
                            picker={{ testID: `${fieldId}-literal`, rowLabel: row.label, access: 'readable', onChange }} />
                    );
                    if (choosesScript) return (value: unknown) => (
                        <WorkflowProjectScriptValue value={value} checkout={block.input.workspace} composerScope={props.composerScope}
                            label={row.label} onChange={patchLiterals} testID={fieldId} />
                    );
                    if (choosesAppHere) return () => (
                        <WorkflowDeploymentAppField app={app} label={row.label} testID={`${fieldId}-app`}
                            onChange={next => patchLiterals(appFields.has('targetLinkId') ? next : { serverId: next.serverId, environmentId: next.environmentId })} />
                    );
                    if (choosesTarget) return (value: unknown, onChange: (next: unknown) => void) => (
                        <WorkflowDeploymentTargetField app={app} value={value} label={row.label} testID={`${fieldId}-target`} onChange={onChange} />
                    );
                    if (choosesCheckout) return (value: unknown, onChange: (next: unknown) => void) => (
                        <WorkflowCheckoutField value={value as JsonValue} label={row.label} onChange={onChange} testID={fieldId} />
                    );
                    const hint = row.hint;
                    const fields = row.nestedFields ?? (hint === null || hint.widget === 'json' ? undefined : [
                        readsDefault && unsetLabel !== undefined ? { ...hint, placeholder: unsetLabel }
                            : hint.placeholder !== undefined || hint.widget === 'select' || hint.widget === 'multiselect'
                                ? hint : { ...hint, placeholder: t('workflows.condition.literalPlaceholder') },
                    ]);
                    if (!fields) return undefined;
                    return (value: unknown, onChange: (next: unknown) => void) => {
                        const control = <ActionInputFields
                            // An empty value well says what goes in it, like the plain value entry (DESIGN-9 N5): a
                            // typed field asks for a value; a choice keeps its select's own "Choose…" rather than "Type…".
                            fields={fields}
                            input={{ [row.key]: value }}
                            editable={editable}
                            frame={row.nestedFields === undefined ? 'none' : 'field'}
                            resolveFieldOptions={resolveRowOptions}
                            onPatch={(patch) => onChange(patch[row.key])}
                            resolveFieldTestID={field => row.nestedFields === undefined ? `${fieldId}-literal` : `${fieldId}-literal:${field.path}`}
                        />;
                        // A recipient's address can be longer than its field: a pointer shows it whole.
                        return choosesSendTo && hint !== null && sendTo?.some(({ destination }) => destination)
                            ? <Tooltip label={formatActionInputFieldChoice(hint, value, resolveRowOptions) ?? ''} focusable={false}>{control}</Tooltip>
                            : control;
                    };
                };
                const defaultLiteral = unsetLabel === undefined ? undefined : literalField(true);
                const chosenLiteral = literalField(false);
                return (
                    <WorkflowBindingRow
                        key={row.key}
                        {...(row.key === issueFieldKey ? { focusRef: issueFieldRef } : {})}
                        testID={fieldId}
                        label={row.label}
                        required={row.required}
                        structured={row.hint?.widget === 'json'}
                        {...(literalOnly ? { note: t('workflows.actionTitles.commandValuesInEnv') } : {})}
                        binding={binding}
                        {...(unsetLabel === undefined ? {} : { defaultLabel: unsetLabel })}
                        referenceLabels={props.referenceLabels?.[row.key]}
                        draft={props.draft}
                        fieldName={row.key}
                        editable={editable}
                        editing={props.selected === true}
                        onEdit={props.onSelect}
                        {...(choosesSendTo && sendToChoice.recipientsUnavailable ? { issue: t('workflows.bi.scheduledDestinationUnavailable') }
                            : choosesAppHere && app?.gone ? { issue: t('workflows.page.blocks.appGone') }
                                : readFieldIssue(row.key) !== undefined ? { issue: readFieldIssue(row.key) }
                                : holdsSeveral ? { issue: t('workflows.page.blocks.oneValueOnly') } : {})}
                        formatLiteral={(value) => {
                            if (fixedConnection) return <WorkflowDatabaseTargetValue value={value} machineId={catalogScope.machineId} />;
                            if (choosesSavedView && typeof value === 'string') return <WorkflowDataViewValue artifactId={value} />;
                            if (choosesAppHere && app !== null) return [app.title, app.project].filter(Boolean).join(' · ');
                            if (choosesTarget) return app.targets.find(({ id }) => id === value)?.title ?? t('common.unavailable');
                            if (choosesScript) return readProjectScriptName(value);
                            if (choosesCheckout) return <WorkflowCheckoutValue value={value} />;
                            if (digestInput !== null) return <BoardDigestInputText name={digestInput} input={literalInput} />;
                            // A declared execution value reads in words even where the spec's
                            // static option label is the wire value (`read_only`).
                            const execution = formatWorkflowExecutionLiteral(value, row.key);
                            if (execution !== null) return execution;
                            if (row.hint === null) return null;
                            return formatActionInputFieldChoice(row.hint, value, resolveRowOptions);
                        }}
                        // A declared default is already a value: pressing it opens its field rather than binding an empty one.
                        onSet={() => {
                            if (row.nestedFields !== undefined) bindLiteral(initialLiteral);
                            else if (unsetLabel === undefined) setBinding(row.key, initialActionFieldLiteral(row.hint));
                            props.onSelect();
                        }}
                        editorOwnsLabel={typed}
                        renderEditor={() => binding === undefined ? defaultLiteral === undefined ? null : (
                            // Unset, the field reads its default as its value; choosing one binds it.
                            <WorkflowValueReferenceEditor
                                reference={initialActionFieldLiteral(row.hint) as WorkflowValueReference}
                                index={0}
                                draft={props.draft}
                                stepId={block.id}
                                literalOnly={literalOnly}
                                onChange={(next) => next.kind === 'literal' ? bindLiteral(next.value) : setBinding(row.key, next)}
                                renderLiteral={defaultLiteral}
                                testIDPrefix={fieldId}
                            />
                        ) : typed ? (
                            // Words with values inside (owner 2026-11-15): typed directly, Insert puts a value at the caret.
                            <WorkflowActionTextFieldEditor
                                draft={props.draft}
                                consumerBlockId={block.id}
                                binding={binding}
                                onChange={(next) => setBinding(row.key, next)}
                                label={row.label}
                                required={row.required}
                                placeholder={row.hint?.placeholder ?? t('workflows.condition.literalPlaceholder')}
                                testID={fieldId}
                            />
                        ) : binding.kind === 'list' ? (
                            binding.items.map((item, index) => (
                                <WorkflowValueReferenceEditor
                                    key={index}
                                    reference={item as WorkflowValueReference}
                                    index={index}
                                    draft={props.draft}
                                    stepId={block.id}
                                    literalOnly={literalOnly}
                                    onChange={(next) => setBinding(row.key, {
                                        kind: 'list',
                                        items: binding.items.map((current, at) => (at === index ? next : current)),
                                    })}
                                    // One list item is one choice from the field's own options source.
                                    {...(row.hint === null || row.hint.widget !== 'multiselect' ? {} : {
                                        renderLiteral: (value: unknown, onChange: (next: unknown) => void) => (
                                            <ActionInputFields
                                                fields={[{ ...(row.hint as EffectiveActionInputField), widget: 'select' }]}
                                                input={{ [row.key]: value }}
                                                editable={editable}
                                                frame="none"
                                                resolveFieldOptions={resolveFieldOptions}
                                                onPatch={(patch) => onChange(patch[row.key])}
                                                resolveFieldTestID={() => `${fieldId}-item-${index}-literal`}
                                            />
                                        ),
                                    })}
                                    testIDPrefix={`${fieldId}-item-${index}`}
                                />
                            ))
                        ) : binding.kind === 'object' ? Object.entries(binding.fields).map(([key, reference], index) => (
                            <View key={key}>
                                <Text style={workflowEditorStyles.actionFieldLabel}>{key}</Text>
                                <WorkflowValueReferenceEditor
                                    reference={reference as WorkflowValueReference}
                                    index={index}
                                    draft={props.draft}
                                    stepId={block.id}
                                    literalOnly={literalOnly}
                                    onChange={(next) => setBinding(row.key, { kind: 'object', fields: { ...binding.fields, [key]: next } })}
                                    testIDPrefix={`${fieldId}-field-${key}`}
                                />
                            </View>
                        )) : binding.kind === 'text' ? (
                            // A field that takes no typed words (a select) still reads the text it was given.
                            <WorkflowActionFieldTextValue draft={props.draft} binding={binding} testID={`${fieldId}-text`} />
                        ) : (
                            <WorkflowValueReferenceEditor
                                reference={binding as WorkflowValueReference}
                                index={0}
                                draft={props.draft}
                                stepId={block.id}
                                literalOnly={literalOnly}
                                initialLiteral={initialLiteral}
                                onChange={(next) => next.kind === 'literal' ? bindLiteral(next.value) : setBinding(row.key, next)}
                                {...(chosenLiteral === undefined ? {} : { renderLiteral: chosenLiteral })}
                                literalDisplayLabel={binding.kind === 'literal' && chosenLiteral === undefined
                                    ? formatWorkflowExecutionLiteral(binding.value, row.key) : null}
                                {...(row.required ? {} : { onRemove: () => { setGroupOpen(row.key, false); setBinding(row.key, undefined); }, label: row.label })}
                                testIDPrefix={fieldId}
                            />
                        )}
                    />
                );
            })}{!moreSettingsShown ? null : (
                <HappierPressable testID={`${rowPrefix}-more-settings`} accessibilityRole="button"
                    accessibilityLabel={t('workflows.page.blocks.moreSettings', { count: quietRows.length })}
                    onPress={() => setAllSettingsShown(true)} style={workflowEditorStyles.actionFieldRow}>
                    <View style={workflowEditorStyles.addRow}>
                        <Text style={workflowEditorStyles.footAction}>{t('workflows.page.blocks.moreSettings', { count: quietRows.length })}</Text>
                        <Icon name="caret-down" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
                    </View>
                </HappierPressable>
            )}</>}
            </WorkflowKindCard>
            {props.selected === true && block.actionId === REVIEW_START_ACTION_ID_V1 ? <WorkflowReviewOptionFields block={block} scope={catalogScope}
                editable={editable} onChange={props.onChangeBlock} /> : null}
            {props.slots?.reviewedCard ?? null}
            {props.slots?.footer ?? null}
        </View>
    );
}
