import * as React from 'react';
import { getTempData } from '@/utils/sessions/tempDataStore';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { addCreatedRoles, useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { roleRoute } from '@/components/settings/roles/roleCollectionRoutes';
import { collectCrewTeamReferencesV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { CrewArtifactV1Schema } from '@happier-dev/protocol/sessions';
import { presentArtifactGone } from '@/components/artifacts/presentLockedArtifact';
import { prepareTeamArtifactDraft } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import { teamSharedKindPath } from '@/components/settings/teams/teamsRoutes';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { draftSourceHref } from '@/components/profiles/draftSource';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemList } from '@/components/ui/lists/ItemList';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { useScopedAccountSettingsValues } from '@/sync/store/settingsReadHooks';
import { useScopedAccountSettingObservation } from '@/sync/ops/account/useScopedAccountSettingObservation';
import { useLockedReference } from '@/hooks/projects/useProjectCrewReferences';
import { buildRoleCatalog } from '@/sync/domains/roles/roleCatalog';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { roleActions } from '@/sync/ops/roles/roleActions';
import { t } from '@/text';

import { CrewEditor } from './CrewEditor';
import { CREWS_COLLECTION_ROOT, crewRoute, crewSettingsHref } from './crewCollectionRoutes';
import { readCrewOwnership } from './crewOwnerGroups';
import { runCrewCopy, showCrewCopyTo } from './copyCrew';
import { isCrewGone, type CrewEditorActions } from './crewEditorActions';
import type { CrewRowSetupControl } from './CrewRosterRow';
import { CrewRowSetupField } from './CrewRowSetupField';
import { PresetsUsedBy } from '@/components/settings/profiles/PresetsUsedBy';
import { useCrewStoreUpdate } from './useCrewBrowse';
import { useCrewDetail, useScopedCrewActions } from './useCrewCollection';
import { useCrewDraftFromSource } from './useCrewDraftFromSource';
import { useCrewRowEngines } from './useCrewRowEngines';
import { readCrewDraft, readCrewUpdateSource } from './useOpenCrewDraft';
import { useStartCrewSession } from './useStartCrewSession';
import type { CrewEditorInitial } from './useCrewEditor';

const NEW_CREW: CrewEditorInitial = {
    crew: { name: '', lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', job: '' }, members: [] },
    saved: null,
};

type CrewDetailTarget = Readonly<{ crewId: string | null; crewDraftId?: string; fromSessionId?: string; fromRunId?: string; crewUpdateId?: string; serverId?: string; fromTeam?: TeamAddress | null }>;

export function CrewDetailScreen(target: CrewDetailTarget) {
    const { api, scope, ready, execute, binding } = useScopedCrewActions(target.serverId);
    const start = useStartCrewSession({ binding, execute });
    const key = scope ? serverAccountScopeKeySuffix(scope) : 'unavailable';
    return <ScopedCrewDetail key={JSON.stringify([key, target.crewId, target.crewDraftId, target.fromRunId, target.crewUpdateId, target.fromTeam?.teamId])}
        {...target} api={api} scope={scope} binding={binding} execute={execute} ready={ready} onStart={start} />;
}

function ScopedCrewDetail({ api, scope, binding, execute, crewId, crewDraftId, fromSessionId, fromRunId, crewUpdateId, serverId, fromTeam, ready, onStart }: CrewDetailTarget & Readonly<{
    api: CrewEditorActions; scope: ServerAccountScope | null; binding: ReturnType<typeof useScopedCrewActions>['binding'];
    execute: ReturnType<typeof useScopedCrewActions>['execute']; ready: boolean;
    onStart: (crewId: string) => void;
}>) {
    const router = useRouter();
    const copyAction = useMountedActionExecution(scope);
    const roles = useRoleCatalog(serverId, binding ?? undefined, !serverId || binding !== null);
    const { usesFocusedSettings, settings } = useScopedAccountSettingsValues(scope, ['workDepthLimit'], { requireAccepted: true });
    const depthRead = useScopedAccountSettingObservation(!usesFocusedSettings && settings === null ? binding : null, 'workDepthLimit');
    const depthLimit = settings === null ? depthRead.value : settings.workDepthLimit;
    const { result: opened, lastReadable, retry } = useCrewDetail(api, crewId, ready, binding);
    const locked = useLockedReference(scope, opened?.ok === false ? crewId : null);
    const storeUpdate = useCrewStoreUpdate(opened?.ok && readCrewOwnership(opened.value).yours ? opened.value.storeCopy : undefined, scope);
    const [handed] = React.useState(() => crewDraftId && scope ? readCrewDraft(crewDraftId, scope) : null);
    const restored = useCrewDraftFromSource({ sessionId: crewDraftId && !handed ? fromSessionId ?? null : null, runId: fromRunId ?? null, scope, api, ready });
    const seed = handed ?? (restored.status === 'ready' ? restored.draft : null);
    const [updatedFrom] = React.useState(() => crewUpdateId && scope ? readCrewUpdateSource(crewUpdateId, scope) : null);
    const madeFrom = seed?.madeFrom ?? updatedFrom ?? undefined;
    // A copied crew brings Roles that are saved with it; until then they are listed beside the saved ones.
    const roleEntries = React.useMemo(() => {
        const unsaved = seed?.roles?.filter(({ roleId }) => !roles.entries.some(entry => entry.roleId === roleId)) ?? [];
        return unsaved.length === 0 ? roles.entries : [...roles.entries, ...buildRoleCatalog({ overrides: {},
            items: unsaved.map(entry => ({ ...entry, shared: false, viewOnly: false, migratedFromV0_2: false })) })];
    }, [roles.entries, seed]);
    const SetupControl = React.useMemo((): CrewRowSetupControl => {
        const unsavedPresets = seed?.presets;
        return props => <CrewRowSetupField {...props} crewId={crewId} unsavedPresets={unsavedPresets} />;
    }, [crewId, seed]);
    const engines = useCrewRowEngines({ scope, roleEntries, unsavedPresets: seed?.presets });
    React.useEffect(() => {
        if (crewDraftId && handed) getTempData(crewDraftId);
        if (crewUpdateId) getTempData(crewUpdateId);
    }, [crewDraftId, crewUpdateId, handed]);
    const close = () => {
        if (fromTeam && router.canGoBack()) router.back();
        else if (fromTeam) router.replace(teamSharedKindPath(fromTeam, 'crews'));
        else router.replace(crewSettingsHref(CREWS_COLLECTION_ROOT, serverId));
    };
    const readable = opened?.ok ? opened : lastReadable;
    const initial = crewId !== null ? readable ? asEditorInitial(readable.value) : null
        : crewDraftId || fromRunId ? seed && asUnsavedInitial(seed) : NEW_CREW;
    const lost = restored.status === 'unavailable' ? restored : null;
    if ((crewDraftId && !fromSessionId || lost) && scope && !seed) return <ItemList testID="settings.crews.detail">
        <SurfaceStateCard kind="error" title={lost?.title ?? t('crews.draftUnavailable')} reason={lost?.reason}
            action={lost ? { label: t('common.retry'), onPress: lost.retry } : { label: t('common.close'), onPress: close }}
            secondaryAction={lost ? { label: t('common.close'), onPress: close } : undefined} />
    </ItemList>;
    const editor = initial && (!serverId || binding) ? <CrewEditor initial={initial} api={api} scope={scope} depthLimit={depthLimit} roleEntries={roleEntries}
        initialOwner={fromTeam ? { kind: 'team', teamId: fromTeam.teamId } : undefined}
        readSavedDestination={seed?.readSavedDestination}
        prepareCreate={(body, owner) => prepareTeamArtifactDraft({
            body, owner, scope, collect: collectCrewTeamReferencesV1, parse: value => CrewArtifactV1Schema.parse(value),
            isCurrent: () => Boolean(binding?.isCurrent()),
        })}
        rolesStatus={roles.status}
        {...engines} SetupControl={SetupControl} createRole={async role => {
            const result = await roleActions.create(role, execute);
            if (result.ok && scope) {
                addCreatedRoles(scope, [{ roleId: RoleActionOutputSchemasV1['roles.create'].parse(result.result).roleId, role }]);
            }
            return result;
        }} onStart={onStart} onCopy={scope ? (crew, to) => {
            const onCopied = (id: string) => router.replace(crewSettingsHref(crewRoute(id), serverId));
            if (to.kind === 'owner') return runCrewCopy({ crew, scope, owner: to.owner, action: copyAction, onCopied });
            showCrewCopyTo({ scope, source: crew, anchor: to.anchor, onCopied });
        } : undefined} onShare={scope ? (artifactId, crew) => showDocumentShareSheet({
            scope, artifactId, kind: 'crew.v1', kindLabel: t('crews.crew'),
            name: crew.name, description: crew.description, linkPath: crewRoute(artifactId),
        }) : undefined} resolveOpenRole={roleId => roles.entries.some(entry => entry.roleId === roleId)
            ? () => router.push(roleRoute(roleId) as never) : undefined}
        onOpenListing={source => router.push(buildStoreListingRoute({ type: 'registryItem', kind: 'crew', ...source }) as never)}
        storeUpdate={storeUpdate}
        madeFrom={madeFrom}
        portability={seed?.portability}
        onOpenSource={source => router.push(draftSourceHref(source, scope?.serverId ?? serverId))}
        usedBy={crewId !== null ? <PresetsUsedBy startsAs={{ kind: 'crew', crewId }} scope={scope} testID="crew.usedBy" /> : undefined}
        onCreated={createdId => {
            router.replace(crewSettingsHref(crewRoute(createdId), serverId));
        }} onClose={close} /> : null;
    const refused = opened && !opened.ok && locked !== undefined ? opened : null;
    const closed = locked ?? (refused && isCrewGone(refused) ? presentArtifactGone() : null);
    const failure = refused && !closed ? presentActionExecutionFailure(refused, t('crews.loadFailed'), { transportTarget: 'home' }) : null;
    return <>
        {editor ? <RetainedPanelSurface testID="settings.crews.detail.editor" isActive={!lastReadable} hiddenMode="activity">
            {editor}
        </RetainedPanelSurface> : null}
        {!editor || lastReadable ? <ItemList testID="settings.crews.detail">
            {closed ? <PageHeader title={t('artifacts.teamReferences.kinds.crew')} alwaysShowTitle /> : null}
            <SurfaceStateCard kind={closed ? 'warning' : failure ? 'error' : 'loading'} testID="settings.crews.detail.state"
                {...(closed && !locked ? { iconName: 'flag' as const } : {})}
                title={closed?.title ?? failure?.reason ?? t('common.loading')} reason={closed?.body}
                action={failure ? { label: t('common.retry'), onPress: retry } : undefined} />
        </ItemList> : null}
    </>;
}

function asUnsavedInitial(seed: Omit<CrewEditorInitial, 'saved'>): CrewEditorInitial {
    return { ...seed, saved: null };
}

function asEditorInitial(detail: Extract<Awaited<ReturnType<CrewEditorActions['get']>>, { ok: true }>['value']): CrewEditorInitial {
    const { crew, ...saved } = detail;
    return { crew, saved };
}
