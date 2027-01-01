import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { useUnistyles } from 'react-native-unistyles';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';

import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowBlockKind, WorkflowLeafBlockSeed } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowStarterExampleSelection } from '@happier-dev/protocol/workflows/builtins/examples';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useRepositoryWorkflowCatalog } from '../library/useRepositoryWorkflowCatalog';
import { repositoryWorkflowStatus } from '../presentation/repositoryWorkflowPresentation';
import { WorkflowExamplesPopover } from '../library/WorkflowExamplesPopover';

import { AgentInputSelectionListPopover } from '@/components/sessions/agentInput/components/AgentInputSelectionListPopover';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Typography } from '@/constants/Typography';
import { resolvePluginContributedActionIconName } from '@/components/plugins/actions/pluginContributedActionPresentation';
import type { SelectionListKeyboardHint, SelectionListOption, SelectionListStep } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

import type { ActionJsonSchemaProjectionError } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { findWorkflowActionSpec } from '@/components/workflows/presentation/workflowActionCatalog';
import { useWorkflowActionCatalog } from '@/components/workflows/presentation/useWorkflowActionCatalog';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import {
    listBuiltinWorkflowReferenceOptions,
    useWorkflowReferenceLibrary,
    type WorkflowReferenceOption,
} from '@/components/workflows/presentation/workflowReferenceOptions';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { WorkflowBuiltinMark } from '@/components/workflows/presentation/WorkflowBuiltinMark';
import { workflowEditorStyles } from './workflowEditorStyles';
import { ACTION_SETTINGS_FAMILY_ORDER, ACTION_SETTINGS_FAMILY_TITLE_KEYS, resolveActionSettingsPlacement,
    type ActionSettingsFamily } from '@/components/settings/actions/actionSettingsFamily';
import type { ActionSettingsActionId } from '@happier-dev/protocol/actions/actionSettings';

/** The checkout a suite is a file of; `workflow` is its own file, once it has one. */
export type WorkflowAddTestRepository = Readonly<{ project: WorkflowProjectTargetV1; accountLifetime: ServerAccountScopeLifetime; workflow?: string }>;

/** What the Add menu asks its list to insert: a structure or Agent step by kind, a step-kind seed, or Check-first sugar. */
export type WorkflowAddBlockRequest =
    | Readonly<{ kind: WorkflowBlockKind }>
    | Readonly<{ kind: 'check_first' }>
    | WorkflowLeafBlockSeed
    /** A test joins its suite under the name it was picked by. */
    | Readonly<{ kind: 'workflow'; workflowRef: string; name: string }>;

/** The kinds an Add takes where the document takes only some: `null` adds one, a text says why it can't be added. */
export type WorkflowAddBlockOffers = Readonly<Partial<Record<'step' | 'action' | 'code' | 'wait', string | null>>>;

/**
 * One contextual Add control per block-list scope (04 §4.3, 07 S9): the step
 * kinds first — Agent step, Run a workflow ›, Action ›, Wait for you — then
 * structure — Side by side, Repeat, If. Run a workflow and Action push a
 * searchable step in the same canonical SelectionList popover.
 */
