import * as React from 'react';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { matchesPrivateLabelContentModeV1 } from '@happier-dev/protocol/crypto/privateLabelSchemaV1';
import type { TeamCredentialResourceMutationResultV1, TeamCredentialSessionUsePolicyV1 } from '@happier-dev/protocol/teams';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { updateTeamCredentialResource } from '@/sync/ops/teams/teamCredentialOperations';
import { teamCredentialDisplayNameBinding } from '@/sync/ops/teams/teamCredentialLabels';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createPrivateLabelClientForActionAccountContext } from '@/sync/ops/privateLabels/privateLabelClient';
import {
    useTeamCredentialRequestPolicySupport,
    useTeamCredentialSourceCandidates,
    useTeamCredentialUsageLimits,
} from '@/hooks/teams/useTeamCredentialResources';
import { useProviderSettingsTarget, type ProviderSettingsMachineRowV1 } from '@/providers/hooks/targetMachine';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useTeamCredentialProviderSourceOffers } from '@/hooks/teams/useTeamCredentialProviderSourceOffers';
import { t } from '@/text';

import { TeamSection } from '../TeamSection';
import type { TeamSectionContext } from '../teamSectionContext';
import { useTeamReadFailureAction } from '../useTeamReadFailureAction';
import {
    credentialApprovalFailureMessage,
    credentialFailureMessage,
    credentialDirectExportFailureMessage,
    presentCredentialReadFailure,
    presentCredentialSourceReadFailure,
    sessionUsePolicyLabel,
    teamCredentialBrokerPlacementsEqual,
} from './teamCredentialPresentation';
import { useTeamCredentialResourceView } from './useTeamCredentialResourceView';
import { useTeamCredentialShareAgain } from './useTeamCredentialShareAgain';
import { useOpenedTeamCredentialBrokerPoolNames } from './teamCredentialPrivateLabels';
import {
    EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT,
    TeamCredentialBrokerPlacementSection,
    confirmTeamCredentialDisclosure,
    needsTeamCredentialDisclosureConfirmation,
    teamCredentialDisclosureRecipients,
    narrowTeamCredentialResourceDraftToBrokeredOnly,
    selectTeamCredentialDraftSource,
    stageTeamCredentialLimit,
    teamCredentialDraftSourceKey,
    teamCredentialPolicyFromDraft,
    teamCredentialResourceDraftFingerprint,
    teamCredentialResourceDraftFromSummary,
    teamCredentialUsageLimitDeltaFromDraft,
    type TeamCredentialLimitEditor,
    useTeamCredentialResourceDraft,
} from './teamCredentialEditorDraft';
import { useTeamCredentialPoolAccounts } from '@/hooks/teams/useTeamCredentialPoolAccounts';
import { useTeamCredentialSourceNames } from '@/hooks/teams/useTeamCredentialSourceNames';
import { useTeamCredentialShareStates } from '@/hooks/teams/useTeamCredentialShares';
import type { TeamCredentialShareState } from '@/sync/domains/teams/teamCredentialShareContract';
import { teamCredentialDetailPath } from '../teamsRoutes';
import { teamCredentialReadableCopyRecipients } from './teamCredentialReadableCopies';
import { ACCOUNT_ENCRYPTION_SETTINGS_PATH, teamCredentialPoolIsReviewable, TeamCredentialPoolAccountsSection, TeamCredentialReadableCopiesSection } from './TeamCredentialShareReview';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { submitTeamCredentialBrokerShare } from './teamCredentialOfferSubmit';
import { TeamCredentialAudienceEditorSection } from './TeamCredentialAudienceEditorSection';
import { TeamCredentialLimitsEditorSection } from './TeamCredentialLimitsEditorSection';
import {
    projectTeamCredentialRequestPolicyEditorSupport,
    TeamCredentialRequestPolicyEditorSection,
} from './TeamCredentialRequestPolicyEditorSection';
import { TeamCredentialSourceMachinePicker, TeamCredentialSourcePicker } from './TeamCredentialSourcePicker';

/** What the sharer chose last; without an entry the choice starts off. */
function recordedReadableCopies(share: TeamCredentialShareState | null): boolean {
    return (share?.kind === 'shared' || share?.kind === 'share_again') && share.recorded?.unencryptedRecipients === true;
}

async function prepareCredentialEditDisplayName(input: Readonly<{
    scope: TeamSectionContext['scope'];
    teamId: string;
    resource: NonNullable<ReturnType<typeof useTeamCredentialResourceView>['resource']>;
    currentName: string | null;
    changedName: string | null;
}>) {
    const account = await captureLazyActionAccountContext(input.scope.serverId);
    try {
        if (account.accountId !== input.scope.accountId) return null;
        const { displayName } = input.resource;
        if (input.changedName === null && displayName.legacyPlaintext !== true
            && matchesPrivateLabelContentModeV1(await account.resolveAccountMode(), displayName.content)) return undefined;
        const name = input.changedName ?? input.currentName;
        // A name this Account can't read and didn't enter stays as the Home holds it.
        if (name === null) return undefined;
        return await createPrivateLabelClientForActionAccountContext(account).seal({
            owner: { kind: 'team', teamId: input.teamId },
            binding: teamCredentialDisplayNameBinding(input.resource.id),
            value: name,
        });
    } finally {
        account.dispose();
    }
}

