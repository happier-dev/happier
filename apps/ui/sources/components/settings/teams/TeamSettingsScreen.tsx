import * as React from 'react';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import {
    TEAM_NAME_MAX_LENGTH_V1,
    TeamExternalSharingPolicyV1Schema,
    TeamResourceCreationPolicyV1Schema,
    validateTeamDescriptionV1,
    validateTeamNameV1,
    type TeamAdmissionModeV1,
    type TeamExternalSharingPolicyV1,
    type TeamReviewCreationPolicyV1,
    type TeamSessionCreationPolicyV1,
    type SessionHistoryAccessV1,
} from '@happier-dev/protocol/teams';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon } from '@/components/ui/icons/Icon';
import {
    archiveTeam,
    removeTeamLogo,
    restoreTeam,
    setTeamLogo,
    setTeamPolicy,
    updateTeam,
} from '@/sync/ops/teams/teamOperations';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import {
    BrowserUserBrowserExtensionPolicyV1Schema,
    DEFAULT_BROWSER_TARGET_PERMISSION_POLICY_V1,
    type BrowserUserBrowserExtensionPolicyV1,
} from '@happier-dev/protocol/browser/policy/v1';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';

import { useTeamManagerNames } from '@/hooks/teams/useTeamManagerNames';

import { ReviewRequiredPeopleSection } from '@/components/reviews/rules/ReviewRequiredPeopleSection';
import { askTeamManagersText } from './collection/teamsCreateGuidanceText';
import { MemberDefaultsSummaryRow } from './defaults/MemberDefaultsSummaryRow';
import { readMemberDefaults } from './defaults/memberDefaults';
import { teamDetailPath, teamMembersPath, teamNewMembersPath } from './teamsRoutes';
import { TeamSection } from './TeamSection';
import { TeamLogoPicker } from './TeamLogoPicker';
import type { TeamSectionContext } from './teamSectionContext';
import { teamMutationFailureLabel } from './teamMutationPresentation';
import { useEditedMetadataDraft } from './useEditedMetadataDraft';
import { teamSignInFailureAction } from './useTeamReadFailureAction';
import {
    browserExtensionPolicyOption,
    externalSharingConsequence,
    externalSharingLabel,
    historyConsequence,
    historyLabel,
    reviewCreationConsequence,
    sessionCreationConsequence,
    sessionCreationLabel,
    sessionHistoryChoiceOptions,
    type TeamPolicyField,
} from './teamPolicyPresentation';

const TEAM_DEFAULTS_SCOPE = Object.freeze({ kind: 'team' as const });

/** The size of the Team mark on a read-only logo row. */
const READ_ONLY_LOGO_SIZE = 32;

const RESOURCE_CREATION_OPTIONS = TeamResourceCreationPolicyV1Schema.options;
const EXTERNAL_SHARING_OPTIONS = TeamExternalSharingPolicyV1Schema.options;

function logoUploadFailure(failure: HomeDomainFailure<string>) {
    return {
        kind: 'failed' as const,
        message: failure.code === 'invalid_team_input' ? t('teams.logo.failed') : teamMutationFailureLabel(failure),
        retryable: failure.retryable && failure.code !== 'team_authentication_unavailable',
    };
}

