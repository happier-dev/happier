import * as React from 'react';
import { Platform, View } from 'react-native';
import { HAPPIER_DRAG_GRIP_METRICS, HAPPIER_PAGE_METRICS, HappierFieldRow, HappierRoleMark, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import type { RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { CrewArtifactV1, CrewRowV1 } from '@happier-dev/protocol/sessions';

import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { STORE_KIND_GLYPHS } from '@/components/store/catalog/StoreItemMark';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { EntityDragGripTrigger, type EntityDragGripKeyEvent } from '@/components/ui/treeDragDrop/ui/EntityReleasePreview';
import { Item, ItemTitleQualifier } from '@/components/ui/lists/Item';
import { RowActionRevealSlot } from '@/components/ui/lists/RowActionRevealSlot';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { Text } from '@/components/ui/text/Text';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { useCommitOnBlurDraft, type CommitOnBlurDraft, type RegisterCommitOnBlurDraft } from '@/components/ui/forms/useCommitOnBlurDraft';
import { crewRoleProblemText, crewRowOwnSetupLabel, crewRowSetupLabel, crewRowTitle } from './crewRowPresentation';
import { listRolesByOrigin } from '@/components/roles/catalog/roleOrigins';
import { roleDisplayName, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { RoleCatalogState } from '@/components/roles/catalog/useRoleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { launchProfileSaveRefusalReason } from '@/components/settings/profiles/LaunchProfileSaveNotice';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useDeviceType } from '@/utils/platform/responsive';

import { CrewEditField } from './CrewEditField';
import { CrewInstructionsField, CrewRoleInstructions } from './CrewInstructionsField';
import { CrewSaveNotice } from './CrewSaveNotice';
import { projectCrewRowRoleModel } from './crewRoleAuthoring';
import { acceptsCrewChildren, projectCrewRows, updateCrewRow } from './crewRows';
import type { CrewRowSetupProblem } from './useCrewRowEngines';
import { useCrewRowDrag, type CrewRowDragContext } from './useCrewRowDrag';
import type { CrewEditorModel, CrewSaveFailure } from './useCrewEditor';

const NO_ROLE = 'no-role';
/** A page row's leading column: its mark and the gap before the title. */
const ROW_LEADING_PX = HAPPIER_PAGE_METRICS.rowLeadingColumnPx + HAPPIER_PAGE_METRICS.rowLeadingGapPx;
/** A Role a row can take: the lead and every Session row start a Session, so they leave out run-only Roles. */
export const acceptsCrewRole = (entry: RoleCatalogEntry, as: CrewRowV1['as']) =>
    entry.role.enabled && (as !== 'session' || entry.role.runsAs.kind === 'session');
/** A Role already in the crew can be used again only by a row with its own name. */
export const isCrewRoleUsed = (crew: CrewArtifactV1, roleId: string, exceptRowId?: string) =>
    [crew.lead, ...crew.members].some(row => row !== undefined && row.rowId !== exceptRowId && row.roleId === roleId);
/** Why a row's Setup can't run, in words. */
export function crewSetupProblemText(problem: CrewRowSetupProblem, row: Pick<CrewRowV1, 'setup'>, lead: boolean): string {
    return problem.kind === 'agentChangesFiles' ? t('errors.rolePolicyUnenforceable')
        : row.setup?.kind === 'custom' ? t('newSession.agentUnavailable')
        : t(row.setup?.kind === 'crew' ? 'crews.memberCrewGone' : lead ? 'crews.leadPresetGone' : 'crews.memberPresetGone', { name: problem.name });
}
const roleChoiceId = (id: string) => `role:${id}`;
/** The Role's own glyph: beside its name in a field or a menu, and as a row's mark while no Agent is known for it. */
function CrewRoleGlyph({ entry, size }: Readonly<{ entry: RoleCatalogEntry; size: number }>) {
    const { theme } = useUnistyles();
    return <HappierRoleMark roleId={entry.roleId} runsAs={entry.role.runsAs.kind}
        renderGlyph={glyph => <Icon name={glyph} size={size} color={theme.colors.text.secondary} />} />;
}
/** The Roles a row's menu offers, each with its glyph, under where they come from. */
export function crewRoleChoices(entries: readonly RoleCatalogEntry[], as: CrewRowV1['as']) {
    return listRolesByOrigin(entries.filter(entry => acceptsCrewRole(entry, as)))
        .map(({ entry, category }) => ({ id: roleChoiceId(entry.roleId), title: roleDisplayName(entry.role), category, entry,
            icon: <CrewRoleGlyph entry={entry} size={ICON_SIZE.xs} /> }));
}
export type CrewRowSetupControl = React.ComponentType<Readonly<{
    row: CrewRowV1; role?: RoleCatalogEntry; scope: ServerAccountScope | null; lead: boolean; hasChildren: boolean;
    /** Its Custom agent is being written; the row then gives it a line of its own. */
    editing: boolean; onEditingChange: (editing: boolean) => void;
    inheritedEngine?: RoleEngineV1;
    startedBySession?: boolean;
    onSelect: (value: CrewRowV1['setup']) => void;
    onSavePreset: (preset: AiLaunchProfile) => Promise<boolean>;
}>>;

export function CrewRosterRow(props: Readonly<{
    row: CrewRowV1;
    model: CrewEditorModel;
    roleEntries: readonly RoleCatalogEntry[];
    role?: RoleCatalogEntry;
    rolesStatus: RoleCatalogState['status'];
    roleProblem: 'gone' | 'off' | null;
    setupProblem?: CrewRowSetupProblem | null;
    agentId?: string | null;
    /** Its model and effort, beside the Agent's mark. */
    engineLabel?: string | null;
    /** The Agent of whoever starts it, for a Setup that names none. */
    inheritedEngine?: RoleEngineV1;
    /** Nobody in this list starts it: the Session that uses the list does. */
    startedBySession?: boolean;
    open: boolean;
    /** The row was just added with its Role: the Job is what is left to say. */
    focusJob: boolean;
    automations?: React.ReactNode;
    editable: boolean;
    offline: boolean;
    /** Someone else's Crew that this person may only use. */
    viewOnly?: boolean;
    lead: boolean;
    treeGuide?: React.ComponentProps<typeof Item>['treeGuide'];
    treeHasChildren: boolean;
    hasChildren: boolean;
    onOpen: () => void;
    registerDraft: (draft: CommitOnBlurDraft, rowId: string) => () => void;
    onOpenRole?: () => void;
    onAddUnder: (as: 'session' | 'subagent') => void;
    onDelete: () => void;
    dragContext: CrewRowDragContext;
    defaultSubagents: boolean;
    onKeyDown: (event: EntityDragGripKeyEvent) => boolean;
    dragging: boolean;
    stagedPlace: 'before' | 'inside' | 'after' | null;
    onSaveBranch?: () => void;
    onSaveRole?: () => void;
    onCopyRole?: () => void;
    SetupControl?: CrewRowSetupControl;
    /** Saves the Preset and gives the row it; what stopped either, or null. */
    onSavePreset: (preset: AiLaunchProfile) => Promise<CrewSaveFailure | null>;
}>) {
    const { row, role, lead, model, editable, hasChildren, open } = props;
    const { theme } = useUnistyles();
    const [roleNeedsLabel, setRoleNeedsLabel] = React.useState(false);
    const [menu, setMenu] = React.useState(false);
    const [hovered, setHovered] = React.useState(false);
    const [customAgent, setCustomAgent] = React.useState(false);
    const phone = useDeviceType() === 'phone';
    const id = `crew.row.${row.rowId}`;
    // Someone else's Crew names what its owner uses: what this person can't open there isn't shared with them.
    const notShared = props.viewOnly === true && (props.roleProblem === 'gone' || props.setupProblem?.kind === 'gone');
    const title = notShared && props.roleProblem && !row.label ? t(row.as === 'subagent' ? 'crews.subagent' : 'crews.session')
        : crewRowTitle(row, role, props.rolesStatus);
    const setup = crewRowSetupLabel(row.setup, crewRowOwnSetupLabel(row, role));
    // What the title alone does not say (lab nested:a): the lead, a subagent among Sessions, a renamed row's Role.
    const qualifier = [lead ? title === t('crews.lead') ? null : t('crews.lead') : row.as === 'subagent' && row.parentRowId ? t('crews.subagent') : null,
        // Open, the Role has its own field.
        !lead && !open && row.label && role && row.label !== roleDisplayName(role.role) ? roleDisplayName(role.role) : null,
    ].filter(Boolean).join(' · ');
    const [addUnder, setAddUnder] = React.useState(false);
    const canNest = !lead && acceptsCrewChildren(row);
    const otherAs = row.as === 'session' ? 'subagent' : 'session';
    // The lead and a Crew inside this one stay Sessions; the list of standard Subagents holds nothing else.
    const canToggleAs = !lead && !props.defaultSubagents && !(row.as === 'session' && row.setup?.kind === 'crew');
    const move = t('crews.moveTo');
    const drag = useCrewRowDrag(props.dragContext, row.rowId, title, lead, editable);
    const place = drag.pointerPlace ?? props.stagedPlace;
    const active = props.dragging || drag.active;
    // The fields stand under the row's title, at any depth; a phone keeps their width instead.
    const titleStart = HAPPIER_PAGE_METRICS.cardPaddingPx + (phone ? 0 : (props.treeGuide ? props.treeGuide.continues.length + 2 : 1) * ROW_LEADING_PX);
    // An open row's title is its name's own field, so another control closes it; focus goes with that change.
    const showsTitleField = open && !props.viewOnly;
    const rowRef = React.useRef<React.ComponentRef<typeof View>>(null);
    const closeRef = React.useRef<Readonly<{ focus: () => void }> | null>(null);
    const toggled = React.useRef(false);
    const registerDraft = useEventCallback((draft: CommitOnBlurDraft) => props.registerDraft(draft, row.rowId));
    const toggleRow = () => { toggled.current = true; props.onOpen(); };
    React.useEffect(() => {
        if (!toggled.current) return;
        toggled.current = false;
        if (Platform.OS === 'web') (showsTitleField ? closeRef : rowRef).current?.focus();
    }, [showsTitleField, open]);
    const change = <K extends 'label' | 'job' | 'instructions' | 'setup'>(key: K, value: CrewRowV1[K], startedFrom?: string) => {
        return model.commit(row.rowId, crew => updateCrewRow(crew, row.rowId, latest => latest[key] === value ? latest : { ...latest, [key]: value }),
            startedFrom === undefined ? undefined : crew => (projectCrewRows(crew).byId.get(row.rowId)?.row[key] ?? '') === startedFrom);
    };

    // The row's own Custom agent, named and saved. Why the Preset was refused is said beside its name; once it is
    // saved, a Crew that could not take it says so on the row, which can try that again.
    const saveCustomAgent = useEventCallback(async (name: string): Promise<string | null> => {
        if (!name) return t('profiles.nameRequired');
        if (row.setup?.kind !== 'custom') return null;
        const failure = await props.onSavePreset({ ...createEmptyCustomProfile(), ...row.setup.setup, name });
        if (failure?.presetRefusal) return launchProfileSaveRefusalReason(failure.presetRefusal);
        if (!failure) setCustomAgent(false);
        return null;
    });
    const promptPresetName = () => {
        let refused = '';
        void Modal.prompt(t('crews.saveAsPreset'), undefined, {
            placeholder: t('crews.presetName'), confirmText: t('common.save'), cancelText: t('common.cancel'),
            beforeConfirm: async value => {
                refused = await saveCustomAgent(value.trim()) ?? '';
                if (refused) throw new Error('crew_preset_not_saved');
            },
            describeFailure: () => refused,
        });
    };

    const problem = props.roleProblem ? { testID: `${id}.roleProblem`, fix: t('crews.chooseRole'),
        text: notShared ? t(lead ? 'crews.leadNotShared' : 'crews.memberNotShared') : crewRoleProblemText(props.roleProblem, role, lead) }
        : props.setupProblem ? { testID: `${id}.setupProblem`, fix: t('crews.chooseSetup'),
            text: notShared && props.setupProblem.kind === 'gone'
                ? t(!lead ? 'crews.memberNotShared' : row.setup?.kind === 'custom' ? 'crews.leadAgentNotShared' : 'crews.leadNotShared')
                : crewSetupProblemText(props.setupProblem, row, lead) } : null;
    const menuGlyph = (name: IconName, color: string = theme.colors.text.secondary) => <Icon name={name} size={ICON_SIZE.sm} color={color} />;
    const roleField = open ? <View style={styles.field}>
        <Text variant="label">{t('crews.role')}</Text>
        {editable ? <ValueFieldSelect testID={`${id}.role`} label={t('crews.role')} fill
                items={[{ id: NO_ROLE, title: t('crews.noRole'), disabled: !row.label },
                    ...crewRoleChoices(props.roleEntries, row.as)]}
                selectedId={row.roleId ? roleChoiceId(row.roleId) : NO_ROLE}
                // The field names the Role, never the row that lost it.
                selectedLabel={row.roleId && !role ? crewRowTitle({ roleId: row.roleId }, role, props.rolesStatus) : undefined}
                searchPlaceholder={t('roles.rail.searchPlaceholder')}
                onSelect={key => {
                    const chosen = props.roleEntries.find(entry => roleChoiceId(entry.roleId) === key);
                    if (chosen && !row.label && isCrewRoleUsed(model.current.crew, chosen.roleId, row.rowId)) {
                        setRoleNeedsLabel(true);
                        return;
                    }
                    setRoleNeedsLabel(false);
                    void model.commit(row.rowId, crew => updateCrewRow(crew, row.rowId, latest => {
                        const roleId = chosen?.roleId;
                        if (latest.roleId === roleId) return latest;
                        return { ...latest, roleId };
                    }));
                }} /> : <Text variant="body">{role ? roleDisplayName(role.role) : t('crews.noRole')}</Text>}
    </View> : null;
    const setupField = open ? <View style={styles.field}>
        <Text variant="label">{t('crews.setup')}</Text>
        {editable && props.SetupControl ? <props.SetupControl row={row} role={role} scope={props.dragContext.scope} lead={lead} hasChildren={hasChildren}
                editing={customAgent} onEditingChange={setCustomAgent} inheritedEngine={props.inheritedEngine} startedBySession={props.startedBySession}
                onSavePreset={async preset => await props.onSavePreset(preset) === null} onSelect={value => change('setup', value)} /> : <Text variant="body">{setup}</Text>}
    </View> : null;
    // The engine alone says what a Custom agent is.
    const facts = joinHappierFacts(props.engineLabel,
        row.setup && !(row.setup.kind === 'custom' && props.engineLabel) ? setup : null) || undefined;

    const closeRow = showsTitleField ? <IconButton testID={`${id}.close`} controlRef={control => { closeRef.current = control; }}
        accessibilityLabel={t('common.collapse')} expanded iconName="caret-up" variant="plain" onPress={toggleRow} /> : null;

    return <View style={open ? styles.openCard : undefined}>
        <View ref={drag.setHostRef} onLayout={drag.onLayout} onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
        <Item testID={id} subtitle={open ? undefined : row.job || undefined}
            // Open, the name is a field and the Setup below says what the row runs on (lab crewPage:open).
            {...(showsTitleField ? { title: <CrewRowTitleField testID={`${id}.label`} value={row.label ?? ''} qualifier={qualifier}
                placeholder={props.roleProblem === 'gone' ? t('crews.rowName') : role ? roleDisplayName(role.role) : title}
                offline={props.offline} registerDraft={registerDraft}
                normalize={text => text.trim() || (row.roleId ? '' : row.label ?? '')}
                onCommit={async (value, startedFrom) => {
                    if (value) setRoleNeedsLabel(false);
                    return await change('label', value || undefined, startedFrom) === null;
                }} /> } : { title, titleQualifier: qualifier || undefined, titleQualifierWhole: qualifier === t('crews.lead'), titleMeta: facts,
                onPress: toggleRow, pressableRef: rowRef, accessibilityState: { expanded: open } })}
            treeGuide={props.treeGuide} treeHasChildren={props.treeHasChildren && !open}
            // The Agent it starts on; a Role that starts on whichever Agent uses the list stands for itself.
            icon={role && !props.agentId ? <CrewRoleGlyph entry={role} size={ICON_SIZE.md} />
                : <AgentGlyphSlotMark agentId={props.agentId ?? null} slotPx={20} />}
            bottomElement={problem ? <CrewRowProblem testID={problem.testID} text={problem.text} action={editable && !open ? { label: problem.fix, onPress: props.onOpen } : undefined} /> : undefined}
            bottomElementInset="text" bottomElementOutsidePressable
            rightElementOutsidePressable
            rightElement={editable ? <RowActionRevealSlot revealed={phone || hovered || open || menu || active} style={styles.rowActions}>
                {!lead ? <EntityDragGripTrigger testID={`${id}.grip`} accessibilityLabel={move}
                    onPress={drag.open ?? (() => {})} onKeyDown={props.onKeyDown} active={active}
                    controlRef={drag.webPointer ? drag.dragRef : undefined} revealed={phone || hovered || open || active} />
                    // The lead never moves; its line keeps the grip's room so every row's text ends on one edge.
                    : <View style={styles.gripRoom} />}
                {/* Groups with a line between them and one icon column (lab crewPage:menu). */}
                <DropdownMenu open={menu} onOpenChange={setMenu} matchTriggerWidth={false} showCategoryTitles={false} separateCategories items={[
                    ...(canNest ? [
                        { id: 'add-session', category: 'add', icon: menuGlyph('plus'), title: t('crews.addSessionUnder', { name: title }) },
                        { id: 'add-subagent', category: 'add', icon: menuGlyph('git-branch'), title: t('crews.addSubagentUnder', { name: title }) },
                    ] : []),
                    ...(drag.open ? [{ id: 'move', category: 'move', icon: menuGlyph('arrow-elbow-down-right'), title: move, subtitle: t('crews.moveHint') }] : []),
                    ...(row.setup?.kind === 'custom' ? [{ id: 'save-preset', category: 'save', icon: menuGlyph('sliders-horizontal'), title: t('crews.saveAsPreset') }] : []),
                    ...(props.onSaveRole ? [{
                        id: 'save-role', category: 'save', icon: menuGlyph(STORE_KIND_GLYPHS.role),
                        title: t('crews.saveRole'),
                        subtitle: menu && projectCrewRowRoleModel(row) === null ? t('crews.saveRoleModelOmitted') : undefined,
                    }] : []),
                    ...(props.onCopyRole ? [{ id: 'copy-role', category: 'save', icon: menuGlyph('copy'), title: t('crews.copyRole') }] : []),
                    ...(canNest && hasChildren && props.onSaveBranch ? [{ id: 'branch', category: 'save', icon: menuGlyph('users'), title: t('crews.saveBranch') }] : []),
                    ...(canToggleAs ? [{ id: 'toggle-as', category: 'delete', icon: menuGlyph(otherAs === 'subagent' ? 'git-branch' : STORE_KIND_GLYPHS.role),
                        title: t(otherAs === 'subagent' ? 'crews.makeSubagent' : 'crews.makeSession'),
                        subtitle: t(otherAs === 'subagent' ? 'crews.makeSubagentHint' : 'crews.makeSessionHint'),
                        // A Role that only runs in the background can't be a Session of its own.
                        ...(role && role.role.enabled && !acceptsCrewRole(role, otherAs) ? { disabled: true,
                            disabledReason: `${roleDisplayName(role.role)} · ${t('roles.settings.runsAsBackgroundDescription')}` } : {}) }] : []),
                    { id: 'delete', category: 'delete', icon: menuGlyph('trash', theme.colors.state.danger.foreground), title: t('crews.removeFromCrew'), destructive: true },
                ]} onSelect={item => {
                    setMenu(false);
                    if (item === 'move') drag.open?.();
                    if (item === 'add-session') props.onAddUnder('session');
                    if (item === 'add-subagent') props.onAddUnder('subagent');
                    if (item === 'save-preset') promptPresetName();
                    if (item === 'save-role') props.onSaveRole?.();
                    if (item === 'copy-role') props.onCopyRole?.();
                    if (item === 'branch') props.onSaveBranch?.();
                    if (item === 'toggle-as') void model.toggleRowAs(row.rowId);
                    if (item === 'delete') props.onDelete();
                }} trigger={({ toggle }) => <IconButton
                    accessibilityLabel={t('crews.rowActions')} testID={`${id}.menu`}
                    iconName="dots-three" variant="plain" onPress={toggle} />} />
                {closeRow}
            </RowActionRevealSlot> : closeRow}
        />
        {place ? <View pointerEvents="none" style={[styles.dropPreview, styles[place]]} /> : null}
        </View>
        <CrewSaveNotice model={model} location={row.rowId} testID={`${id}.failure`} />
        {open ? <View style={[styles.fields, { paddingInlineStart: titleStart }]}>
            {customAgent ? <>{roleField}{setupField}</> : <HappierFieldRow testID={`${id}.roleSetup`} stack="narrow">{roleField}{setupField}</HappierFieldRow>}
            {roleNeedsLabel ? <Text variant="meta" accessibilityLiveRegion="polite">{t('crews.labelRepeatedRole')}</Text> : null}
            <CrewEditField testID={`${id}.job`} label={row.as === 'subagent' ? t('crews.useFor') : t('crews.job')}
                value={row.job} editable={!props.viewOnly} offline={props.offline} registerDraft={registerDraft}
                autoFocus={editable && props.focusJob} placeholder={t('crews.jobPlaceholder')}
                onCommit={async (value, startedFrom) => await change('job', value, startedFrom) === null} />
            {role ? <CrewRoleInstructions testID={`${id}.roleInstructions`} roleName={roleDisplayName(role.role)}
                instructions={readRoleInlineInstructionsV1(role.role.instructions)} onOpenRole={props.onOpenRole} /> : null}
            <CrewInstructionsField testID={`${id}.instructions`}
                label={role ? `${t(props.defaultSubagents ? 'crews.alsoForSubagent' : 'crews.alsoForCrew')} · ${t('crews.optional')}` : t('roles.settings.instructionsTitle')} value={row.instructions ?? ''}
                adds={role !== undefined} editable={!props.viewOnly} offline={props.offline} registerDraft={registerDraft}
                onCommit={async (value, startedFrom) => await change('instructions', value || undefined, startedFrom) === null} />
            {props.automations}
            {editable && canNest ? <DropdownMenu testID={`${id}.addUnder`} open={addUnder} onOpenChange={setAddUnder} matchTriggerWidth={false}
                items={[{ id: 'session', title: t('crews.session') }, { id: 'subagent', title: t('crews.subagent') }]}
                onSelect={as => props.onAddUnder(as === 'subagent' ? 'subagent' : 'session')}
                trigger={({ toggle }) => <ItemAddRow title={t('crews.addUnder', { name: title })} onPress={toggle} />} /> : null}
        </View> : null}
    </View>;
}

/** An open row's name in its field. Without one of its own its Role's stands there. */
function CrewRowTitleField(props: Readonly<{
    testID: string; value: string; placeholder: string; qualifier: string;
    offline: boolean; registerDraft: RegisterCommitOnBlurDraft;
    normalize: (text: string) => string; onCommit: (value: string, startedFrom: string) => Promise<boolean>;
}>) {
    const { draft, onChangeText, onBlur } = useCommitOnBlurDraft(props);
    return <View style={styles.title}>
        <FieldTextInput testID={props.testID} value={draft} editable={!props.offline} placeholder={props.placeholder}
            accessibilityLabel={t('crews.rowName')} onChangeText={onChangeText} onBlur={onBlur} style={styles.name} />
        {props.qualifier ? <ItemTitleQualifier whole>{props.qualifier}</ItemTitleQualifier> : null}
    </View>;
}

/** Why a row can't start, in one quiet line under its job (lab crewPage:missing), with the way out. */
export function CrewRowProblem({ text, action, testID }: Readonly<{ text: string; action?: Readonly<{ label: string; onPress: () => void }>; testID: string }>) {
    const { theme } = useUnistyles();
    return <View testID={testID} role="alert" style={styles.problem}>
        <Icon name="warning-circle" size={16} color={theme.colors.state.attention.foreground} />
        <View style={styles.problemBody}>
            <Text variant="meta" style={styles.problemText}>{text}</Text>
            {action ? <TextLinkButton testID={`${testID}.action`} label={action.label} onPress={action.onPress} /> : null}
        </View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    dropPreview: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 },
    before: { borderTopWidth: 2, borderColor: theme.colors.border.default },
    after: { borderBottomWidth: 2, borderColor: theme.colors.border.default },
    inside: { borderWidth: 2, borderColor: theme.colors.border.default },
    openCard: { backgroundColor: theme.colors.surface.inset, borderRadius: theme.borderRadius.md },
    title: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0 },
    // Room for a name, never the whole line (lab crewPage:open).
    name: { flexGrow: 0, flexShrink: 1, width: 180 },
    gripRoom: { width: HAPPIER_DRAG_GRIP_METRICS.pointer.box },
    rowActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    // The mark stays beside the first line; only the text and its action wrap.
    problem: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s6 },
    problemBody: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s6 },
    problemText: { flexShrink: 1, color: theme.colors.text.secondary },
    field: { gap: theme.space.s4 },
    fields: { gap: theme.space.s12, padding: theme.space.s12, paddingInlineEnd: theme.space.s16 },
}));
