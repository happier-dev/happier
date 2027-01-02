import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet } from 'react-native-unistyles';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readLaunchProfileArtifactV1 } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { getProfileDefaultBackendTarget } from '@happier-dev/protocol/profiles/profileCompatibility';
import { DEFAULT_SESSION_PRESET_ID, readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { isLaunchProfileV2, type AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { ProfileLegacyCloneSourceV1, ProfileRecordV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { LaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { MissingRegistryAgentNotice } from '@/components/settings/agents/add/MissingRegistryAgentNotice';
import { LaunchProfileEditForm } from '@/components/profiles/edit';
import { ArtifactCreateOwnerField } from '@/components/artifacts/owner/ArtifactCreateOwnerField';
import { collectPresetTeamReferencesV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { prepareTeamArtifactDraft } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { isBuiltInLaunchProfile } from '@/components/profiles/edit/launchProfileSave';
import { useRoleCatalogEntry } from '@/components/roles/catalog/useRoleCatalog';
import { describeRolePurpose, roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import {
    isLaunchProfileSaveConflict,
    promptLaunchProfileUnsavedChanges,
    useSaveLaunchProfile,
    type LaunchProfileSaveRefusal,
} from '@/components/profiles/edit/useSaveLaunchProfile';
import { useLaunchProfileEditorDraft } from '@/components/profiles/edit/useLaunchProfileEditorDraft';
import { LaunchProfileEditorMigration } from '@/components/profiles/migration/LaunchProfileEditorMigration';
import { LegacyProfileMigrationConflictFlow } from '@/components/profiles/migration/LegacyProfileMigrationConflictFlow';
import { LegacyProfileMigrationFlow } from '@/components/profiles/migration/LegacyProfileMigrationFlow';
import { resolveProfileMigrationConflict } from '@/components/profiles/migration/status';
import { useSetupPlacementMachineMissing } from '@/components/profiles/edit/SlimProfilePlacementFields';
import type { AcknowledgePresetSave, PresetIdentityEditor } from '@/components/profiles/edit/SlimProfileEditForm';
import { describeCrewUsage } from '@/components/settings/crews/crewRowPresentation';
import { useCrewCollection, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { useProfilesListModel } from '@/components/profiles/useProfilesListModel';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import { presentDocumentShareActionFailure } from '@/components/sharing/documents/useDocumentShareController';
import { PageHeader, PageHeaderActionButton, type PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { PageNoteBand } from '@/components/ui/layout/PageNoteBand';
import { START_AS_ICONS } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { useNewSessionEntryRouter } from '@/components/sessions/new/navigation/newSessionEntry';
import { PresetMark } from '@/components/profiles/PresetMark';
import { PageHeaderMenu, type PageHeaderMenuAction, type PageHeaderMenuIntent } from '@/components/ui/layout/PageHeaderEntityParts';
import { Item } from '@/components/ui/lists/Item';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { transcriptToolCallsOptionsWithDefault } from '@/components/sessions/transcript/toolCalls/transcriptToolCallsOptions';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { hasRequiredSecret } from '@/sync/domains/profiles/profileSecrets';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { teamSharedKindPath } from '@/components/settings/teams/teamsRoutes';
import { getProfileCatalogSnapshot } from '@/sync/store/settings/profileCatalogSnapshot';
import { useProfileCatalogSelection } from '@/sync/store/useProfileCatalog';
import { presentArtifactGone, type LockedArtifactPresentation } from '@/components/artifacts/presentLockedArtifact';
import { useLockedPresetReference } from '@/hooks/projects/useProjectCrewReferences';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { refreshProfileCatalog } from '@/sync/engine/settings/profileCatalogEngine';
import { randomUUID } from '@/platform/randomUUID';
// The same store the profile readers hydrate published documents from.
import { getStorage } from '@/sync/domains/state/storageStore';
import { openSessionAuthoringAction } from '@/sync/ops/actions/sessionAuthoringActions';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { publishLaunchProfileForShare } from './publishLaunchProfileForShare';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { writeNewSessionPresetToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { setNewSessionPickerReturnParams } from '@/components/sessions/new/navigation/setNewSessionPickerReturnParams';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';

import { showSessionPresetCopyTo } from './copySessionPreset';
import { openProfileCollectionHref } from './ProfileCollectionList';
import { newProfileRoute, PROFILES_COLLECTION_ROOT, profileRoute } from './profileCollectionRoutes';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { useProfilesCollection, useSavedPresetOffline, type ProfilesCollection } from './useProfilesCollection';
import { draftSourceFact, draftSourceHref, type DraftSource } from '@/components/profiles/draftSource';
import { StaysBehindNotice } from '@/components/profiles/StaysBehindNotice';
import type { PortableStartOmissionV1 } from '@happier-dev/protocol/artifacts/portableStartArtifactsV1';
import { LaunchProfileSaveNotice } from './LaunchProfileSaveNotice';
import { registerMountedProfileDraft } from './profileEditorActionRuntime';
import { createHappierCollectionDraftTitleStore, type HappierCollectionDraftTitleStore } from '@happier-dev/plugin-ui/presentation';

export type ProfileDetailTarget =
    | Readonly<{ kind: 'profile'; profileId: string }>
    | Readonly<{ kind: 'draft'; cloneFrom: string | null; fromDraftId?: string | null; fromDraftScope?: ServerAccountScope | null;
        fromSessionId?: string | null; fromRunId?: string | null; fromTeam?: TeamAddress | null }>;

type MigrationView = 'review' | 'conflict' | null;

let executeAction: ReturnType<typeof createFrontDoorActionExecute> | null = null;

/** Publishes an inline profile for sharing, and says why when there is nothing to share yet. */
async function publishProfileOrExplain(
    profileId: string,
    scope: ServerAccountScope | null,
    openApproval: (artifactId: string) => void,
): Promise<string | null> {
    const publication = await publishLaunchProfileForShare(profileId, scope);
    switch (publication.kind) {
        case 'published': return publication.artifactId;
        case 'secretValues':
            Modal.alert(t('roles.profiles.shareFailedTitle'), t('roles.profiles.shareNeedsSavedSecrets'));
            return null;
        case 'awaitingApproval':
            Modal.alert(t('approvals.title'), t('roles.profiles.shareAwaitingApproval'), [
                { text: t('approvals.details'), onPress: () => openApproval(publication.approvalArtifactId) },
                { text: t('common.ok') },
            ]);
            return null;
        case 'failed':
            Modal.alert(t('roles.profiles.shareFailedTitle'), presentDocumentShareActionFailure(publication.failure).message);
            return null;
    }
}

/**
 * "Send a copy instead": the profile's value-free `launch-profile.v1` document, exactly as its
 * Artifact holds it (read through the canonical reader), handed to the platform's file save or share
 * sheet. No grant is made and no secret value is in it.
 */
async function sendLaunchProfileCopy(artifactId: string, scope: Readonly<{ serverId: string; accountId: string }> | null): Promise<void> {
    if (!scope || !areServerAccountScopesEqual(getActiveServerAccountScope(), scope)) return;
    const artifact = getStorage().getState().artifacts[artifactId];
    const content = artifact?.isDecrypted && artifact.header && typeof artifact.body === 'string'
        ? readLaunchProfileArtifactV1({ artifactId, header: artifact.header, body: artifact.body })
        : null;
    try {
        if (!content) throw new Error('launch_profile_document_unavailable');
        executeAction ??= createFrontDoorActionExecute();
        const result = await executeAction('artifact.export', { portable: { kind: 'launch-profile', document: content } }, {
            surface: 'ui', authority: 'present_user',
            serverId: scope.serverId, expectedAccountId: scope.accountId,
        });
        if (!result.ok && isActionApprovalDeclinedErrorCode(result.errorCode)) return;
        if (result.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) return;
        if (!result.ok) throw new Error(result.error);
    } catch {
        Modal.alert(t('roles.settings.sendCopyFailed'));
    }
}

/**
 * One profile in the Settings › Profiles collection, or the draft of a new one: its entity header
 * (mark, name, what it runs, whether pickers offer it, Save, `⋯`) above the same editor for creating
 * and editing. Leaving with unsaved changes goes through the shared unsaved-changes guard.
 */
type ReturnToComposerHost = Parameters<typeof setNewSessionPickerReturnParams>[0]['returnToHost'];

type ProfileDetailScreenProps = Readonly<{
    target: ProfileDetailTarget;
    returnToComposerHost?: ReturnToComposerHost;
}>;

export const ProfileDetailScreen = React.memo(function ProfileDetailScreen(props: ProfileDetailScreenProps) {
    const { target } = props;
    const builtInPreset = target.kind === 'profile' ? readBuiltInSessionPreset(target.profileId) : undefined;
    if (builtInPreset) return <BuiltInPresetDetail profile={builtInPreset} />;
    return <EditableProfileDetailScreen {...props} />;
});

function EditableProfileDetailScreen(props: ProfileDetailScreenProps) {
    const collection = useProfilesCollection();
    const router = useRouter();
    const { target } = props;
    const fromDraftId = target.kind === 'draft' ? target.fromDraftId : null;
    const fromSessionId = target.kind === 'draft' ? target.fromSessionId : null;
    const fromRunId = target.kind === 'draft' ? target.fromRunId : null;
    const fromTeam = target.kind === 'draft' ? target.fromTeam : null;
    const addressedDraft = Boolean(fromDraftId || fromSessionId || fromRunId || fromTeam);
    const teamReturnHref = fromTeam ? teamSharedKindPath(fromTeam, 'presets') : undefined;
    const cancel = React.useCallback(() => {
        const result = runGuardedNavigation(() => router.dismissTo((teamReturnHref ?? PROFILES_COLLECTION_ROOT) as never));
        if (result !== true) fireAndForget(result, { tag: 'ProfileDetail.cancel' });
    }, [router, teamReturnHref]);
    const focusedScope = useAccountSettingsScope(!addressedDraft);
    const fromDraftScope = target.kind === 'draft' ? target.fromDraftScope : null;
    const addressedServerId = fromDraftScope?.serverId ?? fromTeam?.serverId;
    const { resolution, binding } = useServerCredentialAccountScopeBinding(addressedServerId);
    const credentialLifetime = binding && (fromTeam || areServerAccountScopesEqual(binding.scope, fromDraftScope)) ? binding : null;
    const scope = addressedDraft ? credentialLifetime?.scope ?? null : focusedScope;
    const sourceId = target.kind === 'draft' ? target.cloneFrom : target.profileId;
    const { draft, discard, retrySource } = useLaunchProfileEditorDraft({ enabled: true, fromDraftId, fromSessionId, fromRunId, scope,
        cloneFrom: sourceId, saveAsBuiltin: target.kind === 'profile' });
    const saved = target.kind === 'profile' ? collection.resolveProfile(target.profileId) : null;
    const [dirtyProfile, setDirtyProfile] = React.useState<{ profile: AiLaunchProfile; scope: ServerAccountScope | null } | null>(null);
    const retained = target.kind === 'profile' && dirtyProfile?.profile.id === target.profileId
        && areServerAccountScopesEqual(dirtyProfile.scope, scope) ? dirtyProfile.profile : null;
    const removed = draft.status !== 'ready' && !saved && retained !== null;
    const profile = draft.status === 'ready' ? draft.profile : (saved ?? retained);
    const onDirtyChange = React.useCallback((next: AiLaunchProfile | null) => {
        setDirtyProfile(previous => next ? (previous?.profile === next && previous.scope === scope ? previous : { profile: next, scope }) : null);
    }, [scope]);
    const reading = draft.status === 'loading' || (target.kind === 'profile' && collection.isInitialLoading);
    const locked = useLockedPresetReference(scope, sourceId !== null && !profile && !reading && draft.status !== 'migration');
    if (addressedDraft && !credentialLifetime && (!addressedServerId || resolution.kind !== 'resolving')) {
        return <ProfileReadRefusal reason="action_account_scope_changed" backHref={teamReturnHref} />;
    }
    if (draft.status === 'migration') {
        return <View style={styles.migration}><LaunchProfileEditorMigration key={JSON.stringify([scope, sourceId])}
            profile={draft.profile} onCancel={cancel} /></View>;
    }
    if (draft.status === 'loading' && saved && isBuiltInLaunchProfile(saved)) {
        return <ItemList><SurfaceStateCard testID="settings.profiles.detail.loading" kind="loading" title={t('common.loading')} /></ItemList>;
    }

    if (!profile) {
        if (reading || locked === undefined) {
            return <ItemList><SurfaceStateCard testID="settings.profiles.detail.loading"
                kind="loading" title={t('common.loading')} /></ItemList>;
        }
        if (locked) return <ItemList><PageHeader title={t('artifacts.teamReferences.kinds.preset')} alwaysShowTitle />
            <SurfaceStateCard testID="settings.profiles.detail.locked" kind="warning" size="page"
            title={locked.title} reason={locked.body}
            action={scope ? { label: t('common.retry'), onPress: () => refreshProfileCatalog(scope) } : undefined} /></ItemList>;
        const reason = draft.status === 'unavailable' ? draft.reason : undefined;
        return <ProfileReadRefusal reason={reason}
            copy={reason === 'session-start-unavailable' ? { title: t('profilesPage.readFailedTitle'), body: t('crews.useAgainPresetUnavailable') }
                : target.kind === 'profile' && reason === 'profile-not-found' ? presentArtifactGone() : undefined}
            backHref={teamReturnHref} onRetry={!scope || reason === 'session-start-unavailable' ? undefined
                : reason === 'session-unavailable' ? async () => retrySource() : () => refreshProfileCatalog(scope)} />;
    }
    return <ProfileDetail key={profile.id} profile={profile} isDraft={draft.status === 'ready'}
        isDirty={dirtyProfile?.profile.id === profile.id && areServerAccountScopesEqual(dirtyProfile.scope, scope)}
        onDirtyChange={onDirtyChange} removed={removed}
        draftSecretBindings={draft.status === 'ready' ? draft.secretBindings : undefined}
        folderChanged={draft.status === 'ready' && draft.folderChanged}
        sourcePresetName={draft.status === 'ready' ? draft.sourcePresetName : undefined}
        staysBehind={draft.status === 'ready' ? draft.removed : undefined}
        madeFrom={draft.status === 'ready' ? draft.madeFrom : undefined}
        legacyCloneSource={draft.status === 'ready' ? draft.legacyCloneSource : undefined}
        collection={collection} onDiscardDraft={discard} fromDraftId={fromDraftId} credentialLifetime={credentialLifetime}
        fromTeamId={fromTeam?.teamId} teamReturnHref={teamReturnHref} onCancel={cancel}
        returnToComposerHost={props.returnToComposerHost} />;
}

function BuiltInPresetDetail({ profile }: Readonly<{ profile: NonNullable<ReturnType<typeof readBuiltInSessionPreset>> }>) {
    const router = useRouter();
    const roleId = profile.startsAs?.kind === 'role' ? profile.startsAs.roleId : null;
    const role = useRoleCatalogEntry(roleId).entry?.role;
    const startsAs = role ? roleDisplayName(role) : null;
    const toolCalls = transcriptToolCallsOptionsWithDefault().find(option => option.id === (profile.toolCalls ?? 'default'));
    return <ItemList>
        <PageHeader testID="settings.profiles.detail.header" alwaysShowTitle
            title={profile.name}
            meta={[{ key: 'kind', text: t('profilesPage.builtInPreset') }]} markSpan="title"
            description={t(profile.id === DEFAULT_SESSION_PRESET_ID ? 'profilesPage.builtInCodeDescription' : 'profilesPage.builtInWorkDescription')}
            leading={<PageHeaderMarkSlot><PresetMark presetId={profile.id} size={22} /></PageHeaderMarkSlot>}
            primaryAction={{ testID: 'settings.profiles.detail.duplicate', title: t('profiles.actions.duplicateProfile'),
                onPress: () => openProfileCollectionHref(router, newProfileRoute(profile.id), true, 'ProfileDetail.duplicate') }} />
        <PageNoteBand testID="settings.profiles.detail.builtInNote">{t('profilesPage.builtInNote')}</PageNoteBand>
        {roleId ? <ItemGroup title={t('profilesPage.startsAsSection')}>
            <Item testID="settings.profiles.detail.startsAs" title={t('crews.role')} subtitle={role ? describeRolePurpose(role) || undefined : undefined} detail={startsAs ?? t('common.loading')}
                icon={<Icon name={START_AS_ICONS.role} />} showChevron={false} mode="info" />
        </ItemGroup> : null}
        {/* A built-in Preset names no Agent: the person's own pick stands, for its Role when it has one. */}
        <ItemGroup title={t('profilesPage.agentSection')}>
            <Item testID="settings.profiles.detail.agent" title={startsAs ? t('profilesPage.runsOnForRole', { role: startsAs }) : t('profilesPage.runsOn')}
                detail={t('roles.settings.engineYourPick')} icon={<Icon name="sparkle" />} showChevron={false} mode="info" />
        </ItemGroup>
        {profile.placement && typeof profile.placement === 'object' && 'kind' in profile.placement && profile.placement.kind === 'managed'
            ? <ItemGroup title={t('profilesPage.placeSection')}>
                <Item testID="settings.profiles.detail.folder" title={t('profiles.launchPlacement.directory')} subtitle={t('profilesPage.managedFolderDescription')}
                    detail={t('newSession.folder.noFolder')} icon={<Icon name="folder" />} showChevron={false} mode="info" />
            </ItemGroup> : null}
        {profile.toolCalls && toolCalls ? <ItemGroup title={t('profilesPage.viewSection')}>
            <Item testID="settings.profiles.detail.toolCalls" title={t('session.toolCallActions.title')} detail={toolCalls.label}
                subtitle={profile.toolCalls === 'hidden' ? t('profilesPage.toolCallsHiddenDescription') : undefined}
                icon={<Icon name="wrench" />} showChevron={false} mode="info" />
        </ItemGroup> : null}
    </ItemList>;
}

const ProfileReadRefusal = React.memo(function ProfileReadRefusal(props: Readonly<{
    reason?: string;
    copy?: LockedArtifactPresentation;
    backHref?: string;
    onRetry?: () => Promise<void>;
}>) {
    const router = useRouter();
    const missing = props.reason === undefined || props.reason === 'profile-not-found';
    return (
        <ItemList>
            {props.copy ? <PageHeader title={t('artifacts.teamReferences.kinds.preset')} alwaysShowTitle /> : null}
            <SurfaceStateCard
                {...(props.copy ? { iconName: 'flag' as const } : {})}
                testID={missing ? 'settings.profiles.detail.notFound' : 'settings.profiles.detail.unavailable'}
                kind="unavailable"
                title={props.copy?.title ?? t(missing ? 'profilesPage.notFoundTitle' : 'profilesPage.readFailedTitle')}
                reason={props.copy?.body ?? t(missing ? 'profilesPage.notFoundDescription' : 'profilesPage.readFailedDescription')}
                diagnosticCode={props.copy ? undefined : props.reason}
                action={!missing && props.onRetry ? { label: t('common.retry'), onPress: props.onRetry } : {
                    label: props.backHref ? t('common.back') : t('profilesPage.backToProfiles'),
                    onPress: () => openProfileCollectionHref(router, props.backHref ?? PROFILES_COLLECTION_ROOT, true, 'ProfileReadRefusal.back'),
                }}
            />
        </ItemList>
    );
});

const ProfileDetail = React.memo(function ProfileDetail(props: Readonly<{
    profile: AiLaunchProfile;
    isDraft: boolean;
    isDirty: boolean;
    onDirtyChange(profile: AiLaunchProfile | null): void;
    removed: boolean;
    draftSecretBindings?: ProfileRecordV1['secretBindings'];
    folderChanged?: boolean;
    sourcePresetName?: string;
    /** What a draft made from a Session or Run left with it. */
    staysBehind?: readonly PortableStartOmissionV1[];
    /** The Session or Run a draft was made from. */
    madeFrom?: DraftSource;
    legacyCloneSource?: ProfileLegacyCloneSourceV1;
    collection: ProfilesCollection;
    onDiscardDraft(): void;
    onCancel(): void;
    fromDraftId?: string | null;
    credentialLifetime: ServerAccountScopeLifetime | null;
    fromTeamId?: string;
    teamReturnHref?: string;
    returnToComposerHost?: ReturnToComposerHost;
}>) {
    const { profile, isDraft, isDirty, onDirtyChange, removed, collection, credentialLifetime, teamReturnHref, onCancel } = props;
    const router = useNewSessionEntryRouter();
    const navigation = useNavigation();
    const focusedScope = useActiveServerAccountScope();
    const addressedScope = credentialLifetime?.scope;
    const accountScope = addressedScope ?? focusedScope;
    const storedArtifact = useProfileCatalogSelection(profile.artifactId ? accountScope : null,
        snapshot => profile.artifactId ? snapshot?.artifactsById.get(profile.artifactId) : undefined);
    const storedOwner = storedArtifact?.owner;
    const { canEdit, canShare } = readArtifactAccessCapabilities(storedArtifact);
    const viewOnly = !isDraft && !removed && !canEdit;
    const offline = useSavedPresetOffline(isDraft ? null : accountScope);
    const showCrewUsage = !isDraft && !removed && canEdit && !offline;
    const crewActions = useScopedCrewActions(addressedScope?.serverId, showCrewUsage);
    const crews = useCrewCollection(crewActions.api, showCrewUsage && crewActions.ready);
    const crewUsage = describeCrewUsage(crews.items, mark => mark.setup?.kind === 'preset' && mark.setup.presetId === profile.id);
    // The authoring owner opens the ordinary New Session draft with this Preset chosen, docked or full page, and shows any refusal.
    const startSession = React.useCallback(() => {
        const lifetime = credentialLifetime ?? captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, accountScope)) return;
        fireAndForget(openSessionAuthoringAction({ seed: { profileId: profile.id } }, lifetime), { tag: 'ProfileDetail.start' });
    }, [accountScope, credentialLifetime, profile.id]);
    const displayedProfiles = React.useMemo(() => [profile as AIBackendProfile], [profile]);
    const listModel = useProfilesListModel({
        customProfiles: displayedProfiles,
        favoriteProfileIds: collection.favoriteProfileIds,
        profileEnabledById: collection.profileEnabledById,
        includeDisabledProfiles: true,
        machineId: collection.executionTarget?.machine.id ?? null,
        serverId: addressedScope?.serverId ?? collection.executionTarget?.serverId ?? focusedScope?.serverId ?? null,
        ...(credentialLifetime ? { addressed: credentialLifetime } : {}),
    });
    const profileSummary = listModel.describeProfile(profile as AIBackendProfile);
    // The header states what the profile sets; its description is already the field below.
    const profileFacts = listModel.describeProfileFacts(
        profile as AIBackendProfile,
        isLaunchProfileV2(profile) ? profile.preferredAgentTargetKey ?? null : null,
    );
    const params = useLocalSearchParams<{ draftId?: string | string[] }>();
    const [localDraftId] = React.useState(() => randomUUID());
    const draftId = typeof params.draftId === 'string' && params.draftId.length > 0 ? params.draftId : localDraftId;
    // A save that needs approval stays pending on its original draft; the row opens that exact approval.
    const [pendingApproval, setPendingApproval] = React.useState<Readonly<{ artifactId: string; serverId: string | null }> | null>(null);
    const onApprovalPending = React.useCallback((registration: ActionApprovalContinuation) => {
        setPendingApproval({ artifactId: registration.artifactId, serverId: registration.scope?.serverId ?? null });
    }, []);
    const [saveRefusal, setSaveRefusal] = React.useState<LaunchProfileSaveRefusal | null>(null);
    // A version changed elsewhere is read before the page offers to keep these edits on top of it.
    const onRefusal = React.useCallback((refusal: LaunchProfileSaveRefusal) => {
        const show = () => setSaveRefusal(refusal);
        if (isLaunchProfileSaveConflict(refusal) && accountScope) void refreshProfileCatalog(accountScope).then(show, show);
        else show();
    }, [accountScope]);
    const saveOptions = React.useMemo(() => ({ scope: addressedScope, onApprovalPending, onRefusal }),
        [addressedScope, onApprovalPending, onRefusal]);
    const saveLaunchProfile = useSaveLaunchProfile(saveOptions);
    const [createOwner, setCreateOwner] = React.useState<ArtifactTeamOwner | undefined>(() =>
        props.fromTeamId ? { kind: 'team', teamId: props.fromTeamId } : undefined);
    const setIsDirty = React.useCallback((dirty: boolean) => onDirtyChange(dirty ? profile : null), [onDirtyChange, profile]);
    const isDirtyRef = React.useRef(false);
    const ignoreGuardRef = React.useRef(false);
    const saveRef = React.useRef<((options?: Readonly<{ ontoCurrent?: boolean }>) => boolean | Promise<boolean>) | null>(null);
    const mountedRef = useMountedRef();
    // A save made on the way out (the unsaved-changes prompt) only saves; the exit continues.
    const savingForExitRef = React.useRef(false);
    // A catalog publication during a save must wait for the form to acknowledge its submitted values.
    const savesInFlight = React.useRef(0);
    const [saveGeneration, setSaveGeneration] = React.useState(0);
    const currentReceipt = JSON.stringify([profile.profileRecordRevision, profile.revision?.headerVersion, profile.revision?.bodyVersion]);
    const [editorReceipt, setEditorReceipt] = React.useState(currentReceipt);
    if (!isDirty && savesInFlight.current === 0 && editorReceipt !== currentReceipt) setEditorReceipt(currentReceipt);
    const [migrationView, setMigrationView] = React.useState<MigrationView>(null);
    const draftTitle = useCollectionDraftTitle();
    const [savedNameStore] = React.useState<HappierCollectionDraftTitleStore>(() => createHappierCollectionDraftTitleStore());
    const nameStore = isDraft ? draftTitle : savedNameStore;

    React.useEffect(() => {
        isDirtyRef.current = isDirty;
    }, [isDirty]);

    const onNameChange = React.useCallback((name: string) => {
        nameStore.publish(name);
    }, [nameStore]);
    React.useEffect(() => () => {
        if (isDraft) nameStore.publish('');
    }, [isDraft, nameStore]);

    /** Leaves the detail on purpose (after a save, delete or discard), past the unsaved-changes guard. */
    const leaveTo = React.useCallback((href: string, tag: string) => {
        ignoreGuardRef.current = true;
        isDirtyRef.current = false;
        setIsDirty(false);
        openProfileCollectionHref(router, href, true, tag);
    }, [router, setIsDirty]);

    const discardEditorDraft = React.useCallback(() => {
        setSaveRefusal(null);
        isDirtyRef.current = false;
        setIsDirty(false);
        nameStore.publish(profile.name);
        if (isDraft) {
            props.onDiscardDraft();
            leaveTo(teamReturnHref ?? PROFILES_COLLECTION_ROOT, 'ProfileDetail.discard');
        } else {
            setSaveGeneration(generation => generation + 1);
        }
        return true;
    }, [isDraft, leaveTo, nameStore, profile.name, props.onDiscardDraft, setIsDirty, teamReturnHref]);

    // The displayed Profile carries its reviewed row/body receipt. Admission still
    // checks the canonical current catalog at the moment an Action uses this draft.
    const rowRevision = profile.profileRecordRevision ?? 'absent';
    const artifactRevision = profile.artifactId ? profile.revision : undefined;
    React.useEffect(() => {
        const lifetime = credentialLifetime ?? captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, accountScope) || rowRevision === undefined
            || (profile.artifactId && !artifactRevision)) return;
        return registerMountedProfileDraft({
            scope: lifetime.scope, profileId: profile.id, revision: rowRevision, artifactRevision, draftId,
            isCurrent: () => {
                if (!lifetime.isCurrent()) return false;
                const latest = getProfileCatalogSnapshot(lifetime.scope);
                if (latest?.catalog.status !== 'ready' || latest.catalog.source !== 'destination') return false;
                if ((latest.catalog.records.find(row => row.record.id === profile.id)?.revision ?? 'absent') !== rowRevision) return false;
                if (!profile.artifactId) return true;
                const revision = latest.artifactsById.get(profile.artifactId)?.revision;
                return revision?.headerVersion === artifactRevision?.headerVersion
                    && revision?.bodyVersion === artifactRevision?.bodyVersion;
            },
            discard: discardEditorDraft,
        });
    }, [accountScope, artifactRevision, credentialLifetime, discardEditorDraft, draftId, profile.artifactId, profile.id, rowRevision]);

    const teamDraftOwner = isDraft && profile.profileRecordRevision === undefined && !profile.artifactId ? createOwner : undefined;
    const handleSave = React.useCallback(async (next: AiLaunchProfile, secretBindings?: ProfileRecordV1['secretBindings'],
        acknowledge?: AcknowledgePresetSave): Promise<boolean> => {
        const lifetime = credentialLifetime ?? captureActiveServerAccountScopeLifetime();
        const savingForExit = savingForExitRef.current;
        const bindings = secretBindings === undefined ? props.draftSecretBindings : {
            ...Object.fromEntries(Object.entries(props.draftSecretBindings ?? {}).filter(([, binding]) => binding === null)),
            ...secretBindings,
        };
        let result: Awaited<ReturnType<typeof saveLaunchProfile>>;
        setSaveRefusal(null);
        savesInFlight.current += 1;
        try {
            const owner = teamDraftOwner;
            const body = owner && isLaunchProfileV2(next) ? await prepareTeamArtifactDraft({
                body: next, owner, scope: accountScope, collect: collectPresetTeamReferencesV1,
                parse: value => createStoredReadSchema(LaunchProfileV2Schema).parse(value),
                isCurrent: () => Boolean(mountedRef.current && lifetime?.isCurrent()),
            }) : next;
            if (!body) return false;
            result = await saveLaunchProfile(body, bindings, props.legacyCloneSource, owner);
            if (!result || !mountedRef.current || !lifetime?.isCurrent()
                || !areServerAccountScopesEqual(lifetime.scope, accountScope)) return false;
            const hasLaterEdits = isLaunchProfileV2(result.profile) && (acknowledge?.(result.profile) ?? false);
            isDirtyRef.current = hasLaterEdits;
            setIsDirty(hasLaterEdits);
            if (hasLaterEdits) return false;
        } finally {
            savesInFlight.current -= 1;
            if (mountedRef.current) setPendingApproval(null);
        }
        if (savingForExit) return true;
        if (props.fromDraftId && writeNewSessionPresetToRepository({ scope: lifetime.scope,
            draftId: props.fromDraftId, profileId: result.profile.id })) {
            ignoreGuardRef.current = true;
            const returnMode = setNewSessionPickerReturnParams({ navigation, router,
                routeParams: { profileId: result.profile.id },
                currentParams: { draftId: props.fromDraftId, newSessionHostDraftId: props.fromDraftId,
                    draftServerId: lifetime.scope.serverId, draftAccountId: lifetime.scope.accountId },
                returnToHost: props.returnToComposerHost });
            if (returnMode === 'dispatch') router.back();
        } else if (teamReturnHref) {
            leaveTo(teamReturnHref, 'ProfileDetail.saved');
        } else if (result.created || isDraft) {
            // A new profile, or a built-in saved as a copy: the collection selects what was saved.
            leaveTo(profileRoute(result.profile.id), 'ProfileDetail.saved');
        } else {
            setSaveGeneration((generation) => generation + 1);
        }
        return true;
    }, [accountScope, teamDraftOwner, credentialLifetime, isDraft, leaveTo, mountedRef, navigation, props.fromDraftId, props.returnToComposerHost, router, saveLaunchProfile, props.draftSecretBindings, props.legacyCloneSource, setIsDirty, teamReturnHref]);

    const requestDecision = React.useCallback(() => promptLaunchProfileUnsavedChanges(profile), [profile]);
    const saveEditor = React.useCallback(async () => removed ? false : await saveRef.current?.() ?? false, [removed]);
    const saveEditorForExit = React.useCallback(async () => {
        savingForExitRef.current = true;
        try {
            return await saveEditor();
        } finally {
            savingForExitRef.current = false;
        }
    }, [saveEditor]);
    useUnsavedChangesBeforeRemoveGuard({
        isDirty,
        isDirtyRef,
        ignoreRef: ignoreGuardRef,
        requestDecision,
        onSave: saveEditorForExit,
        onContinue: (action) => {
            if (action) (navigation as { dispatch?: (value: unknown) => void } | null)?.dispatch?.(action);
        },
        tag: 'ProfileDetail.beforeRemove',
    });

    /**
     * Share…: the one document share sheet on this profile's Artifact. A saved inline profile is
     * published first; publishing reads the saved profile, so unsaved edits are settled through the
     * same unsaved-changes prompt as leaving the page. Who may manage grants is the sheet's answer.
     */
    const share = React.useCallback(async (intent?: PageHeaderMenuIntent) => {
        if (isDirtyRef.current) {
            const decision = await promptLaunchProfileUnsavedChanges(profile);
            if (decision === 'keepEditing') return;
            if (decision === 'save' && !await saveEditor()) return;
            if (decision === 'discard') {
                discardEditorDraft();
            }
        }
        const artifactId = profile.artifactId ?? await publishProfileOrExplain(
            profile.id,
            accountScope,
            (approvalId) => router.push(`/inbox/approvals/${encodeURIComponent(approvalId)}${accountScope ? `?serverId=${encodeURIComponent(accountScope.serverId)}` : ''}` as never),
        );
        if (!artifactId) return;
        showDocumentShareSheet({
            anchor: intent?.anchor,
            kind: 'launch-profile.v1',
            artifactId,
            name: profile.name,
            subtitle: profileSummary,
            linkPath: profileRoute(profile.id),
            onSendCopy: () => { void sendLaunchProfileCopy(artifactId, accountScope); },
        });
    }, [accountScope, discardEditorDraft, profile, profileSummary, router, saveEditor]);

    const legacy = isLaunchProfileV2(profile) ? null : profile as AIBackendProfile;
    const migrationStatus = isDraft ? null : collection.migrationStatusOf(profile.id);
    const builtIn = isBuiltInLaunchProfile(profile);
    const placement = isLaunchProfileV2(profile) ? profile.placement : undefined;
    const placementMachineMissing = useSetupPlacementMachineMissing(isDraft || builtIn ? undefined : placement);

    const menuActions = React.useMemo((): readonly PageHeaderMenuAction[] => {
        const favorite = collection.isFavorite(profile.id);
        const offered = collection.isEnabled(profile as AIBackendProfile);
        return [
            ...(!viewOnly || storedArtifact?.owner?.kind === 'team' ? [{
                // Whether pickers offer this profile: a rare operation, so it lives here, and the
                // header's meta says "Disabled" while it is hidden.
                id: 'enabled',
                title: offered ? t('profilesPage.hideFromPickers') : t('profilesPage.showInPickers'),
                testID: 'settings.profiles.detail.enabled',
                onSelect: () => collection.setEnabled(profile as AIBackendProfile, !offered),
            }] : []),
            {
                id: 'favorite',
                title: favorite ? t('profiles.actions.removeFromFavorites') : t('profiles.actions.addToFavorites'),
                testID: 'settings.profiles.detail.favorite',
                onSelect: () => collection.toggleFavorite(profile.id),
            },
            {
                id: 'duplicate',
                title: t('profiles.actions.duplicateProfile'),
                testID: 'settings.profiles.detail.duplicate',
                onSelect: () => openProfileCollectionHref(router, newProfileRoute(profile.id), true, 'ProfileDetail.duplicate'),
            },
            ...(accountScope && !builtIn && isLaunchProfileV2(profile) ? [{
                id: 'copyTo', title: t('artifacts.browser.actions.copyTo'),
                testID: 'settings.profiles.detail.copyTo', opensChooser: true,
                onSelect: (intent?: PageHeaderMenuIntent) => showSessionPresetCopyTo({
                    profile, scope: accountScope, anchor: intent?.anchor, onRefusal: setSaveRefusal,
                    onCopied: id => openProfileCollectionHref(router, profileRoute(id), true, 'ProfileDetail.copied'),
                }),
            }] : []),
            ...(legacy && hasRequiredSecret(legacy) ? [{
                id: 'defaultSecret',
                title: t('secrets.defineDefaultForProfileTitle'),
                testID: 'settings.profiles.detail.defaultSecret',
                onSelect: () => collection.chooseDefaultSecret(legacy),
            }] : []),
            ...(legacy && migrationStatus === 'review' ? [{
                id: 'reviewProviderMigration',
                title: t('settingsProviders.migration.reviewAction'),
                testID: 'settings.profiles.detail.reviewMigration',
                onSelect: () => setMigrationView('review'),
            }] : []),
            ...(legacy && migrationStatus === 'conflict' ? [{
                id: 'reviewProviderMigrationConflict',
                title: t('settingsProviders.migration.conflictReviewAction'),
                testID: 'settings.profiles.detail.reviewMigrationConflict',
                onSelect: () => setMigrationView('conflict'),
            }] : []),
            ...(!builtIn && (!storedArtifact || canShare) ? [{
                id: 'share',
                title: t('roles.profiles.share'),
                testID: 'settings.profiles.detail.share',
                onSelect: share,
            }] : []),
            ...(collection.deleteEligibleProfileIds.has(profile.id) ? [{
                id: 'delete',
                title: t('profiles.actions.deleteProfile'),
                destructive: true,
                testID: 'settings.profiles.detail.delete',
                onSelect: async () => {
                    if (await collection.requestDelete(profile)) leaveTo(PROFILES_COLLECTION_ROOT, 'ProfileDetail.deleted');
                },
            }] : []),
        ];
    }, [accountScope, builtIn, canShare, collection, discardEditorDraft, isDraft, leaveTo, legacy, migrationStatus, profile, router, share, storedArtifact, viewOnly]);

    if (migrationView && legacy) {
        const conflict = migrationView === 'conflict'
            ? resolveProfileMigrationConflict({ profileId: legacy.id, providerSettings: collection.providerSettings })
            : null;
        return (
            <View style={styles.migration}>
                {migrationView === 'review' ? (
                    <LegacyProfileMigrationFlow
                        profile={legacy}
                        secretBindings={collection.secretBindingsByProfileId[legacy.id] ?? {}}
                        onClose={() => setMigrationView(null)}
                    />
                ) : conflict ? (
                    <LegacyProfileMigrationConflictFlow
                        profileName={legacy.name}
                        conflict={conflict}
                        onClose={() => setMigrationView(null)}
                    />
                ) : null}
            </View>
        );
    }

    const openApproval = pendingApproval ? () => router.pushRetainingCurrent(`/inbox/approvals/${encodeURIComponent(pendingApproval.artifactId)}${
        pendingApproval.serverId ? `?serverId=${encodeURIComponent(pendingApproval.serverId)}` : ''}` as never) : null;
    const renderHeader = (identity: PresetIdentityEditor | null) => (
        <>
        <ProfileDetailHeader
            identity={offline || viewOnly ? null : identity}
            sourcePresetName={props.sourcePresetName}
            madeFrom={props.madeFrom}
            onOpenSource={source => router.push(draftSourceHref(source, accountScope?.serverId))}
            onCancel={isDraft ? onCancel : undefined}
            onOwnerChange={isDraft && !props.fromDraftId && isLaunchProfileV2(profile) ? setCreateOwner : undefined}
            owner={createOwner}
            serverId={accountScope?.serverId ?? null}
            profile={profile}
            isDraft={isDraft}
            builtIn={builtIn}
            nameStore={nameStore}
            collection={collection}
            dirty={isDirty}
            onSave={offline || viewOnly || removed ? undefined : saveEditor}
            onStart={!isDraft && !builtIn && !isDirty && accountScope ? startSession : undefined}
            startDisabledReason={placementMachineMissing ? t('machine.removedMachine') : undefined}
            menuActions={offline || removed ? [] : menuActions}
            profileFacts={profileFacts}
            crewUsage={crewUsage}
            lastUsed={!isDraft && !builtIn && listModel.lastUsedProfile === profile.id}
        />
        {!isDraft && !removed ? (
            <MissingRegistryAgentNotice backendTarget={getProfileDefaultBackendTarget(profile)}
                serverId={accountScope?.serverId ?? null} scope={accountScope} />
        ) : null}
        {removed ? <SurfaceStateCard testID="settings.profiles.detail.notFound" kind="unavailable"
            title={t('profilesPage.notFoundTitle')} reason={t('profilesPage.notFoundDescription')} /> : null}
        {isDraft && props.staysBehind ? <StaysBehindNotice testID="settings.profiles.draft.staysBehind" from={props.madeFrom} removed={props.staysBehind} /> : null}
        {openApproval ? (
            <ActionApprovalPendingNotice testID="settings.profiles.detail.approval"
                message={t('secrets.catalog.approvalPending')} onOpenApproval={openApproval} />
        ) : null}
        {saveRefusal ? (
            <LaunchProfileSaveNotice testID="settings.profiles.detail.saveRefusal" placement="page-section" refusal={saveRefusal}
                onKeepMine={isLaunchProfileV2(profile) && !isDraft ? () => { void saveRef.current?.({ ontoCurrent: true }); } : undefined}
                onShowTheirs={discardEditorDraft} />
        ) : null}
        </>
    );
    return (
        <LaunchProfileEditForm
            key={JSON.stringify([saveGeneration, editorReceipt])}
            profile={profile}
            sourcePreservingClone={props.legacyCloneSource !== undefined}
            draftSecretBindings={props.draftSecretBindings}
            isDraft={isDraft}
            folderChanged={props.folderChanged}
            legacyCloneSource={props.legacyCloneSource}
            machineId={null}
            scope={accountScope}
            addressed={credentialLifetime ?? undefined}
            teamId={createOwner?.teamId ?? (storedOwner?.kind === 'team' ? storedOwner.teamId : undefined)}
            createsTeamPreset={teamDraftOwner !== undefined}
            sourcePresetName={props.sourcePresetName}
            onSave={handleSave}
            onCancel={onCancel}
            onDirtyChange={setIsDirty}
            saveRef={saveRef}
            renderHeader={renderHeader}
            readOnlyContent={offline || viewOnly ? <>
                {offline ? <AttentionBanner testID="settings.profiles.detail.offline" title={t('status.offline')}
                    description={t('profilesPage.offlineReadOnly')} tone="warning" /> : <Item title={t('crews.viewOnly')} mode="info" showChevron={false} />}
                {profile.description ? <Item title={profile.description} mode="info" showChevron={false} /> : null}
            </> : undefined}
            onNameChange={onNameChange}
        />
    );
});

const ProfileDetailHeader = React.memo(function ProfileDetailHeader(props: Readonly<{
    profile: AiLaunchProfile;
    /** The name and description as they are typed; `null` where they are not edited here. */
    identity: PresetIdentityEditor | null;
    isDraft: boolean;
    /** Choosing who a new preset belongs to; absent where that is settled. */
    onOwnerChange?: (owner: ArtifactTeamOwner | undefined) => void;
    owner?: ArtifactTeamOwner;
    serverId: string | null;
    builtIn: boolean;
    sourcePresetName?: string;
    madeFrom?: DraftSource;
    onOpenSource: (source: DraftSource) => void;
    nameStore: HappierCollectionDraftTitleStore;
    collection: ProfilesCollection;
    dirty: boolean;
    onSave?: () => void;
    onCancel?: () => void;
    onStart?: () => void;
    startDisabledReason?: string;
    menuActions: readonly PageHeaderMenuAction[];
    profileFacts: string;
    crewUsage: string | null;
    lastUsed: boolean;
}>) {
    const { profile, collection, identity, madeFrom } = props;
    const source = madeFrom && draftSourceFact(madeFrom);
    const typedName = props.nameStore.useTitle().trim();
    const legacy = profile as AIBackendProfile;
    const title = typedName
        || (props.isDraft ? t('profilesPage.newProfileTitle') : getProfileDisplayName(legacy));
    const status = props.isDraft ? null : collection.describeStatus(legacy);
    const meta: PageHeaderMetaFact[] = props.isDraft ? [
        ...(props.onOwnerChange ? [{ key: 'owner', text: t('crews.factYours'), control: <ArtifactCreateOwnerField
            testID="settings.profiles.draft.owner" presentation="fact" question={t('crews.ownerQuestion.preset')}
            serverId={props.serverId} owner={props.owner} onChange={props.onOwnerChange} /> }] : []),
        { key: 'draft', text: t('crews.notSavedYet') },
        ...(props.sourcePresetName ? [{ key: 'source', text: t('profilesPage.fromInNewSession', { name: props.sourcePresetName }),
            testID: 'settings.profiles.detail.source' }] : []),
        ...(madeFrom && source ? [{ ...source, testID: `settings.profiles.detail.${source.key}`, onPress: () => props.onOpenSource(madeFrom) }] : []),
    ] : [
        { key: 'summary', text: props.profileFacts, testID: 'settings.profiles.detail.summary' },
        ...(status ? [{ key: 'status', text: status }] : []),
        ...(props.crewUsage ? [{ key: 'usedByCrews', text: props.crewUsage }] : []),
        ...(props.lastUsed ? [{ key: 'lastUsed', text: t('profilesPage.lastUsed'),
            testID: 'settings.profiles.detail.lastUsed' }] : []),
    ];
    // A saved profile saves once it changed; a new one once it has a name (the one required field).
    const saveUnavailableReason = props.isDraft
        ? (typedName.length === 0 ? t('profilesPage.saveNeedsName') : null)
        : (props.dirty ? null : t('profilesPage.saveNoChanges'));
    return (
        <PageHeader
            testID="settings.profiles.detail.header"
            alwaysShowTitle
            markSpan="title"
            title={title}
            titleEditor={identity ? { testID: 'profile-slim-name', accessibilityLabel: t('common.name'),
                placeholder: t('profilesPage.namePlaceholder'), value: identity.name, onChangeText: identity.onChangeName } : undefined}
            // The Preset's mark, as its rail row draws it.
            leading={(
                <PageHeaderMarkSlot>
                    <PresetMark presetId={legacy.id} size={22} />
                </PageHeaderMarkSlot>
            )}
            description={identity ? undefined : props.builtIn ? t('profilesPage.builtInDetailDescription') : t('profilesPage.detailDescription')}
            descriptionEditor={identity ? { testID: 'profile-slim-description', accessibilityLabel: t('profilesPage.descriptionTitle'),
                placeholder: t(props.isDraft ? 'profilesPage.newPresetHint' : 'profilesPage.descriptionPlaceholder'), value: identity.description, onChangeText: identity.onChangeDescription } : undefined}
            meta={meta}
            primaryAction={props.onSave ? {
                testID: 'settings.profiles.detail.save',
                title: props.builtIn ? t('common.saveAs') : props.isDraft ? t('profilesPage.createPreset') : t('common.save'),
                disabled: saveUnavailableReason !== null,
                ...(saveUnavailableReason ? { disabledReason: saveUnavailableReason } : {}),
                onPress: props.onSave,
            } : undefined}
            cancelAction={props.onCancel ? { testID: 'settings.profiles.detail.cancel', title: t('common.cancel'), onPress: props.onCancel } : undefined}
            actions={props.onStart ? (
                <PageHeaderActionButton action={{
                    testID: 'settings.profiles.detail.start',
                    title: t('profilesPage.startSession'),
                    presentation: 'secondary',
                    onPress: props.onStart,
                    disabled: props.startDisabledReason !== undefined,
                    disabledReason: props.startDisabledReason,
                }} />
            ) : undefined}
            menu={props.menuActions.length > 0 && !props.isDraft ? <PageHeaderMenu testID="settings.profiles.detail.menu" actions={props.menuActions} /> : undefined}
        />
    );
});

const styles = StyleSheet.create(() => ({
    migration: {
        flex: 1,
        minHeight: 0,
    },
}));
