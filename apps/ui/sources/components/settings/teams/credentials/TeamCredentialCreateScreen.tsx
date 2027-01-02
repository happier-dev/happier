import * as React from 'react';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { TeamCredentialRouteV1, TeamCredentialSessionUsePolicyV1, TeamCredentialUsageLimitDefinitionV1 } from '@happier-dev/protocol/teams';
import { teamSignInReturnPath } from '@/components/teams/entry/teamSignInHome';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import {
    useTeamCredentialRequestPolicySupport,
    useTeamCredentialResources,
    useTeamCredentialSourceCandidates,
} from '@/hooks/teams/useTeamCredentialResources';
import { useTeamCredentialPoolAccounts } from '@/hooks/teams/useTeamCredentialPoolAccounts';
import { useTeamCredentialSourceNames } from '@/hooks/teams/useTeamCredentialSourceNames';
import { useTeamCredentialShareAvailability } from '@/hooks/teams/useTeamCredentialShares';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { useMachineAdministrationTargetPickerRows } from '@/sync/domains/machines/administration/useTargetSelection';
import { useProviderSettingsTarget, type ProviderSettingsMachineRowV1 } from '@/providers/hooks/targetMachine';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useTeamCredentialProviderSourceOffers } from '@/hooks/teams/useTeamCredentialProviderSourceOffers';
import { isTeamCredentialProviderSourceOfferCurrent, type TeamCredentialSourceCandidatePresentationV1 } from '@/hooks/teams/composeTeamCredentialProviderSourceOffer';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { getPreferredLanguage, t } from '@/text';
import { TeamSection } from '../TeamSection';
import { useTeamGroups } from '@/hooks/teams/useTeamGroups';
import { useLockedTeamGroup } from '../groups/useLockedTeamGroup';
import type { TeamSectionContext } from '../teamSectionContext';
import { useTeamReadFailureAction } from '../useTeamReadFailureAction';
import { teamCredentialCreatePath, teamCredentialDetailPath, teamCredentialsPath } from '../teamsRoutes';
import { credentialApprovalFailureMessage, credentialDirectExportFailureMessage, credentialFailureMessage, deliveryModeLabel, limitMetricLabel, limitPeriodLabel, limitSubjectKindLabel, presentCredentialListReadFailure, presentCredentialSourceReadFailure, requestProtocolKindLabel, sessionUsePolicyLabel, sourceKindLabel } from './teamCredentialPresentation';
import { TeamCredentialAudiencePicker } from './TeamCredentialAudiencePicker';
import { TeamCredentialSharingTermsNote } from './TeamCredentialSharingTermsNote';
import { useOpenedTeamCredentialBrokerPoolNames } from './teamCredentialPrivateLabels';
import { onlyTeamCredentialBrokerPlacement } from './teamCredentialBrokerMachineSelection';
import { TeamCredentialSourceMachinePicker, TeamCredentialSourcePicker } from './TeamCredentialSourcePicker';
import { submitTeamCredentialOffer, type TeamCredentialOfferAttempt } from './teamCredentialOfferSubmit';
import { teamCredentialReadableCopyRecipients } from './teamCredentialReadableCopies';
import { teamCredentialPoolIsReviewable, TeamCredentialPoolAccountsSection, TeamCredentialReadableCopiesSection, TeamCredentialShareKeyRequired } from './TeamCredentialShareReview';
import { confirmTeamCredentialDisclosure, needsTeamCredentialDisclosureConfirmation, teamCredentialDisclosureRecipients, EMPTY_TEAM_CREDENTIAL_LIMIT_DRAFT, EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT, narrowTeamCredentialResourceDraftToBrokeredOnly, offeredDeliveryModes, reconcileTeamCredentialPolicyDraftForModelCatalog, selectTeamCredentialDraftSource, TEAM_CREDENTIAL_LIMIT_PERIODS, TEAM_CREDENTIAL_LIMIT_SUBJECT_KINDS, TeamCredentialBrokerPlacementSection, teamCredentialBrokerPlacementDraftLabel, TeamCredentialDeliveryModeChooser, teamCredentialLimitMaximumValid, teamCredentialLimitSubjectSelected, teamCredentialPolicyFromDraft, teamCredentialResourceDraftFingerprint, useTeamCredentialResourceDraft, withAudienceEntry, type TeamCredentialResourceDraft } from './teamCredentialEditorDraft';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import {
    projectTeamCredentialRequestPolicyEditorSupport,
    TeamCredentialRequestPolicyEditorSection,
} from './TeamCredentialRequestPolicyEditorSection';

const NAME_MAX_LENGTH = 120;
const USE_POLICIES: readonly TeamCredentialSessionUsePolicyV1[] = ['personal_allowed', 'team_context_required', 'team_visibility_required'];
const NO_PROVIDER_MACHINES: readonly ProviderSettingsMachineRowV1[] = Object.freeze([]);

/** A saved key starts as use through the private service for the whole Team: nobody is given its value. */
function savedSecretOfferDraft({ candidate }: TeamCredentialSourceCandidatePresentationV1, name: string): TeamCredentialResourceDraft {
    return selectTeamCredentialDraftSource({ ...EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT, name,
        deliveryPolicy: { preferredAllowedModes: ['brokered'] },
        audience: { ...EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT.audience, allMembers: ['brokered'] },
    }, candidate);
}