const TeamIdentitySection = React.memo(function TeamIdentitySection(props: Readonly<{
    context: TeamSectionContext;
}>) {
    const { context } = props;
    const navigation = useNavigation();
    const router = useRouter();
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<HomeDomainFailure<string> | null>(null);
    const [saved, setSaved] = React.useState(false);
    const nameInputRef = React.useRef<React.ComponentRef<typeof FieldTextInput> | null>(null);
    const saveInFlightRef = React.useRef(false);

    React.useEffect(() => () => {
        saveInFlightRef.current = false;
    }, []);

    // The Home's answer stays authoritative while an unfinished draft survives a
    // refresh: the shared editor owner holds that decision for both this section
    // and the Group metadata section.
    const publishedName = context.team.name;
    const publishedDescription = context.team.description ?? '';
    const draft = useEditedMetadataDraft({ name: publishedName, description: publishedDescription });
    const { name, description, conflict } = draft;
    useUnsavedDraftNavigationGuard({
        navigation,
        isDirty: draft.isDirty,
        onDiscard: draft.reset,
        tag: 'TeamSettingsScreen.beforeRemove',
    });

    const nameValidation = validateTeamNameV1(name);
    const descriptionValidation = validateTeamDescriptionV1(description);
    const changed = nameValidation.status === 'ok'
        && descriptionValidation.status === 'ok'
        && (nameValidation.name !== publishedName
            || (descriptionValidation.description ?? '') !== publishedDescription);

    const save = React.useCallback(async () => {
        if (saveInFlightRef.current) return;
        if (nameValidation.status !== 'ok' || descriptionValidation.status !== 'ok') {
            if (nameValidation.status !== 'ok') nameInputRef.current?.focus();
            return;
        }
        saveInFlightRef.current = true;
        setSaving(true);
        setError(null);
        try {
            const outcome = await updateTeam({
                scope: context.scope,
                address: context.address,
                name: nameValidation.name,
                description: descriptionValidation.description,
            });
            if (outcome.kind === 'succeeded') {
                draft.commit({
                    name: outcome.team.name,
                    description: outcome.team.description ?? '',
                });
                setSaved(true);
                return;
            }
            setError(outcome.failure);
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.artifactId);
            else setError({ kind: 'unknown', code: null, retryable: false });
        } finally {
            saveInFlightRef.current = false;
            setSaving(false);
        }
    }, [context, draft, nameValidation, descriptionValidation]);

    const acceptCurrentBasis = React.useCallback(() => {
        draft.acceptPublished();
        setSaved(false);
    }, [draft]);

    const cancel = React.useCallback(() => {
        draft.reset();
        setError(null);
        setSaved(false);
    }, [draft]);

    const editable = context.team.capabilities.manageSettings && !context.archived;
    const draftOpen = draft.isDirty || conflict;
    const errorMessage = error ? teamMutationFailureLabel(error, 'details') : null;
    const recovery = error && errorMessage
        ? teamSignInFailureAction(error, context.address, (href) => router.push(href), 'team-settings-identity-error')
        : undefined;
    return (
        <>
            {/* Somebody else changed the Team while this draft was open: the Home's answer is
                shown, and continuing adopts it as the basis the draft is compared against. */}
            {conflict ? (
                <AttentionBanner
                    testID="team-settings-identity-conflict-notice"
                    title={t('teams.errors.conflict')}
                    description={[publishedName, publishedDescription].filter(Boolean).join('\n')}
                    accessibilityLiveRegion="assertive"
                    action={{
                        label: t('common.continue'),
                        onPress: acceptCurrentBasis,
                        disabled: saving,
                        testID: 'team-settings-identity-conflict',
                    }}
                />
            ) : null}
            {/* One save model (DR-18, lab `tsSettings-E`): the Team's name, description and logo are a
                draft with Cancel and Save together in the section action, shown only while there is
                something to save or discard. Sharing choices below apply the moment they are chosen. */}
            <ItemGroup title={t('teams.create.detailsSection')} action={draftOpen ? (
                <SectionButtonRow>
                    <RoundButton
                        testID="team-settings-cancel"
                        size="small"
                        display="inverted"
                        title={t('common.cancel')}
                        disabled={saving}
                        onPress={cancel}
                    />
                    <RoundButton
                        testID="team-settings-save"
                        size="small"
                        title={t('common.save')}
                        loading={saving}
                        disabled={!changed || conflict || saving || !context.canMutate}
                        onPress={() => void save()}
                    />
                </SectionButtonRow>
            ) : undefined}>
                <Item
                    title={t('teams.create.nameLabel')}
                    accessoryLayout="adaptive"
                    showChevron={false}
                    rightElement={(
                        <FieldTextInput
                            ref={nameInputRef}
                            testID="team-settings-name"
                            value={name}
                            onChangeText={(next) => { draft.setName(next); setSaved(false); }}
                            placeholder={t('teams.create.namePlaceholder')}
                            accessibilityLabel={t('teams.create.nameLabel')}
                            maxLength={TEAM_NAME_MAX_LENGTH_V1}
                            editable={editable}
                            error={nameValidation.status !== 'ok' ? t('teams.errors.invalidName') : null}
                        />
                    )}
                />
                <Item
                    title={t('teams.create.descriptionLabel')}
                    accessoryLayout="stacked"
                    showChevron={false}
                    rightElement={(
                        // Same contract as the Group forms: the canonical validator
                        // decides, and an overlong description says so instead of
                        // leaving a disabled Save with no explanation.
                        <FieldTextInput
                            testID="team-settings-description"
                            value={description}
                            onChangeText={(next) => { draft.setDescription(next); setSaved(false); }}
                            placeholder={t('teams.create.descriptionPlaceholder')}
                            accessibilityLabel={t('teams.create.descriptionLabel')}
                            multiline
                            minLines={2}
                            editable={editable}
                            error={descriptionValidation.status !== 'ok' ? t('teams.errors.invalidDescription') : null}
                        />
                    )}
                />
                <TeamLogoSection context={context} />
            </ItemGroup>
            {errorMessage || (saved && !changed) ? (
                <ItemGroup surface="none">
                    <SectionButtonRow
                        footnote={errorMessage ?? t('teams.settings.saved')}
                        footnoteTone={errorMessage ? 'danger' : 'secondary'}
                        footnoteTestID={errorMessage ? 'team-settings-identity-error' : 'team-settings-saved'}
                        trailing={recovery ? (
                            <RoundButton testID={recovery.testID} size="small" title={recovery.label} onPress={recovery.onPress} />
                        ) : null}
                    >
                        {null}
                    </SectionButtonRow>
                </ItemGroup>
            ) : null}
        </>
    );
});