const USE_POLICIES: readonly TeamCredentialSessionUsePolicyV1[] = Object.freeze([
    'personal_allowed',
    'team_context_required',
    'team_visibility_required',
]);

const NAME_MAX_LENGTH = 120;
const NO_PROVIDER_MACHINES: readonly ProviderSettingsMachineRowV1[] = Object.freeze([]);


/**
 * The one editor for a shared credential's own settings.
 *
 * It is a progressive form rather than a wizard: there is one draft, one save,
 * and every field is a field of the resource rather than a step. Save submits
 * changes against the revision the draft was started from.
 * The source custodian can replace the exact custodian block; masked Team
 * managers omit it so private source identity is preserved by its owner.
 */
const CredentialEditor = React.memo(function CredentialEditor(props: Readonly<{
    context: TeamSectionContext;
    resourceId: string;
    section?: 'access' | 'request_policy' | 'limits';
}>) {
    const router = useRouter();
    const navigation = useNavigation();
    const { context, resourceId } = props;
    const view = useTeamCredentialResourceView({ context, resourceId, includeRecipient: false, failureTestIDPrefix: 'team-credential-edit-resource' });
    const resource = view.resource;
    const readFailureAction = useTeamReadFailureAction(context.address);
    const showFull = props.section === undefined;
    const showPolicy = showFull || props.section === 'request_policy';
    const showLimits = showFull || props.section === 'limits';
    const providerTarget = useProviderSettingsTarget({ rows: showFull ? 'choices' : 'selected' });
    const providerMachines = showFull && providerTarget.selectedTargetServerMatchesActiveAccount
        && areServerProfileIdentifiersEquivalent(providerTarget.serverId, context.scope.serverId)
        ? providerTarget.machineRows
        : NO_PROVIDER_MACHINES;
    const providerSources = useTeamCredentialProviderSourceOffers({
        enabled: showFull && resource?.source != null,
        machines: providerMachines,
        preferredMachineId: providerTarget.machineId,
    });
    const sourceCandidates = useTeamCredentialSourceCandidates({
        scope: context.scope,
        address: context.address,
        enabled: showFull && resource?.source != null,
        providerSourceOffers: providerSources.offers,
    });
    const nameOf = useTeamCredentialSourceNames(context.scope.serverId, sourceCandidates.candidates);
    const brokerPoolDisplayNames = useOpenedTeamCredentialBrokerPoolNames({
        scope: context.scope,
        brokerPresentation: resource?.brokerPresentation ?? sourceCandidates.brokerPresentation,
        enabled: showFull && resource?.source != null && resource.capabilities.updateBrokerPlacement === true,
    });

    /**
     * The revision the draft was started from. A background refresh must not
     * silently re-fence the save on a newer revision: the point of the fence is
     * that a save which would overwrite somebody else's change is refused.
     */
    const [basis, setBasis] = React.useState<number | null>(null);
    /** The opened name this form last took over; right after a save the kept answer still holds the earlier one. */
    const takenName = React.useRef<string | null>(null);
    const [saving, setSaving] = React.useState(false);
    const [limitEditor, setLimitEditor] = React.useState<TeamCredentialLimitEditor | null>(null);
    const [notice, setNotice] = React.useState<string | null>(null);
    const targetKey = `${context.scope.serverId}:${context.scope.accountId}:${context.address.teamId}:${resourceId}`;
    const resourceDraft = useTeamCredentialResourceDraft({ targetKey });
    const {
        name,
        source,
        deliveryPolicy,
        sessionUsePolicy: usePolicy,
        quotaVisible,
        brokerPlacement,
        audience,
        requestPolicy: policyDraft,
    } = resourceDraft.draft;
    const nativeAllowed = deliveryPolicy.preferredAllowedModes.includes('vendor-native');
    const ceiling = deliveryPolicy.preferredAllowedModes.includes('direct') ? 'direct_allowed' : 'brokered_only';
    const patchResourceDraft = React.useCallback((patch: Partial<typeof resourceDraft.draft>) => {
        const update = (current: typeof resourceDraft.draft) => ({ ...current, ...patch });
        resourceDraft.setDraft(update);
    }, [resourceDraft]);
    const limits = useTeamCredentialUsageLimits({
        scope: context.scope,
        resourceId,
        resourceRevision: resource?.revision ?? null,
        enabled: showLimits && view.featureEnabled
            && resource?.capabilities.manageLimits === true,
    });
    const draftSourceKey = teamCredentialDraftSourceKey(source);
    const sourceChanged = draftSourceKey !== teamCredentialDraftSourceKey(resourceDraft.baseline.source);
    /**
     * Whether the draft still points at the saved source and location.
     *
     * One answer, consumed by the model-policy catalog request and by the
     * custodian save payload. They used to disagree: the save submitted the
     * draft source while the catalog always asked about the saved resource, so
     * a replacement was configured against the source it replaced.
     */
    const custodianSourceDraftChanged = source !== null && (
        sourceChanged
        || !teamCredentialBrokerPlacementsEqual(brokerPlacement, resourceDraft.baseline.brokerPlacement)
    );
    const requestPolicySupport = useTeamCredentialRequestPolicySupport({
        scope: context.scope,
        input: resource === null
            ? null
            : custodianSourceDraftChanged && source !== null
                ? {
                    scope: 'source_draft',
                    teamId: context.address.teamId,
                    source,
                    brokerPlacement,
                }
                : { scope: 'resource', resourceId },
        enabled: showPolicy && view.featureEnabled && resource?.capabilities.managePolicy === true,
    });
    const ownResources = React.useMemo(() => resource ? [resource] : [], [resource]);
    const share = useTeamCredentialShareStates(context.scope, ownResources);
    const shareState = resource ? share.stateFor(resource) : null;
    const savedKeyNeedsShareAgain = (showFull || props.section === 'access') && resource?.source?.kind === 'saved_secret'
        && resource.readiness.kind === 'source_unavailable' && resource.readiness.reason === 'share_again_required';
    const needsShareAgain = shareState?.kind === 'share_again'
        && (savedKeyNeedsShareAgain || (showFull && shareState.recorded === null));
    const reloadShare = () => { share.reload(); void view.reload(); };
    const shareAgain = useTeamCredentialShareAgain({
        context, resource, share: needsShareAgain ? shareState : null, name: view.displayName,
        onShared: () => { setNotice(null); reloadShare(); },
        onChanged: reloadShare,
    });
    const poolAccounts = useTeamCredentialPoolAccounts(context.scope.serverId, showFull ? source : null);
    const [poolChanged, setPoolChanged] = React.useState(false);
    const audienceNameOf = React.useRef<((key: string) => string | undefined) | null>(null);
    const audienceAccountIdOf = React.useRef<((membershipId: string) => string | undefined) | null>(null);
    const currentTargetKey = React.useRef(targetKey);
    currentTargetKey.current = targetKey;

    React.useEffect(() => {
        setBasis(null);
        setLimitEditor(null);
        resourceDraft.reset(EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT);
        setSaving(false);
        setNotice(null);
    }, [targetKey]);

    // The Home's answer seeds the draft, and a newer version replaces a draft nobody has edited. An edited
    // draft is never re-seeded: that would reset the fields under someone who is typing in them.
    const edited = resourceDraft.isDirty || limitEditor !== null;
    React.useEffect(() => {
        // Only the full editor holds the name; a name that can't be opened here leaves everything else editable.
        if (!resource || (showFull && view.nameOpening)) return;
        if (basis !== null && (edited || resource.revision <= basis)) {
            // Share Again can restore the recorded choice without changing the Home revision.
            if (showFull && shareState?.kind === 'shared'
                && resourceDraft.draft.unencryptedRecipients === resourceDraft.baseline.unencryptedRecipients
                && recordedReadableCopies(shareState) !== resourceDraft.baseline.unencryptedRecipients) {
                const unencryptedRecipients = recordedReadableCopies(shareState);
                resourceDraft.reset({ ...resourceDraft.baseline, unencryptedRecipients });
                resourceDraft.setDraft({ ...resourceDraft.draft, unencryptedRecipients });
            }
            if (showLimits && resource.revision === basis && limits.status === 'ready') {
                resourceDraft.appendLoadedLimits(limits.rows);
            }
            // A new name doesn't raise the version. Whoever is typing one keeps their text.
            if (showFull && resource.revision === basis && view.displayName !== null && view.displayName !== takenName.current) {
                takenName.current = view.displayName;
                resourceDraft.takeOpenedName(view.displayName);
            }
            return;
        }
        if (showLimits && resource.capabilities.manageLimits && limits.status !== 'ready') return;
        // The readable-copies choice starts from what the sharer chose, never from a guess.
        if (showFull && shareState?.kind === 'loading') return;
        resourceDraft.reset(teamCredentialResourceDraftFromSummary(resource, view.displayName ?? '', limits.rows, recordedReadableCopies(shareState)));
        takenName.current = view.displayName;
        setBasis(resource.revision);
    }, [resource, basis, edited, limits.rows, limits.status, shareState, showFull, showLimits, view.displayName, view.nameOpening]);

    const trimmed = name.trim();
    // A draft that started without a readable name has no name to edit, and so none to check or save.
    const nameEditable = showFull && resourceDraft.baseline.name !== '';
    const nameValid = !nameEditable || (trimmed.length > 0 && trimmed.length <= NAME_MAX_LENGTH);
    const isDirty = resource !== null && basis !== null && resourceDraft.isDirty;
    const draftChanged = isDirty;
    const discardDraft = React.useCallback(() => {
        if (resource === null) return;
        setLimitEditor(null);
        resourceDraft.reset(teamCredentialResourceDraftFromSummary(resource, view.displayName ?? '', limits.rows, recordedReadableCopies(shareState)));
        setNotice(null);
    }, [limits.rows, resource, resourceDraft, shareState, view.displayName]);
    const { allowSavedNavigation } = useUnsavedDraftNavigationGuard({
        navigation,
        isDirty,
        onDiscard: discardDraft,
        tag: 'TeamCredentialEditScreen.beforeRemove',
    });

    const limitsFailure = limits.error;
    const limitsRefusal = limitsFailure && resource?.capabilities.manageLimits
        ? presentCredentialReadFailure(limitsFailure, () => readFailureAction(limitsFailure, {
            testIDPrefix: 'team-credential-edit-limits',
            onPress: () => void (limits.failedContinuation ? limits.loadMore() : limits.reload()),
        }))
        : null;
    const showLimitsRefusal = limitsRefusal && limitsRefusal.message !== view.refusal?.message;
    const refusalLine = (
        <>
            {[view.refusal, showLimitsRefusal ? limitsRefusal : null].filter((refusal) => refusal !== null).map((refusal) => (
                <ItemGroup key={refusal.message} description={refusal.message}>
                    {refusal.action ? (
                        <Item
                            testID={refusal.action.testID}
                            title={refusal.action.label}
                            onPress={refusal.action.onPress}
                            showChevron={false}
                        />
                    ) : null}
                </ItemGroup>
            ))}
        </>
    );

    if (!view.featureEnabled || (view.resolved && resource === null && !view.refusal)) {
        return (
            <ItemGroup description={view.featureEnabled
                ? t('teams.credentials.detail.notFound')
                : t('teams.credentials.unavailable')}>
                <Item
                    testID="team-credential-edit-unavailable"
                    title={t('teams.errors.notFound')}
                    showChevron={false}
                />
            </ItemGroup>
        );
    }

    if (resource === null || basis === null) {
        if (view.refusal || limitsRefusal) return refusalLine;
        return (
            <ItemGroup>
                <Item
                    testID="team-credential-edit-loading"
                    title={t('teams.credentials.edit.title')}
                    loading
                    showChevron={false}
                />
            </ItemGroup>
        );
    }

    const canEdit = resource.capabilities.managePolicy
        || resource.capabilities.manageAudience
        || resource.capabilities.manageLimits
        || resource.capabilities.updateBrokerPlacement
        || resource.capabilities.updateDeliveryPolicy;
    if (!canEdit || context.archived) {
        return (
            <ItemGroup description={t('teams.credentials.forbidden')}>
                <Item
                    testID="team-credential-edit-forbidden"
                    title={t('teams.denied.title')}
                    showChevron={false}
                />
            </ItemGroup>
        );
    }

    // An unresolved approval already carries this draft. Keep the editor and
    // its unsaved values, disabled, rather than letting a second save race it.
    const editingLocked = saving || context.approvalPending;
    // A re-read only holds back writes: the form and the field someone is typing in stay as they are.
    const busy = editingLocked || view.writesSuspended || !context.mutationsAvailable;
    const atBasisRevision = resource.revision === basis;
    const movedUnderEditor = !saving && edited && resource.revision > basis;
    const sourceCustodian = resource.custodianAccountId === context.scope.accountId && resource.source !== null;
    const canSetQuotaVisibility = sourceCustodian && resource.quotaVisible !== undefined
        && (source?.kind === 'connected_account' || source?.kind === 'connected_pool');
    // The picker names the source this editor would actually save. Matching
    // this resource's own offered candidate first made the display
    // order-dependent: a newly chosen candidate ranked after it kept showing the
    // saved source while Save submitted the new one. The own offer is only the
    // fallback for an untouched draft whose saved source is not itself listed.
    const sourceFailure = sourceCandidates.error;
    const sourceRefusal = sourceFailure ? presentCredentialSourceReadFailure(sourceFailure, () => readFailureAction(sourceFailure, {
        testIDPrefix: 'team-credential-edit-source',
        onPress: () => void sourceCandidates.reload(),
    })) : null;
    const noSources = sourceCandidates.candidates.length === 0;
    const selectedSourceCandidate = sourceCandidates.candidates.find(
        (candidate) => teamCredentialDraftSourceKey(candidate.candidate.source) === draftSourceKey,
    ) ?? (!sourceChanged
        ? sourceCandidates.candidates.find(
            (candidate) => candidate.candidate.offeredByResourceId === resourceId,
        ) ?? null
        : null);
    const directExportSupport = selectedSourceCandidate
        ? selectedSourceCandidate.candidate.directExportSupport
        : !sourceChanged ? resource.directExportSupport : undefined;
    const directExportFailure = selectedSourceCandidate
        ? selectedSourceCandidate.candidate.directExportFailure
        : !sourceChanged ? resource.directExportFailure : undefined;
    const requestPolicy = teamCredentialPolicyFromDraft(policyDraft);
    const requestPolicyChanged = JSON.stringify(policyDraft)
        !== JSON.stringify(resourceDraft.baseline.requestPolicy);
    const requestPolicyEditorSupport = requestPolicySupport.status === 'ready' && requestPolicySupport.result
        ? requestPolicySupport.result
        : { status: 'unavailable', reason: 'model_catalog_unavailable' } as const;
    const requestPolicyEditorProjection = requestPolicyEditorSupport.status === 'available'
        ? projectTeamCredentialRequestPolicyEditorSupport({
            models: requestPolicyEditorSupport.models,
            draft: policyDraft,
        })
        : null;
    const requestPolicyChangeSupported = !requestPolicyChanged
        || (requestPolicyEditorProjection !== null
            && (requestPolicy === null || !requestPolicyEditorProjection.storedPolicyUnsupported));
    const stagedLimits = stageTeamCredentialLimit(resourceDraft.draft, showLimits ? limitEditor : null, resource.usageCapabilities);
    const usageLimitDelta = stagedLimits === null
        ? 'invalid'
        : teamCredentialUsageLimitDeltaFromDraft(stagedLimits, resourceDraft.baseline.limits);
    const quotaVisibilityChanged = canSetQuotaVisibility && quotaVisible !== resource.quotaVisible;
    const replacementChanged = teamCredentialResourceDraftFingerprint({
        ...resourceDraft.draft,
        quotaVisible: resourceDraft.baseline.quotaVisible,
        unencryptedRecipients: resourceDraft.baseline.unencryptedRecipients,
    }) !== teamCredentialResourceDraftFingerprint(resourceDraft.baseline);
    const managerFieldsValid = !resource.capabilities.managePolicy
        || (nameValid && requestPolicyChangeSupported);
    const limitsValid = !resource.capabilities.manageLimits || usageLimitDelta !== 'invalid';
    // Without the encryption key this device can't agree to share more; every other change stays possible.
    const needsShareKey = shareState?.kind === 'needs_key';
    const readableCopyRecipients = sourceCustodian && shareState?.kind !== 'unavailable' && shareState?.kind !== 'plain' ? teamCredentialReadableCopyRecipients({
        members: sourceCandidates.unencryptedMembers,
        deliveryRoutes: deliveryPolicy.preferredAllowedModes,
        audience: resource.capabilities.manageAudience
            ? { allMembers: audience.allMembers, groups: [...audience.groups.values()], members: audience.members } : null,
    }) : [];
    const deliveryPolicyChanged = JSON.stringify(deliveryPolicy.preferredAllowedModes)
        !== JSON.stringify(resourceDraft.baseline.deliveryPolicy.preferredAllowedModes);
    const readableCopiesChanged = resourceDraft.draft.unencryptedRecipients !== resourceDraft.baseline.unencryptedRecipients;
    const shareChanged = sourceCustodian && source !== null && (sourceChanged || deliveryPolicyChanged || readableCopiesChanged);
    const custodianFieldsChanged = sourceCustodian && source !== null && (custodianSourceDraftChanged || deliveryPolicyChanged);

    const canSave = atBasisRevision && draftChanged
        && managerFieldsValid
        && limitsValid
        && (!sourceChanged || teamCredentialPoolIsReviewable(poolAccounts));

    const refused = (code: string | null, message: string | null) => {
        if (code === 'share_again_required') {
            reloadShare();
            setNotice(t('teams.credentials.share.againCause'));
            return;
        }
        if (code === 'share_pool_accounts_required') {
            poolAccounts?.reload();
            setPoolChanged(true);
        }
        setNotice(message);
    };

    return (
        <>
            {props.section === undefined && resource.capabilities.managePolicy ? <ItemGroup title={t('teams.credentials.edit.nameLabel')}>
                {nameEditable ? <Item title={t('teams.credentials.edit.nameLabel')} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="team-credential-edit-name" value={name} onChangeText={(value) => patchResourceDraft({ name: value })} placeholder={t('teams.credentials.edit.namePlaceholder')} accessibilityLabel={t('teams.credentials.edit.nameLabel')} maxLength={NAME_MAX_LENGTH} editable={!editingLocked} />} />
                    : <Item testID="team-credential-edit-name-locked" title={view.lockedName?.title ?? t('common.unavailable')} subtitle={view.lockedName?.hint} subtitleLines={0} showChevron={false} />}
            </ItemGroup> : null}

            {props.section === undefined && sourceCustodian ? (
                <ItemGroup
                    title={t('teams.credentials.detail.sourceLabel')}
                    description={needsShareKey ? t('teams.credentials.share.keyEditBody') : noSources ? undefined : sourceRefusal?.message}
                >
                    {sourceCandidates.supportedKinds.includes('provider_connection')
                        ? <TeamCredentialSourceMachinePicker offers={providerSources} disabled={busy} /> : null}
                    <TeamCredentialSourcePicker
                        candidates={sourceCandidates.candidates}
                        nameOf={nameOf}
                        // Choosing a replacement must be reversible: this
                        // resource's own offer is the source the editor started
                        // from, so it stays pickable while other resources'
                        // offers remain taken.
                        reselectableResourceId={resourceId}
                        selected={selectedSourceCandidate}
                        disabled={busy || needsShareKey || sourceCandidates.status === 'loading'}
                        unavailableReason={noSources ? sourceRefusal?.message ?? null : null}
                        onSelect={(candidate) => {
                            resourceDraft.setDraft(current => selectTeamCredentialDraftSource(current, candidate.candidate, resourceDraft.baseline));
                            setNotice(null);
                        }}
                    />
                    {sourceRefusal?.action ? <Item
                        testID={sourceRefusal.action.testID}
                        title={sourceRefusal.action.label}
                        disabled={busy}
                        onPress={sourceRefusal.action.onPress}
                        showChevron={false}
                    /> : null}
                    {needsShareKey ? <Item
                        testID="team-credential-edit-open-encryption"
                        title={t('teams.credentials.share.keyAction')}
                        onPress={() => router.push(ACCOUNT_ENCRYPTION_SETTINGS_PATH)}
                    /> : null}
                </ItemGroup>
            ) : null}
            {props.section === undefined && sourceCustodian && poolAccounts ? <TeamCredentialPoolAccountsSection
                scope={context.scope}
                pool={poolAccounts}
                newAccountIds={shareState?.kind === 'share_again' ? shareState.newPoolAccountIds : undefined}
                notice={poolChanged ? t('teams.credentials.share.accountsChanged') : null}
                testIDPrefix="team-credential-edit-accounts"
            /> : null}

            {props.section === undefined && canSetQuotaVisibility ? (
                <ItemGroup>
                    <Item
                        testID="team-credential-edit-quota-visible"
                        title={t('teams.credentials.edit.quotaVisible')}
                        subtitle={t('teams.credentials.edit.quotaVisibleNote')}
                        accessibilityRole="checkbox"
                        accessibilityChecked={quotaVisible}
                        disabled={busy}
                        onPress={() => patchResourceDraft({ quotaVisible: !quotaVisible })}
                        rightElement={<Switch value={quotaVisible} onValueChange={(value) => patchResourceDraft({ quotaVisible: value })} disabled={busy} />}
                        showChevron={false}
                    />
                </ItemGroup>
            ) : null}

            {props.section === undefined && resource.source !== null && resource.capabilities.updateBrokerPlacement ? (
                <TeamCredentialBrokerPlacementSection
                    scope={context.scope}
                    testIDPrefix="team-credential-edit-broker"
                    brokerPresentation={resource.brokerPresentation}
                    savedPlacement={resource.brokerPlacement}
                    placement={brokerPlacement}
                    poolDisplayNames={brokerPoolDisplayNames}
                    disabled={busy}
                    onChange={(next) => patchResourceDraft({ brokerPlacement: next })}
                />
            ) : null}

            {props.section === undefined && resource.capabilities.managePolicy ? <ItemGroup
                title={t('teams.credentials.usePolicy.label')}
                description={usePolicy === 'team_visibility_required'
                    ? t('teams.credentials.usePolicy.visibilityNote')
                    : undefined}
                accessibilityRole="radiogroup"
                accessibilityLabel={t('teams.credentials.usePolicy.label')}
            >
                {USE_POLICIES.map((policy) => (
                    <Item
                        key={policy}
                        testID={`team-credential-edit-use-policy:${policy}`}
                        title={sessionUsePolicyLabel(policy)}
                        selected={usePolicy === policy}
                        disabled={busy}
                        onPress={() => patchResourceDraft({ sessionUsePolicy: policy })}
                        showChevron={false}
                    />
                ))}
            </ItemGroup> : null}

            {/* The custodian's own ceiling is a two-option decision whenever the
                Home says they may move it. Narrowing withdraws only the direct
                half of each grant, by the one rule the Home applies; widening
                is confirmed before it is drafted. */}
            {props.section === undefined && resource.capabilities.updateDeliveryPolicy ? <ItemGroup
                title={t('teams.credentials.edit.ceilingLabel')}
                description={credentialDirectExportFailureMessage(directExportFailure, directExportSupport, source) ?? t('teams.credentials.edit.ceilingNote')}
                accessibilityRole="radiogroup"
                accessibilityLabel={t('teams.credentials.edit.ceilingLabel')}
            >
                <Item
                    testID="team-credential-edit-ceiling:brokered_only"
                    title={t('teams.credentials.edit.ceilingBrokeredOnly')}
                    accessibilityRole="radio"
                    webRole="radio"
                    selected={!nativeAllowed && ceiling === 'brokered_only'}
                    disabled={busy || needsShareKey || nativeAllowed || !resource.capabilities.updateDeliveryPolicy}
                    onPress={() => resourceDraft.setDraft(narrowTeamCredentialResourceDraftToBrokeredOnly)}
                    showChevron={false}
                />
                {nativeAllowed || directExportSupport !== 'unsupported' ? <Item
                    testID="team-credential-edit-ceiling:direct_allowed"
                    title={t('teams.credentials.edit.ceilingDirectAllowed')}
                    accessibilityRole="radio"
                    webRole="radio"
                    selected={!nativeAllowed && ceiling === 'direct_allowed'}
                    disabled={busy || needsShareKey || nativeAllowed || directExportFailure !== undefined || !resource.capabilities.updateDeliveryPolicy}
                    onPress={() => patchResourceDraft({ deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] } })}
                    showChevron={false}
                /> : null}
            </ItemGroup> : null}

            {(props.section === undefined || props.section === 'access') && (resource.capabilities.manageAudience || sourceCustodian) ? (
                <TeamCredentialAudienceEditorSection
                    key={JSON.stringify([targetKey, resource.revision])}
                    context={context}
                    resource={resource}
                    draft={resourceDraft.draft}
                    busy={busy}
                    automationScopesDisabled={!atBasisRevision || resourceDraft.hasAudienceChanges()}
                    nameOfRef={audienceNameOf}
                    accountIdOfRef={audienceAccountIdOf}
                    onRequestDraftChange={resourceDraft.setDraft}
                />
            ) : null}

            {needsShareAgain ? (
                <ItemGroup description={shareAgain.notice ?? t('teams.credentials.share.againCause')}>
                    <Item
                        testID="team-credential-edit-share-again"
                        title={t('teams.credentials.share.again')}
                        subtitle={shareAgain.what ?? undefined}
                        loading={shareAgain.busy}
                        disabled={busy || !shareAgain.ready}
                        onPress={shareAgain.press}
                        showChevron={false}
                    />
                </ItemGroup>
            ) : showFull ? (
                <TeamCredentialReadableCopiesSection
                    title={t('teams.credentials.share.copiesTitle')}
                    recipients={readableCopyRecipients}
                    value={resourceDraft.draft.unencryptedRecipients}
                    disabled={busy || needsShareKey}
                    onChange={(unencryptedRecipients) => patchResourceDraft({ unencryptedRecipients })}
                    testIDPrefix="team-credential-edit"
                />
            ) : null}

            {(props.section === undefined || props.section === 'request_policy') && resource.capabilities.managePolicy ? (
                <>
                    <TeamCredentialRequestPolicyEditorSection
                        draft={policyDraft}
                        setDraft={(next) => resourceDraft.setDraft((draft) => ({
                            ...draft,
                            requestPolicy: typeof next === 'function' ? next(draft.requestPolicy) : next,
                        }))}
                        support={requestPolicyEditorSupport}
                        busy={busy}
                    />
                    {requestPolicySupport.status !== 'ready' ? <ItemGroup description={requestPolicySupport.error
                        ? credentialFailureMessage(requestPolicySupport.error, brokerPlacement)
                        : undefined}>
                    <Item
                        testID={requestPolicySupport.status === 'error'
                            ? 'team-credential-request-policy-support-retry'
                            : 'team-credential-request-policy-support-loading'}
                        title={requestPolicySupport.status === 'error'
                            ? t('teams.unavailable.retry')
                            : t('common.loading')}
                        loading={requestPolicySupport.status === 'loading'}
                        disabled={busy}
                        onPress={requestPolicySupport.status === 'error'
                            ? () => void requestPolicySupport.reload()
                            : undefined}
                        showChevron={false}
                    />
                    </ItemGroup> : null}
                </>
            ) : null}

            {(props.section === undefined || props.section === 'limits') && resource.capabilities.manageLimits ? (
                <TeamCredentialLimitsEditorSection
                    context={context}
                    resource={resource}
                    usageCapabilities={resource.usageCapabilities}
                    draft={resourceDraft.draft}
                    editor={limitEditor}
                    onEditorChange={setLimitEditor}
                    stagedLimits={stagedLimits}
                    page={limits}
                    busy={editingLocked}
                    onRequestDraftChange={resourceDraft.setDraft}
                />
            ) : null}

            {/*
              * The save's own outcome belongs to the save, not to a field group
              * a focused route never renders: `notice` used to hang off the name
              * group, which only exists on the full editor for a policy manager,
              * so every refusal of a Focused Access, Request-policy or Limits
              * save was written and never shown.
              */}
            <ItemGroup description={notice ?? (needsShareAgain ? null : shareAgain.notice) ?? (movedUnderEditor
                ? t('teams.credentials.edit.conflict')
                : context.approvalPending ? t('teams.credentials.approvalPending') : undefined)}>
                <Item
                    testID="team-credential-edit-save"
                    title={t('common.save')}
                    loading={editingLocked}
                    disabled={!canSave || busy}
                    onPress={async () => {
                        // The revision fence is a correctness rule, not a
                        // disabled style: a press that arrives from a stale
                        // render must not submit a save that would overwrite
                        // whoever moved the resource.
                        if (!canSave || busy) return;
                        const requestedTargetKey = targetKey;
                        const audienceChanged = resource.capabilities.manageAudience && resourceDraft.hasAudienceChanges();
                        const previousAudience = resourceDraft.baseline.audience;
                        const addsUseForEveryone = audience.allMembers?.includes('brokered') === true
                            && previousAudience.allMembers?.includes('brokered') !== true;
                        const addsGroupUse = [...audience.groups].some(([groupId, routes]) =>
                            routes.includes('brokered') && previousAudience.groups.get(groupId)?.includes('brokered') !== true);
                        const addedMemberUse = [...audience.members].filter(([membershipId, routes]) =>
                            routes.includes('brokered') && previousAudience.members.get(membershipId)?.includes('brokered') !== true);
                        const preparesSavedKey = source?.kind === 'saved_secret'
                            && (addsUseForEveryone || addsGroupUse || addedMemberUse.length > 0);
                        const brokerShareSource = audienceChanged && sourceCustodian && brokerPlacement === null
                            && deliveryPolicy.preferredAllowedModes.includes('brokered')
                            && (source?.kind === 'connected_account' || preparesSavedKey) ? source : null;
                        const selectedAccountIds = brokerShareSource && !(preparesSavedKey && (addsUseForEveryone || addsGroupUse))
                            ? addedMemberUse.flatMap(([membershipId]) => {
                                const accountId = audienceAccountIdOf.current?.(membershipId);
                                return accountId ? [accountId] : [];
                            }) : [];
                        const finishSave = async ({ revision }: TeamCredentialResourceMutationResultV1) => {
                            const brokerFailure = brokerShareSource ? await submitTeamCredentialBrokerShare({
                                scope: context.scope, source: brokerShareSource, teamId: context.address.teamId, resourceId,
                                selectedAccountIds, existingOffer: true,
                            }) : null;
                            if (currentTargetKey.current !== requestedTargetKey) return;
                            setBasis(revision);
                            resourceDraft.reset(resourceDraft.draft);
                            if (brokerFailure) {
                                if (preparesSavedKey && brokerFailure.code !== 'share_again_required') reloadShare();
                                refused(brokerFailure.code, credentialFailureMessage(brokerFailure, brokerPlacement) ?? t('teams.errors.generic'));
                                return;
                            }
                            allowSavedNavigation();
                            safeRouterBack({ router, fallbackHref: teamCredentialDetailPath(context.address, resourceId) });
                        };
                        setSaving(true);
                        setNotice(null);
                        try {
                            const confirmedByPresentUser = needsTeamCredentialDisclosureConfirmation(resourceDraft.draft, resourceDraft.baseline);
                            if (confirmedByPresentUser && !await confirmTeamCredentialDisclosure(
                                teamCredentialDisclosureRecipients(resourceDraft.draft, key => audienceNameOf.current?.(key)),
                            )) return;
                            if (currentTargetKey.current !== requestedTargetKey) return;
                            const sealedDisplayName = showFull && replacementChanged && resource.capabilities.managePolicy
                                ? await prepareCredentialEditDisplayName({
                                    scope: context.scope,
                                    teamId: context.address.teamId,
                                    resource,
                                    currentName: view.displayName,
                                    changedName: trimmed === resourceDraft.baseline.name.trim() ? null : trimmed,
                                })
                                : undefined;
                            if (sealedDisplayName === null) {
                                setNotice(t('teams.errors.generic'));
                                return;
                            }
                            const outcome = await updateTeamCredentialResource({
                                scope: context.scope,
                                address: context.address,
                                resourceId,
                                expectedRevision: basis,
                                ...(quotaVisibilityChanged ? { quotaVisible } : {}),
                                ...(confirmedByPresentUser ? { confirmedByPresentUser: true } : {}),
                                ...(shareChanged ? { share: {
                                    teamId: context.address.teamId,
                                    // A new source is agreed to account by account; otherwise the accounts agreed to earlier stay.
                                    ...(sourceChanged && poolAccounts?.accountIds.length ? { poolAccountIds: [...poolAccounts.accountIds] } : {}),
                                    // Left out, the sharer's earlier choice stays.
                                    ...(readableCopiesChanged ? { unencryptedRecipients: resourceDraft.draft.unencryptedRecipients } : {}),
                                } } : {}),
                                ...(replacementChanged ? { replacement: {
                                    ...(resource.capabilities.managePolicy ? {
                                        enabled: resource.enabled,
                                        sessionUsePolicy: usePolicy,
                                        requestPolicy,
                                    } : {}),
                                    ...(sealedDisplayName ? { displayName: sealedDisplayName } : {}),
                                    ...(audienceChanged ? {
                                        allMembersAllowedRoutes: audience.allMembers ? [...audience.allMembers] : null,
                                        groupGrants: [...audience.groups].map(([teamGroupId, allowedRoutes]) => ({ teamGroupId, allowedRoutes: [...allowedRoutes] })),
                                        memberGrants: [...audience.members].map(([teamMembershipId, allowedRoutes]) => ({ teamMembershipId, allowedRoutes: [...allowedRoutes] })),
                                    } : {}),
                                    ...(custodianFieldsChanged && source !== null ? {
                                        custodian: {
                                            source,
                                            deliveryPolicy: { preferredAllowedModes: [...deliveryPolicy.preferredAllowedModes] },
                                            brokerPlacement,
                                        },
                                    } : {}),
                                    ...(showLimits && resource.capabilities.manageLimits && usageLimitDelta !== 'invalid'
                                        ? { usageLimitDelta }
                                        : {}),
                                } } : {}),
                                handlers: {
                                    // The approved save already committed on the
                                    // Home, so this editor returns exactly as it
                                    // would have without an approval.
                                    onApprovalSucceeded: finishSave,
                                    onApprovalFailed: (code) => {
                                        if (currentTargetKey.current !== requestedTargetKey) return;
                                        refused(code, credentialApprovalFailureMessage(code, brokerPlacement));
                                    },
                                },
                            });
                            if (currentTargetKey.current !== requestedTargetKey) return;
                            if (outcome.kind === 'succeeded') {
                                await finishSave(outcome.value);
                                return;
                            }
                            // The Home named this refusal; the screen shows
                            // the recovery that refusal actually implies.
                            refused(outcome.failure.code, credentialFailureMessage(outcome.failure, brokerPlacement));
                        } catch (cause) {
                            if (currentTargetKey.current !== requestedTargetKey) return;
                            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
                            else setNotice(t('teams.errors.generic'));
                        } finally {
                            if (currentTargetKey.current === requestedTargetKey) setSaving(false);
                        }
                    }}
                    showChevron={false}
                />
                {movedUnderEditor ? (
                    <Item
                        testID="team-credential-edit-reload"
                        title={t('teams.unavailable.retry')}
                        disabled={busy}
                        onPress={() => {
                            // Adopting the Home's current values is an explicit
                            // choice, never something a refresh does silently.
                            if (showFull && view.nameOpening) return;
                            setLimitEditor(null);
                            resourceDraft.reset(teamCredentialResourceDraftFromSummary(resource, view.displayName ?? '', limits.rows, recordedReadableCopies(shareState)));
                            setBasis(resource.revision);
                            setNotice(null);
                        }}
                        showChevron={false}
                    />
                ) : null}
            </ItemGroup>

            {refusalLine}
        </>
    );
});

export const TeamCredentialEditScreen = React.memo(function TeamCredentialEditScreen(props: Readonly<{
    serverId: string;
    teamId: string;
    resourceId: string;
    /** Focused entrypoints mount this same complete editor; no field owns a second save. */
    section?: 'access' | 'request_policy' | 'limits';
}>) {
    const title = props.section === 'access'
        ? t('teams.credentials.audience.title')
        : props.section === 'request_policy'
            ? t('teams.credentials.requestPolicy.title')
            : props.section === 'limits'
                ? t('teams.credentials.limits.title')
                : t('teams.credentials.edit.title');
    return (
        <TeamSection serverId={props.serverId} teamId={props.teamId} title={title} description={t('teams.pages.credentialEdit')}>
            {(context) => <CredentialEditor context={context} resourceId={props.resourceId} section={props.section} />}
        </TeamSection>
    );
});