export function WorkflowAddBlockMenu(props: Readonly<{
    onAdd: (request: WorkflowAddBlockRequest) => void;
    onUseExample?: (example: WorkflowStarterExampleSelection) => void;
    /** Only these kinds are listed; absent lists every kind a Workflow has. */
    offers?: WorkflowAddBlockOffers | undefined;
    /** Names the scope the new block joins, for the accessible label. */
    scopeLabel: string;
    composerScope?: AuthoringComposerScope;
    /** This workflow's own reference, offered dimmed with its reason (it cannot run itself). */
    currentWorkflowRef?: string | null;
    /**
     * `row`: the end-of-list "+ Add". `inserter`: the gap between two blocks —
     * a hairline with a centred (+), revealed on hover or keyboard focus, and
     * shown on touch while a block in this list is selected (`revealed`). Both
     * open the same menu at the exact insertion position the caller binds. `connection`: the canvas's
     * (+) on a line between two cards, always shown while authoring. `place`: the canvas's empty list, whose one
     * place to add is drawn by the map, so this is its "+ Add" in words alone.
     */
    variant?: 'row' | 'inserter' | 'connection' | 'place';
    /** `connection` only: it stands on a failure path's rose line. */
    onFailurePath?: boolean;
    revealed?: boolean;
    /** `row` only: the host's own bar holds Add (a phone), so this row offers only Start from an example. */
    examplesOnly?: boolean;
    /**
     * `verb`: what a one-step sentence does (D10 "Automate this…"): Run a command, Send a message to a session,
     * Start a session, then Another step › with every workflow step Action. The host replaces its one step.
     * `test`: a suite's "Add tests…": the person's saved tests, then their other workflows. It stays open, so several
     * can be added in one go; the ones in `includedRefs` carry a check.
     */
    purpose?: 'add' | 'verb' | 'test';
    includedRefs?: ReadonlySet<string>;
    /** `test`: the checkout the suite is a file of, whose other files are offered first. */
    repository?: WorkflowAddTestRepository;
    /** A host that draws its own Add (the Sentence view's "Add another step" chip); the menu stays this one. */
    renderTrigger?: (trigger: Readonly<{ open: boolean; toggle: () => void; anchorRef: React.RefObject<View | null> }>) => React.ReactNode;
    testID?: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const touchPrimaryPointer = useHappierTouchPrimaryPointer(Platform.OS);
    const anchorRef = React.useRef<View>(null);
    const examplesAnchorRef = React.useRef<View>(null);
    const [open, setOpen] = React.useState(false);
    const [examplesOpen, setExamplesOpen] = React.useState(false);
    const close = React.useCallback(() => setOpen(false), []);

    if (props.renderTrigger !== undefined) {
        return (
            <>
                {props.renderTrigger({ open, toggle: () => setOpen((value) => !value), anchorRef })}
                {open ? (
                    <WorkflowAddBlockMenuPopover
                        composerScope={props.composerScope}
                        anchorRef={anchorRef}
                        onAdd={props.onAdd}
                        offers={props.offers}
                        onClose={close}
                        {...(props.purpose === undefined ? {} : { purpose: props.purpose })}
                        {...(props.includedRefs === undefined ? {} : { includedRefs: props.includedRefs })}
                        {...(props.repository === undefined ? {} : { repository: props.repository })}
                        {...(props.currentWorkflowRef === undefined ? {} : { currentWorkflowRef: props.currentWorkflowRef })}
                        {...(props.testID === undefined ? {} : { testID: props.testID })}
                    />
                ) : null}
            </>
        );
    }

    if (props.variant === 'connection' || props.variant === 'place') {
        const place = props.variant === 'place';
        return (
            <View ref={anchorRef} collapsable={false}>
                <HappierPressable
                    testID={props.testID}
                    accessibilityRole="button"
                    accessibilityLabel={t('workflows.editor.addAccessibility')}
                    accessibilityHint={props.scopeLabel}
                    onPress={() => setOpen((value) => !value)}
                    expanded={open}
                    hasPopup="menu"
                    style={(state) => [place ? workflowEditorStyles.placeAdd : workflowEditorStyles.connectionAdd,
                        !place && props.onFailurePath ? workflowEditorStyles.connectionAddFailure : null,
                        !place && (open || state.hovered) ? workflowEditorStyles.connectionTarget : null,
                        state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
                >
                    <Icon name="plus" size={place ? ICON_SIZE.xs : ICON_SIZE.xxs}
                        color={!place && props.onFailurePath ? theme.colors.state.danger.textForeground : theme.colors.text.secondary} />
                    {place ? <Text style={workflowEditorStyles.emptyPlaceLabel}>{t('workflows.page.blocks.paletteTitle')}</Text> : null}
                </HappierPressable>
                {open ? (
                    <WorkflowAddBlockMenuPopover
                        composerScope={props.composerScope}
                        anchorRef={anchorRef}
                        onAdd={props.onAdd}
                        offers={props.offers}
                        onClose={close}
                        {...(props.currentWorkflowRef === undefined ? {} : { currentWorkflowRef: props.currentWorkflowRef })}
                        {...(props.testID === undefined ? {} : { testID: props.testID })}
                    />
                ) : null}
            </View>
        );
    }

    if (props.variant === 'inserter') {
        // Under a finger a hidden inserter is inert: its target overlaps its neighbours' edges so the
        // gap stays the document's rhythm (lab P1), and it must never take a tap meant for them.
        const inert = touchPrimaryPointer && !open && props.revealed !== true;
        return (
            <View ref={anchorRef} collapsable={false} style={workflowEditorStyles.inserterSlot}
                pointerEvents={inert ? 'none' : 'auto'}
                {...(inert ? { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const } : {})}>
                <HappierPressable
                    testID={props.testID}
                    accessibilityRole="button"
                    accessibilityLabel={t('workflows.editor.addAccessibility')}
                    accessibilityHint={props.scopeLabel}
                    onPress={() => setOpen((value) => !value)}
                    expanded={open}
                    hasPopup="menu"
                    style={(state) => [
                        workflowEditorStyles.inserter,
                        open || props.revealed === true || state.hovered || state.focused
                            ? null
                            : workflowEditorStyles.inserterHidden,
                        state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
                    ]}
                >
                    <View style={workflowEditorStyles.inserterLine} />
                    <Icon name="plus" size={14} color={theme.colors.text.secondary} />
                    <View style={workflowEditorStyles.inserterLine} />
                </HappierPressable>
                {open ? (
                    <WorkflowAddBlockMenuPopover
                        composerScope={props.composerScope}
                        anchorRef={anchorRef}
                        onAdd={props.onAdd}
                        offers={props.offers}
                        onClose={close}
                        {...(props.currentWorkflowRef === undefined ? {} : { currentWorkflowRef: props.currentWorkflowRef })}
                        {...(props.testID === undefined ? {} : { testID: props.testID })}
                    />
                ) : null}
            </View>
        );
    }

    return (
        <View style={workflowEditorStyles.addRow}>
            {props.examplesOnly === true ? null : <View ref={anchorRef} collapsable={false}>
                <HappierPressable
                    testID={props.testID}
                    accessibilityRole="button"
                    accessibilityLabel={t('workflows.editor.addAccessibility')}
                    accessibilityHint={props.scopeLabel}
                    onPress={() => setOpen((value) => !value)}
                    expanded={open}
                    hasPopup="menu"
                    style={(state) => [
                        workflowEditorStyles.actionTarget,
                        workflowEditorStyles.addTrigger,
                        state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
                    ]}
                >
                    <Icon name="plus" size={16} color={theme.colors.text.primary} />
                    <Text style={workflowEditorStyles.addLabel}>{t('workflows.editor.add')}</Text>
                </HappierPressable>
            </View>}
            {props.onUseExample === undefined ? null : <View ref={examplesAnchorRef} collapsable={false}>
                <RoundButton testID={`${props.testID}-examples`} size="small" display="inverted"
                    title={t('workflows.examples.title')} onPress={() => setExamplesOpen(true)} />
            </View>}
            {open ? (
                <WorkflowAddBlockMenuPopover
                    composerScope={props.composerScope}
                    anchorRef={anchorRef}
                    onAdd={props.onAdd}
                        offers={props.offers}
                    onClose={close}
                    {...(props.currentWorkflowRef === undefined ? {} : { currentWorkflowRef: props.currentWorkflowRef })}
                    {...(props.testID === undefined ? {} : { testID: props.testID })}
                />
            ) : null}
            {examplesOpen ? <WorkflowExamplesPopover anchorRef={examplesAnchorRef} onRequestClose={() => setExamplesOpen(false)} onUse={props.onUseExample} /> : null}
        </View>
    );
}

const EMPTY_PROJECTION_ERRORS: Readonly<Record<string, ActionJsonSchemaProjectionError['code']>> = Object.freeze({});

/** The root consumes Action presets. Workflow choices are read when their step or root search needs them. */
/** The palette's rows lead with their name in the heavier weight, their description quiet under it (lab canvas-palette). */
const namedOptions = (options: readonly SelectionListOption[]): readonly SelectionListOption[] => options.map((option) => ({
    ...option, labelContent: () => <Text numberOfLines={1} style={workflowEditorStyles.paletteName}>{option.label}</Text>,
}));

function WorkflowAddBlockMenuPopover(props: Readonly<{
    composerScope?: AuthoringComposerScope;
    anchorRef: React.RefObject<View | null>;
    onAdd: (request: WorkflowAddBlockRequest) => void;
    onClose: () => void;
    offers?: WorkflowAddBlockOffers | undefined;
    purpose?: 'add' | 'verb' | 'test';
    includedRefs?: ReadonlySet<string>;
    repository?: WorkflowAddTestRepository;
    currentWorkflowRef?: string | null;
    testID?: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const [activeStepId, setActiveStepId] = React.useState<string | null>(null);
    const [searching, setSearching] = React.useState(false);
    const onActiveStepChange = React.useCallback((step: SelectionListStep) => {
        setActiveStepId(step.id);
        setSearching(false);
    }, []);
    const onChangeInputValue = React.useCallback((input: string) => setSearching(input.trim().length > 0), []);
    const searchingRoot = activeStepId === 'add-root' && searching;
    const library = useWorkflowReferenceLibrary({ enabled: props.purpose === 'test' || activeStepId === 'add-workflow' || searchingRoot });
    const libraryOptions = library.options;
    const files = useRepositoryWorkflowCatalog(props.repository?.project, props.repository?.accountLifetime, props.purpose === 'test');
    const fileOptions = React.useMemo(() => files.rows.map((row): WorkflowReferenceOption => ({ ref: row.workflow, title: row.displayTitle,
        ...(row.status !== 'available' ? { unavailableReason: repositoryWorkflowStatus(row) ?? t('common.unavailable') }
            : row.purpose === undefined ? {} : { purpose: row.purpose }) })), [files.rows]);
    const catalog = useWorkflowActionCatalog(props.composerScope);
    const [failedProjections, setFailedProjections] = React.useState<Readonly<{
        specs: typeof catalog.specs;
        errors: Readonly<Record<string, ActionJsonSchemaProjectionError['code']>>;
    }>>({ specs: catalog.specs, errors: EMPTY_PROJECTION_ERRORS });
    const projectionErrorsById = failedProjections.specs === catalog.specs ? failedProjections.errors : EMPTY_PROJECTION_ERRORS;
    const { onAdd, onClose } = props;
    const rootStep = React.useMemo((): SelectionListStep => {
        const add = (request: WorkflowAddBlockRequest) => () => {
            if (props.purpose !== 'test') onClose();
            onAdd(request);
        };
        const optionId = (suffix: string) => (props.testID === undefined ? suffix : `${props.testID}-${suffix}`);
        // The palette names its keys under its rows, shown only with a hardware keyboard (lab canvas-palette).
        const paletteKeyHints: SelectionListKeyboardHint[] = [
            { id: 'move', label: '↑↓', description: t('commandPalette.hints.move') },
            { id: 'insert', label: '↵', description: t('workflows.page.blocks.insertHint') },
            { id: 'close', label: 'esc', description: t('commandPalette.hints.close') },
        ];
        const workflowOption = (option: WorkflowReferenceOption): SelectionListOption => {
            const self = props.currentWorkflowRef !== undefined && props.currentWorkflowRef === option.ref;
            return {
                id: optionId(`workflow:${option.ref}`),
                label: option.title,
                icon: () => option.icon === undefined
                    ? <Icon name={WORKFLOW_BLOCK_KIND_GLYPH.workflow} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    : <WorkflowBuiltinMark icon={option.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
                ...(props.includedRefs?.has(option.ref) ? { rightAccessory: <Icon name="check" size={ICON_SIZE.xs}
                    color={theme.colors.text.secondary} accessibilityLabel={t('workflowSuites.page.inSuite')} /> } : {}),
                ...(option.unavailableReason !== undefined ? { subtitle: option.unavailableReason, disabled: true } : self
                    ? { subtitle: t('workflows.page.blocks.selfRef', { workflow: option.title }), disabled: true }
                    : {}),
                onSelect: () => {
                    if (self || option.unavailableReason !== undefined) return;
                    add(props.purpose === 'test' ? { kind: 'workflow', workflowRef: option.ref, name: option.title } : { kind: 'workflow', workflowRef: option.ref })();
                },
            };
        };
        const libraryAction = library.status === 'failed'
            ? { testID: optionId('workflow-retry'), label: t('common.retry'), onPress: library.retry }
            : library.hasMore && !library.loadingMore
                ? { testID: optionId('workflow-more'), label: t(library.loadMoreFailed ? 'common.retry' : 'common.more'), onPress: library.loadMore }
                : undefined;
        const workflowsStep: SelectionListStep = {
            id: 'add-workflow',
            title: t('workflows.page.blocks.menuRun'),
            inputPlaceholder: t('workflows.page.blocks.workflowSearch'),
            footerHints: paletteKeyHints,
            sections: [
                {
                    kind: 'static',
                    id: 'builtin',
                    title: t('workflows.page.blocks.builtin'),
                    options: listBuiltinWorkflowReferenceOptions().map(workflowOption),
                },
                ...(libraryOptions.length > 0 || libraryAction !== undefined || library.loadingMore ? [{
                    kind: 'static' as const,
                    id: 'library',
                    title: t('workflows.page.blocks.libraryGroup'),
                    ...(libraryAction === undefined ? {} : { action: libraryAction }),
                    ...(library.status === 'failed' ? { resultHint: library.failure?.title ?? t('workflows.loadFailedTitle') } : {}),
                    ...(library.loadingMore ? { note: t('common.loading') } : {}),
                    options: libraryOptions.map(workflowOption),
                }] : []),
            ],
        };
        if (props.purpose === 'test') {
            // A suite is no test of its own.
            const offered = [...fileOptions, ...libraryOptions].filter((option) => option.ref !== (props.repository?.workflow ?? props.currentWorkflowRef));
            const tests = offered.filter((option) => option.purpose === 'test');
            const others = offered.filter((option) => option.purpose !== 'test');
            const reading = library.status === 'loading' || library.loadingMore || files.loading;
            const last = {
                ...(libraryAction === undefined ? {} : { action: libraryAction }),
                ...(library.status === 'failed' ? { resultHint: library.failure?.title ?? t('workflows.loadFailedTitle') } : {}),
            };
            return {
                id: 'test-root',
                title: t('workflowSuites.page.addTests'),
                inputPlaceholder: t('common.search'),
                emptyStateLabel: reading ? t('common.loading') : t('workflowSuites.page.noOtherTests'),
                searchAcrossSections: true,
                sections: [
                    ...(files.failure === undefined ? [] : [{ kind: 'static' as const, id: 'files', title: t('workflows.destination.repository.title'), options: [],
                        resultHint: t('workflows.loadFailedTitle'), action: { testID: optionId('files-retry'), label: t('common.retry'), onPress: files.retry } }]),
                    ...(tests.length === 0 ? [] : [{ kind: 'static' as const, id: 'tests', title: t('workflowSuites.tests'),
                        options: tests.map(workflowOption), ...(others.length === 0 ? last : {}) }]),
                    ...(others.length === 0 && (tests.length > 0 || libraryAction === undefined) ? [] : [{ kind: 'static' as const, id: 'library',
                        title: t('workflowSuites.page.otherWorkflows'), options: others.map(workflowOption), ...last }]),
                ],
            };
        }
        const actionOption = (spec: (typeof catalog.specs)[number]): SelectionListOption => {
            const projectionError = spec.projectionError ?? projectionErrorsById[spec.id];
            const selectAction = () => {
                // Hydrate the chosen Action's form on demand so a malformed schema is refused at selection time
                // without building forms for the rest of the catalog.
                const resolved = findWorkflowActionSpec(spec.id, catalog.specs);
                if (resolved?.projectionError !== undefined) {
                    const code = resolved.projectionError;
                    setFailedProjections((current) => ({
                        specs: catalog.specs,
                        errors: { ...(current.specs === catalog.specs ? current.errors : EMPTY_PROJECTION_ERRORS), [spec.id]: code },
                    }));
                    return false;
                }
                add({ kind: 'action', actionId: spec.id, ...(spec.plugin ? { name: spec.title } : {}) })();
            };
            return {
                id: optionId(`action:${spec.id}`),
                label: spec.title,
                searchText: spec.id,
                subtitle: projectionError ? t('workflows.page.blocks.actionUnavailable', { action: spec.title }) : spec.description?.trim() || spec.plugin?.title,
                // A picker row says what the Action does in a glance; its whole description is on the step it adds.
                subtitleLines: 2,
                disabled: projectionError !== undefined,
                icon: () => <Icon name={spec.plugin ? resolvePluginContributedActionIconName(spec.plugin.icon) : spec.icon ?? 'lightning'}
                    size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
                // Host Actions sit under the host's own section title, so a row names its source only when it adds
                // something (a plugin, or where a host Action reaches: "Phone").
                ...(spec.plugin || spec.sourceLabel ? { rightAccessory: <Text numberOfLines={1} style={{ ...Typography.variant('meta'), color: theme.colors.text.tertiary }}>
                    {spec.plugin?.title ?? spec.sourceLabel}
                </Text> } : {}),
                onSelect: projectionError ? undefined : selectAction,
            };
        };
        // Host Actions stand under the same categories as Settings › Actions and the Action picker (one family owner).
        const hostActionOptions = new Map<ActionSettingsFamily, SelectionListOption[]>();
        const pluginActionOptions: SelectionListOption[] = [];
        const allActionOptions: SelectionListOption[] = [];
        const specsById = new Map<string, (typeof catalog.specs)[number]>();
        const resolverKeyParts: string[] = [];
        for (const spec of catalog.specs) {
            if (!specsById.has(spec.id)) specsById.set(spec.id, spec);
            const option = actionOption(spec);
            allActionOptions.push(option);
            if (spec.plugin) pluginActionOptions.push(option);
            else {
                const { category } = resolveActionSettingsPlacement(spec.id as ActionSettingsActionId);
                const options = hostActionOptions.get(category);
                if (options) options.push(option); else hostActionOptions.set(category, [option]);
            }
            resolverKeyParts.push(
                `${spec.id}\u0000${spec.title}\u0000${spec.description ?? ""}\u0000${spec.projectionError ?? projectionErrorsById[spec.id] ?? ""}\u0000${spec.icon ?? ""}\u0000${spec.sourceLabel ?? ""}\u0000${spec.plugin?.title ?? ""}\u0000${spec.plugin?.icon ?? ""}`,
            );
        }
        const actionDiscoveryLabel = catalog.phase === 'loading' ? t('common.loading') : undefined;
        const actionsStep: SelectionListStep = {
            id: 'add-action',
            title: t('workflows.page.blocks.menuAction'),
            inputPlaceholder: t('workflows.page.blocks.actionSearch'),
            footerHints: paletteKeyHints,
            emptyStateLabel: actionDiscoveryLabel,
            sections: [
                ...ACTION_SETTINGS_FAMILY_ORDER.flatMap((category) => {
                    const options = hostActionOptions.get(category);
                    return options ? [{ kind: 'static' as const, id: `host-actions:${category}`, title: t(ACTION_SETTINGS_FAMILY_TITLE_KEYS[category]), options }] : [];
                }),
                ...(catalog.phase === 'error' ? [{
                    kind: 'static' as const,
                    id: 'retry-actions',
                    // Happier's own Actions are listed without the Machine; what couldn't be read is then its plugins'.
                    title: t(catalog.specs.length > 0 ? 'workflows.plugins.fromPlugins' : 'workflows.actionTitles.host'),
                    resultHint: t('workflows.page.blocks.actionCatalogLoadFailed'),
                    action: { testID: optionId('action-retry'), label: t('common.retry'), onPress: catalog.retry },
                    options: [],
                }] : []),
                ...(pluginActionOptions.length > 0 ? [{
                    kind: 'static' as const, id: 'plugin-actions', title: t('workflows.plugins.fromPlugins'),
                    options: pluginActionOptions,
                }] : []),
            ],
        };
        const effectPresets = [
            { actionId: 'webhooks.call', suffix: 'webhook' },
            { actionId: 'machines.command.run', suffix: 'command' },
        ].flatMap(({ actionId, suffix }) => {
            const spec = specsById.get(actionId);
            return spec === undefined ? [] : [{ ...actionOption(spec), id: optionId(suffix) }];
        });
        // An Action this menu already lists as its own row is not found a second time.
        const actionSearch = (listed: readonly string[]) => ({
            kind: 'dynamic' as const, id: 'action-search', title: t('workflows.page.blocks.menuAction'),
            resolverKey: resolverKeyParts.join("\u0001"),
            visibleWhen: (input: string) => input.trim().length > 0,
            debounceMs: 0, loadingSkeletonRows: 0,
            resolve: async () => ({ options: allActionOptions.filter(option => !listed.some(id => option.id === optionId(`action:${id}`))) }),
        });
        const kindIcon = (name: React.ComponentProps<typeof Icon>['name']) => () => <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
        if (props.purpose === 'verb') {
            // A verb is the Action's own preset. While the catalog doesn't list that Action here (still reading, or this
            // Machine's Actions unreadable) the verb stays in the menu, unavailable, saying why: verbs never vanish.
            const verbPreset = (actionId: string, verb: 'command' | 'message', icon: React.ComponentProps<typeof Icon>['name']): SelectionListOption => {
                const listed = specsById.get(actionId);
                const spec = listed === undefined ? undefined : findWorkflowActionSpec(actionId, catalog.specs) ?? listed;
                const label = t(`workflows.sentence.verbs.${verb}Menu`);
                const projectionError = spec === undefined ? undefined : spec.projectionError ?? projectionErrorsById[spec.id];
                if (spec === undefined || projectionError !== undefined) return { id: optionId(`verb-${verb}`), label, icon: kindIcon(icon),
                    disabled: true, subtitle: catalog.phase === 'loading' ? t('common.loading')
                        : t('workflows.page.blocks.actionUnavailable', { action: label }) };
                const { rightAccessory: _source, ...option } = actionOption(spec);
                return { ...option, id: optionId(`verb-${verb}`), label, subtitle: t(`workflows.sentence.verbs.${verb}Sub`), icon: kindIcon(icon) };
            };
            return {
                id: 'verb-root',
                title: t('workflows.sentence.verbs.title'),
                inputPlaceholder: t('common.search'),
                emptyStateLabel: actionDiscoveryLabel,
                searchAcrossSections: true,
                sections: [
                    { kind: 'static', id: 'verbs', options: [
                        verbPreset('machines.command.run', 'command', 'terminal'),
                        verbPreset('session.message.send', 'message', 'chat-circle'),
                        { id: optionId('verb-session'), label: t('workflows.sentence.verbs.sessionMenu'), subtitle: t('workflows.sentence.verbs.sessionSub'),
                            icon: kindIcon('sparkle'), onSelect: add({ kind: 'step' }) },
                    ] },
                    { kind: 'static', id: 'another', options: [
                        { id: optionId('verb-another'), label: t('workflows.sentence.verbs.anotherMenu'), subtitle: t('workflows.sentence.verbs.anotherSub'),
                            subtitleLines: 2, icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.action), openStep: actionsStep },
                    ] },
                    actionSearch(['machines.command.run', 'session.message.send']),
                ],
            };
        }
        const { offers } = props;
        const kindOption = (kind: WorkflowBlockKind | 'action' | 'wait' | 'workflow' | 'check_first', option: SelectionListOption): readonly SelectionListOption[] => {
            if (offers === undefined) return [option];
            const reason = kind === 'step' || kind === 'action' || kind === 'code' || kind === 'wait' ? offers[kind] : undefined;
            if (reason === undefined) return [];
            if (reason === null) return [option];
            const { onSelect: _add, openStep: _open, ...named } = option;
            return [{ ...named, subtitle: reason, disabled: true }];
        };
        const codeOption = kindOption('code', { id: optionId('code'), label: t('workflows.page.blocks.codeTitle'), subtitle: t('workflows.page.blocks.codeSub'), icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.code), onSelect: add({ kind: 'code' }) });
        const moreKinds = [
            ...(offers === undefined ? codeOption : []),
            ...kindOption('check_first', { id: optionId('check-first'), label: t('workflows.page.blocks.checkFirstTitle'), subtitle: t('workflows.page.blocks.checkFirstSub'), icon: kindIcon('shield-check'), onSelect: add({ kind: 'check_first' }) }),
            ...(offers === undefined || offers.action === null ? effectPresets : []),
            ...kindOption('finish', { id: optionId('finish'), label: t('workflows.page.blocks.finishTitle'), subtitle: t('workflows.page.blocks.finishSub'), icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.finish), onSelect: add({ kind: 'finish' }) }),
        ];
        return {
            id: 'add-root',
            title: t('workflows.editor.add'),
            inputPlaceholder: t('workflows.page.blocks.paletteSearch'),
            emptyStateLabel: actionDiscoveryLabel,
            searchAcrossSections: true,
            footerHints: paletteKeyHints,
            sections: [
                {
                    // The eight kinds of the design, in its order and words, under no heading (lab workflow-canvas-v2-1205
                    // canvas-palette). A kind is also found by the name its step carries ("If", "Repeat", "Wait for you").
                    kind: 'static',
                    id: 'kinds',
                    options: namedOptions([
                        ...kindOption('step', { id: optionId('step'), label: t('workflows.editor.addStep'), subtitle: t('workflows.page.blocks.agentSub'), icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.step), onSelect: add({ kind: 'step' }) }),
                        ...kindOption('action', { id: optionId('action'), label: t('workflows.page.blocks.menuAction'), subtitle: t('workflows.page.blocks.menuActionSub'), icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.action), openStep: actionsStep }),
                        ...(offers === undefined ? [] : codeOption),
                        ...kindOption('workflow', { id: optionId('workflow'), label: t('workflows.page.blocks.menuRun'), subtitle: t('workflows.page.blocks.menuRunSub'), icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.workflow), openStep: workflowsStep }),
                        ...kindOption('if', { id: optionId('if'), label: t('workflows.editor.unnamedIf'), subtitle: t('workflows.page.blocks.ifSub'), exactSearchText: t('workflows.editor.addIf'),
                            searchText: `${t('workflows.editor.addIf')} ${t('workflows.editor.otherwise')} ${t('workflows.editor.branch')}`, icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.if), onSelect: add({ kind: 'if' }) }),
                        ...kindOption('loop', { id: optionId('loop'), label: t('workflows.editor.unnamedLoop'), subtitle: t('workflows.page.blocks.loopSub'), exactSearchText: t('workflows.editor.addLoop'),
                            searchText: t('workflows.editor.addLoop'), icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.loop), onSelect: add({ kind: 'loop' }) }),
                        ...kindOption('parallel', { id: optionId('parallel'), label: t('workflows.editor.addParallel'), subtitle: t('workflows.page.blocks.parallelSub'),
                            searchText: `${t('workflows.editor.unnamedParallel')} ${t('workflows.editor.branch')}`, icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.parallel), onSelect: add({ kind: 'parallel' }) }),
                        ...kindOption('group', { id: optionId('group'), label: t('workflows.page.blocks.menuGroup'), subtitle: t('workflows.page.blocks.groupSub'), icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.group), onSelect: add({ kind: 'group' }) }),
                        ...kindOption('wait', { id: optionId('wait'), label: t('workflows.page.blocks.menuWait'), subtitle: t('workflows.page.blocks.menuWaitSub'), exactSearchText: t('workflows.page.blocks.waitTitle'),
                            searchText: t('workflows.page.blocks.waitTitle'), icon: kindIcon(WORKFLOW_BLOCK_KIND_GLYPH.wait), onSelect: add({ kind: 'wait' }) }),
                    ]),
                },
                ...(moreKinds.length === 0 ? [] : [{
                    kind: 'static' as const,
                    id: 'more-kinds',
                    title: t('common.more'),
                    options: namedOptions(moreKinds),
                }]),
                ...(searchingRoot && offers === undefined ? [{
                    // Typing a workflow's name finds it here too, not only behind "Run a workflow ›" (DESIGN-9 N45).
                    kind: 'static' as const, id: 'workflow-search', title: t('workflows.page.blocks.menuRun'),
                    options: [...listBuiltinWorkflowReferenceOptions(), ...libraryOptions].map(workflowOption),
                }] : []),
                ...(offers === undefined || offers.action === null ? [actionSearch(['webhooks.call', 'machines.command.run'])] : []),
            ],
        };
    }, [searchingRoot, libraryOptions, library.hasMore, library.loadingMore, library.loadMore, library.loadMoreFailed, library.retry, library.status, library.failure,
        catalog.specs, catalog.phase, catalog.retry, projectionErrorsById, fileOptions, files.failure, files.loading, files.retry, props.repository?.workflow, onAdd, onClose, props.offers, props.currentWorkflowRef, props.includedRefs, props.purpose, props.testID, theme.colors.text.secondary, theme.colors.text.tertiary]);

    return (
        <AgentInputSelectionListPopover
            open
            anchorRef={props.anchorRef}
            rootStep={rootStep}
            onActiveStepChange={onActiveStepChange}
            onChangeInputValue={onChangeInputValue}
            optionPresentation="menu"
            // The editor's Add keeps one steady viewport across its submenus; the sentence's short verb list sizes
            // to its rows (lab builder:v:verbs) instead of hanging an empty box under four choices.
            heightBehavior={props.purpose === 'verb' || props.purpose === 'test' ? 'stabilizedContentHeight' : 'fixedToMaxHeight'}
            onSelect={() => {
                // Each option's own `onSelect` is the action source and closes the menu.
            }}
            onRequestClose={onClose}
            maxHeightCap={480}
            // The step palette is a narrow column beside the canvas card it inserts under (lab canvas-palette 340).
            maxWidthCap={340}
            // On a phone the palette is a bottom sheet under its title (lab canvas-palette 390).
            accessibilityLabel={props.purpose === 'test' ? t('workflowSuites.page.addTests') : props.purpose === 'verb' ? t('workflows.sentence.verbs.title') : t('workflows.page.blocks.paletteTitle')}
            phonePresentation="sheet"
            {...(props.testID === undefined ? {} : { testID: `${props.testID}-menu` })}
        />
    );
}