/** The Team's name, description and logo as facts, for a viewer who cannot change them. */
const TeamIdentityFacts = React.memo(function TeamIdentityFacts(props: Readonly<{
    context: TeamSectionContext;
}>) {
    const { team, address } = props.context;
    return (
        <ItemGroup title={t('teams.create.detailsSection')}>
            <Item
                testID="team-settings-name-fact"
                title={t('teams.create.nameLabel')}
                detail={team.name}
                showChevron={false}
            />
            {team.description ? (
                <Item
                    testID="team-settings-description-fact"
                    title={t('teams.create.descriptionLabel')}
                    detail={team.description}
                    showChevron={false}
                />
            ) : null}
            <Item
                testID="team-settings-logo-fact"
                title={t('teams.settings.logoSection')}
                showChevron={false}
                rightElement={(
                    <Avatar
                        id={address.teamId}
                        square
                        size={READ_ONLY_LOGO_SIZE}
                        imageUrl={team.logo?.url ?? null}
                        thumbhash={team.logo?.thumbhash ?? null}
                        monogram={team.name}
                    />
                )}
            />
        </ItemGroup>
    );
});

const TeamLogoSection = React.memo(function TeamLogoSection(props: Readonly<{
    context: TeamSectionContext;
}>) {
    const { context } = props;
    const [error, setError] = React.useState<string | null>(null);
    const [removing, setRemoving] = React.useState(false);
    const removeInFlightRef = React.useRef(false);

    React.useEffect(() => () => {
        removeInFlightRef.current = false;
    }, []);

    const use = React.useCallback<React.ComponentProps<typeof TeamLogoPicker>['onUse']>(async (image, onSettled) => {
        try {
            const outcome = await setTeamLogo({
                scope: context.scope,
                address: context.address,
                image,
                onApprovalSucceeded: () => onSettled({ kind: 'succeeded' }),
                onApprovalFailed: (code, failure) => onSettled(logoUploadFailure(failure
                    ? homeDomainFailureFromActionFailure(failure, 'teams.logo.set') : { kind: 'unknown', code, retryable: false })),
            });
            return outcome.kind === 'succeeded'
                ? { kind: 'succeeded' as const }
                : logoUploadFailure(outcome.failure);
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) {
                context.requestApproval(cause.registration);
                return { kind: 'pending' as const };
            }
            return { kind: 'failed' as const, message: t('teams.errors.outcomeUnknown'), retryable: false };
        }
    }, [context]);

    const remove = React.useCallback(async () => {
        if (removeInFlightRef.current) return;
        removeInFlightRef.current = true;
        setRemoving(true);
        setError(null);
        try {
            const outcome = await removeTeamLogo({
                scope: context.scope,
                address: context.address,
            });
            if (outcome.kind === 'failed') setError(teamMutationFailureLabel(outcome.failure));
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.artifactId);
            else setError(t('teams.logo.failed'));
        } finally {
            removeInFlightRef.current = false;
            setRemoving(false);
        }
    }, [context]);

    return (
        <TeamLogoPicker
            identityId={context.address.teamId}
            monogram={context.team.name}
            testIDPrefix="team-settings"
            currentLogo={context.team.logo}
            disabled={!context.team.capabilities.manageSettings || !context.canMutate || removing}
            onUse={use}
            remove={{
                onPress: () => void remove(),
                busy: removing,
                disabled: !context.canMutate || removing,
                error,
            }}
        />
    );
});

