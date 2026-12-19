import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_MENU_ROW_METRICS, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { ExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { useExecutableParticipantSections, useExecutableParticipantDiscovery, useExecutableParticipantSectionsFromDiscovery,
    executableParticipantOptionId, type ExecutableParticipantDiscovery } from '@/components/discussions/useExecutableParticipantSections';
import { useDiscussionWorkflowProject } from '@/components/discussions/useDiscussionWorkflowProject';
import { WorkflowProjectTargetControl } from '@/components/workflows/editor/WorkflowProjectTargetControl';
import { SelectionList, type SelectionListFilter, type SelectionListOption, type SelectionListSectionDescriptor, type SelectionListStep } from '@/components/ui/selectionList';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { SelectionListTileFactButton } from '@/components/ui/selectionList/SelectionListTile';
import { SELECTION_LIST_TILE_COLUMNS } from '@/components/ui/selectionList/_constants';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getPermissionModeLabelForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import { isPermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useDetailsTabPresentationField } from '@/components/appShell/panes/details/workspace/detailsTabLifetime';
import { resolveExecutableModelParticipantDisplay, useExecutableParticipantLabels } from './useExecutableParticipantLabel';
import { t } from '@/text';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { ESCAPE_LAYER_PRIORITIES, EscapeLayerProvider, useEscapeLayer } from '@/keyboard/escape';

type WhoInput = Parameters<typeof useExecutableParticipantSections>[0];
export type ContextualStartComposerInput = WhoInput & Readonly<{
    /** A host-owned search field and the Who list share this query. */
    onQueryChange?: (query: string) => void;
    excludeSessionId?: string;
    selected: readonly ExecutableParticipantSelectionV1[];
    onReplace: (previous: ExecutableParticipantSelectionV1, next: ExecutableParticipantSelectionV1) => void;
    question: string;
    onQuestionChange: (question: string) => void;
    showWhere: boolean;
    onProject: (project: WorkflowProjectTargetV1 | null) => void;
    initialTarget?: WorkflowProjectTargetV1;
}>;

/** Discovery for the full participant flow. Run supplies its already-owned choices instead. */
export function useContextualStartParticipantSource(input: ContextualStartComposerInput) {
    const [readinessSessionId, setReadinessSessionId] = React.useState<string | null>(null);
    const discovery = useExecutableParticipantDiscovery({ ...input, readinessSessionId,
        onReadinessSessionChange: setReadinessSessionId });
    return useContextualStartParticipantSourceFromDiscovery(input, discovery);
}

/** Bind one picker's authored choices to discovery shared by all steps of its start. */
export function useContextualStartParticipantSourceFromDiscovery(input: ContextualStartComposerInput,
    discovery: ExecutableParticipantDiscovery) {
    const [query, setQuery] = React.useState('');
    const who = useExecutableParticipantSectionsFromDiscovery({ ...input, query: input.query ?? query }, discovery);
    const where = useDiscussionWorkflowProject(input.accountLifetime, input.enabled && input.showWhere, input.initialTarget);
    const { onProject } = input;
    React.useEffect(() => {
        if (input.enabled && input.showWhere) onProject(where.project);
    }, [input.enabled, input.showWhere, onProject, where.project]);
    const sections = React.useMemo(() => [...(who.peopleSection ? [who.peopleSection] : []), ...[...who.sections]
            .sort((a, b) => Number(a.id !== 'agents-models') - Number(b.id !== 'agents-models')).map(section => ({ ...section,
            // A tile names its kind in its fact line, under All only (`ContextualStartComposerBody`); a Bot's pill goes.
            options: section.options.filter(option => option.id !== `session:${input.excludeSessionId}`).map(option => ({
                ...option, titleAccessory: undefined,
                ...(option.id.startsWith('session:') ? { testID: `second-opinion.reviewer:${option.id.slice('session:'.length)}` } : {}),
            })),
        }))].map(section => ({ category: section.id === 'people' ? 'person' as const
            : section.id === 'agents-models' ? 'newAgent' as const
                : section.id === 'agents-bots' ? 'bot' as const : 'session' as const, section })),
    [input.excludeSessionId, who.peopleSection, who.sections]);
    const selectedIds = React.useMemo(() => new Set([
        ...input.selected.flatMap(selection => {
            const id = executableParticipantOptionId(selection);
            return id ? [id] : [];
        }),
        ...(input.people?.chosen.map(principal => principal.key) ?? []),
    ]), [input.people?.chosen, input.selected]);
    return {
        enabled: input.enabled, busy: input.busy,
        sections,
        selectedIds,
        participants: { input, who },
        search: { value: input.query ?? query, onChange: input.onQueryChange ?? setQuery },
        question: { value: input.question, onChange: input.onQuestionChange },
        where: input.showWhere ? { accountLifetime: input.accountLifetime, ...where, testIDPrefix: 'second-opinion' } : null,
    } satisfies ContextualStartSource;
}

export type ContextualStartAdmissibleSet = Readonly<{
    /** `engine`: review engines a Reviews start offers beside agents (Reviews lab start-who). */
    who: readonly ('newAgent' | 'session' | 'bot' | 'person' | 'engine')[];
    machine: 'select' | 'fixed';
    folder: 'select' | 'fixed';
}>;

export type ContextualStartSource = Readonly<{
    enabled: boolean;
    busy?: boolean;
    sections: readonly Readonly<{ category: ContextualStartAdmissibleSet['who'][number]; section: SelectionListSectionDescriptor }>[];
    selectedIds: ReadonlySet<string>;
    participants?: Readonly<{ input: ContextualStartComposerInput; who: ReturnType<typeof useExecutableParticipantSections> }>;
    search?: Readonly<{ value: string; onChange: (value: string) => void }>;
    question?: Readonly<{ value: string; onChange: (value: string) => void }>;
    where: (Pick<React.ComponentProps<typeof WorkflowProjectTargetControl>, 'accountLifetime' | 'target' | 'machineName' | 'machines' | 'machineHomeDir' | 'testIDPrefix'>
        & Readonly<{ choose?: React.ComponentProps<typeof WorkflowProjectTargetControl>['onChange'] }>) | null;
}>;

/** One admissibility decision and one presentation over the domain owner's supplied choices. */
export function useContextualStartComposer(source: ContextualStartSource, admissible: ContextualStartAdmissibleSet): {
    source: ContextualStartSource;
    admissible: ContextualStartAdmissibleSet;
    where: ContextualStartSource['where'];
    rootStep: SelectionListStep;
    selectedIds: ContextualStartSource['selectedIds'];
} {
    const rootStep = React.useMemo<SelectionListStep>(() => {
        const sections = source.sections.filter(entry => admissible.who.includes(entry.category)).map(entry => entry.section);
        return { id: 'contextual-start-who', sections,
            inputPlaceholder: sections.some(section => section.kind === 'dynamic')
                ? t('session.collaboration.discussion.manage.invitePlaceholder') : undefined,
            // Nothing typed is not a search: an empty list says there is no one to choose yet, and No matches is
            // kept for a search that found nothing.
            emptyStateLabel: t('session.collaboration.discussion.controls.whoEmpty'),
            emptyStateForQuery: () => ({ label: t('selectionList.emptyMatch') }),
        };
    }, [admissible.who, source.sections]);
    const previousWhere = React.useRef(source.where);
    const where = source.where === null ? null : retainShallow(previousWhere.current ?? undefined, source.where);
    React.useLayoutEffect(() => { previousWhere.current = where; }, [where]);
    const retained = React.useRef({ rootStep, target: where?.target, machineName: where?.machineName });
    React.useLayoutEffect(() => {
        if (source.enabled) retained.current = { rootStep, target: where?.target, machineName: where?.machineName };
    }, [source.enabled, rootStep, where?.target, where?.machineName]);
    const displayRoot = React.useMemo(() => {
        const current = source.enabled ? rootStep : retained.current.rootStep;
        return source.enabled && !source.busy ? current : ({ ...current,
        sections: current.sections.map(section => section.kind === 'static'
            ? { ...section, options: section.options.map(option => ({ ...option, disabled: true })) }
            : { ...section, resolve: async () => ({ options: [] }) }),
        });
    }, [source.busy, source.enabled, rootStep]);
    const displayWhere = React.useMemo(() => where && (source.enabled ? where : { ...where,
        target: retained.current.target, machineName: retained.current.machineName ?? null }), [source.enabled, where]);
    return { source, admissible, where: displayWhere, rootStep: displayRoot, selectedIds: source.selectedIds };
}

export type ContextualStartComposerModel = ReturnType<typeof useContextualStartComposer>;

/** The same placement presentation and admissibility for a combined composer or Review's stepped body. */
export function ContextualStartWhere({ model, presentation = 'inline', part }: Readonly<{
    model: Pick<ContextualStartComposerModel, 'where' | 'admissible'> & Readonly<{ source: Pick<ContextualStartSource, 'enabled' | 'busy'> }>;
    /** `chip`: bordered chips on one line, for a sheet footer's Machine (lab `start-sheet`). */
    presentation?: 'inline' | 'chip';
    /** One half of a place the person chooses, for a sheet that keeps the Machine in its footer and the folder in its body. */
    part?: 'machine' | 'folder' }>) {
    const { source, where } = model;
    const busy = !source.enabled || source.busy === true;
    return where ? <WorkflowProjectTargetControl presentation={presentation} part={part} accountLifetime={where.accountLifetime}
        target={where.target} machineName={where.machineName} machineHomeDir={where.machineHomeDir}
        machines={busy || model.admissible.machine === 'fixed' ? undefined : where.machines}
        directoryEditable={!busy && model.admissible.folder === 'select'}
        onChange={busy || model.admissible.folder === 'fixed' ? undefined : where.choose} testIDPrefix={where.testIDPrefix} /> : null;
}

/**
 * The folded Who list (lab flows `ask`): about four mixed top picks, so the question and what they can
 * read stay in reach without scrolling. Presentation only; the owner's ranking decides which ones.
 */
const WHO_PREVIEW = { total: 6, newAgent: 2, session: 1, bot: 1, engine: 1 } as const;

/** The kind a tile names first in its fact line under All (lab qa-1216: "Session · 41 min ago", "Bot"). */
const WHO_KIND_LABEL_KEYS = {
    newAgent: 'session.collaboration.discussion.participants.model',
    session: 'session.collaboration.discussion.participants.session',
    bot: 'sessionsList.conditionBot',
} as const;

/**
 * The list's own rows: Show all, Add an agent, and a Session list's state line ("Loading sessions…", More). They stay
 * rows under the tiles, in one section of their own; a choice that only opens its fix stays a tile.
 */
const isWhoCommand = (option: SelectionListOption) => option.id.startsWith('who:');
const isWhoState = (option: SelectionListOption) => option.id.startsWith('sessions:');
const isWhoListRow = (option: SelectionListOption) => isWhoCommand(option) || isWhoState(option);

/** A section's own state rows (More, Loading sessions…) stay right under its tiles; Show all and Add an agent end the list. */
function splitWhoCommands(sections: readonly SelectionListSectionDescriptor[]): SelectionListSectionDescriptor[] {
    const commands: SelectionListOption[] = [];
    const tiles = sections.flatMap((section): SelectionListSectionDescriptor[] => {
        if (section.kind !== 'static') return [section];
        const own = section.options.filter(option => !isWhoListRow(option));
        const state = section.options.filter(isWhoState).map(option => ({ ...option, command: true }));
        commands.push(...section.options.filter(isWhoCommand));
        return [
            ...(own.length > 0 || section.options.length === 0 ? [{ ...section, options: own }] : []),
            ...(state.length > 0 ? [{ kind: 'static' as const, id: `${section.id}:state`, options: state }] : []),
        ];
    });
    return commands.length > 0 ? [...tiles, { kind: 'static', id: 'who:commands', options: commands }] : tiles;
}

/** Under All the agent kinds read as one set of tiles (lab qa-1216): their choices flow into one grid, each naming its kind. */
function mergeWhoTiles(sections: readonly SelectionListSectionDescriptor[]): SelectionListSectionDescriptor[] {
    const merged = sections.flatMap(section => section.kind === 'static' ? section.options : []);
    const dynamic = sections.filter(section => section.kind !== 'static');
    return merged.length > 0 ? [{ kind: 'static', id: 'who:all', options: merged }, ...dynamic] : dynamic;
}

/**
 * The Who tiles for a host that draws them inside its own list under its one search (a share sheet): each agent
 * section's choices as tiles, and the list's own rows (Add an agent, a Session list's state) as rows after them.
 */
export function presentWhoSectionsAsTiles(sections: readonly SelectionListSectionDescriptor[]): SelectionListSectionDescriptor[] {
    return splitWhoCommands(sections).map(section => section.kind === 'static' && section.options.some(option => option.command !== true)
        ? { ...section, optionPresentation: 'tile' as const } : section);
}

/**
 * The Who list's filter chips (lab dpRev: All · Sessions · Bots · People, plus Engines where a Reviews start
 * offers them). New agents have no chip of their own: they are made with Add an agent, not found.
 */
type WhoFilter = 'all' | 'session' | 'bot' | 'person' | 'engine';
const WHO_FILTER_KINDS = ['session', 'bot', 'person', 'engine'] as const;
const WHO_FILTER_LABEL_KEYS = {
    all: 'session.collaboration.discussion.controls.whoFilterAll',
    session: 'session.collaboration.discussion.controls.whoFilterSessions',
    bot: 'session.collaboration.discussion.controls.whoFilterBots',
    person: 'session.collaboration.discussion.controls.whoFilterPeople',
    engine: 'session.collaboration.discussion.controls.whoFilterEngines',
} as const;

type ModelSelection = Extract<ExecutableParticipantSelectionV1, { kind: 'model' }>;

/**
 * Shared fields only; the host retains its existing admission controller and typed result adapter.
 * Lab dpRev: one Who list of what exists (Sessions, Bots, People, each naming its type); agents the
 * person adds lead it, checked, their recipe as the row's line with Change. "Add an agent" is the last
 * row and "+ Add agent" sits at the label's end (owner ruling: both stay); both open the same composer chips
 * under the list.
 * Change opens that recipe there too and sets the question aside until it closes.
 */
export function ContextualStartComposerBody({ model, whoLabel, whoHint, question, whoContent, whoAccessory, details, presentationKey, whoCommandScope, choice = 'multiple' }: Readonly<{
    model: ContextualStartComposerModel;
    /**
     * `single`: the host keeps one choice (`selectedIds` holds at most one) and replaces it from each tile's
     * `onSelect`. Tiles draw no box, and the list folds back to the chosen tile once a new one is taken.
     */
    choice?: 'multiple' | 'single';
    /** The host's stable step identity within its Details tab, when responsive presenters remount. */
    presentationKey?: string;
    whoCommandScope?: string;
    /** The host's word for the list ("Who reviews" on a Reviews start); "Who answers" otherwise. */
    whoLabel?: string;
    /** A quiet note at the Who label's trailing edge ("Pick two or more to run Fresh opinions"). */
    whoHint?: string | null;
    /** A host's rich draft editor occupies the same question position as the plain text field. */
    question?: React.ReactNode;
    whoContent?: React.ReactNode;
    whoAccessory?: Readonly<{ label: string; render: (close: () => void) => React.ReactNode }>;
    details?: ReadonlyMap<string, () => React.ReactNode>;
}>) {
    const { theme } = useUnistyles();
    const { source } = model;
    const { participants } = source;
    const busy = !source.enabled || source.busy === true;
    const [detailId, setDetailId] = React.useState<string | null>(null);
    const detailLayer = useEscapeLayer({
        enabled: Platform.OS === 'web' && detailId !== null && details?.has(detailId) === true,
        priority: ESCAPE_LAYER_PRIORITIES.inputEditing,
        allowEditableTarget: true,
        onEscape: () => setDetailId(null),
    });
    const [accessoryOpen, setAccessoryOpen] = React.useState(false);
    const accessoryAnchorRef = React.useRef<View | null>(null);
    const closeAccessory = React.useCallback(() => setAccessoryOpen(false), []);
    const [expanded, setExpanded] = React.useState(false);
    const [localWhoFilter, setLocalWhoFilter] = React.useState<WhoFilter>('all');
    const tabFilter = useDetailsTabPresentationField(presentationKey ? `contextual-start:${presentationKey}:who-filter` : null);
    const whoFilter = tabFilter ? WHO_FILTER_KINDS.find(kind => kind === tabFilter.value) ?? 'all' : localWhoFilter;
    const setWhoFilter = tabFilter?.setValue ?? setLocalWhoFilter;
    const whoQuery = source.search?.value ?? '';
    // The tiles only ask which agents have a setup to open; a host that rebuilds its map each edit keeps them.
    const detailIdsKey = details ? [...details.keys()].join('\n') : '';
    const detailIds = React.useMemo(() => new Set(detailIdsKey === '' ? [] : detailIdsKey.split('\n')), [detailIdsKey]);
    const [whoEditing, setWhoEditing] = React.useState(() => source.selectedIds.size === 0);
    // Whether the open recipe adds an agent or changes a chosen one. Presentation only: the recipe
    // and its value stay with the participant owner.
    const [recipe, setRecipe] = React.useState<'add' | 'change' | null>(null);
    const editor = participants?.who.recipeEditor ?? null;
    const openRecipe = editor ? recipe : null;
    const onChoose = participants?.input.onChoose;
    const onReplace = participants?.input.onReplace;
    const editModel = participants?.who.editModel;
    const addAgent = model.admissible.who.includes('newAgent') ? participants?.who.addAgent ?? null : null;
    const startAdd = React.useCallback(() => { setRecipe('add'); addAgent?.(); }, [addAgent]);

    // Agents the person added are rows of the list (lab dpRev `two`): their name and Machine list are read here,
    // once, so the list's own rows can carry them.
    const addedSelections = React.useMemo(() => (participants?.input.selected ?? [])
        .filter((selection): selection is ModelSelection => selection.kind === 'model'), [participants?.input.selected]);
    const addedServerId = addedSelections[0]?.launch.executionTarget.serverId ?? null;
    const addedLabels = useExecutableParticipantLabels(addedSelections, addedServerId, addedSelections.length > 0);
    const addedMachines = useMachineListForServer(addedServerId ?? '', addedSelections.length > 0);
    const display = React.useMemo(() => {
        const categoryOf = new Map(source.sections.map(entry => [entry.section.id, entry.category] as const));
        const agentSections = model.rootStep.sections.filter(section => categoryOf.get(section.id) !== 'person');
        const peopleSections = model.rootStep.sections.filter(section => categoryOf.get(section.id) === 'person');
        // Agents the person added lead the list, checked, their recipe as the row's line and Change at its end.
        const added = addedSelections;
        const addedOptions: SelectionListOption[] = added.map((selection, index) => {
            const { launch } = selection;
            const shown = resolveExecutableModelParticipantDisplay(launch, addedMachines ?? []);
            return {
                id: `who:added:${index}`, testID: 'second-opinion.selected-model-row',
                icon: <SessionAgentCatalogIdentityIcon agentId={shown.agentId ?? launch.agentTarget.identity.localId}
                    machineId={launch.executionTarget.machineId} serverId={launch.executionTarget.serverId} size={ICON_SIZE.md} />,
                label: addedLabels[index] ?? t('session.collaboration.discussion.heldParticipant'),
                subtitle: formatRecipeSummary(launch, addedMachines ?? []),
                disabled: busy, onSelect: () => onChoose?.(selection),
                // The tile's fact line is its recipe, and opens it (lab qa-1216: the line opens the setup).
                rightAccessoryOutsidePressable: true,
                rightAccessory: <SelectionListTileFactButton testID="second-opinion.change-model"
                    label={formatRecipeSummary(launch, addedMachines ?? []) || t('common.change')}
                    accessibilityLabel={t('common.change')} expanded={openRecipe === 'change'}
                    disabled={busy || openRecipe !== null}
                    onPress={() => { setRecipe('change'); editModel?.(selection, next => onReplace?.(selection, next)); }} />,
            };
        });
        const addedSection: SelectionListSectionDescriptor[] = addedOptions.length > 0
            ? [{ kind: 'static', id: 'who:added', options: addedOptions }] : [];
        const addRow: SelectionListOption | null = addAgent ? {
            id: 'who:add-agent', testID: 'contextual-start-add-agent', command: true,
            icon: <Icon name="plus" size={ICON_SIZE.md} color={theme.colors.text.secondary} />,
            label: t('session.collaboration.discussion.secondOpinion.addAgent'),
            subtitle: t('session.collaboration.discussion.controls.addAgentLine'),
            disabled: busy || openRecipe !== null, onSelect: startAdd,
        } : null;
        const addSection: SelectionListSectionDescriptor[] = addRow ? [{ kind: 'static', id: 'who:add', options: [addRow] }] : [];
        const decorate = (option: SelectionListOption, sectionId: string): SelectionListOption => {
            const category = categoryOf.get(sectionId);
            const kindKey = whoFilter === 'all' && category && category in WHO_KIND_LABEL_KEYS
                ? WHO_KIND_LABEL_KEYS[category as keyof typeof WHO_KIND_LABEL_KEYS] : null;
            // Under All a tile names its kind first; under its own filter the kind goes without saying.
            const fact = option.command ? option.subtitle
                : [kindKey ? t(kindKey) : null, option.subtitle].filter(Boolean).join(' · ') || undefined;
            const shown = { ...option, subtitle: fact };
            if (!detailIds.has(option.id)) return shown;
            const toggle = () => setDetailId(current => current === option.id ? null : option.id);
            // A choice that cannot run yet (an Agent not ready on the Machine) is fixed from its line, in amber; the
            // tile itself opens the same fix. Otherwise the line opens its setup (lab qa-1216).
            const fixes = !option.onSelect && !option.openStep;
            return { ...shown, ...(fixes ? { command: true, onSelect: toggle } : {}), rightAccessoryOutsidePressable: true,
                rightAccessory: <SelectionListTileFactButton testID={`contextual-start-change:${option.id}`}
                    label={fact ?? t('common.change')} accessibilityLabel={t('common.change')}
                    expanded={detailId === option.id} tone={fixes ? 'attention' : undefined}
                    disabled={busy || (option.disabled && !fixes)} onPress={toggle} /> };
        };
        const decorateSection = (section: SelectionListSectionDescriptor): SelectionListSectionDescriptor => section.kind === 'static'
            ? { ...section, title: undefined, rightAccessory: undefined, count: undefined,
                options: section.options.map(option => decorate(option, section.id)) }
            : section;
        const selectedIds = new Set([...model.selectedIds, ...addedOptions.map(option => option.id)]);
        // Search and kind filters narrow choices, never the summary of what is already chosen.
        const allSections = [...addedSection, ...agentSections.map(decorateSection), ...peopleSections];
        const isState = (option: SelectionListOption) => option.id.startsWith('sessions:');
        const candidates = agentSections.flatMap(section => section.kind === 'static'
            ? section.options.filter(option => !isState(option)).map(option => ({ option, sectionId: section.id,
                category: categoryOf.get(section.id) ?? 'session' }))
            : []);
        const peopleChosen = (participants?.input.people?.chosen.length ?? 0) > 0;
        // A kind's chip narrows the list to that kind, whole: people, or one kind of agent row.
        if (whoFilter !== 'all') {
            const sections = whoFilter === 'person' ? peopleSections : [...agentSections
                .filter(section => categoryOf.get(section.id) === whoFilter)
                .map(decorateSection), ...addSection];
            return { step: { ...model.rootStep, sections: splitWhoCommands(sections) }, allSections, selectedIds, added };
        }
        // A short list shows whole, people after it; only a longer one folds (people then wait inside Show all).
        // A search reaches every row, so it never searches only the folded picks.
        const foldable = candidates.length > WHO_PREVIEW.total && whoQuery.trim() === '';
        if (expanded || !foldable) {
            // Each tile names its kind in its line, so the agent groups read as one grid (lab qa-1216 start-search).
            const agentTiles = mergeWhoTiles([...addedSection, ...agentSections.map(decorateSection)]);
            return { step: { ...model.rootStep, sections: splitWhoCommands([...agentTiles, ...peopleSections, ...addSection]) },
                allSections, selectedIds, added };
        }
        // Lab flows `ask`: a short mixed list of top picks. Whatever is chosen (or open) leads, then the
        // owner's first new agents, Session and Bot, in the order the owner already ranks them.
        const shown = new Set<string>();
        const top: Array<Readonly<{ option: SelectionListOption; sectionId: string }>> = [];
        const pinnedOf = new Map<string, number>();
        for (const { option, category, sectionId } of candidates) {
            if (!selectedIds.has(option.id) && option.id !== detailId) continue;
            shown.add(option.id); top.push({ option, sectionId });
            pinnedOf.set(category, (pinnedOf.get(category) ?? 0) + 1);
        }
        // A chosen row counts toward its kind, so the picks stay mixed (lab: chosen model, model, Session, Bot).
        const take = (category: string, quota: number) => {
            let count = quota - (pinnedOf.get(category) ?? 0);
            for (const { option, category: kind, sectionId } of candidates) {
                if (count <= 0 || top.length >= Math.max(WHO_PREVIEW.total, shown.size)) return;
                if (kind !== category || shown.has(option.id)) continue;
                shown.add(option.id); top.push({ option, sectionId }); count -= 1;
            }
        };
        take('newAgent', WHO_PREVIEW.newAgent);
        take('session', WHO_PREVIEW.session);
        take('bot', WHO_PREVIEW.bot);
        take('engine', WHO_PREVIEW.engine);
        // A kind with nothing to offer leaves its place to the next candidates in the owner's order.
        for (const { option, sectionId } of candidates) {
            if (top.length >= WHO_PREVIEW.total) break;
            if (!shown.has(option.id)) { shown.add(option.id); top.push({ option, sectionId }); }
        }
        const stateRows = agentSections.flatMap(section => section.kind === 'static'
            ? section.options.filter(option => isState(option) && option.id !== 'sessions:more') : []);
        const showAll: SelectionListOption = {
            id: 'who:show-all', testID: 'second-opinion.reviewers-more', command: true,
            icon: <Icon name="caret-down" size={ICON_SIZE.md} color={theme.colors.text.secondary} />,
            label: t('session.collaboration.discussion.secondOpinion.showAllReviewers', { count: candidates.length }),
            disabled: busy, onSelect: () => setExpanded(true),
        };
        const topSection: SelectionListSectionDescriptor = { kind: 'static', id: 'who:top',
            options: [...addedOptions, ...top.map(entry => decorate(entry.option, entry.sectionId))] };
        const commandSection: SelectionListSectionDescriptor = { kind: 'static', id: 'who:commands',
            options: [...stateRows, showAll, ...(addRow ? [addRow] : [])] };
        // People live inside Show all; ones already chosen stay in sight, as tiles under the picks.
        return { step: { ...model.rootStep, inputPlaceholder: peopleChosen ? model.rootStep.inputPlaceholder : undefined,
            sections: [topSection, ...(peopleChosen ? peopleSections : []), commandSection] }, allSections, selectedIds, added };
    }, [addAgent, addedLabels, addedMachines, addedSelections, busy, detailIds, detailId, editModel, expanded, onChoose, onReplace, participants?.input.people?.chosen, model.rootStep, model.selectedIds, openRecipe, source.sections, startAdd, theme.colors.text.secondary, whoFilter, whoQuery]);
    const chosenStep = React.useMemo<SelectionListStep>(() => {
        const staticIds = new Set(display.allSections.flatMap(section => section.kind === 'static'
            ? section.options.map(option => option.id) : []));
        const dynamicSelectedIds = [...display.selectedIds].filter(id => !staticIds.has(id));
        return { ...model.rootStep, inputPlaceholder: undefined,
            sections: display.allSections.flatMap((section): SelectionListSectionDescriptor[] => {
                if (section.kind !== 'static') return dynamicSelectedIds.length === 0 ? [] : [{ ...section,
                    resolverKey: JSON.stringify([section.resolverKey, dynamicSelectedIds]),
                    resolve: async (_query, signal) => {
                        const result = await section.resolve('', signal);
                        return { ...result, options: result.options.filter(option => display.selectedIds.has(option.id)) };
                    },
                }];
                const options = section.options.filter(option => display.selectedIds.has(option.id));
                return options.length > 0 ? [{ ...section, options }] : [];
            }),
        };
    }, [display.allSections, display.selectedIds, model.rootStep]);
    const hasChosen = chosenStep.sections.length > 0 || display.added.length > 0;
    const choosingWho = whoEditing || !hasChosen;
    const single = choice === 'single';
    const chosenKey = [...display.selectedIds].join('\n');
    const previousChosenKey = React.useRef(chosenKey);
    // A single choice is made once: taking a new tile folds the list back to it.
    React.useEffect(() => {
        if (single && chosenKey !== '' && chosenKey !== previousChosenKey.current) setWhoEditing(false);
        previousChosenKey.current = chosenKey;
    }, [single, chosenKey]);
    const listSelection = React.useMemo(() => single
        ? { kind: 'single' as const, selectedId: [...display.selectedIds][0] ?? null }
        : { kind: 'multiple' as const, selectedIds: display.selectedIds }, [display.selectedIds, single]);
    const toggleWhoEditing = () => setWhoEditing(value => !value);
    // Lab dpRev: the Who list always offers its search and, when it mixes kinds, one chip per kind beneath it.
    const presentKinds = React.useMemo(() => {
        const present = new Set(source.sections.filter(entry => model.admissible.who.includes(entry.category)
            && (entry.section.kind !== 'static' || entry.section.options.length > 0)).map(entry => entry.category));
        return WHO_FILTER_KINDS.filter(kind => present.has(kind));
    }, [model.admissible.who, source.sections]);
    // A search empties a kind without withdrawing it: its chip stays, at 0, so a chosen filter can always be left.
    const [offeredKinds, setOfferedKinds] = React.useState(presentKinds);
    React.useEffect(() => { if (whoQuery.trim() === '') setOfferedKinds(presentKinds); }, [presentKinds, whoQuery]);
    const whoKinds = React.useMemo(() => whoQuery.trim() === '' ? presentKinds
        : WHO_FILTER_KINDS.filter(kind => presentKinds.includes(kind) || offeredKinds.includes(kind)), [offeredKinds, presentKinds, whoQuery]);
    const choosingStep = React.useMemo<SelectionListStep>(() => source.search ? { ...display.step,
        inputPlaceholder: t(!whoKinds.includes('person') ? 'common.search' : whoKinds.includes('engine') ? 'session.collaboration.discussion.controls.whoSearchWithEngines'
            : 'session.collaboration.discussion.controls.whoSearch') } : display.step, [display.step, source.search, whoKinds]);
    // While a search is typed, each agent kind's chip says how many it found (lab qa-1216 start-search).
    const whoMatchCounts = React.useMemo(() => {
        if (whoQuery.trim() === '') return null;
        const counts = new Map<string, number>();
        for (const entry of source.sections) {
            if (entry.section.kind !== 'static' || !model.admissible.who.includes(entry.category)) continue;
            const found = entry.section.options.filter(option => !isWhoListRow(option)).length;
            counts.set(entry.category, (counts.get(entry.category) ?? 0) + found);
            counts.set('all', (counts.get('all') ?? 0) + found);
        }
        return counts;
    }, [model.admissible.who, source.sections, whoQuery]);
    const whoFilters = React.useMemo<readonly SelectionListFilter[]>(() => whoKinds.length < 2 ? []
        : (['all', ...whoKinds] as const).map(kind => ({ id: `who:${kind}`, testID: `contextual-start-who-filter:${kind}`,
            label: t(WHO_FILTER_LABEL_KEYS[kind]), selected: whoFilter === kind, disabled: busy,
            ...(whoMatchCounts && kind !== 'person' ? { count: String(whoMatchCounts.get(kind) ?? 0), reserveCount: true } : {}),
            onToggle: () => setWhoFilter(kind === 'all' || whoFilter === kind ? 'all' : kind) })),
    [busy, whoFilter, whoKinds, setWhoFilter, whoMatchCounts]);
    const changing = openRecipe === 'change';
    // The recipe closes itself when it resolves; the mode follows it.
    React.useEffect(() => { if (editor === null) setRecipe(null); }, [editor]);

    return <View testID="contextual-start-composer" style={styles.root}>
        <View>
            {/* The label's own actions slot keeps Change and the accessory together at its end, on its line. Add an agent
                is the list's own last row (lab presets-crews-final pcWho), so the label never offers it twice. */}
            <View style={styles.hang}>
                <CollectionListGroupLabel title={whoLabel ?? t('agentStart.chips.engineTitle')} presentation="menu"
                    actions={whoHint || hasChosen || whoAccessory ? <View style={styles.groupActions}>
                        {whoHint ? <Text style={styles.groupNote} numberOfLines={1}>{whoHint}</Text> : null}
                        {/* The role is a value picked from a menu: the bordered field select (U8 R2 E2). */}
                        {whoAccessory ? <View ref={accessoryAnchorRef} collapsable={false}><HappierPressable
                            testID="contextual-start-who-accessory" accessibilityRole="button"
                            accessibilityLabel={whoAccessory.label} expanded={accessoryOpen} hasPopup="menu"
                            disabled={busy} onPress={() => setAccessoryOpen(value => !value)} style={styles.fieldTrigger}>
                            {renderDropdownItemTriggerRightElement({ detail: whoAccessory.label, open: accessoryOpen,
                                detailColor: theme.colors.text.secondary, chevronColor: theme.colors.text.secondary,
                                field: resolveFieldBoxColors(theme, 'idle'), fieldSpan: 'intrinsic' })}
                        </HappierPressable></View> : null}
                        {/* A link keeps to its own line's start (the shared link's anchoring); its slot centres it on the
                            row beside the role field (U8 R4 E3). */}
                        {hasChosen ? <View style={styles.linkSlot}><TextLinkButton testID={`contextual-start-${choosingWho ? 'done' : 'change'}-who`}
                            tone="strong" size="meta" label={t(choosingWho ? 'common.done' : 'common.change')}
                            disabled={busy} onPress={toggleWhoEditing} /></View> : null}
                        {whoCommandScope && hasChosen && !busy ? <WhoEditCommand scope={whoCommandScope}
                            editing={choosingWho} onToggle={toggleWhoEditing} /> : null}
                    </View> : undefined} />
            </View>
            {/* Tiles stand on the form's edge, with the search over them (lab qa-1216); only the label hangs. */}
            <View>
                <SelectionList testID="contextual-start-who" rootStep={choosingWho ? choosingStep : chosenStep}
                    currentUiContextCommandScope={busy ? undefined : whoCommandScope}
                    inputValue={choosingWho ? source.search?.value : undefined}
                    onChangeInputValue={choosingWho ? source.search?.onChange : undefined}
                    inputAccessoryRow={choosingWho && whoFilters.length > 0
                        ? <SelectionListFilterChips filters={whoFilters} placement="row" edge="flush" testID="contextual-start-who-filters" /> : undefined}
                    selection={listSelection}
                    onSelect={() => undefined} onRequestClose={() => { if (whoCommandScope) setWhoEditing(false); }}
                    listAccessibilityLabel={whoLabel ?? t('agentStart.chips.engineTitle')}
                    optionsHostInlineControls selectionMark={single ? 'none' : 'trailingCheckbox'} surface="none" disableTransitions
                    optionPresentation="tile" columns={SELECTION_LIST_TILE_COLUMNS} inputPlacement="field"
                />
            </View>
            {/* Add and Change open the recipe here, under the list; it never covers the form. */}
            {editor}
            {detailId ? <EscapeLayerProvider layer={detailLayer}>{details?.get(detailId)?.()}</EscapeLayerProvider> : null}
            {/* Its menu stands on the shared anchored popover's own surface, hanging from the field. */}
            {whoAccessory ? <AgentInputContentPopover open={accessoryOpen} anchorRef={accessoryAnchorRef} anchor="field"
                testID="contextual-start-who-accessory.popover" onRequestClose={closeAccessory}
                header={{ title: whoAccessory.label, placement: 'label' }} keyboardShouldPersistTaps="handled"
                content={() => whoAccessory.render(closeAccessory)} /> : null}
            {whoContent}
        </View>
        {changing ? null : question ?? (source.question ? <FieldItem label={<View style={styles.hang}>
            <CollectionListGroupLabel title={t('session.collaboration.discussion.secondOpinion.question')} presentation="menu" />
        </View>}>
            <FieldTextInput testID="second-opinion.question" value={source.question.value} onChangeText={source.question.onChange}
                editable={!busy}
                accessibilityLabel={t('session.collaboration.discussion.secondOpinion.question')} />
        </FieldItem> : null)}
        {!changing ? <ContextualStartWhere model={model} /> : null}
    </View>;
}

function WhoEditCommand({ scope, editing, onToggle }: Readonly<{ scope: string; editing: boolean; onToggle: () => void }>) {
    const key = `${scope}.edit`;
    useCurrentUiContextLocalCommands([{
        key,
        title: t(editing ? 'common.done' : 'common.change'),
        description: `${key} — ${editing ? 'Finish editing the roster.' : 'Show other eligible reviewers.'}`,
        invoke: onToggle,
    }]);
    return null;
}

/** A chosen recipe in one quiet line: model, Machine, folder and what it may do. */
function formatRecipeSummary(launch: ModelSelection['launch'], machines: readonly Machine[]): string {
    const display = resolveExecutableModelParticipantDisplay(launch, machines);
    const machine = machines.find(entry => entry.id === launch.executionTarget.machineId);
    const folder = launch.directory.kind === 'path'
        ? formatPathRelativeToHome(launch.directory.path, machine?.metadata?.homeDir) : null;
    const permission = launch.permissionMode && isPermissionMode(launch.permissionMode) && display.agentId
        ? getPermissionModeLabelForAgentType(display.agentId, launch.permissionMode) : null;
    return [display.modelLabel, display.machineLabel, folder, permission].filter(Boolean).join(' · ');
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s12 },
    groupActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, flexShrink: 1, minWidth: 0 },
    // Headings, the question and the row marks share the form's one edge, so menu rows and their
    // group labels hang their own inset into the gutter and a chosen row's tint reaches past it.
    hang: { marginHorizontal: -HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx },
    groupNote: { ...Typography.variant('meta'), color: theme.colors.text.tertiary, flexShrink: 1 },
    fieldTrigger: { justifyContent: 'center' },
    linkSlot: { justifyContent: 'center' },
}));