const CredentialCreator = React.memo(function CredentialCreator(props: Readonly<{ context: TeamSectionContext; savedSecretId?: string }>) {
    const router = useRouter();
    const navigation = useNavigation();
    const locale = getPreferredLanguage();
    const { context } = props;
    const featureEnabled = useFeatureEnabled('teams.credentialResources', { scopeKind: 'spawn', serverId: context.scope.serverId });
    const projection = useTeamCredentialResources({ scope: context.scope, address: context.address, enabled: featureEnabled });
    const mayOffer = projection.viewer?.offerOwnCredential === true;
    const managesResources = projection.viewer?.manageCredentials === true;
    const providerTarget = useProviderSettingsTarget({ rows: 'choices' });
    const machineAdministrationRows = useMachineAdministrationTargetPickerRows();
    const providerMachines = providerTarget.selectedTargetServerMatchesActiveAccount
        && areServerProfileIdentifiersEquivalent(providerTarget.serverId, context.scope.serverId)
        ? providerTarget.machineRows
        : NO_PROVIDER_MACHINES;
    const providerConnections = useTeamCredentialProviderSourceOffers({
        enabled: featureEnabled && mayOffer,
        machines: providerMachines,
        preferredMachineId: providerTarget.machineId,
    });
    const providerSourceOffers = providerConnections.offers;
    const readFailureAction = useTeamReadFailureAction(context.address);
    const sources = useTeamCredentialSourceCandidates({ scope: context.scope, address: context.address, enabled: featureEnabled && mayOffer, providerSourceOffers });
    const brokerPoolDisplayNames = useOpenedTeamCredentialBrokerPoolNames({
        scope: context.scope,
        brokerPresentation: sources.brokerPresentation,
        enabled: featureEnabled && managesResources,
    });
    const [candidateId, setCandidateId] = React.useState<string | null>(null);
    const selected = React.useMemo(() => sources.candidates.find(candidate => candidate.selectionId === candidateId) ?? null, [candidateId, sources.candidates]);
    const hosted = selected?.candidate.secretLocation === 'broker';
    const savedSecret = selected?.candidate.source.kind === 'saved_secret';
    const [nameEdited, setNameEdited] = React.useState(false);
    const [expanded, setExpanded] = React.useState<string | null>(null);
    // The chooser pages the directory independently of this editor, so a person
    // added from a later page would otherwise lose their name the moment they
    // were chosen.
    const [pickedNames, setPickedNames] = React.useState<ReadonlyMap<string, string>>(() => new Map());
    const [pickedMemberAccounts, setPickedMemberAccounts] = React.useState<ReadonlyMap<string, string>>(() => new Map());
    const [limitSubjectName, setLimitSubjectName] = React.useState<string | null>(null);
    const [limitSubjectMembershipId, setLimitSubjectMembershipId] = React.useState<string | null>(null);
    const [submitting, setSubmitting] = React.useState(false);
    const [notice, setNotice] = React.useState<string | null>(null);
    const targetKey = `${context.scope.serverId}:${context.scope.accountId}:${context.address.teamId}`;
    const resourceDraft = useTeamCredentialResourceDraft({ targetKey });
    const {
        name,
        deliveryPolicy,
        brokerPlacement: chosenPlacement,
        sessionUsePolicy: usePolicy,
        audience: { allMembers, groups: groupGrants, members: memberGrants },
        requestPolicy: policyDraft,
        pendingLimit: limitDraft,
    } = resourceDraft.draft;
    const groups = useTeamGroups({
        scope: context.scope, address: context.address, archived: 'active',
        enabled: managesResources && (groupGrants.size > 0 || (limitDraft.subjectKind === 'team_group' && limitDraft.subjectId !== '')),
    });
    const lockedGroup = useLockedTeamGroup(context.scope, groups.rows);
    const lockedGroupTitle = (groupId: string) => {
        const group = groups.rows.find(row => row.id === groupId);
        return group && lockedGroup(group)?.title;
    };
    const audienceNameOf = (key: string) => (
        (key.startsWith('group:') ? lockedGroupTitle(key.slice('group:'.length)) : undefined) ?? pickedNames.get(key)
    );
    // Where its use runs is asked only when there is a choice; once the person answers, their answer stands.
    const [placementAnswered, setPlacementAnswered] = React.useState(false);
    const defaultPlacement = placementAnswered ? chosenPlacement : onlyTeamCredentialBrokerPlacement(sources.brokerPresentation);
    const placement = hosted ? null : defaultPlacement;
    const ceiling = deliveryPolicy.preferredAllowedModes.includes('direct') ? 'direct_allowed' : 'brokered_only';
    const savedLimits = resourceDraft.draft.limits;
    const patchResourceDraft = React.useCallback((patch: Partial<typeof resourceDraft.draft>) => {
        const update = (current: typeof resourceDraft.draft) => ({ ...current, ...patch });
        resourceDraft.setDraft(update);
    }, [resourceDraft]);
    const setGroupGrants = React.useCallback((next: React.SetStateAction<ReadonlyMap<string, readonly TeamCredentialRouteV1[]>>) => {
        resourceDraft.setDraft((current) => ({
            ...current,
            audience: {
                ...current.audience,
                groups: typeof next === 'function' ? next(current.audience.groups) : next,
            },
        }));
    }, [resourceDraft]);
    const setMemberGrants = React.useCallback((next: React.SetStateAction<ReadonlyMap<string, readonly TeamCredentialRouteV1[]>>) => {
        resourceDraft.setDraft((current) => ({
            ...current,
            audience: {
                ...current.audience,
                members: typeof next === 'function' ? next(current.audience.members) : next,
            },
        }));
    }, [resourceDraft]);
    const setPolicyDraft = React.useCallback((next: React.SetStateAction<typeof policyDraft>) => {
        resourceDraft.setDraft((current) => ({
            ...current,
            requestPolicy: typeof next === 'function' ? next(current.requestPolicy) : next,
        }));
    }, [resourceDraft]);
    const setLimitDraft = React.useCallback((next: React.SetStateAction<typeof limitDraft>) => {
        resourceDraft.setDraft((current) => ({
            ...current,
            pendingLimit: typeof next === 'function' ? next(current.pendingLimit) : next,
        }));
    }, [resourceDraft]);
    const setSavedLimits = React.useCallback((next: React.SetStateAction<readonly TeamCredentialUsageLimitDefinitionV1[]>) => {
        resourceDraft.setDraft((current) => ({
            ...current,
            limits: typeof next === 'function' ? next(current.limits) : next,
        }));
    }, [resourceDraft]);
    const currentTargetKey = React.useRef(targetKey); currentTargetKey.current = targetKey;
    const offerAttempt = React.useRef<TeamCredentialOfferAttempt>({ resourceId: randomUUID() });
    const selectedSource = selected?.candidate.source ?? null;
    const nameOf = useTeamCredentialSourceNames(context.scope.serverId, sources.candidates);
    const { availability, reload: reloadAvailability } = useTeamCredentialShareAvailability(context.scope, featureEnabled && mayOffer);
    const poolAccounts = useTeamCredentialPoolAccounts(context.scope.serverId, selectedSource);
    const [poolChanged, setPoolChanged] = React.useState(false);
    // The catalog is read from a computer that actually offers this exact
    // source, so a connection reachable only elsewhere still resolves its
    // models instead of reporting an empty catalog.
    const selectedProviderOffer = selected?.providerSourceOffer ?? null;
    const requestPolicySupport = useTeamCredentialRequestPolicySupport({
        scope: context.scope,
        input: selectedSource === null ? null : {
            scope: 'source_draft',
            teamId: context.address.teamId,
            source: selectedSource,
            brokerPlacement: placement,
        },
        enabled: featureEnabled && managesResources && selectedSource !== null && !savedSecret,
    });
    const requestPolicySupportResult = requestPolicySupport.status === 'ready'
        ? requestPolicySupport.result
        : null;
    const requestPolicyEditorProjection = requestPolicySupportResult?.status === 'available'
        ? projectTeamCredentialRequestPolicyEditorSupport({
            models: requestPolicySupportResult.models,
            draft: policyDraft,
        })
        : null;
    const providerPolicyReconciliation = reconcileTeamCredentialPolicyDraftForModelCatalog(
        policyDraft,
        requestPolicySupportResult?.status === 'available'
            ? requestPolicySupportResult.models.map((model) => model.descriptor.id)
            : null,
    );
    const reconciledProviderCatalogKey = React.useRef<string | null>(null);

    React.useEffect(() => {
        setCandidateId(null); resourceDraft.reset(EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT); setNameEdited(false); setPlacementAnswered(false); setPoolChanged(false);
        setLimitSubjectName(null); setLimitSubjectMembershipId(null); setSubmitting(false); setNotice(null); setPickedNames(new Map()); setPickedMemberAccounts(new Map()); offerAttempt.current = { resourceId: randomUUID() };
    }, [targetKey]);
    React.useEffect(() => {
        currentTargetKey.current = targetKey;
        return () => { if (currentTargetKey.current === targetKey) currentTargetKey.current = ''; };
    }, [targetKey]);
    const retryPayloadKey = teamCredentialResourceDraftFingerprint({ ...resourceDraft.draft, brokerPlacement: placement });
    React.useEffect(() => { offerAttempt.current = { resourceId: randomUUID() }; }, [retryPayloadKey]);
    React.useEffect(() => {
        if (requestPolicySupportResult?.status !== 'available') return;
        const catalogKey = JSON.stringify(requestPolicySupportResult.models.map((model) => [
            model.descriptor.id,
            model.sourceRevision,
            model.application,
        ]));
        if (reconciledProviderCatalogKey.current === catalogKey) return;
        reconciledProviderCatalogKey.current = catalogKey;
        const reconciliation = providerPolicyReconciliation;
        if (reconciliation.invalidatedModelIds.length === 0) return;
        void Modal.confirm(
            t('teams.credentials.requestPolicy.title'),
            `${t('settingsProviders.models.removeConfirmation')} ${reconciliation.invalidatedModelIds.join(' · ')}`,
            {
                confirmText: t('common.continue'),
                cancelText: t('common.cancel'),
                destructive: true,
            },
        ).then((confirmed) => {
            if (confirmed) setPolicyDraft(reconciliation.draft);
        });
    }, [locale, providerPolicyReconciliation, requestPolicySupportResult]);
    const chooseSource = React.useCallback((candidate: TeamCredentialSourceCandidatePresentationV1) => {
        setCandidateId(candidate.selectionId);
        setPoolChanged(false);
        setNotice(null);
        resourceDraft.setDraft(current => {
            const next = candidate.candidate.source.kind === 'saved_secret'
                ? savedSecretOfferDraft(candidate, current.name)
                : selectTeamCredentialDraftSource(current, candidate.candidate);
            return nameEdited ? next : { ...next, name: candidate.candidate.label };
        });
    }, [nameEdited, resourceDraft]);
    const discardDraft = React.useCallback(() => {
        resourceDraft.reset(EMPTY_TEAM_CREDENTIAL_RESOURCE_DRAFT);
        setCandidateId(null); setNameEdited(false); setPlacementAnswered(false); setPickedNames(new Map()); setPickedMemberAccounts(new Map());
        setExpanded(null); setNotice(null);
    }, [resourceDraft]);
    const { allowSavedNavigation } = useUnsavedDraftNavigationGuard({
        navigation,
        isDirty: resourceDraft.isDirty,
        onDiscard: discardDraft,
        tag: 'TeamCredentialCreateScreen.beforeRemove',
    });
    // Opened for one saved key: it is chosen once, as this page's starting point and not as the person's unsaved change.
    // A key this Team already has opens its own page, where its access is managed.
    const { savedSecretId } = props;
    const openedFor = savedSecretId ? `${targetKey}:${savedSecretId}` : null;
    const openedKeyChosen = React.useRef<string | null>(null);
    const openedKey = savedSecretId && sources.status !== 'loading'
        ? sources.candidates.find(({ candidate: { source } }) => source.kind === 'saved_secret' && source.resourceId === savedSecretId) : undefined;
    React.useEffect(() => {
        if (!openedKey || openedKeyChosen.current === openedFor) return;
        openedKeyChosen.current = openedFor;
        if (openedKey.candidate.offeredByResourceId) {
            router.replace(teamCredentialDetailPath(context.address, openedKey.candidate.offeredByResourceId));
            return;
        }
        setCandidateId(openedKey.selectionId);
        resourceDraft.reset(savedSecretOfferDraft(openedKey, openedKey.candidate.label));
    }, [openedKey, openedFor]);
    /** Whoever came here for one key returns to where they need it; everyone else sees what they just shared. */
    const leaveShared = (resourceId: string) => {
        allowSavedNavigation();
        if (savedSecretId && router.canGoBack()) router.back();
        else router.replace(teamCredentialDetailPath(context.address, resourceId));
    };
    const busy = submitting || context.approvalPending;
    if (!featureEnabled) return <ItemGroup description={t('teams.credentials.unavailable')}><Item testID="team-credential-create-unavailable" title={t('teams.credentials.create.title')} showChevron={false} /></ItemGroup>;
    if (projection.viewer === null && projection.error !== null) {
        const { message, action } = presentCredentialListReadFailure(projection.error, {
            retry: {
                onPress: () => void projection.retry(),
                testIDPrefix: 'team-credential-create',
            },
            openActionSettings: () => router.push('/settings/actions'),
            signIn: {
                label: t('teams.entry.signInToTeam'),
                onPress: () => router.push(teamSignInReturnPath({
                    teamId: context.address.teamId,
                    serverId: context.address.serverId,
                    returnTo: teamCredentialCreatePath(context.address, savedSecretId),
                })),
                testID: 'team-credential-create-sign-in',
            },
        });
        return (
            <ItemGroup description={message}>
                {action ? <Item testID={action.testID} title={action.label} onPress={action.onPress} showChevron={false} /> : null}
            </ItemGroup>
        );
    }
    if (projection.viewer === null) return <ItemGroup><Item testID="team-credential-create-loading" title={t('teams.credentials.create.title')} loading showChevron={false} /></ItemGroup>;
    if (!mayOffer || context.archived) return <ItemGroup description={t('teams.credentials.create.notAllowed')}><Item testID="team-credential-create-forbidden" title={t('teams.denied.title')} showChevron={false} /></ItemGroup>;
    // Nobody fills in a form this device can't submit.
    if (availability.kind === 'needs_key') return <TeamCredentialShareKeyRequired />;
    if (availability.kind === 'loading') return <ItemGroup><Item testID="team-credential-create-loading" title={t('teams.credentials.create.title')} loading showChevron={false} /></ItemGroup>;
    if (availability.kind === 'unavailable') return <SurfaceStateCard testID="team-credential-create-check-failed" kind="error" size="pane" title={t('teams.credentials.share.checkUnavailable')}
        action={{ label: t('teams.unavailable.retry'), onPress: reloadAvailability, testID: 'team-credential-create-retry' }} />;
    const directExportSupported = selected?.candidate.directExportSupport !== 'unsupported'
        && selected?.candidate.directExportFailure === undefined;
    const modes = offeredDeliveryModes({
        deliveryPolicy,
        directExportSupport: selected?.candidate.directExportSupport,
        directExportFailure: selected?.candidate.directExportFailure,
    });
    const chooseMode = (
        mode: readonly TeamCredentialRouteV1[] | null,
        update: (draft: TeamCredentialResourceDraft, mode: readonly TeamCredentialRouteV1[] | null) => TeamCredentialResourceDraft,
    ) => {
        const nextDraft = update(resourceDraft.draft, mode);
        resourceDraft.setDraft(nextDraft);
        setExpanded(null);
    };
    const chooser = (
        key: string,
        title: string,
        mode: readonly TeamCredentialRouteV1[] | null,
        update: (draft: TeamCredentialResourceDraft, next: readonly TeamCredentialRouteV1[] | null) => TeamCredentialResourceDraft,
    ) => expanded === key ? <TeamCredentialDeliveryModeChooser principalKey={key} principalName={title} modes={modes} current={mode} disabled={busy} onChoose={next => chooseMode(next, update)} /> : null;
    const requestPolicy = managesResources ? teamCredentialPolicyFromDraft(policyDraft) : null;
    const hasLimit = limitDraft.maximum.trim() !== '';
    const pendingLimit: TeamCredentialUsageLimitDefinitionV1 | null = hasLimit && teamCredentialLimitMaximumValid(limitDraft) && teamCredentialLimitSubjectSelected(limitDraft) ? { ...limitDraft, maximum: limitDraft.maximum.trim(), enabled: true } : null;
    const limitIdentity = (limit: TeamCredentialUsageLimitDefinitionV1) => JSON.stringify([
        limit.subjectKind, limit.subjectId, limit.period, limit.metric,
    ]);
    const grants = [allMembers, ...groupGrants.values(), ...memberGrants.values()].filter((mode): mode is readonly TeamCredentialRouteV1[] => mode !== null);
    const readableCopyRecipients = teamCredentialReadableCopyRecipients({
        members: sources.unencryptedMembers,
        deliveryRoutes: deliveryPolicy.preferredAllowedModes,
        audience: managesResources ? { allMembers, groups: [...groupGrants.values()], members: memberGrants } : null,
    });
    const share = {
        ...(poolAccounts?.accountIds.length ? { poolAccountIds: [...poolAccounts.accountIds] } : {}),
        unencryptedRecipients: readableCopyRecipients.length > 0 && resourceDraft.draft.unencryptedRecipients,
    };
    const needsBroker = !savedSecret && managesResources && grants.some(routes => routes.includes('brokered'));
    const needsMachinePlacement = needsBroker && !hosted;
    const usageLimits = needsBroker ? [...savedLimits, ...(pendingLimit ? [pendingLimit] : [])] : [];
    const uniqueLimits = new Set(usageLimits.map(limitIdentity)).size === usageLimits.length;
    const ready = selected !== null && name.trim().length > 0 && name.trim().length <= NAME_MAX_LENGTH
        && teamCredentialPoolIsReviewable(poolAccounts)
        && (directExportSupported || grants.every(routes => !routes.includes('direct')))
        && (!managesResources || (grants.length > 0 && (!needsMachinePlacement || placement !== null)
            && providerPolicyReconciliation.invalidatedModelIds.length === 0
            && (requestPolicy === null || (
                requestPolicySupportResult?.status === 'available'
                && requestPolicyEditorProjection?.storedPolicyUnsupported === false
            ))
            && (!needsBroker || !hasLimit || pendingLimit !== null) && uniqueLimits))
        && !busy && context.mutationsAvailable;
    const providerCatalogLoading = providerConnections.loading
        && providerSourceOffers.length === 0
        && sources.supportedKinds.includes('provider_connection');
    const sourcePickerLoading = (sources.status === 'loading' && !sources.hasObservation)
        || (sources.candidates.length === 0 && providerCatalogLoading);
    const sourceFailure = sources.error;
    const sourceRefusal = sourceFailure ? presentCredentialSourceReadFailure(sourceFailure, () => readFailureAction(sourceFailure, {
        testIDPrefix: 'team-credential-create-source',
        onPress: () => void sources.reload(),
    })) : null;
    const noSources = sources.candidates.length === 0;
    const missingRequirements = [
        selected === null ? t('teams.credentials.detail.sourceLabel') : null,
        name.trim().length === 0 ? t('teams.credentials.edit.nameLabel') : null,
        managesResources && grants.length === 0 ? t('teams.credentials.detail.access') : null,
        needsMachinePlacement && placement === null ? t('teams.credentials.detail.brokerLabel') : null,
    ].filter((value): value is string => value !== null);
    const reviewDescription = notice
        ?? (context.approvalPending
            ? t('teams.credentials.approvalPending')
            : !ready && !busy && missingRequirements.length > 0
                ? missingRequirements.join(' · ')
                : undefined);

    const refused = (code: string | null, message: string | null) => {
        // The Home already holds this share: its own page says what is left to do and does it.
        if (code === 'share_again_required') {
            allowSavedNavigation();
            router.replace(teamCredentialDetailPath(context.address, offerAttempt.current.resourceId));
            return;
        }
        if (code === 'share_pool_accounts_required') {
            poolAccounts?.reload();
            setPoolChanged(true);
        }
        setNotice(message);
    };

    return <>
        {/* The page header already says "Share a credential"; the source group opens with what sharing does. */}
        <ItemGroup description={sources.hasObservation && sources.supportedKinds.length < 3
            ? t('teams.credentials.create.sourceUnsupported')
            : t('teams.credentials.subtitle')}>
            {sources.supportedKinds.includes('provider_connection')
                ? <TeamCredentialSourceMachinePicker offers={providerConnections} disabled={busy} /> : null}
            <TeamCredentialSourcePicker
                candidates={sources.candidates}
                nameOf={nameOf}
                selected={selected}
                disabled={busy || sources.status === 'loading'}
                unavailableReason={sourcePickerLoading ? t('common.loading')
                    : noSources ? (sourceRefusal?.message ?? t('teams.credentials.create.sourceEmpty'))
                    : null}
                onSelect={chooseSource}
            />
            {sourceRefusal && !noSources ? <Item title={sourceRefusal.message} showChevron={false} /> : null}
            {sourceRefusal?.action ? <Item
                testID={sourceRefusal.action.testID}
                title={sourceRefusal.action.label}
                onPress={sourceRefusal.action.onPress}
                showChevron={false}
            /> : null}
        </ItemGroup>
        {poolAccounts ? <TeamCredentialPoolAccountsSection scope={context.scope} pool={poolAccounts}
            notice={poolChanged ? t('teams.credentials.share.accountsChanged') : null} testIDPrefix="team-credential-create-accounts" /> : null}
        {providerConnections.error && sources.supportedKinds.includes('provider_connection') ? <ItemGroup description={t('teams.credentials.requestPolicy.catalogUnavailable')}><Item testID="team-credential-create-provider-source-retry" title={t('teams.unavailable.retry')} onPress={() => void providerConnections.refresh()} showChevron={false} /></ItemGroup> : null}
        <ItemGroup title={t('teams.credentials.edit.nameLabel')}><Item title={t('teams.credentials.edit.nameLabel')} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="team-credential-create-name" value={name} onChangeText={value => { setNameEdited(true); patchResourceDraft({ name: value }); }} placeholder={t('teams.credentials.edit.namePlaceholder')} accessibilityLabel={t('teams.credentials.edit.nameLabel')} maxLength={NAME_MAX_LENGTH} editable={!busy} />} /></ItemGroup>
        <ItemGroup title={t('teams.credentials.edit.ceilingLabel')} description={credentialDirectExportFailureMessage(selected?.candidate.directExportFailure, selected?.candidate.directExportSupport, selectedSource) ?? t('teams.credentials.edit.ceilingNote')} accessibilityRole="radiogroup" accessibilityLabel={t('teams.credentials.edit.ceilingLabel')}>
            {(['brokered_only', 'direct_allowed'] as const).filter(value => value === 'brokered_only' || directExportSupported).map(value => <Item key={value} testID={`team-credential-create-ceiling:${value}`} title={value === 'brokered_only' ? t('teams.credentials.edit.ceilingBrokeredOnly') : t('teams.credentials.edit.ceilingDirectAllowed')} accessibilityRole="radio" webRole="radio" selected={ceiling === value} disabled={busy} onPress={() => { if (value === 'brokered_only') resourceDraft.setDraft(narrowTeamCredentialResourceDraftToBrokeredOnly); else patchResourceDraft({ deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] } }); }} showChevron={false} />)}
        </ItemGroup>
        {managesResources && !hosted ? <TeamCredentialBrokerPlacementSection
            scope={context.scope}
            testIDPrefix="team-credential-create-broker"
            brokerPresentation={sources.brokerPresentation}
            savedPlacement={null}
            placement={placement}
            poolDisplayNames={brokerPoolDisplayNames}
            disabled={busy}
            onChange={(next) => { setPlacementAnswered(true); patchResourceDraft({ brokerPlacement: next }); }}
        /> : null}
        {managesResources ? <ItemGroup title={t('teams.credentials.audience.title')} description={t('teams.credentials.audience.limitsNote')}>
            <Item testID="team-credential-create-audience-everyone" title={t('teams.credentials.audience.everyone')} detail={allMembers === null ? t('teams.credentials.audience.everyoneOff') : deliveryModeLabel(allMembers)} disabled={busy} onPress={() => setExpanded(expanded === 'everyone' ? null : 'everyone')} showChevron={false} />
            {chooser('everyone', t('teams.credentials.audience.everyone'), allMembers, (draft, next) => ({
                ...draft,
                audience: { ...draft.audience, allMembers: next },
            }))}
            {[...groupGrants.keys()].map(groupId => { const key = `group:${groupId}`; const mode = groupGrants.get(groupId) ?? null; const title = audienceNameOf(key) ?? t('teams.credentials.limits.unknownSubject'); return <React.Fragment key={key}><Item testID={`team-credential-create-audience-group:${groupId}`} title={title} detail={mode ? deliveryModeLabel(mode) : t('teams.credentials.audience.none')} disabled={busy} onPress={() => setExpanded(expanded === key ? null : key)} showChevron={false} />{chooser(key, title, mode, (draft, next) => ({ ...draft, audience: { ...draft.audience, groups: withAudienceEntry(draft.audience.groups, groupId, next) } }))}</React.Fragment>; })}
            {[...memberGrants.keys()].map(membershipId => { const key = `member:${membershipId}`; const title = pickedNames.get(`member:${membershipId}`) ?? t('teams.credentials.limits.unknownSubject'); const mode = memberGrants.get(membershipId) ?? null; return <React.Fragment key={key}><Item testID={`team-credential-create-audience-member:${membershipId}`} title={title} detail={mode ? deliveryModeLabel(mode) : t('teams.credentials.audience.none')} disabled={busy} onPress={() => setExpanded(expanded === key ? null : key)} showChevron={false} />{chooser(key, title, mode, (draft, next) => ({ ...draft, audience: { ...draft.audience, members: withAudienceEntry(draft.audience.members, membershipId, next) } }))}</React.Fragment>; })}
            {/* Both directories are paged and neither is searchable inline, so
                reaching someone past the first page is the chooser's job. */}
            <TeamCredentialAudiencePicker testID="team-credential-create-audience-add" scope={context.scope} address={context.address} excludedGroupIds={[...groupGrants.keys()]} excludedMemberIds={[...memberGrants.keys()]} disabled={busy} onChoose={principal => { setPickedNames(names => new Map(names).set(`${principal.kind}:${principal.id}`, principal.name)); if (principal.kind === 'group') setGroupGrants(current => withAudienceEntry(current, principal.id, [...deliveryPolicy.preferredAllowedModes])); else {
                setPickedMemberAccounts(accounts => new Map(accounts).set(principal.id, principal.accountId));
                setMemberGrants(current => withAudienceEntry(current, principal.id, [...deliveryPolicy.preferredAllowedModes]));
            } setExpanded(`${principal.kind}:${principal.id}`); }} />
        </ItemGroup> : null}
        <TeamCredentialReadableCopiesSection title={t('teams.credentials.share.copiesTitle')} recipients={readableCopyRecipients} value={resourceDraft.draft.unencryptedRecipients} disabled={busy}
            onChange={unencryptedRecipients => patchResourceDraft({ unencryptedRecipients })} testIDPrefix="team-credential-create" />
        {managesResources && !savedSecret ? <ItemGroup title={t('teams.credentials.usePolicy.label')} accessibilityRole="radiogroup" accessibilityLabel={t('teams.credentials.usePolicy.label')}>{USE_POLICIES.map(value => <Item key={value} testID={`team-credential-create-use-policy:${value}`} title={sessionUsePolicyLabel(value)} accessibilityRole="radio" webRole="radio" selected={usePolicy === value} disabled={busy} onPress={() => patchResourceDraft({ sessionUsePolicy: value })} showChevron={false} />)}</ItemGroup> : null}
        {managesResources && !savedSecret && selectedSource !== null ? requestPolicySupportResult ? (
            <TeamCredentialRequestPolicyEditorSection
                draft={policyDraft}
                setDraft={setPolicyDraft}
                support={requestPolicySupportResult}
                busy={busy}
                testIDPrefix="team-credential-create-policy"
            />
        ) : <ItemGroup description={requestPolicySupport.error
            ? credentialFailureMessage(requestPolicySupport.error, placement)
            : undefined}>
            <Item
                testID={requestPolicySupport.status === 'error'
                    ? 'team-credential-create-policy-support-retry'
                    : 'team-credential-create-policy-support-loading'}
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
        {managesResources && !savedSecret ? needsBroker ? <ItemGroup title={t('teams.credentials.limits.title')} description={hasLimit && pendingLimit === null ? t('teams.credentials.limits.maximumInvalid') : t('teams.credentials.limits.overshoot')}>
            {TEAM_CREDENTIAL_LIMIT_SUBJECT_KINDS.map(kind => <Item key={kind} testID={`team-credential-create-limit-subject:${kind}`} title={limitSubjectKindLabel(kind)} selected={limitDraft.subjectKind === kind} disabled={busy} onPress={() => { setLimitSubjectName(null); setLimitSubjectMembershipId(null); setLimitDraft(current => ({ ...current, subjectKind: kind, subjectId: '' })); }} showChevron={false} />)}
            {limitDraft.subjectKind === 'team_group' && limitDraft.subjectId ? <Item testID={`team-credential-create-limit-group:${limitDraft.subjectId}`} title={lockedGroupTitle(limitDraft.subjectId) ?? limitSubjectName ?? t('teams.credentials.limits.unknownSubject')} selected disabled={busy} onPress={() => { setLimitSubjectName(null); setLimitDraft(current => ({ ...current, subjectId: '' })); }} showChevron={false} /> : null}
            {limitDraft.subjectKind === 'team_group' ? <TeamCredentialAudiencePicker scope={context.scope} address={context.address} excludedGroupIds={limitDraft.subjectId ? [limitDraft.subjectId] : []} excludedMemberIds={[]} allowedKinds={['group']} label={t('teams.credentials.limits.subject.group')} disabled={busy} onChoose={principal => { if (principal.kind !== 'group') return; setLimitSubjectName(principal.name); setLimitDraft(current => ({ ...current, subjectId: principal.id })); }} testID="team-credential-create-limit-group-choose" /> : null}
            {limitDraft.subjectKind === 'team_member' && limitDraft.subjectId ? <Item testID={`team-credential-create-limit-member:${limitDraft.subjectId}`} title={limitSubjectName ?? t('teams.credentials.limits.unknownSubject')} selected disabled={busy} onPress={() => { setLimitSubjectName(null); setLimitSubjectMembershipId(null); setLimitDraft(current => ({ ...current, subjectId: '' })); }} showChevron={false} /> : null}
            {limitDraft.subjectKind === 'team_member' ? <TeamCredentialAudiencePicker scope={context.scope} address={context.address} excludedGroupIds={[]} excludedMemberIds={limitSubjectMembershipId ? [limitSubjectMembershipId] : []} allowedKinds={['member']} label={t('teams.credentials.limits.subject.member')} disabled={busy} onChoose={principal => { if (principal.kind !== 'member') return; setLimitSubjectName(principal.name); setLimitSubjectMembershipId(principal.id); setLimitDraft(current => ({ ...current, subjectId: principal.accountId })); }} testID="team-credential-create-limit-member-choose" /> : null}
            <Item testID="team-credential-create-limit-metric:inference_requests" title={limitMetricLabel('inference_requests')} selected disabled={busy} showChevron={false} />
            {TEAM_CREDENTIAL_LIMIT_PERIODS.map(period => <Item key={period} testID={`team-credential-create-limit-period:${period}`} title={limitPeriodLabel(period)} selected={limitDraft.period === period} disabled={busy} onPress={() => setLimitDraft(current => ({ ...current, period }))} showChevron={false} />)}
            <Item title={t('teams.credentials.limits.maximumLabel')} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="team-credential-create-limit-maximum" accessibilityLabel={t('teams.credentials.limits.maximumLabel')} value={limitDraft.maximum} onChangeText={value => setLimitDraft(current => ({ ...current, maximum: value }))} placeholder={t('teams.credentials.limits.maximumPlaceholder')} keyboardType="numeric" editable={!busy} />} />
            {savedLimits.map((limit, index) => <Item key={`${limitIdentity(limit)}:${index}`} testID={`team-credential-create-limit-saved:${index}`} title={`${limitSubjectKindLabel(limit.subjectKind)} · ${limitMetricLabel(limit.metric)}`} detail={`${limit.maximum} · ${limitPeriodLabel(limit.period)}`} destructive disabled={busy} onPress={() => setSavedLimits(current => current.filter((_, candidate) => candidate !== index))} showChevron={false} />)}
            <Item testID="team-credential-create-limit-add" title={t('teams.credentials.limits.add')} disabled={busy || pendingLimit === null || savedLimits.some(limit => limitIdentity(limit) === limitIdentity(pendingLimit))} onPress={() => { if (pendingLimit === null) return; setSavedLimits(current => [...current, pendingLimit]); setLimitDraft(EMPTY_TEAM_CREDENTIAL_LIMIT_DRAFT); setLimitSubjectName(null); setLimitSubjectMembershipId(null); }} showChevron={false} />
        </ItemGroup> : <ItemGroup title={t('teams.credentials.limits.title')} description={grants.length === 0 ? t('teams.credentials.limits.accessFirst') : t('teams.credentials.limits.directOnly')}>
            <Item title={t('teams.credentials.limits.empty')} disabled showChevron={false} />
        </ItemGroup> : null}
        <ItemGroup title={t('teams.credentials.create.reviewLabel')} description={reviewDescription}>
            <Item testID="team-credential-create-review-source" title={t('teams.credentials.detail.sourceLabel')} detail={selected ? `${nameOf(selected).label} · ${sourceKindLabel(selectedSource)}` : t('teams.credentials.create.sourceChoose')} showChevron={false} />
            <Item testID="team-credential-create-review-ceiling" title={t('teams.credentials.edit.ceilingLabel')} detail={ceiling === 'brokered_only' ? t('teams.credentials.edit.ceilingBrokeredOnly') : t('teams.credentials.edit.ceilingDirectAllowed')} showChevron={false} />
            {managesResources ? <>{!hosted ? <Item testID="team-credential-create-review-broker" title={t('teams.credentials.detail.brokerLabel')} detail={teamCredentialBrokerPlacementDraftLabel({ serverId: context.scope.serverId, placement, brokerPresentation: sources.brokerPresentation, pickerRows: machineAdministrationRows, poolDisplayNames: brokerPoolDisplayNames })} showChevron={false} /> : null}
            {!savedSecret ? <Item testID="team-credential-create-review-use-policy" title={t('teams.credentials.usePolicy.label')} detail={sessionUsePolicyLabel(usePolicy)} showChevron={false} /> : null}
            <Item testID="team-credential-create-review-audience" title={t('teams.credentials.detail.access')} detail={grants.length === 0 ? t('teams.credentials.audience.none') : allMembers ? `${t('teams.credentials.audience.everyone')}: ${deliveryModeLabel(allMembers)}` : t('teams.credentials.audience.limitsNote')} showChevron={false} />
            {[...groupGrants].map(([groupId, mode]) => <Item key={`review-group:${groupId}`} title={audienceNameOf(`group:${groupId}`) ?? t('teams.credentials.limits.unknownSubject')} detail={deliveryModeLabel(mode)} showChevron={false} />)}
            {[...memberGrants].map(([membershipId, mode]) => <Item key={`review-member:${membershipId}`} title={pickedNames.get(`member:${membershipId}`) ?? t('teams.credentials.limits.unknownSubject')} detail={deliveryModeLabel(mode)} showChevron={false} />)}
            {!savedSecret ? <Item testID="team-credential-create-review-request-policy" title={t('teams.credentials.requestPolicy.title')} detail={requestPolicy === null ? t('teams.credentials.requestPolicy.protocolsAny') : requestPolicy.allowedProtocolKinds?.map(requestProtocolKindLabel).join(' · ') ?? t('teams.credentials.requestPolicy.protocolsAny')} showChevron={false} /> : null}
            {requestPolicy !== null ? <>
                <Item testID="team-credential-create-review-models" title={t('teams.credentials.requestPolicy.modelsLabel')} detail={requestPolicy.allowedModelIds?.join(' · ') ?? t('teams.credentials.requestPolicy.modelsAny')} showChevron={false} />
            </> : null}
            {savedSecret ? null : usageLimits.length === 0 ? <Item testID="team-credential-create-review-limits" title={t('teams.credentials.limits.title')} detail={t('teams.credentials.limits.empty')} showChevron={false} /> : usageLimits.map((limit, index) => <Item key={`review-limit:${limitIdentity(limit)}:${index}`} testID={`team-credential-create-review-limit:${index}`} title={`${limitSubjectKindLabel(limit.subjectKind)} · ${limitMetricLabel(limit.metric)}`} detail={`${limit.maximum} · ${limitPeriodLabel(limit.period)}`} showChevron={false} />)}</> : null}
        </ItemGroup>
        {/* One primary action closes the form, as every Team form does (TeamMemberAddScreen). */}
        <ItemGroup surface="none">
            <SectionButtonRow footnote={<TeamCredentialSharingTermsNote />} footnoteTestID="team-credential-create-sharing-terms">
                <RoundButton testID="team-credential-create-cancel" size="small" display="secondary" title={t('common.cancel')} disabled={busy} onPress={() => { if (router.canGoBack()) router.back(); else router.replace(teamCredentialsPath(context.address)); }} />
                <RoundButton testID="team-credential-create-submit" size="small" title={t('teams.credentials.create.submit')} loading={busy} disabled={!ready} onPress={async () => {
                    // `ready` already excludes an unparseable request policy; restating it here
                    // keeps the submitted value the exact policy the review rows described.
                    if (!ready || !selected) return; const requestedTargetKey = targetKey; setSubmitting(true); setNotice(null);
                    try {
                        if (selectedProviderOffer !== null) { const refreshedOffers = await providerConnections.refresh(); if (!isTeamCredentialProviderSourceOfferCurrent(selectedProviderOffer, refreshedOffers)) { setNotice(t('teams.credentials.directReadiness.state.sourceChanged')); return; } }
                        const confirmedByPresentUser = needsTeamCredentialDisclosureConfirmation(resourceDraft.draft, resourceDraft.baseline);
                        if (currentTargetKey.current !== requestedTargetKey) return;
                        if (confirmedByPresentUser && !await confirmTeamCredentialDisclosure(
                            teamCredentialDisclosureRecipients(resourceDraft.draft, audienceNameOf),
                        )) return;
                        if (currentTargetKey.current !== requestedTargetKey) return;
                        const selectedBrokerAccountIds = managesResources && hosted ? [...memberGrants].flatMap(([membershipId, routes]) => {
                            const accountId = pickedMemberAccounts.get(membershipId);
                            return routes.includes('brokered') && accountId ? [accountId] : [];
                        }) : undefined;
                        const outcome = await submitTeamCredentialOffer({ ...(confirmedByPresentUser ? { confirmedByPresentUser: true } : {}), scope: context.scope, address: context.address, attempt: offerAttempt.current, name, source: selected.candidate.source, secretLocation: selected.candidate.secretLocation, selectedBrokerAccountIds, share, deliveryPolicy: { preferredAllowedModes: [...deliveryPolicy.preferredAllowedModes] }, sessionUsePolicy: managesResources ? usePolicy : 'personal_allowed', brokerPlacement: placement, requestPolicy, allMembersAllowedRoutes: managesResources && allMembers ? [...allMembers] : null, groupGrants: managesResources ? [...groupGrants].map(([teamGroupId, allowedRoutes]) => ({ teamGroupId, allowedRoutes: [...allowedRoutes] })) : [], memberGrants: managesResources ? [...memberGrants].map(([teamMembershipId, allowedRoutes]) => ({ teamMembershipId, allowedRoutes: [...allowedRoutes] })) : [], usageLimits: managesResources ? usageLimits : [], handlers: { onApprovalSucceeded: summary => { if (currentTargetKey.current === requestedTargetKey) leaveShared(summary.id); }, onApprovalFailed: code => { if (currentTargetKey.current === requestedTargetKey) refused(code, credentialApprovalFailureMessage(code, placement)); } } });
                        if (currentTargetKey.current !== requestedTargetKey) return; if (outcome.kind === 'name_unsealed') { setNotice(t('teams.errors.generic')); return; } if (outcome.kind === 'succeeded') leaveShared(outcome.value.id); else refused(outcome.failure.code, credentialFailureMessage(outcome.failure, placement));
                    } catch (cause) { if (currentTargetKey.current !== requestedTargetKey) return; if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration); else setNotice(t('teams.errors.generic')); } finally { if (currentTargetKey.current === requestedTargetKey) setSubmitting(false); }
                }} />
            </SectionButtonRow>
        </ItemGroup>
    </>;
});

export const TeamCredentialCreateScreen = React.memo(function TeamCredentialCreateScreen(props: Readonly<{
    serverId: string;
    teamId: string;
    /** The saved key the person came here to share. */
    savedSecretId?: string;
}>) {
    return <TeamSection serverId={props.serverId} teamId={props.teamId} title={t('teams.credentials.create.title')} description={t('teams.pages.credentialCreate')}>{context => <CredentialCreator context={context} savedSecretId={props.savedSecretId} />}</TeamSection>;
});