const TeamPolicySections = React.memo(function TeamPolicySections(props: Readonly<{
    context: TeamSectionContext;
}>) {
    const { context } = props;
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const operationInFlightRef = React.useRef(false);
    const { policy } = context.team;

    React.useEffect(() => () => {
        operationInFlightRef.current = false;
    }, []);

    const canEdit = context.team.capabilities.managePolicy && context.canMutate && !busy;
    // Nobody changes an archived Team, and a viewer without the capability never could.
    const readOnly = !context.team.capabilities.managePolicy || context.archived;
    const browserExtensionPolicy = policy.userBrowserExtension ?? DEFAULT_BROWSER_TARGET_PERMISSION_POLICY_V1.userBrowserExtension;
    const browserExtensionOptions = BrowserUserBrowserExtensionPolicyV1Schema.options.map((option) =>
        browserExtensionPolicyOption(option));
    const browserExtensionChoice = browserExtensionOptions.find((option) => option.id === browserExtensionPolicy);

    const patch = React.useCallback(async (
        next: Parameters<typeof setTeamPolicy>[0] extends infer P
            ? Omit<Extract<P, object>, 'scope' | 'address'>
            : never,
    ) => {
        if (operationInFlightRef.current) return;
        operationInFlightRef.current = true;
        setBusy(true);
        setError(null);
        let outcome: Awaited<ReturnType<typeof setTeamPolicy>>;
        try {
            outcome = await setTeamPolicy({ scope: context.scope, address: context.address, ...next });
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.artifactId);
            else setError(t('teams.errors.generic'));
            operationInFlightRef.current = false;
            setBusy(false);
            return;
        }
        operationInFlightRef.current = false;
        setBusy(false);
        if (outcome.kind === 'failed') setError(teamMutationFailureLabel(outcome.failure, 'policy'));
    }, [context]);

    // A segmented control reports its current option too; only a different choice is a change.
    const choose = <K extends keyof TeamPolicyField>(
        field: K,
        value: TeamPolicyField[K],
    ) => {
        const current = field === 'userBrowserExtension'
            ? browserExtensionPolicy
            : policy[field];
        if (!canEdit || current === value) return;
        void patch({ [field]: value } as Pick<TeamPolicyField, K>);
    };

    return (
        <>
            {error ? (
                <AttentionBanner
                    testID="team-settings-policy-error"
                    title={t('homeGovernance.changeFailedTitle')}
                    description={error}
                    accessibilityLiveRegion="assertive"
                />
            ) : null}
            {/* Sharing (DR-18, lab `tsSettings-A`): each policy is one row with a segmented choice of
                short options and, beneath its name, what the current choice means. A choice applies
                as soon as it is made; nothing already shared changes. */}
            <ItemGroup
                title={t('teams.settings.sharingSection')}
                description={t('teams.settings.sharingDescription')}
            >
                {readOnly ? (
                    <>
                        {/* A viewer who cannot change these, or an archived Team, reads each value
                            as text with what it means (lab `tsSettings-D`/`R`), never a dimmed control. */}
                        <Item
                            testID="team-settings-session-creation"
                            title={t('teams.settings.sessionDefaultsSection')}
                            subtitle={sessionCreationConsequence(policy.sessionCreationPolicy)}
                            subtitleLines={0}
                            detail={sessionCreationLabel(policy.sessionCreationPolicy)}
                            mode="info"
                            showChevron={false}
                        />
                        <Item
                            testID="team-settings-review-creation"
                            title={t('teams.settings.reviewDefaultsSection')}
                            subtitle={reviewCreationConsequence(policy.reviewCreationPolicy)}
                            subtitleLines={0}
                            detail={policy.reviewCreationPolicy === undefined
                                ? t('common.unknown')
                                : sessionCreationLabel(policy.reviewCreationPolicy)}
                            mode="info"
                            showChevron={false}
                        />
                        <Item
                            testID="team-settings-external-sharing"
                            title={t('teams.settings.sharingOutsideTeam')}
                            subtitle={externalSharingConsequence(policy.externalSharingPolicy)}
                            subtitleLines={0}
                            detail={externalSharingLabel(policy.externalSharingPolicy)}
                            mode="info"
                            showChevron={false}
                        />
                        <Item
                            testID="team-settings-history-default"
                            title={t('teams.settings.historyDefaultSection')}
                            subtitle={historyConsequence(policy.defaultSessionHistoryAccess)}
                            subtitleLines={0}
                            detail={historyLabel(policy.defaultSessionHistoryAccess)}
                            mode="info"
                            showChevron={false}
                        />
                        <Item
                            testID="team-settings-browser-extension"
                            title={t('teams.settings.browserExtensionSection')}
                            subtitle={browserExtensionChoice?.description}
                            subtitleLines={0}
                            detail={browserExtensionChoice?.label}
                            mode="info"
                            showChevron={false}
                        />
                    </>
                ) : (
                    <>
                        <SegmentedChoiceItem<TeamSessionCreationPolicyV1>
                            testID="team-settings-session-creation"
                            title={t('teams.settings.sessionDefaultsSection')}
                            subtitleLines={0}
                            options={RESOURCE_CREATION_OPTIONS.map((option) => ({
                                id: option,
                                label: sessionCreationLabel(option),
                                description: sessionCreationConsequence(option),
                            }))}
                            value={policy.sessionCreationPolicy}
                            onChange={(option) => choose('sessionCreationPolicy', option)}
                            disabled={!canEdit}
                            testIDPrefix="team-settings-session-creation"
                        />
                        <SegmentedChoiceItem<TeamReviewCreationPolicyV1>
                            testID="team-settings-review-creation"
                            title={t('teams.settings.reviewDefaultsSection')}
                            subtitle={policy.reviewCreationPolicy === undefined ? t('common.unknown') : undefined}
                            subtitleLines={0}
                            options={RESOURCE_CREATION_OPTIONS.map((option) => ({
                                id: option,
                                label: sessionCreationLabel(option),
                                description: reviewCreationConsequence(option),
                            }))}
                            value={policy.reviewCreationPolicy ?? null}
                            onChange={(option) => choose('reviewCreationPolicy', option)}
                            disabled={!canEdit}
                            testIDPrefix="team-settings-review-creation"
                        />
                        <SegmentedChoiceItem<TeamExternalSharingPolicyV1>
                            testID="team-settings-external-sharing"
                            title={t('teams.settings.sharingOutsideTeam')}
                            subtitleLines={0}
                            options={EXTERNAL_SHARING_OPTIONS.map((option) => ({
                                id: option,
                                label: externalSharingLabel(option),
                                description: externalSharingConsequence(option),
                            }))}
                            value={policy.externalSharingPolicy}
                            onChange={(option) => choose('externalSharingPolicy', option)}
                            disabled={!canEdit}
                            testIDPrefix="team-settings-external-sharing"
                        />
                        <SegmentedChoiceItem<SessionHistoryAccessV1>
                            testID="team-settings-history-default"
                            title={t('teams.settings.historyDefaultSection')}
                            subtitleLines={0}
                            options={sessionHistoryChoiceOptions()}
                            value={policy.defaultSessionHistoryAccess}
                            onChange={(option) => choose('defaultSessionHistoryAccess', option)}
                            disabled={!canEdit}
                            testIDPrefix="team-settings-history-default"
                        />
                        <SegmentedChoiceItem<BrowserUserBrowserExtensionPolicyV1>
                            testID="team-settings-browser-extension"
                            title={t('teams.settings.browserExtensionSection')}
                            subtitleLines={0}
                            options={browserExtensionOptions}
                            value={browserExtensionPolicy}
                            onChange={(option) => choose('userBrowserExtension', option)}
                            disabled={!canEdit}
                            testIDPrefix="team-settings-browser-extension"
                        />
                    </>
                )}
            </ItemGroup>
        </>
    );
});

