import * as React from 'react';
import { createActionExecuteFailureError, isActionApprovalDeclinedErrorCode, parseActionExecuteFailure, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { DEFAULT_SESSION_PRESET_ID, listBuiltInSessionPresets, readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import type { ProjectSessionDefaultsGetOutputV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import type { ProjectSessionDefaultsV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import type { ProjectSourceAttachmentIntentV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { resolveInheritedManagedSessionDefaults } from '@happier-dev/protocol/teams/managedDefaults';

import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { CrewMark } from '@/agents/presentation/CrewMark';
import { presentProjectCrewReference } from './presentProjectCrewReference';
import { describeArtifactTeam, readArtifactTeamIds } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { useDescribePresetTeam } from '@/components/profiles/usePresetOwnerGroups';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { copyCrew } from '@/components/settings/crews/copyCrew';
import { createCrewEditorActions } from '@/components/settings/crews/crewEditorActions';
import { crewMarkAgentIds, useCrewMarkIds } from '@/components/settings/crews/crewMarks';
import { useCrewCollection } from '@/components/settings/crews/useCrewCollection';
import { ManagedSectionCount } from '@/components/settings/machines/managed/ManagedSectionCount';
import { copySessionPreset } from '@/components/settings/profiles/copySessionPreset';
import { describeInheritedDefaultSource } from '@/components/settings/teams/defaults/inheritedDefaultSourceLabel';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useLockedPresetReference, useProjectCrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { useProfileCatalogSelection } from '@/sync/store/useProfileCatalog';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { useUnistyles } from 'react-native-unistyles';

const INHERIT = 'inherit';
const MORE = 'more';
const RETRY = 'retry';
const LOADING = 'loading';

function valueItem(id: string, title: string, subtitle?: string): DropdownMenuItem {
    return { id: `choice:${id}`, title, subtitle };
}

function ChoiceRow(props: Readonly<{
    testID: string; title: string; detail: string; subtitle?: string; editedId?: string;
    leading?: React.ReactNode; secondary?: string | null; refused: boolean;
    editable: boolean; busy: boolean; open: boolean; onOpenChange: (open: boolean) => void;
    items: readonly DropdownMenuItem[]; onSelect: (id: string) => void;
}>) {
    const { theme } = useUnistyles();
    // A reference this person can't open shows its kind and what it stops, never its private title.
    const subtitle = props.refused ? t('projects.sessionDefaults.notSharedRefuses') : props.subtitle;
    const tone = props.refused ? {
        subtitleLeading: <WarningMark />, subtitleStyle: { color: theme.colors.state.warning.textForeground },
    } : undefined;
    if (!props.editable) return <Item testID={`${props.testID}.readOnly`} title={props.title}
        detail={props.detail} subtitle={subtitle} subtitleLines={0} {...tone} mode="info" showChevron={false} />;
    return <DropdownMenu open={props.open} onOpenChange={props.onOpenChange} variant="selectable"
        search={props.items.length > 1} matchTriggerWidth connectToTrigger rowKind="item" popoverPortalWebTarget="body"
        items={props.items.map(item => ({ ...item, testID: `${props.testID}:${item.id}` }))}
        selectedId={props.editedId ? `choice:${props.editedId}` : INHERIT}
        itemTrigger={{ title: props.title, subtitle, showSelectedSubtitle: false,
            detailFormatter: () => props.detail,
            field: { leading: props.refused ? <WarningMark /> : props.leading, secondary: props.secondary,
                quietValue: !props.editedId, invalid: props.refused },
            itemProps: { testID: props.testID, disabled: props.busy, subtitleLines: 0, ...tone } }}
        closeOnSelect={false} onSelect={props.onSelect} />;
}

function WarningMark() {
    const { theme } = useUnistyles();
    return <Icon name="warning-circle" size={16} color={theme.colors.state.warning.foreground} />;
}

export const ProjectSessionStartDefaultsSection = React.memo(function ProjectSessionStartDefaultsSection(props: Readonly<{
    testID: string; accountScope: ServerAccountScope | null; projectName: string; sharedScopeLabel: string;
    scope: 'personal-project' | 'project'; data: ProjectSessionDefaultsGetOutputV1 | null;
    defaults: ProjectSessionDefaultsV1; editable: boolean; busy: boolean;
    save: (defaults: ProjectSessionDefaultsV1 | null) => Promise<void>;
    saveCrewAttachment?: (attachment: ProjectSourceAttachmentIntentV1) => Promise<void>;
    refresh: () => Promise<void>;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState<'preset' | 'crew' | 'attach' | null>(null);
    const [failure, setFailure] = React.useState<Readonly<{ cause: unknown; code: string }> | null>(null);
    const { data, defaults, scope, editable, busy, testID } = props;
    const inherited = React.useMemo(() => resolveInheritedManagedSessionDefaults({ ...data?.context, scope,
        names: { projectName: data?.source?.name ?? props.projectName, teamName: data?.teamName,
            organization: data?.context.policyDefaults?.organization } }), [data?.context, data?.source?.name, data?.teamName, scope, props.projectName]);
    const inheritedPreset = inherited.startAsPresetId.value ?? DEFAULT_SESSION_PRESET_ID;
    const inheritedCrew = inherited.subagentsCrewId.value;
    const presetId = defaults.startAsPresetId ?? inheritedPreset;
    const crewId = defaults.subagentsCrewId ?? inheritedCrew;
    // Crews are attached for everyone: For me reads them, only the shared scope changes them.
    const shared = scope === 'project';
    const attachments = data?.crewAttachments;
    const showAttachments = shared ? Boolean(data?.source) : Boolean(attachments?.length);
    const attach = shared && editable ? props.saveCrewAttachment : undefined;
    const references = useProjectCrewReferences(props.accountScope, [
        ...(crewId ? [crewId] : []), ...(inheritedCrew ? [inheritedCrew] : []),
        ...(attachments?.map(attachment => attachment.ref.artifactId) ?? []),
    ]);
    const crewReference = crewId ? references.get(crewId) : undefined;
    const presets = useHomeAiLaunchProfileCatalog(props.accountScope, undefined, open === 'preset' || !readBuiltInSessionPreset(presetId)
        || !readBuiltInSessionPreset(inheritedPreset));
    // A Team can take a copy of a default it owns. A personal Source only borrows its audience from the grants.
    const owner = shared && editable ? data?.source?.owner : undefined;
    const team = owner?.kind === 'team' && data?.teamName ? owner : null;
    const audienceTeamIds = team ? [team.teamId] : owner?.kind === 'account'
        ? data?.sourceAudience?.flatMap(({ principal }) => principal.kind === 'team' ? [principal.teamId] : []) ?? []
        : [];
    const missingAudienceTeam = (teamIds: readonly string[]) => audienceTeamIds.some(id => !teamIds.includes(id));
    const chosenPreset = presets.profiles.find(row => row.id === defaults.startAsPresetId && !readBuiltInSessionPreset(row.id));
    const describePresetTeam = useDescribePresetTeam(open === 'preset' ? props.accountScope : null);
    const presetArtifact = useProfileCatalogSelection(chosenPreset?.artifactId ? props.accountScope : null,
        snapshot => chosenPreset?.artifactId ? snapshot?.artifactsById.get(chosenPreset.artifactId) : undefined);
    const foreignPreset = chosenPreset && isLaunchProfileV2(chosenPreset)
        && missingAudienceTeam(presetArtifact ? readArtifactTeamIds(presetArtifact) : []) ? chosenPreset : null;
    const foreignCrewId = defaults.subagentsCrewId && crewReference?.kind === 'ready'
        && missingAudienceTeam(crewReference.teamIds) ? defaults.subagentsCrewId : null;
    const crewCatalogDemanded = editable && (open === 'crew' || open === 'attach');
    const execution = useMountedActionExecution(crewCatalogDemanded || (team && (foreignPreset || foreignCrewId)) ? props.accountScope : null);
    const { execute } = execution;
    const crewsApi = React.useMemo(() => createCrewEditorActions(execute), [execute]);
    const crews = useCrewCollection(crewsApi, crewCatalogDemanded && execution.ready);
    const markId = useCrewMarkIds(useRoleCatalog(props.accountScope?.serverId).entries);
    const presetMissing = !readBuiltInSessionPreset(presetId) && presets.hasCompleteData && !presets.profiles.some(row => row.id === presetId);
    const lockedPreset = useLockedPresetReference(props.accountScope, presetMissing);
    const presetLabel = (id: string) => readBuiltInSessionPreset(id)?.name ?? presets.profiles.find(row => row.id === id)?.name
        ?? (id === presetId && lockedPreset ? lockedPreset.title : presets.hasCompleteData ? t('projects.sessionDefaults.notShared')
            : presets.status === 'loading' ? t('common.loading') : t('projects.sessionDefaults.referenceUnavailable'));
    const crewLabel = (id: string) => {
        const row = references.get(id);
        if (row?.kind === 'ready') return row.title;
        if (row?.kind === 'locked') return row.title;
        if (row?.kind === 'notShared') return t('projects.sessionDefaults.notShared');
        return row?.kind === 'unavailable' ? t('projects.sessionDefaults.referenceUnavailable') : t('common.loading');
    };
    const managedCrewLabel = inheritedCrew ? crewLabel(inheritedCrew)
        : t(shared ? 'projects.sessionDefaults.eachPersonsSubagents' : 'projects.sessionDefaults.yourSubagents');
    const projectName = data?.source?.name ?? props.projectName;
    const presetRefused = presetMissing && lockedPreset === null;
    const inheritedLine = (decision: Parameters<typeof describeInheritedDefaultSource>) => {
        const source = describeInheritedDefaultSource(...decision);
        return source && (decision[0] === 'member' ? source : t('projects.sessionDefaults.inheritedFrom', { source }));
    };
    const inheritedTeam = (source: string | null | undefined) => source === 'project' || source === 'team' ? data?.teamName : undefined;
    const crewMark = (id: string, size: number) => {
        const row = references.get(id);
        return row?.kind === 'ready' ? <CrewMark icon={row.icon} agentIds={crewMarkAgentIds({ marks: row.marks, startable: true }, markId)} size={size} color={theme.colors.text.secondary} />
            : row?.kind === 'notShared' ? <WarningMark /> : <CrewMark agentIds={[]} size={size} color={theme.colors.text.secondary} />;
    };
    const save = (operation: () => Promise<void>) => {
        setOpen(null);
        setFailure(null);
        void operation().catch(cause => {
            const code = readActionErrorCodeV1(cause) ?? 'action_failed';
            if (!isActionApprovalDeclinedErrorCode(code)) setFailure({ cause, code });
        });
    };
    const choose = (key: 'startAsPresetId' | 'subagentsCrewId', id: string) => {
        const { [key]: _previous, ...rest } = defaults;
        const next = id === INHERIT ? rest : { ...rest, [key]: id.slice('choice:'.length) };
        save(() => props.save(Object.keys(next).length ? next : null));
    };
    const copyPreset = () => {
        const scope = props.accountScope;
        if (!foreignPreset || !team || !scope) return;
        save(async () => {
            const copied = await copySessionPreset({ profile: foreignPreset, scope, owner: team, action: execution });
            if (!copied) return;
            if ('refusal' in copied) throw 'ok' in copied.refusal ? createActionExecuteFailureError(copied.refusal) : new Error(copied.refusal.status);
            await props.save({ ...defaults, startAsPresetId: copied.id });
        });
    };
    const copyForeignCrew = () => {
        const scope = props.accountScope;
        if (!foreignCrewId || !team || !scope) return;
        save(async () => {
            const opened = await crewsApi.get(foreignCrewId);
            if (!opened.ok) throw createActionExecuteFailureError(opened);
            const copied = await copyCrew({ crew: opened.value.crew, scope, owner: team, action: execution });
            if (!copied) return;
            if (!copied.ok) throw createActionExecuteFailureError(copied);
            await props.save({ ...defaults, subagentsCrewId: copied.value.crewId });
        });
    };
    const foreignNotice = (row: 'startAs' | 'subagents', copy: () => void) => {
        if (!team) return <SurfaceStateCard testID={`${testID}.${row}.sharedAudience`} kind="warning" size="line"
            title={t('projects.sessionDefaults.sharedAudienceWarning')} />;
        const names = { team: data?.teamName ?? '' };
        return <SurfaceStateCard testID={`${testID}.${row}.notFromTeam`} kind="warning" size="line"
            title={t('projects.sessionDefaults.notFromTeam', names)}
            action={{ label: t('projects.sessionDefaults.copyToTeam', names), disabled: busy || !execution.ready, onPress: copy }} />;
    };
    const crewItems = crewCatalogDemanded && execution.ready ? crews.items.map((item): DropdownMenuItem => ({ ...valueItem(item.crewId, item.name, joinHappierFacts(describeArtifactTeam(item), item.description)),
        icon: <CrewMark icon={item.icon} agentIds={crewMarkAgentIds(item, markId)} size={18} color={theme.colors.text.secondary} /> })) : [];
    const crewControls = crews.failure ? [{ id: RETRY, title: t('common.retry'),
        subtitle: presentActionExecutionFailure(crews.failure, t('crews.loadFailed'), { closedCodesOnly: true }).reason }]
        : crews.pending ? [{ id: LOADING, title: t('common.loading'), disabled: true }]
        : crews.cursor ? [{ id: MORE, title: t('crews.more') }] : [];
    const selectCrew = (id: string, chooseValue: () => void) => {
        if (id === RETRY) crews.refresh();
        else if (id === MORE) void crews.more();
        else chooseValue();
    };
    const attachedIds = new Set(attachments?.map(attachment => `choice:${attachment.ref.artifactId}`));

    return <>
        <ItemGroup title={t('projects.sessionDefaults.newSessions')} description={t('projects.sessionDefaults.newSessionsDescription')}>
            <ChoiceRow testID={`${testID}.startAs`} title={t('newSession.wizardSection.startAs')}
                detail={presetRefused ? t('newSession.wizardSection.profile') : presetLabel(presetId)}
                refused={presetRefused}
                leading={<Icon name={presetId === DEFAULT_SESSION_PRESET_ID ? 'code' : 'sliders-horizontal'} size={16} color={theme.colors.text.secondary} />}
                secondary={defaults.startAsPresetId ? undefined
                    : inherited.startAsPresetId.value ? inheritedTeam(inherited.startAsPresetId.source) : t('common.default')}
                subtitle={lockedPreset ? lockedPreset.hint : defaults.startAsPresetId ? t('projects.sessionDefaults.startAsSet', { project: projectName })
                    : inheritedLine([inherited.startAsPresetId.source, inherited.startAsPresetId.names]) ?? t('projects.sessionDefaults.startAsUnset')}
                editedId={defaults.startAsPresetId} editable={editable} busy={busy} open={open === 'preset'}
                onOpenChange={next => setOpen(next ? 'preset' : null)} onSelect={id => choose('startAsPresetId', id)}
                items={open === 'preset' ? [
                    { id: INHERIT, title: t('teams.settings.memberDefaults.useDefault', { value: presetLabel(inheritedPreset) }) },
                    ...listBuiltInSessionPresets().map(row => valueItem(row.id, row.name, row.description)),
                    ...presets.profiles.flatMap(row => isLaunchProfileV2(row) && !readBuiltInSessionPreset(row.id)
                        ? [valueItem(row.id, row.name, joinHappierFacts(describePresetTeam(row), row.description))] : []),
                ] : []} />
            {foreignPreset ? foreignNotice('startAs', copyPreset) : null}
            <ChoiceRow testID={`${testID}.subagents`} title={t('projects.sessionDefaults.useSubagentsFrom')}
                detail={crewReference?.kind === 'notShared' ? t('crews.crew') : crewId ? crewLabel(crewId) : managedCrewLabel}
                refused={crewReference?.kind === 'notShared'}
                leading={crewId ? crewMark(crewId, 16) : undefined}
                secondary={defaults.subagentsCrewId ? undefined : inheritedTeam(inherited.subagentsCrewId.source)}
                subtitle={crewReference?.kind === 'locked' ? crewReference.hint : defaults.subagentsCrewId
                    ? shared ? t('projects.sessionDefaults.subagentsSet', { project: projectName }) : t('projects.sessionDefaults.subagentsSetMe')
                    : inheritedLine([inherited.subagentsCrewId.source, inherited.subagentsCrewId.names])
                        ?? (shared ? t('projects.sessionDefaults.subagentsUnset') : undefined)}
                editedId={defaults.subagentsCrewId} editable={editable} busy={busy} open={open === 'crew'}
                onOpenChange={next => setOpen(next ? 'crew' : null)} onSelect={id => selectCrew(id, () => choose('subagentsCrewId', id))}
                items={open === 'crew' ? [
                    { id: INHERIT, title: t('teams.settings.memberDefaults.useDefault', { value: managedCrewLabel }) },
                    ...crewItems, ...crewControls,
                ] : []} />
            {foreignCrewId ? foreignNotice('subagents', copyForeignCrew) : null}
            {failure ? <SurfaceStateCard testID={`${testID}.saveFailed`} kind="error" size="line"
                title={failure.code === 'source_conflict' ? t('projects.sessionDefaults.sourceConflict')
                    : resolveActionExecutionErrorMessage(failure.cause, t('crews.saveFailed'), { closedCodesOnly: true })}
                diagnosticCode={failure.code} diagnosticDetail={failure.cause instanceof HappyError
                    ? failure.cause.requestId : parseActionExecuteFailure(failure.cause)?.requestId}
                action={{ label: t('common.refresh'), onPress: () => {
                    setFailure(null);
                    void props.refresh();
                } }} /> : null}
        </ItemGroup>
        {showAttachments ? <ItemGroup title={t('crews.title')}
            titleAccessory={attachments?.length ? <ManagedSectionCount count={attachments.length} /> : undefined}
            description={shared ? t('projects.sessionDefaults.crewsDescription', { project: projectName })
                : t('projects.sessionDefaults.crewsForEveryone', { project: projectName, scope: props.sharedScopeLabel })}>
            {attachments?.map(attachment => {
                const id = attachment.ref.artifactId;
                const row = references.get(id);
                const presentation = row?.kind === 'ready' ? {
                    title: row.title,
                    reason: [row.description, row.sharedBy && t('secrets.catalog.provenance.sharedBy', { owner: row.sharedBy })]
                        .filter(Boolean).join(' · ') || undefined,
                } : presentProjectCrewReference(row);
                return <Item key={id} testID={`${testID}.crews:${id}`} icon={crewMark(id, 20)} title={presentation.title}
                    subtitle={presentation.reason}
                    subtitleStyle={row?.kind === 'notShared' ? { color: theme.colors.state.warning.textForeground } : undefined}
                    mode="info" showChevron={false}
                    rightElement={attach ? <ItemRowActions title={presentation.title} overflowOnly
                        overflowTriggerTestID={`${testID}.crews:${id}.actions`}
                        actions={[{ id: `${testID}.crews:${id}.detach`, title: t('projects.sessionDefaults.detachCrew'), icon: 'link-break',
                            disabled: busy, onPress: () => save(() => attach({ kind: 'detach', purpose: 'crew', ref: attachment.ref })) }]} /> : undefined}
                    rightElementOutsidePressable />;
            })}
            {!attachments?.length ? attach ? <SurfaceStateCard kind="empty" size="line" testID={`${testID}.crews.empty`}
                title={t('projects.sessionDefaults.crewsEmpty')} />
                : <Item title={t('projects.sessionDefaults.noAttachedCrews')} mode="info" showChevron={false} /> : null}
            {attach ? <DropdownMenu open={open === 'attach'} onOpenChange={next => setOpen(next ? 'attach' : null)}
                search matchTriggerWidth={false} popoverPortalWebTarget="body" closeOnSelect={false}
                items={[...crewItems.filter(item => !attachedIds.has(item.id)), ...crewControls]}
                trigger={({ open: expanded, toggle }) => <ItemAddRow testID={`${testID}.crews.attach`} expanded={expanded}
                    title={t('projects.sessionDefaults.attachCrew')} disabled={busy} onPress={toggle} />}
                onSelect={id => selectCrew(id, () => save(() => attach({ kind: 'attach',
                    attachment: { purpose: 'crew', ref: { kind: 'crew', artifactId: id.slice('choice:'.length) } } })))}/> : null}
        </ItemGroup> : null}
    </>;
});
