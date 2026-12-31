import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { CrewArtifactV1, CrewRowV1 } from '@happier-dev/protocol/sessions';
import { findCrewRosterIssuesV1, type CrewStoreCopyV1 } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import { ArtifactCreateOwnerField } from '@/components/artifacts/owner/ArtifactCreateOwnerField';
import { readArtifactTeamOwnerChoices, type ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { CrewMark } from '@/agents/presentation/CrewMark';
import { useMemoryOffline } from '@/components/memory/useMemoryOffline';
import { CrewIconTiles } from '@/components/sessions/organization/CrewIconTiles';
import { useSaveLaunchProfile, type LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { STORE_KIND_GLYPHS } from '@/components/store/catalog/StoreItemMark';
import { StaysBehindNotice } from '@/components/profiles/StaysBehindNotice';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { useCommitOnBlurDraft, type RegisterCommitOnBlurDraft } from '@/components/ui/forms/useCommitOnBlurDraft';
import { useCommitOnBlurDrafts } from '@/components/ui/forms/useCommitOnBlurDrafts';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMenu, type PageHeaderMenuAction, type PageHeaderMenuIntent } from '@/components/ui/layout/PageHeaderEntityParts';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { COLLECTION_LIST_SEARCH_THRESHOLD } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ManagedSectionCount } from '@/components/settings/machines/managed/ManagedSectionCount';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import type { TreeInstruction } from '@/components/ui/treeDragDrop/treeDragDropTypes';
import { useProjectCrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { listRolesByOrigin } from '@/components/roles/catalog/roleOrigins';
import { describeRolePurpose, roleDisplayName, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { RoleCatalogState } from '@/components/roles/catalog/useRoleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';

import { CrewEditField } from './CrewEditField';
import { CrewFinishSetup } from './CrewFinishSetup';
import { authorCrewRowRole, copyCrewRowRole } from './crewRoleAuthoring';
import { CrewRowAutomationSummary } from './CrewRowAutomationSummary';
import { acceptsCrewRole, CrewRosterRow, isCrewRoleUsed, type CrewRowSetupControl } from './CrewRosterRow';
import { readCrewOwnership } from './crewOwnerGroups';
import { crewRoleProblem, crewRowTitle } from './crewRowPresentation';
import { CrewSaveNotice } from './CrewSaveNotice';
import { CrewSetupNeeds } from './CrewSetupNeeds';
import { crewCopiesInUse, type PreparedPortableCrewDraft } from './preparePortableCrewDraft';
import type { CrewEditorActions } from './crewEditorActions';
import { acceptsCrewChildren, crewBranch, deleteCrewBranch, moveCrewBranch, projectCrewRows, crewRowStarters, updateCrewRow } from './crewRows';
import type { useCrewRowEngines } from './useCrewRowEngines';
import type { CrewDraftPortability, CrewSourceSession } from './useOpenCrewDraft';
import { useCrewEditor, type CrewEditorInitial } from './useCrewEditor';
import type { CrewRowDragContext } from './useCrewRowDrag';
import { useCrewRowMove } from './useCrewRowMove';

type AddRow = Readonly<({ kind: 'lead' } | { kind: 'member'; as: 'session' | 'subagent'; parentRowId?: string }) & {
    /** A Role the crew already has: this row needs a name of its own first. */
    roleId?: string;
}>;
const NO_ROLE = 'no-role';
type CrewEditorProps = Readonly<{
    initial: CrewEditorInitial;
    scope?: ServerAccountScope | null;
    mode?: 'default-subagents';
    api: Pick<CrewEditorActions, 'get' | 'create' | 'update' | 'remove'>;
    depthLimit: number | null;
    roleEntries: readonly RoleCatalogEntry[];
    /** Once `ready`, a Role the catalog does not list is really gone. */
    rolesStatus: RoleCatalogState['status'];
    /** What a row starts on; `starters` are the rows it hangs from (`crewRowStarters`). */
    agentIdForRow?: ReturnType<typeof useCrewRowEngines>['agentIdForRow'];
    engineLabelForRow?: ReturnType<typeof useCrewRowEngines>['engineLabelForRow'];
    startEngineForRow?: ReturnType<typeof useCrewRowEngines>['startEngineForRow'];
    setupProblemForRow?: ReturnType<typeof useCrewRowEngines>['setupProblemForRow'];
    onCreated: (crewId: string) => void;
    onClose: () => void;
    initialOwner?: ArtifactTeamOwner;
    readSavedDestination?: PreparedPortableCrewDraft['readSavedDestination'];
    prepareCreate?: Parameters<typeof useCrewEditor>[4];
    resolveOpenRole?: (roleId: string) => (() => void) | undefined;
    /** Opens the Store listing a copied crew came from. */
    onOpenListing?: (source: CrewStoreCopyV1['lineage']['source']) => void;
    /** A later version of that listing. This Crew keeps its own until the person makes the new one theirs. */
    storeUpdate?: CrewStoreCopyV1['lineage']['source'] | null;
    /** The Session this draft, or the update just saved, came from. */
    fromSession?: CrewSourceSession;
    /** What a copy made from a Session left with it; said until the Crew is saved. */
    portability?: CrewDraftPortability;
    onOpenSession?: (sessionId: string) => void;
    onStart?: (crewId: string) => void;
    onShare?: (crewId: string, crew: CrewArtifactV1) => void;
    onPublish?: (crewId: string) => void;
    /** A copy to a Team or to yourself, or to whoever the person picks. */
    onCopy?: (crew: CrewArtifactV1, to: Readonly<{ kind: 'owner'; owner: ArtifactTeamOwner | undefined } | { kind: 'choose'; anchor?: PopoverAnchor }>) => unknown;
    /** What starts this crew, after its rows. */
    usedBy?: React.ReactNode;
    createRole?: (role: RoleArtifactV1) => Promise<ActionExecuteResult>;
    SetupControl?: CrewRowSetupControl;
}>;

export function CrewEditor(props: CrewEditorProps) {
    const allowLeaving = React.useRef<() => void>(undefined);
    const model = useCrewEditor(props.initial, props.api, crewId => { allowLeaving.current?.(); props.onCreated(crewId); },
        props.onClose, props.prepareCreate);
    const { crew, saved } = model.current;
    // The page saves a row's Custom agent as a Preset, so closing the row meanwhile changes nothing.
    const presetRefusal = React.useRef<LaunchProfileSaveRefusal | undefined>(undefined);
    const savePreset = useSaveLaunchProfile({ scope: props.scope ?? null, onRefusal: refusal => { presetRefusal.current = refusal; } });
    const saveRowPreset = async (rowId: string, preset: AiLaunchProfile) => await model.prepareRow(rowId, async () => {
        presetRefusal.current = undefined;
        const result = await savePreset(preset);
        return result ? { ok: true, apply: row => ({ ...row, setup: { kind: 'preset', presetId: result.profile.id, presetName: result.profile.name } }) }
            : { ok: false, error: 'action_failed', errorCode: 'action_failed', presetRefusal: presetRefusal.current };
    });
    const creating = saved === null;
    const parentIssues = React.useMemo(() => creating
        ? findCrewRosterIssuesV1(crew.members, crew.lead?.rowId).filter(issue => issue.path[1] === 'parentRowId')
        : [], [creating, crew.members, crew.lead?.rowId]);
    // Without the Home nothing can be saved, so the page stays readable and says so once.
    const { offline, since: offlineSince, notice: offlineNotice } = useMemoryOffline(props.scope?.serverId ?? '');
    const viewOnly = !creating && !hasResourceAccessLevelV1(saved.access, 'edit');
    const editable = !offline && !viewOnly;
    const [selectedOwner, setOwner] = React.useState(props.initialOwner);
    const savedDestination = props.readSavedDestination?.();
    const owner = savedDestination ? savedDestination.owner : selectedOwner;
    const editorId = React.useId();
    const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(() => new Set());
    const drafts = useCommitOnBlurDrafts(editable);
    // Adding a row chooses who does it, then asks for a name only when the Role does not give one.
    const [choosing, setChoosing] = React.useState<AddRow | null>(null);
    const [adding, setAdding] = React.useState<AddRow | null>(null);
    const [focusJobRowId, setFocusJobRowId] = React.useState<string | null>(null);
    const [iconOpen, setIconOpen] = React.useState(false);
    const [copyTeams, setCopyTeams] = React.useState(() => readCopyTeams(props.scope));
    const [needsLater, setNeedsLater] = React.useState(false);
    const [moveError, setMoveError] = React.useState<string | null>(null);
    const rows = React.useMemo(() => projectCrewRows(crew), [crew]);
    const roles = React.useMemo(() => new Map(props.roleEntries.map(role => [role.roleId, role])), [props.roleEntries]);
    const { agentIdForRow } = props;
    // The Crews its rows lead, and this one when someone else owns it: gone or not shared, and by whom.
    const crewIds = React.useMemo(() => [...crew.members.flatMap(row => row.setup?.kind === 'crew' ? [row.setup.crewId] : []),
        ...(saved && saved.access !== 'owner' ? [saved.crewId] : [])], [crew.members, saved]);
    const crewReferences = useProjectCrewReferences(props.scope ?? null, crewIds);
    // Without a lead, whichever Session uses this list starts its rows.
    const startedBySession = crew.lead === undefined;
    const setupProblem = (row: CrewRowV1) => {
        const problem = props.setupProblemForRow?.(row, crewRowStarters(rows, row), startedBySession ? null : undefined, crewReferences);
        // Start as asks for another Agent when the lead's own isn't there, so that doesn't stop the crew.
        return problem?.kind === 'gone' && row.setup?.kind === 'custom' && row.rowId === crew.lead?.rowId ? null : problem;
    };
    const agentIds = React.useMemo(() => agentIdForRow ? rows.ordered.map(({ row }) => agentIdForRow(row, crewRowStarters(rows, row), startedBySession)) : [],
        [agentIdForRow, rows, startedBySession]);

    const drop = async (rowId: string, instruction: TreeInstruction) => {
        setMoveError(instruction.kind === 'blocked' && instruction.reason !== 'same-position'
            ? instruction.reason === 'max-depth-exceeded' ? t('crews.depthExceeded') : t('crews.cannotMove') : null);
        if (!editable || instruction.kind === 'idle' || instruction.kind === 'blocked') return null;
        return model.commit(rowId, current => moveCrewBranch(current, rowId, instruction));
    };
    const move = useCrewRowMove(rows, props.depthLimit, (rowId, instruction) => { void drop(rowId, instruction); });
    const stagedTarget = move.instruction && 'targetId' in move.instruction ? move.instruction : null;
    const rowDrag: CrewRowDragContext = { scope: props.scope ?? null, editorId, rows, depthLimit: props.depthLimit, drop };
    const defaultSubagents = props.mode === 'default-subagents';
    const [identityDirty, setIdentityDirty] = React.useState(false);
    const isNewCrewDirty = !defaultSubagents && creating && (crew !== props.initial.crew || identityDirty);
    const isDirtyRef = React.useRef(false);
    if (creating) isDirtyRef.current = isNewCrewDirty;
    const prepareDeparture = useEventCallback(async () => {
        // The existing question lets the person keep editing or leave after a refused save.
        isDirtyRef.current = creating
            ? isNewCrewDirty || drafts.readDirty()
            : !(await drafts.save(true));
    });
    const prepareGuard = !viewOnly && (!defaultSubagents || expanded.size > 0) ? prepareDeparture : undefined;
    const readDirtyOnUnload = useEventCallback(() => isNewCrewDirty || drafts.readDirty());
    const { allowSavedNavigation } = useUnsavedDraftNavigationGuard({
        navigation: useNavigation(),
        enabled: !defaultSubagents || prepareGuard !== undefined,
        isDirty: isDirtyRef.current,
        isDirtyRef,
        prepareGuard,
        readDirtyOnUnload: prepareGuard ? readDirtyOnUnload : undefined,
        tag: 'CrewEditor.beforeRemove',
    });
    allowLeaving.current = allowSavedNavigation;

    function addRow(shape: AddRow, value: string) {
        const label = value.trim() || undefined;
        if (!label && !shape.roleId) return;
        const rowId = randomUUID();
        const row: CrewRowV1 = { rowId, as: shape.kind === 'lead' ? 'session' : shape.as, job: '',
            ...(label ? { label } : {}), ...(shape.roleId ? { roleId: shape.roleId } : {}) };
        setAdding(null);
        void model.commit(shape.kind === 'lead' ? 'lead' : shape.parentRowId ?? 'roster', current => {
            if (shape.kind === 'lead') return current.lead ? current : { ...current, lead: row };
            const member = shape.parentRowId ? { ...row, parentRowId: shape.parentRowId } : row;
            return { ...current, members: [...current.members, member] };
        });
        if (defaultSubagents && creating) void model.create();
        setExpanded(previous => new Set([...previous, rowId]));
        setFocusJobRowId(rowId);
    }

    const roleChoices = (shape: AddRow) => props.roleEntries.filter(entry => acceptsCrewRole(entry, shape.kind === 'lead' ? 'session' : shape.as));
    function startAdding(shape: AddRow) {
        if (roleChoices(shape).length > 0) setChoosing(shape);
        else setAdding(shape);
    }
    function choose(shape: AddRow, choice: string) {
        const role = roleChoices(shape).find(entry => entry.roleId === choice);
        if (role && !isCrewRoleUsed(crew, role.roleId)) addRow({ ...shape, roleId: role.roleId }, '');
        else setAdding(role ? { ...shape, roleId: role.roleId } : shape);
    }

    async function removeRow(rowId: string) {
        const branch = crew.lead?.rowId === rowId ? rows.ordered.slice(0, 1) : crewBranch(rows, rowId);
        const names = branch.map(({ row }) => crewRowTitle(row, row.roleId ? roles.get(row.roleId) : undefined, props.rolesStatus));
        const title = names[0];
        if (!title) return;
        if (await Modal.confirm(t('crews.deleteRow', { name: title }),
            names.length > 1 ? t('crews.deleteDescendants', { names: names.slice(1).join(', ') }) : '',
            { destructive: true, confirmText: t('common.delete') })) {
            void model.commit(rowId, current => deleteCrewBranch(current, rowId));
        }
    }

    // `continues` carries, per ancestor level, whether that level's connector runs on past this branch.
    const topSessions = (rows.children.get(undefined) ?? []).some(row => row.as === 'session');
    // `inTree` rows hang from a row above them; a Subagent of the whole crew stands on its section's own edge.
    const renderRows = (entries: readonly CrewRowV1[], inTree: boolean, continues: readonly boolean[] = [], closes = true): React.ReactNode => entries.map((row, index) => {
        const depth = rows.byId.get(row.rowId)!.depth;
        const children = rows.children.get(row.rowId) ?? [];
        const role = row.roleId ? roles.get(row.roleId) : undefined;
        const starters = crewRowStarters(rows, row);
        const createRole = props.createRole;
        const last = closes && index === entries.length - 1;
        return <React.Fragment key={row.rowId}>
            <CrewRosterRow key={model.reloaded?.location === row.rowId ? `${row.rowId}:${model.reloaded.serial}` : row.rowId}
                row={row} role={role} rolesStatus={props.rolesStatus} roleProblem={crewRoleProblem(row, role, props.rolesStatus)} setupProblem={setupProblem(row)} model={model} roleEntries={props.roleEntries}
                agentId={agentIdForRow?.(row, starters, startedBySession)} engineLabel={props.engineLabelForRow?.(row, starters, startedBySession)}
                inheritedEngine={props.startEngineForRow?.({ ...row, setup: undefined, roleId: undefined }, starters) ?? undefined} startedBySession={startedBySession} editable={editable} offline={offline} viewOnly={viewOnly} lead={row.rowId === crew.lead?.rowId}
                treeGuide={inTree ? { continues, last } : undefined}
                // Under the lead come its own rows, the crew's other Sessions and Add session.
                treeHasChildren={children.length > 0 || (row.rowId === crew.lead?.rowId && (editable || topSessions))}
                open={expanded.has(row.rowId)} focusJob={focusJobRowId === row.rowId} hasChildren={children.length > 0}
                automations={row.as === 'session' ? <CrewRowAutomationSummary row={row}
                    scope={props.scope ?? null} api={props.api} roles={roles} /> : undefined}
                registerDraft={drafts.registerDraft}
                onOpen={async () => {
                    const closing = expanded.has(row.rowId);
                    if (closing) {
                        if (!(await drafts.save(false, row.rowId))) return;
                    } else if (Platform.OS !== 'web' && expanded.size > 0) await drafts.save(false);
                    setExpanded(previous => {
                        const next = new Set(previous);
                        if (closing) next.delete(row.rowId);
                        else next.add(row.rowId);
                        return next;
                    });
                }}
                onOpenRole={expanded.has(row.rowId) && role ? props.resolveOpenRole?.(role.roleId) : undefined}
                onAddUnder={as => {
                    if (props.depthLimit !== null && depth >= props.depthLimit) { setMoveError(t('crews.depthExceeded')); return; }
                    setExpanded(previous => new Set([...previous, row.rowId]));
                    startAdding({ kind: 'member', as, parentRowId: row.rowId });
                }}
                onDelete={() => { void removeRow(row.rowId); }}
                dragContext={rowDrag} defaultSubagents={defaultSubagents}
                onKeyDown={event => move.onKeyDown(row.rowId, event)} dragging={move.staged?.rowId === row.rowId}
                stagedPlace={stagedTarget?.targetId !== row.rowId ? null : stagedTarget.kind === 'nest-into' ? 'inside'
                    : stagedTarget.kind === 'reorder-before' ? 'before' : 'after'}
                onSaveRole={!creating && createRole ? () => { void model.prepareRow(row.rowId, latest => authorCrewRowRole(latest, role, createRole)); } : undefined}
                onCopyRole={!creating && role && createRole ? () => { void model.prepareRow(row.rowId, () => copyCrewRowRole(role, createRole)); } : undefined}
                onSaveBranch={!creating && acceptsCrewChildren(row) ? () => { void model.saveBranch(row.rowId); } : undefined}
                SetupControl={props.SetupControl} onSavePreset={preset => saveRowPreset(row.rowId, preset)} />
            {/* The roster always shows its whole tree (lab crewPage:a); opening a row edits it in place. */}
            {/* What the lead starts shares one level with the crew's other Sessions, so its line runs on to them. */}
            {renderRows(children, true, inTree ? [...continues, !last] : [], row.rowId !== crew.lead?.rowId || (!editable && !topSessions))}
            {adding?.kind === 'member' && adding.parentRowId === row.rowId ? newRowField(adding)
                : choosing?.kind === 'member' && choosing.parentRowId === row.rowId
                    ? addRowControl(choosing, 'crew.add.under', t('crews.addUnder', { name: crewRowTitle(row, role, props.rolesStatus) })) : null}
        </React.Fragment>;
    });
    const newRowField = (shape: AddRow) => <View style={styles.notice}>
        <CrewEditField value="" autoFocus testID="crew.addRow.name"
            label={t('crews.rowName')} onCommit={value => { if (value.trim()) addRow(shape, value); }} />
        {shape.roleId ? <Text variant="meta">{t('crews.labelRepeatedRole')}</Text> : null}
    </View>;
    /** The Add row opens who can do it (lab create:adding): the Roles, then a row with instructions of its own. */
    const addRowControl = (shape: AddRow, testID: string, title: string, inTree = false) => <DropdownMenu testID={`${testID}.choose`}
        open={choosing !== null && sameAddPlace(choosing, shape)} onOpenChange={next => { if (next) startAdding(shape); else setChoosing(null); }}
        search={roleChoices(shape).length > COLLECTION_LIST_SEARCH_THRESHOLD} searchPlaceholder={t('roles.rail.searchPlaceholder')} matchTriggerWidth={false} showCategoryTitles
        items={[...listRolesByOrigin(roleChoices(shape)).map(({ entry, category }) => {
            const agentId = agentIdForRow?.({ rowId: entry.roleId, as: shape.kind === 'lead' ? 'session' : shape.as, roleId: entry.roleId, job: '' }, [], shape.kind !== 'lead' && startedBySession);
            return { id: entry.roleId, title: roleDisplayName(entry.role), category, subtitle: describeRolePurpose(entry.role), subtitleLines: 1,
                icon: agentId ? <AgentGlyphSlotMark agentId={agentId} slotPx={20} /> : undefined };
        }), { id: NO_ROLE, title: t('crews.noRole'), subtitle: t('crews.noRoleHint') }]}
        onSelect={choice => choose(shape, choice)}
        trigger={() => <ItemAddRow testID={testID} title={title} onPress={() => startAdding(shape)}
            treeGuide={inTree ? LAST_CHILD : undefined} />} />;
    const sessionCount = (crew.lead ? 1 : 0) + crew.members.filter(row => row.as === 'session').length;
    const subagentCount = crew.members.filter(row => row.as === 'subagent').length;
    const renderSection = (as: 'session' | 'subagent') => {
        const topLevel = (rows.children.get(undefined) ?? []).filter(row => row.as === as);
        // The lead is the root of the Sessions tree (lab crewPage:a), not a section of its own; Add session closes that tree.
        const inTree = as === 'session' && crew.lead !== undefined;
        const title = as === 'session' ? t('crews.sessions') : t('crews.subagents');
        const contents = <>
            {as === 'session' && editable && !crew.lead ? adding?.kind === 'lead'
                ? newRowField(adding)
                : addRowControl({ kind: 'lead' }, 'crew.add.lead', t('crews.addLead')) : null}
            {inTree && crew.lead ? renderRows([crew.lead], false) : null}
            {renderRows(topLevel, inTree, [], !editable)}
            {editable ? adding?.kind === 'member' && !adding.parentRowId && adding.as === as
                ? newRowField(adding)
                : addRowControl({ kind: 'member', as }, `crew.add.${as}`, t(as === 'session' ? 'crews.addSession' : 'crews.addSubagent'), inTree) : null}
        </>;
        return defaultSubagents ? contents : <ItemGroup title={title}
            titleAccessory={<ManagedSectionCount count={as === 'session' ? sessionCount : topLevel.length} />}
            description={as === 'session' ? t('crews.sessionsDescription') : t('crews.subagentsDescription')}>{contents}</ItemGroup>;
    };

    const mark = <CrewMark icon={crew.icon} agentIds={agentIds} size={24} presentation="stack" />;
    const iconLabel = t('crews.chooseIcon');
    const start = !creating && crew.lead && props.onStart
        ? {
            // Only the lead's own missing Role or preset stops Start (owner Q8, 12 Dec); a member's is said on its row.
            disabled: offline || setupProblem(crew.lead)?.kind === 'gone' || crewRoleProblem(crew.lead, crew.lead.roleId ? roles.get(crew.lead.roleId) : undefined, props.rolesStatus) !== null,
            onPress: () => props.onStart?.(saved.crewId) }
        : undefined;
    const ownership = saved && readCrewOwnership(saved);
    const teamName = saved?.ownerDisplayName;
    const own = saved ? crewReferences.get(saved.crewId) : undefined;
    const sharedBy = own?.kind === 'ready' ? own.sharedBy : undefined;
    const { onCopy, onShare, onPublish } = props;
    const menuActions: PageHeaderMenuAction[] = saved ? [
        // Each Team by name (lab owner:copy); until the Teams are known here, the chooser reads them.
        ...(!onCopy ? [] : copyTeams === null ? [{ id: 'copyTo', category: 'use', title: t('artifacts.browser.actions.copyTo'), testID: 'crew.copyTo', icon: 'users' as const,
            opensChooser: true, disabled: offline, onSelect: (intent?: PageHeaderMenuIntent) => { onCopy(crew, { kind: 'choose', anchor: intent?.anchor }); } }]
            : copyTeams.map((team, index) => ({ id: `copyTo:${team.id}`, category: 'use', testID: `crew.copyTo.${team.id}`, title: t('crews.copyToTeam', { name: team.title }),
                subtitle: index === 0 ? t('crews.copyToTeamHint', { name: team.title }) : undefined, disabled: offline,
                iconElement: <Avatar id={team.id} monogram={team.title} square size={ICON_SIZE.sm} imageUrl={team.logo?.url ?? null} thumbhash={team.logo?.thumbhash ?? null} />,
                onSelect: () => { onCopy(crew, { kind: 'owner', owner: { kind: 'team', teamId: team.id } }); } }))),
        ...(onCopy ? [{ id: 'duplicate', category: 'use', title: t('roles.settings.duplicate'), testID: 'crew.duplicate', icon: 'copy' as const, disabled: offline,
            onSelect: () => { onCopy(crew, { kind: 'owner', owner: undefined }); } }] : []),
        ...(ownership?.canShare && onShare ? [{ id: 'share', category: 'use', title: t('crews.shareMore'), subtitle: ownership.yours ? t('crews.shareHint') : undefined, testID: 'crew.share',
            icon: 'share-network' as const, disabled: offline, onSelect: () => { onShare(saved.crewId, crew); } }] : []),
        ...(ownership?.yours && onPublish ? [{ id: 'publish', category: 'use', title: t('crews.publish'), icon: 'storefront' as const, disabled: offline, onSelect: () => { onPublish(saved.crewId); } }] : []),
        ...(ownership?.canDelete ? [{ id: 'delete', category: 'delete', title: t('crews.deleteCrew'), icon: 'x' as const, destructive: true, disabled: offline, onSelect: async () => {
            if (await Modal.confirm(t('crews.deleteCrew'), crew.name, { destructive: true, confirmText: t('common.delete') })) await model.remove();
        } }] : []),
    ] : [];
    const menu = menuActions.length > 0 ? <PageHeaderMenu testID="crew.menu" actions={menuActions}
        onOpenChange={open => { if (open) setCopyTeams(readCopyTeams(props.scope)); }} /> : undefined;

    // Where a copied crew came from, as the listing read when it was copied.
    const { storeCopy } = saved ?? model.current;
    const listingFact = storeCopy?.title ? [{ key: 'listing', testID: 'crew.listing',
        text: storeCopy.publisherName ? t('crews.fromListingBy', { title: storeCopy.title, name: storeCopy.publisherName })
            : t('crews.fromListing', { title: storeCopy.title }),
        onPress: props.onOpenListing && (() => props.onOpenListing?.(storeCopy.lineage.source)) },
        ...(props.storeUpdate && props.onOpenListing ? [{ key: 'storeUpdate', testID: 'crew.storeUpdate', text: t('crews.newerInStore'),
            onPress: () => { if (props.storeUpdate) props.onOpenListing?.(props.storeUpdate); } }] : []),
    ] : [];
    const { fromSession, onOpenSession } = props;
    const sessionFact = fromSession ? [{ key: 'fromSession', testID: 'crew.fromSession',
        text: t(saved ? 'crews.updatedFromNamedSession' : 'crews.fromNamedSession', { name: fromSession.name }),
        onPress: onOpenSession && (() => onOpenSession(fromSession.sessionId)) }] : [];
    const { roles: copiedRoles = [], presets: copiedPresets = [] } = model.current;
    const inUse = crewCopiesInUse(crew, copiedPresets);
    const copied = creating ? [
        ...copiedRoles.filter(({ roleId }) => inUse.roleIds.has(roleId)).map(({ roleId, role }) => {
            const agentId = agentIdForRow?.({ rowId: roleId, as: 'subagent', roleId, job: '' });
            return { id: roleId, title: roleDisplayName({ ...role, roleId }), kind: t('artifacts.browser.kindOne.role'),
                icon: agentId ? <AgentGlyphSlotMark agentId={agentId} slotPx={20} /> : <Icon name={STORE_KIND_GLYPHS.role} /> };
        }),
        ...copiedPresets.filter(({ id }) => inUse.presetIds.has(id)).map(({ id, name: title }) => ({
            id, title, kind: t('artifacts.browser.kindOne.launchProfile'), icon: <Icon name={STORE_KIND_GLYPHS.launchProfile} /> })),
    ] : [];

    const contents = <>
        {defaultSubagents ? null : <CrewEditorHeader model={model} editable={editable} offline={offline}
            rosterBlocked={parentIssues.length > 0} registerDraft={drafts.registerDraft} onIdentityDirtyChange={setIdentityDirty}
            meta={[...(saved ? [
                { key: 'owner', text: ownership?.yours ? t('crews.factYours')
                    : ownership?.teamId ? teamName ? t('crews.fromTeam', { name: teamName }) : t('crews.fromYourTeam') : sharedBy ? t('secrets.catalog.provenance.sharedBy', { owner: sharedBy }) : t('crews.factShared') },
                { key: 'sessions', text: t('crews.sessionCount', { count: sessionCount }) },
                ...(subagentCount > 0 ? [{ key: 'subagents', text: t('crews.subagentCount', { count: subagentCount }) }] : []),
                ...(hasResourceAccessLevelV1(saved.access, 'edit') ? [] : [{ key: 'viewOnly', text: t('crews.viewOnly') }]),
            ] : [{ key: 'owner', text: t('crews.factYours'),
                    ...(props.scope && !props.initial.storeCopy ? { control: <ArtifactCreateOwnerField testID="crew.owner" presentation="fact"
                        question={t('crews.ownerQuestion.crew')} serverId={props.scope.serverId} owner={owner} onChange={setOwner}
                        disabled={!editable || Boolean(savedDestination) || (props.readSavedDestination !== undefined && model.pending === 'identity')} /> } : {}) },
                { key: 'draft', text: t('crews.notSavedYet') }]), ...sessionFact, ...listingFact]}
            leading={editable ? <DropdownMenu items={[]} open={iconOpen} onOpenChange={setIconOpen} onSelect={() => {}}
                matchTriggerWidth={false} trigger={({ toggle }) => <HappierPressable testID="crew.icon" onPress={toggle}
                    accessibilityRole="button" accessibilityLabel={iconLabel} expanded={iconOpen} hasPopup="menu">{mark}</HappierPressable>}
                renderContent={() => <CrewIconTiles value={crew.icon}
                    defaultMark={<CrewMark agentIds={agentIds} size={24} />}
                    defaultLabel={t('crews.rosterMark')} accessibilityLabel={iconLabel} testIDPrefix="crew"
                    onChange={choice => {
                        setIconOpen(false);
                        const icon = choice ?? undefined;
                        void model.commit('identity', current => current.icon === icon ? current : { ...current, icon });
                    }} />} /> : mark}
            start={start} menu={menu} onClose={props.onClose} owner={owner} />}
        {offlineNotice ? <SurfaceFreshnessLine testID="crew.offline" glyph="cloud-slash" asOf={offlineSince}
            reason={t(offlineNotice)} /> : null}
        {creating && props.portability ? <StaysBehindNotice testID="crew.staysBehind" {...props.portability} /> : null}
        <View style={styles.notice}>
            <CrewSaveNotice model={model} location="identity" testID="crew.identity.failure" />
            <CrewSaveNotice model={model} location="lead" testID="crew.lead.failure" />
            <CrewSaveNotice model={model} location="roster" testID="crew.roster.failure" />
            {parentIssues.map(({ path: [index] }) => {
                const row = crew.members[index]!;
                const parent = crew.members.find(member => member.rowId === row.parentRowId);
                const name = crewRowTitle(row, roles.get(row.roleId ?? ''), props.rolesStatus);
                const description = parent ? `${name} · ${t('crews.underRow', {
                    name: crewRowTitle(parent, roles.get(parent.roleId ?? ''), props.rolesStatus),
                })}` : name;
                return <AttentionBanner key={row.rowId} testID={`crew.roster.parent-conflict:${row.rowId}`}
                    title={t('crews.placementConflict')} description={description} tone="warning" placement="inline"
                    action={{ label: t('crews.moveToTopLevel'), testID: `crew.roster.move-to-root:${row.rowId}`, disabled: !editable,
                        onPress: () => { void model.commit(row.rowId, current => updateCrewRow(current, row.rowId,
                            ({ parentRowId: _parent, ...atRoot }) => atRoot)); } }} />;
            })}
            {moveError ? <AttentionBanner testID="crew.move.failure" title={moveError} tone="danger" placement="inline" announce="alert" /> : null}
            {move.instruction?.kind === 'blocked' && move.instruction.reason === 'max-depth-exceeded'
                ? <Text variant="meta" accessibilityLiveRegion="polite">{t('crews.depthExceeded')}</Text> : null}
        </View>
        {/* A copied crew says what it works best with (lab share:got); saved, only what is still missing (share:saved). */}
        {!crew.needs || defaultSubagents ? null : creating ? needsLater ? null : <CrewSetupNeeds needs={crew.needs} scope={props.scope ?? null}
            testID="crew.needs" connect agentIds={agentIds} onLater={() => setNeedsLater(true)} title={t('crews.worksBestWith')} description={t('crews.worksBestDraftHint')} />
            : props.scope ? <CrewFinishSetup crewId={saved.crewId} needs={crew.needs} scope={props.scope} agentIds={agentIds} testID="crew.needs" /> : null}
        {parentIssues.length > 0 ? null : <>
            {defaultSubagents ? null : renderSection('session')}
            {renderSection('subagent')}
        </>}
        {creating || defaultSubagents ? null : props.usedBy}
        {copied.length > 0 ? <ItemGroup title={t('crews.alsoCopied')} description={t('crews.alsoCopiedHint')}>
            {copied.map(item => <Item key={item.id} testID={`crew.copied.${item.id}`} mode="info" showChevron={false}
                title={item.title} subtitle={item.kind} icon={item.icon} />)}
        </ItemGroup> : null}
    </>;
    return defaultSubagents ? contents : <ItemList testID="crew.editor">{contents}</ItemList>;
}

/**
 * The page header with the name and description being typed. Their drafts live here, so a keystroke redraws the
 * header and the draft row in the rail, never the roster under it.
 */
function CrewEditorHeader(props: Readonly<{
    model: ReturnType<typeof useCrewEditor>;
    editable: boolean;
    offline: boolean;
    rosterBlocked: boolean;
    registerDraft: RegisterCommitOnBlurDraft;
    meta: React.ComponentProps<typeof PageHeader>['meta'];
    leading: React.ReactNode;
    menu?: React.ReactNode;
    start?: Readonly<{ disabled: boolean; onPress: () => void }>;
    onClose: () => void;
    /** A new Crew's typed name or description isn't committed yet. */
    onIdentityDirtyChange: (dirty: boolean) => void;
    owner?: ArtifactTeamOwner;
}>) {
    const { model, editable } = props;
    const { crew, saved } = model.current;
    const creating = saved === null;
    // A phone's bar holds it beside the ⋯ (lab crewPage:p).
    const phone = useDeviceType() === 'phone';
    const { offline, registerDraft, onIdentityDirtyChange } = props;
    const nameField = useCommitOnBlurDraft({
        value: crew.name, offline, registerDraft,
        normalize: text => text.trim() || crew.name,
        onCommit: async (name, startedFrom) => await model.commit('identity',
            current => current.name === name ? current : { ...current, name },
            current => current.name === startedFrom) === null,
    });
    const descriptionField = useCommitOnBlurDraft({
        value: crew.description ?? '', offline, registerDraft,
        onCommit: async (text, startedFrom) => {
            const description = text || undefined;
            return await model.commit('identity',
                current => current.description === description ? current : { ...current, description },
                current => (current.description ?? '') === startedFrom) === null;
        },
    });
    const { draft: name, readDirty: readNameDirty, reset: resetName } = nameField;
    const { draft: description, readDirty: readDescriptionDirty, reset: resetDescription } = descriptionField;
    React.useLayoutEffect(() => {
        if (creating) onIdentityDirtyChange(readNameDirty() || readDescriptionDirty());
    }, [creating, crew.description, crew.name, description, name, onIdentityDirtyChange, readDescriptionDirty, readNameDirty]);

    // The rail's draft row shows the name as it is typed.
    const { publish: publishDraftTitle } = useCollectionDraftTitle();
    React.useEffect(() => { if (creating) publishDraftTitle(name); }, [creating, name, publishDraftTitle]);
    React.useEffect(() => () => publishDraftTitle(''), [publishDraftTitle]);
    React.useEffect(() => {
        if (model.reloaded?.location === 'identity') {
            resetName();
            resetDescription();
        }
    }, [model.reloaded, resetName, resetDescription]);

    const create = () => {
        void nameField.onBlur();
        void descriptionField.onBlur();
        void model.create(props.owner);
    };
    const primaryAction = creating
        ? { testID: 'crew.create', title: t('crews.create'), disabled: props.offline || props.rosterBlocked || !name.trim() || model.pending === 'identity', onPress: create }
        : props.start ? { testID: 'crew.start', title: t(phone ? 'crews.startShort' : 'crews.start'), accessibilityLabel: t('crews.start'), presentation: 'secondary' as const, ...props.start } : undefined;

    return <PageHeader title={name || t('crews.newCrew')} alwaysShowTitle markSpan="title"
        meta={props.meta} leading={props.leading}
        titleEditor={editable ? { testID: 'crew.name', accessibilityLabel: t('crews.name'), placeholder: creating ? t('crews.namePlaceholder') : t('crews.name'),
            autoFocus: creating && !crew.name, value: name, onChangeText: nameField.onChangeText, onCommit: nameField.onBlur } : undefined}
        description={editable ? undefined : description}
        descriptionEditor={editable ? { testID: 'crew.description', accessibilityLabel: t('crews.description'),
            placeholder: t('crews.description'), value: description, onChangeText: descriptionField.onChangeText,
            onCommit: descriptionField.onBlur } : undefined}
        primaryAction={primaryAction} menu={props.menu}
        cancelAction={creating ? { testID: 'crew.cancel', title: t('common.cancel'), onPress: props.onClose } : undefined}
        status={model.pending === 'identity' ? <ActivitySpinner /> : undefined} />;
}

const readCopyTeams = (scope: ServerAccountScope | null | undefined) => scope ? readArtifactTeamOwnerChoices(scope) : null;

function sameAddPlace(left: AddRow, right: AddRow): boolean {
    return left.kind === 'lead' || right.kind === 'lead' ? left.kind === right.kind
        : left.as === right.as && left.parentRowId === right.parentRowId;
}

const LAST_CHILD = { continues: [], last: true } as const;

const styles = StyleSheet.create(theme => ({
    notice: { paddingInline: theme.space.s16, gap: theme.space.s4 },
}));