const NOBODY: readonly string[] = Object.freeze([]);

/** Who has to review the Team's Projects: the Home gives this list only to those who manage the Team's rules. */
const TeamReviewPeopleSection = React.memo(function TeamReviewPeopleSection(props: Readonly<{
    context: TeamSectionContext;
}>) {
    const { context } = props;
    const save = React.useCallback(async (accountIds: readonly string[]) => {
        try {
            const outcome = await setTeamPolicy({ scope: context.scope, address: context.address, requiredReviewerAccountIds: [...accountIds] });
            if (outcome.kind === 'succeeded') return { ok: true as const };
            const message = outcome.failure.code === 'invalid_team_input'
                ? t('reviewWalkthrough.requiredPeople.notSaved') : teamMutationFailureLabel(outcome.failure, 'policy');
            // Nothing to say after the person declined the change themselves: the people stay as they were.
            return message === null ? { ok: true as const } : { ok: false as const, message };
        } catch (cause) {
            if (!isTeamActionApprovalPendingError(cause)) return { ok: false as const, message: t('teams.errors.generic') };
            // The page's own approval notice waits for the decision from here.
            context.requestApproval(cause.artifactId);
            return { ok: true as const };
        }
    }, [context]);
    return (
        <ReviewRequiredPeopleSection
            testID="team-settings-review-people"
            description={t('reviewWalkthrough.requiredPeople.teamDescription')}
            scope={context.scope}
            accountIds={context.team.policy.requiredReviewerAccountIds ?? NOBODY}
            editable={!context.archived}
            disabled={!context.canMutate}
            onSave={save}
        />
    );
});

const TeamLifecycleSection = React.memo(function TeamLifecycleSection(props: Readonly<{
    context: TeamSectionContext;
}>) {
    const router = useRouter();
    const { context } = props;
    const [busy, setBusy] = React.useState(false);
    const [failure, setFailure] = React.useState<HomeDomainFailure<string> | null>(null);
    const lifecycleInFlightRef = React.useRef(false);
    const name = context.team.name;

    React.useEffect(() => () => {
        lifecycleInFlightRef.current = false;
    }, []);

    const archive = React.useCallback(async () => {
        if (lifecycleInFlightRef.current) return;
        lifecycleInFlightRef.current = true;
        setBusy(true);
        setFailure(null);
        let outcome: Awaited<ReturnType<typeof archiveTeam>>;
        try {
            outcome = await archiveTeam({
                scope: context.scope,
                address: context.address,
            });
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.artifactId);
            else setFailure({ kind: 'unknown', code: null, retryable: false });
            setBusy(false);
            lifecycleInFlightRef.current = false;
            return;
        }
        setBusy(false);
        lifecycleInFlightRef.current = false;
        if (outcome.kind === 'failed') { setFailure(outcome.failure); return; }
        safeRouterBack({ router, fallbackHref: teamDetailPath(context.address) });
    }, [context, router]);

    const restore = React.useCallback(async () => {
        if (lifecycleInFlightRef.current) return;
        lifecycleInFlightRef.current = true;
        setBusy(true);
        setFailure(null);
        let outcome: Awaited<ReturnType<typeof restoreTeam>>;
        try {
            outcome = await restoreTeam({
                scope: context.scope,
                address: context.address,
            });
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.artifactId);
            else setFailure({ kind: 'unknown', code: null, retryable: false });
            setBusy(false);
            lifecycleInFlightRef.current = false;
            return;
        }
        setBusy(false);
        lifecycleInFlightRef.current = false;
        if (outcome.kind === 'failed') setFailure(outcome.failure);
    }, [context]);

    // Restore stays reachable from the archived Team; archive does not.
    const showArchive = context.team.capabilities.archiveTeam && !context.archived;
    const showRestore = context.team.capabilities.restoreTeam && context.archived;
    const error = failure ? teamMutationFailureLabel(failure) : null;
    const recovery = failure && error
        ? teamSignInFailureAction(failure, context.address, (href) => router.push(href), 'team-settings-lifecycle')
        : undefined;

    // Archived (lab `tsSettings-R`): one banner says the Team's condition and carries Restore, the
    // page's one action. It leads the page, so it is this section's whole output.
    if (context.archived) {
        return (
            <AttentionBanner
                testID="team-settings-archived"
                tone="neutral"
                title={t('teams.archive.archivedTitle', { name })}
                description={error ?? t('teams.archive.archivedBody')}
                accessibilityLiveRegion={error ? 'assertive' : undefined}
                action={recovery ?? (showRestore ? {
                    label: t('common.restore'),
                    onPress: () => void restore(),
                    testID: 'team-settings-restore',
                    display: 'default',
                    loading: busy,
                    disabled: busy || !context.mutationsAvailable || context.approvalPending,
                } : null)}
            />
        );
    }
    if (!showArchive) return null;

    // Archive closes the page as a quiet destructive button at the far edge with its consequence
    // beneath (lab `tsSettings-A`); the page's last row is where a Team's irreversible actions live.
    return (
        <ItemGroup surface="none">
            <SectionButtonRow
                footnote={error ?? [t('teams.archive.archivedBody'), t('teams.archive.billingConsequence')].join(' ')}
                footnoteTone={error ? 'danger' : 'secondary'}
                footnoteTestID={error ? 'team-settings-lifecycle-error' : undefined}
                trailing={recovery ? (
                    <RoundButton size="small" title={recovery.label} testID={recovery.testID} onPress={recovery.onPress} />
                ) : (
                    <RoundButton
                        testID="team-settings-archive"
                        size="small"
                        display="destructive"
                        title={t('teams.archive.action')}
                        titleNumberOfLines="complete"
                        loading={busy}
                        disabled={busy || !context.canMutate}
                        onPress={() => void archive()}
                    />
                )}
            >
                {context.team.capabilities.manageMembers && context.team.capabilities.manageOwners ? (
                    <RoundButton
                        testID="team-settings-archive-manage-ownership"
                        size="small"
                        title={t('homeGovernance.erasureManageTeamOwnership')}
                        titleNumberOfLines="complete"
                        onPress={() => router.push(teamMembersPath(context.address))}
                    />
                ) : null}
            </SectionButtonRow>
        </ItemGroup>
    );
});

/**
 * Who to ask (lab `tsSettings-D`): a viewer who can change nothing here is told who can, by name,
 * above the values they can still read. Mounted only for that viewer, so the roster read behind the
 * names runs only then.
 */
const TeamSettingsReadOnlyBanner = React.memo(function TeamSettingsReadOnlyBanner(props: Readonly<{
    context: TeamSectionContext;
}>) {
    const names = useTeamManagerNames(props.context, true);
    return (
        <AttentionBanner
            testID="team-settings-read-only"
            tone="neutral"
            icon={<Icon name="lock" />}
            title={t('teams.denied.settings')}
            description={askTeamManagersText(names)}
        />
    );
});

export const TeamSettingsScreen = React.memo(function TeamSettingsScreen(props: Readonly<{
    serverId: string;
    teamId: string;
}>) {
    const router = useRouter();
    return (
        <TeamSection
            serverId={props.serverId}
            teamId={props.teamId}
            title={t('teams.tabs.settings')}
            description={t('teams.pages.settings')}
            restoresHere
        >
            {(context) => {
                // One owner for "this viewer changes nothing here": the banner says it, the sections do not.
                const settingsLocked = !context.team.capabilities.manageSettings && !context.team.capabilities.managePolicy;
                return (
                    <>
                        {/* A viewer who can change none of this still sees what the Team is set to and who
                            changes it, rather than an empty page (lab `tsSettings-D`). */}
                        {context.archived ? (
                            <TeamLifecycleSection context={context} />
                        ) : settingsLocked ? (
                            <TeamSettingsReadOnlyBanner context={context} />
                        ) : null}
                        {/* The Team section carries the logo row with the name and description. An
                            archived Team shows them as text, like every other value on the page. */}
                        {context.team.capabilities.manageSettings && !context.archived
                            ? <TeamIdentitySection context={context} />
                            : <TeamIdentityFacts context={context} />}
                        <TeamPolicySections context={context} />
                        {context.team.capabilities.managePolicy ? <TeamReviewPeopleSection context={context} /> : null}
                        {/* What members' new sessions start with; an archived Team starts none. The editor
                            lives on What new members get, so this page says what is set and links there. */}
                        {context.archived ? null : (
                            <MemberDefaultsSummaryRow
                                testID="team-settings-member-defaults"
                                defaults={readMemberDefaults(context.team.policy.managedDefaults, TEAM_DEFAULTS_SCOPE)}
                                onPress={() => router.push(teamNewMembersPath(context.address) as never)}
                            />
                        )}
                        {context.archived ? null : <TeamLifecycleSection context={context} />}
                    </>
                );
            }}
        </TeamSection>
    );
});
