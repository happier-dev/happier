import * as React from 'react';
import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import {
    type TeamCredentialExternalApiKeySummaryV1,
} from '@happier-dev/protocol/teams';
import { ClipboardWriteResultSchema } from '@happier-dev/protocol/actions/clipboardActionFamily';

import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import {
    resolveApiTokenExpiryInstant,
    type ApiTokenExpiryPreset,
} from '@/components/settings/apiTokens/apiTokenSettingsController';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { Modal } from '@/modal';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { randomUUID } from '@/platform/randomUUID';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { createPrivateLabelClient } from '@/sync/ops/privateLabels/privateLabelClient';
import { useOpenedPrivateLabels } from '@/sync/ops/privateLabels/useOpenedPrivateLabels';
import {
    authorizeTeamCredentialExternalApiKey,
    createTeamCredentialExternalApiKey,
    listTeamCredentialExternalApiKeys,
    revokeAllTeamCredentialExternalApiKeys,
    revokeTeamCredentialExternalApiKey,
} from '@/sync/ops/teams/teamCredentialOperations';
import { teamCredentialExternalApiKeyObservations, teamCredentialExternalKeyObservationKey } from '@/sync/store/teams/teamsSnapshots';
import { t, type TranslationKey } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';
import {
    runUnsavedChangesGuard,
    type ActiveUnsavedChangesGuard,
} from '@/utils/navigation/runGuardedNavigation';

import { TeamSection } from '../TeamSection';
import type { TeamSectionContext } from '../teamSectionContext';
import { teamCredentialExternalApiPath } from '../teamsRoutes';
import { useTeamReadFailureAction } from '../useTeamReadFailureAction';
import {
    credentialApprovalFailureMessage,
    credentialExternalApiFailureLabel,
    credentialExternalApiUnavailableLabel,
    credentialFailureMessage,
    presentCredentialReadFailure,
} from './teamCredentialPresentation';
import { useTeamCredentialResourceView } from './useTeamCredentialResourceView';
import { useTeamCredentialExternalApiAvailability } from './useTeamCredentialExternalApiAvailability';
import { TeamCredentialAudiencePicker } from './TeamCredentialAudiencePicker';
import { teamCredentialExternalApiKeyLabelBinding } from '@/sync/ops/teams/teamCredentialLabels';

const KEY_LABEL_MAX_LENGTH = 120;
const NO_KEYS: readonly TeamCredentialExternalApiKeySummaryV1[] = Object.freeze([]);
const EXPIRY_PRESETS: readonly ApiTokenExpiryPreset[] = ['30d', '90d', '1y', 'none'];
const EXPIRY_LABELS = {
    '30d': 'settingsApiTokens.create.expiryOptions.30d',
    '90d': 'settingsApiTokens.create.expiryOptions.90d',
    '1y': 'settingsApiTokens.create.expiryOptions.1y',
    none: 'settingsApiTokens.create.expiryOptions.none',
} satisfies Record<ApiTokenExpiryPreset, TranslationKey>;

type Reveal = Readonly<{ token: string; replacedKey: TeamCredentialExternalApiKeySummaryV1 | null }>;

/**
 * When a key was last used and when it stops working.
 *
 * Expiry is a fact about the key rather than a state the Home moves it through:
 * an expired key stays listed so its owner can see which tool broke and replace
 * it deliberately, instead of watching a row disappear.
 */
function keyStatusLine(key: TeamCredentialExternalApiKeySummaryV1, now: number): string {
    const parts: string[] = [];
    if (key.authenticationStatus === 'authentication_required') {
        parts.push(t('teams.credentials.externalApi.authenticationRequired'));
    } else if (key.authenticationStatus === 'unavailable') {
        parts.push(t('teams.credentials.externalApi.authenticationUnavailable'));
    }
    const used = key.lastUsedAt === null ? null : Date.parse(key.lastUsedAt);
    parts.push(used === null || Number.isNaN(used)
        ? t('teams.credentials.externalApi.neverUsed')
        : t('teams.credentials.externalApi.lastUsed', { when: formatInstant(used) }));
    const expires = key.expiresAt === null ? null : Date.parse(key.expiresAt);
    if (expires !== null && !Number.isNaN(expires)) {
        parts.push(expires <= now
            ? t('teams.credentials.externalApi.expired')
            : t('teams.credentials.externalApi.expiresOn', { when: formatInstant(expires) }));
    }
    return parts.join(' · ');
}

const EXTERNAL_API_DATE_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ dateStyle: 'medium' });

function formatInstant(at: number): string {
    return formatWithCachedDateTimeFormatter(at, undefined, EXTERNAL_API_DATE_OPTIONS);
}

const ExternalApiContent = React.memo(function ExternalApiContent(props: Readonly<{
    context: TeamSectionContext;
    resourceId: string;
}>) {
    const { context, resourceId } = props;
    const readFailureAction = useTeamReadFailureAction(context.address);
    const view = useTeamCredentialResourceView({ context, resourceId, includeRecipient: true, failureTestIDPrefix: 'team-credential-external-resource' });
    const canReadKeys = view.canManage
        || view.resource?.capabilities.readOwnExternalApiKeys === true
        || view.catalogResource?.mayBroker === true;
    const availability = useTeamCredentialExternalApiAvailability(context.scope.serverId);
    const roster = useTeamMembersRoster({
        scope: context.scope,
        address: context.address,
        filter: 'all',
        enabled: availability.available && view.canManage,
    });
    const [, keysChanged] = React.useReducer((revision: number) => revision + 1, 0);
    const [resolvedKey, setResolvedKey] = React.useState<string | null>(null);
    const [listFailure, setListFailure] = React.useState<HomeDomainFailure<string> | null>(null);
    const [listing, setListing] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [label, setLabel] = React.useState('');
    const [membershipId, setMembershipId] = React.useState<string | null>(null);
    const [membershipName, setMembershipName] = React.useState<string | null>(null);
    const [expiry, setExpiry] = React.useState<ApiTokenExpiryPreset>('none');
    const [replacing, setReplacing] = React.useState<TeamCredentialExternalApiKeySummaryV1 | null>(null);
    const creationBaseline = React.useRef<Readonly<{ membershipId: string | null; expiry: ApiTokenExpiryPreset }>>({ membershipId: null, expiry: 'none' });
    const [reveal, setReveal] = React.useState<Reveal | null>(null);
    const [secretCopied, setSecretCopied] = React.useState(false);
    const copyFeedback = useHappierCopyFeedback(1_500);
    const copyAction = useMountedActionExecution(context.scope, {
        onApprovalPending: context.requestApproval,
        retainInvocation: true,
    });
    const [notice, setNotice] = React.useState<string | null>(null);
    const navigation = useNavigation();
    const router = useRouter();
    const replaceRoute = router.replace;
    // This route can be reused while its qualified Home/resource parameters
    // change. The accepted route owns the key summaries and the separate one-time reveal.
    const targetKey = teamCredentialExternalKeyObservationKey(context.scope, context.address, resourceId);
    const targetPath = teamCredentialExternalApiPath(context.address, resourceId);
    const currentTargetKey = React.useRef(targetKey);
    const actionLifetime = React.useRef<AbortController | null>(null);
    const acceptedTarget = React.useRef({ key: targetKey, path: targetPath });
    const mayList = availability.available && canReadKeys;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(mayList ? context.scope.serverId : null);
    const currentBinding = binding?.isCurrent() && areServerAccountScopesEqual(binding.scope, context.scope) ? binding : null;
    const requestKey = JSON.stringify([targetKey, currentBinding?.revision, currentBinding?.credentialKey]);
    const retainedKeys = mayList && acceptedTarget.current.key === targetKey && (currentBinding !== null || resolution.kind === 'resolving')
        ? teamCredentialExternalApiKeyObservations.get(targetKey)
        : undefined;
    const keys = retainedKeys ?? NO_KEYS;
    const resolved = currentBinding !== null && resolvedKey === requestKey;
    const setKeys = React.useCallback((update: React.SetStateAction<readonly TeamCredentialExternalApiKeySummaryV1[]>) => {
        if (!currentBinding?.isCurrent() || acceptedTarget.current.key !== targetKey) return;
        const keys = typeof update === 'function' ? update(teamCredentialExternalApiKeyObservations.get(targetKey) ?? NO_KEYS) : update;
        teamCredentialExternalApiKeyObservations.apply(targetKey, currentBinding, keys);
        keysChanged();
    }, [currentBinding, targetKey]);
    const keyLabelRequests = React.useMemo(() => keys.map((key) => ({
        key: key.keyId,
        binding: teamCredentialExternalApiKeyLabelBinding(key.keyId),
        label: key.label,
        readPolicy: { kind: 'team-resource' as const },
    })), [keys]);
    const openedKeyLabels = useOpenedPrivateLabels({
        scope: context.scope,
        requests: keyLabelRequests,
        enabled: view.featureEnabled && canReadKeys,
    });
    React.useEffect(() => {
        const controller = new AbortController();
        actionLifetime.current = controller;
        return () => controller.abort();
    }, [targetKey]);
    const listingTargetKey = React.useRef<string | null>(null);
    // The accepted target whose key list has already been requested by the
    // screen itself. Accepting a target and the view becoming manageable both
    // ask for the first read; this makes them one read. Explicit retry and
    // outcome-unknown recovery call `reload` directly and are not affected.
    const initialListTargetKey = React.useRef<string | null>(null);
    const reloadAcceptedTarget = React.useRef<() => void>(() => {});
    const revealWouldBeLost = reveal !== null && !secretCopied;
    const revealWouldBeLostRef = React.useRef(revealWouldBeLost);
    revealWouldBeLostRef.current = revealWouldBeLost;

    const requestRevealLossDecision = React.useCallback(async () => {
        const confirmed = await Modal.confirm(
            t('teams.credentials.externalApi.revealDismiss.title'),
            t('teams.credentials.externalApi.revealDismiss.body'),
            {
                cancelText: t('teams.credentials.externalApi.revealDismiss.keepVisible'),
                confirmText: t('teams.credentials.externalApi.revealDismiss.confirm'),
            },
        );
        return confirmed ? 'discard' as const : 'keepEditing' as const;
    }, []);
    const revealLossGuard = React.useMemo<ActiveUnsavedChangesGuard>(() => ({
        isDirtyRef: revealWouldBeLostRef,
        requestDecision: requestRevealLossDecision,
        tag: 'TeamCredentialExternalApiScreen.reveal.beforeRemove',
    }), [requestRevealLossDecision]);
    const draftWouldBeLost = label.length > 0 || replacing !== null
        || membershipId !== creationBaseline.current.membershipId || expiry !== creationBaseline.current.expiry;
    const departureWouldLoseWork = revealWouldBeLost || draftWouldBeLost;
    const departureDirtyRef = React.useRef(departureWouldLoseWork);
    departureDirtyRef.current = departureWouldLoseWork;
    const requestDepartureDecision = React.useCallback(() => revealWouldBeLost
        ? requestRevealLossDecision()
        : promptUnsavedChangesAlert((title, message, buttons) => Modal.alert(title, message, buttons), {
            title: t('common.discardChanges'), message: t('common.unsavedChangesWarning'),
            discardText: t('common.discard'), keepEditingText: t('common.keepEditing'),
        }), [requestRevealLossDecision, revealWouldBeLost]);
    const departureGuard = React.useMemo(() => ({
        isDirtyRef: departureDirtyRef,
        requestDecision: requestDepartureDecision,
        tag: 'TeamCredentialExternalApiScreen.beforeRemove',
    } satisfies ActiveUnsavedChangesGuard), [requestDepartureDecision]);
    const continuePreventedNavigation = React.useCallback((action: unknown) => {
        if (!action) return;
        (navigation as { dispatch?: (value: unknown) => void }).dispatch?.(action);
    }, [navigation]);

    useUnsavedChangesBeforeRemoveGuard({
        isDirty: departureWouldLoseWork,
        ...departureGuard,
        onContinue: continuePreventedNavigation,
    });

    React.useEffect(() => {
        // Native-stack swipe dismissal can bypass beforeRemove on some platform
        // versions. Keep departures that lose a draft or the only clear bearer
        // on the guarded header/system navigation path.
        (navigation as { setOptions?: (options: { gestureEnabled: boolean }) => void })
            .setOptions?.({ gestureEnabled: !departureWouldLoseWork });
    }, [navigation, departureWouldLoseWork]);

    React.useEffect(() => () => {
        (navigation as { setOptions?: (options: { gestureEnabled: boolean }) => void })
            .setOptions?.({ gestureEnabled: true });
    }, [navigation]);

    React.useEffect(() => {
        if (acceptedTarget.current.key === targetKey) return;

        const previousPath = acceptedTarget.current.path;
        const nextTarget = {
            key: targetKey,
            path: targetPath,
        };
        let active = true;
        void Promise.resolve(runUnsavedChangesGuard(departureGuard, () => {
            if (!active) return;
            acceptedTarget.current = nextTarget;
            currentTargetKey.current = nextTarget.key;
            setResolvedKey(null);
            setListFailure(null);
            setListing(false);
            listingTargetKey.current = null;
            setBusy(false);
            creationBaseline.current = { membershipId: null, expiry: 'none' };
            setLabel('');
            setMembershipId(null);
            setMembershipName(null);
            setExpiry('none');
            setReplacing(null);
            setReveal(null);
            setSecretCopied(false);
            copyFeedback.clearCopiedFeedback();
            setNotice(null);
            initialListTargetKey.current = null;
            reloadAcceptedTarget.current();
        })).then((continued) => {
            if (active && !continued) replaceRoute(previousPath);
        });
        return () => {
            active = false;
        };
    }, [copyFeedback.clearCopiedFeedback, replaceRoute, departureGuard, targetKey, targetPath]);

    const reload = React.useCallback(async () => {
        const requestedTargetKey = targetKey;
        // A same-mounted route replacement is not authoritative until the
        // one-time-reveal guard accepts it. Do not read the next resource early;
        // the acceptance continuation below starts its one canonical reload.
        if (!currentBinding?.isCurrent() || acceptedTarget.current.key !== requestedTargetKey) return;
        if (listingTargetKey.current === requestKey) return;
        listingTargetKey.current = requestKey;
        initialListTargetKey.current = requestKey;
        const signal = actionLifetime.current?.signal;
        setListing(true);
        try {
            const outcome = await listTeamCredentialExternalApiKeys({ scope: context.scope, resourceId,
                signal });
            if (signal?.aborted || !currentBinding.isCurrent() || currentTargetKey.current !== requestedTargetKey) return;
            setResolvedKey(requestKey);
            if (outcome.kind === 'succeeded') {
                setKeys(outcome.value.keys);
                setListFailure(null);
                setNotice(null);
            } else {
                if (isAuthoritativeScopedSnapshotRefusalKind(outcome.failure.kind)
                    || outcome.failure.code === 'feature_disabled'
                    || outcome.failure.code === 'team_authentication_policy_unavailable') {
                    teamCredentialExternalApiKeyObservations.apply(targetKey, currentBinding, null);
                }
                setListFailure(outcome.failure);
            }
        } catch (error) {
            if (!signal?.aborted) throw error;
        } finally {
            if (listingTargetKey.current === requestKey) {
                listingTargetKey.current = null;
                setListing(false);
            }
        }
    }, [context.scope, currentBinding, requestKey, resourceId, setKeys, targetKey]);
    reloadAcceptedTarget.current = () => void reload();
    const applyMutationFailure = React.useCallback((failure: Parameters<typeof credentialFailureMessage>[0]) => {
        setNotice(credentialExternalApiFailureLabel(failure) ?? credentialFailureMessage(failure));
        if (failure.kind === 'outcome_unknown') void reload();
    }, [reload]);

    React.useEffect(() => {
        if (!availability.available || !canReadKeys) return;
        if (acceptedTarget.current.key !== targetKey || initialListTargetKey.current === requestKey) return;
        void reload();
    }, [availability.available, canReadKeys, reload, requestKey, targetKey]);

    const clearReveal = React.useCallback(() => {
        if (!reveal) return;
        setReveal(null);
        setSecretCopied(false);
        copyFeedback.clearCopiedFeedback();
    }, [copyFeedback.clearCopiedFeedback, reveal]);

    const closeReveal = React.useCallback(() => {
        void runUnsavedChangesGuard(revealLossGuard, clearReveal);
    }, [clearReveal, revealLossGuard]);
    const keyLabel = (key: TeamCredentialExternalApiKeySummaryV1): string => (
        openedKeyLabels[key.keyId] ?? t('common.unavailable')
    );

    if (!view.featureEnabled) {
        return (
            <ItemGroup description={t('teams.credentials.externalApi.unavailable')}>
                <Item
                    testID="team-credential-external-unavailable"
                    title={t('teams.credentials.externalApi.title')}
                    showChevron={false}
                />
            </ItemGroup>
        );
    }
    const refusalLine = view.refusal ? (
        <ItemGroup description={view.refusal.message}>
            {view.refusal.action ? (
                <Item
                    testID={view.refusal.action.testID}
                    title={view.refusal.action.label}
                    onPress={view.refusal.action.onPress}
                    showChevron={false}
                />
            ) : null}
        </ItemGroup>
    ) : null;
    if (view.resolved && !canReadKeys && !view.refusal) {
        return (
            <ItemGroup description={view.resource ? t('teams.credentials.forbidden') : t('teams.credentials.detail.notFound')}>
                <Item testID="team-credential-external-forbidden" title={t('teams.denied.title')} showChevron={false} />
            </ItemGroup>
        );
    }
    if (view.resource === null && view.catalogResource === null) {
        return refusalLine ?? (
            <ItemGroup>
                <Item
                    testID="team-credential-external-loading"
                    title={t('common.loading')}
                    loading
                    showChevron={false}
                />
            </ItemGroup>
        );
    }
    if (!availability.available) {
        const unavailable = credentialExternalApiUnavailableLabel(availability.reason);
        return (
            <ItemGroup description={unavailable}>
                <Item
                    testID="team-credential-external-unavailable"
                    title={t('teams.credentials.externalApi.title')}
                    showChevron={false}
                />
            </ItemGroup>
        );
    }
    const { baseUrl, protocols } = availability;

    const now = Date.now();
    const trimmedLabel = label.trim();
    // Local dispatch and the shell-owned approval are one continuous mutation
    // lifecycle. The local request finishes once the approval Artifact exists,
    // but the draft and all competing controls stay suspended until that
    // Artifact executes or settles terminally.
    const operationBusy = busy || context.approvalPending || listing;
    // Creating or replacing a key is safe only after the Home has supplied a
    // trustworthy key snapshot. An initial read failure is not an empty list,
    // and a failed refresh must not enable a duplicate while currentness is
    // unknown. Previously acknowledged rows remain visible below for recovery.
    const keyListTrusted = resolved && !listFailure;
    const currentListFailure = resolved ? listFailure : null;
    const deploymentRefusal = currentListFailure ? credentialExternalApiFailureLabel(currentListFailure) : null;
    const listRefusal = !currentListFailure ? null
        : currentListFailure.code === 'resource_corrupt'
            ? { message: t('teams.credentials.externalApi.keysUnreadable'), action: undefined }
            : deploymentRefusal
                ? { message: deploymentRefusal, action: undefined }
                : presentCredentialReadFailure(currentListFailure, () => readFailureAction(currentListFailure, {
                    testIDPrefix: 'team-credential-external',
                    onPress: () => void reload(),
                }));
    const showListRefusal = listRefusal && listRefusal.message !== view.refusal?.message;
    const memberNames = new Map(roster.rows.map((member) => [member.id, formatAccountDisplayName(member.account)]));

    async function authorizeKey(key: TeamCredentialExternalApiKeySummaryV1) {
        if (operationBusy || !keyListTrusted || !key.canAuthorize) return;
        const requestedTargetKey = targetKey;
        const applyAuthorizedKey = (value: Readonly<{ key: TeamCredentialExternalApiKeySummaryV1 }>) => {
            if (currentTargetKey.current !== requestedTargetKey) return;
            setKeys((current) => current.map((entry) => entry.keyId === value.key.keyId ? value.key : entry));
        };
        setBusy(true);
        setNotice(null);
        try {
            const outcome = await authorizeTeamCredentialExternalApiKey({
                scope: context.scope, resourceId, keyId: key.keyId,
                handlers: {
                    onApprovalSucceeded: applyAuthorizedKey,
                    onApprovalFailed: (code) => {
                        if (currentTargetKey.current === requestedTargetKey) setNotice(credentialApprovalFailureMessage(code));
                    },
                },
            });
            if (currentTargetKey.current !== requestedTargetKey) return;
            if (outcome.kind === 'succeeded') applyAuthorizedKey(outcome.value);
            else applyMutationFailure(outcome.failure);
        } catch (cause) {
            if (currentTargetKey.current !== requestedTargetKey) return;
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
            else setNotice(t('teams.errors.generic'));
        } finally {
            if (currentTargetKey.current === requestedTargetKey) setBusy(false);
        }
    }

    async function revokeKey(key: TeamCredentialExternalApiKeySummaryV1) {
        if (operationBusy || !keyListTrusted) return;
        const signal = actionLifetime.current?.signal;
        if (!signal || signal.aborted) return;
        const requestedTargetKey = targetKey;
        setBusy(true);
        setNotice(null);
        try {
            const outcome = await revokeTeamCredentialExternalApiKey({
                scope: context.scope, resourceId, keyId: key.keyId, signal,
                handlers: {
                    onApprovalSucceeded: (value) => {
                        if (currentTargetKey.current !== requestedTargetKey) return;
                        if (value.revoked) {
                            setKeys((current) => current.filter((entry) => entry.keyId !== value.keyId));
                            setReveal((current) => current?.replacedKey?.keyId === value.keyId
                                ? { ...current, replacedKey: null }
                                : current);
                        }
                    },
                    onApprovalFailed: (code) => {
                        if (currentTargetKey.current !== requestedTargetKey) return;
                        setNotice(credentialApprovalFailureMessage(code));
                    },
                },
            });
            if (currentTargetKey.current !== requestedTargetKey) return;
            if (outcome.kind === 'succeeded') {
                setKeys((current) => current.filter((entry) => entry.keyId !== key.keyId));
                setReveal((current) => current?.replacedKey?.keyId === key.keyId
                    ? { ...current, replacedKey: null }
                    : current);
            } else applyMutationFailure(outcome.failure);
        } catch (cause) {
            if (currentTargetKey.current !== requestedTargetKey) return;
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
            else setNotice(t('teams.errors.generic'));
        } finally {
            if (currentTargetKey.current === requestedTargetKey) setBusy(false);
        }
    }

    const revealValues = reveal === null ? [] : [
        { id: 'base-url', title: t('settingsProviders.authoring.baseUrl'), value: baseUrl, secret: false },
        { id: 'token', title: t('settingsProviders.authoring.apiKey'), value: reveal.token, secret: true },
        { id: 'environment', title: t('profiles.environmentVariables.title'), value: `HAPPIER_API_BASE_URL=${baseUrl}\nHAPPIER_API_KEY=${reveal.token}`, secret: true },
        ...(protocols.some((protocol) => protocol === 'openai_responses' || protocol === 'openai_chat_completions')
            ? [{ id: 'openai', title: t('teams.credentials.requestPolicy.protocol.openaiResponses'), value: `OPENAI_BASE_URL=${baseUrl}\nOPENAI_API_KEY=$HAPPIER_API_KEY`, secret: false }]
            : []),
        ...(protocols.includes('anthropic_messages')
            ? [{ id: 'anthropic', title: t('teams.credentials.requestPolicy.protocol.anthropicMessages'), value: `ANTHROPIC_BASE_URL=${baseUrl}\nANTHROPIC_API_KEY=$HAPPIER_API_KEY`, secret: false }]
            : []),
    ] as const;

    /** The one-time bearer and copy-only setup projections derived from it. */
    const revealGroup = reveal === null ? null : (
        <ItemGroup
            title={t('teams.credentials.externalApi.revealTitle')}
            description={t('teams.credentials.externalApi.revealBody')}
        >
            {revealValues.map((item) => (
                <Item
                    key={item.id}
                    testID={`team-credential-external-value:${item.id}`}
                    title={item.title}
                    subtitle={item.value}
                    detail={copyFeedback.isCopied(item.id) ? t('common.copied') : t('common.copy')}
                    accessibilityLabel={`${item.title}, ${copyFeedback.isCopied(item.id) ? t('common.copied') : t('common.copy')}`}
                    onPress={async () => {
                        if (acceptedTarget.current.key !== targetKey) return;
                        const requestedTargetKey = targetKey;
                        const signal = actionLifetime.current?.signal;
                        let ok = false;
                        try {
                            const result = await copyAction.execute('clipboard.write', { text: item.value }, { signal });
                            ok = result.ok && ClipboardWriteResultSchema.safeParse(result.result).success;
                        } catch {
                            // Admission and platform failures use the same existing copy feedback.
                        }
                        if (signal?.aborted || currentTargetKey.current !== requestedTargetKey) return;
                        if (!ok) {
                            await Modal.alertAsync(t('common.error'), t('items.failedToCopyToClipboard'));
                            return;
                        }
                        copyFeedback.markCopied(item.id);
                        if (item.secret) setSecretCopied(true);
                    }}
                    showChevron={false}
                />
            ))}
            {reveal.replacedKey ? (
                <Item
                    testID="team-credential-external-replace-revoke-old"
                    title={t('teams.credentials.externalApi.revokeTitle', { name: keyLabel(reveal.replacedKey) })}
                    detail={t('common.remove')}
                    destructive
                    disabled={operationBusy}
                    onPress={() => void revokeKey(reveal.replacedKey!)}
                    showChevron={false}
                />
            ) : null}
            <Item
                testID="team-credential-external-reveal-done"
                title={t('common.done')}
                onPress={closeReveal}
                showChevron={false}
            />
        </ItemGroup>
    );

    return (
        <>
            <ItemGroup description={t('teams.credentials.externalApi.subtitle')}>
                <Item
                    testID="team-credential-external-private"
                    title={t('teams.credentials.externalApi.privateTitle')}
                    detail={t('teams.credentials.externalApi.privateDetail')}
                    showChevron={false}
                />
                <Item
                    testID="team-credential-external-home-disclosure"
                    title={t('teams.credentials.externalApi.homeDisclosure')}
                    showChevron={false}
                />
                <Item
                    testID="team-credential-external-bearer-disclosure"
                    title={t('teams.credentials.externalApi.bearerDisclosure')}
                    showChevron={false}
                />
                <Item
                    testID="team-credential-external-usage-disclosure"
                    title={t('teams.credentials.externalApi.usageDisclosure')}
                    showChevron={false}
                />
            </ItemGroup>

            {revealGroup}

            {view.canManage ? <ItemGroup title={t('common.create')} description={notice ?? undefined}>
                {/*
                  * Replace stages a target that changes what the next Create does:
                  * it offers to revoke that exact key afterwards. Staging it
                  * invisibly meant a user who changed their mind had no way to see
                  * or undo it, so the next key they created came with a revoke
                  * prompt for a key they never meant to touch.
                  */}
                {replacing ? (
                    <Item
                        testID="team-credential-external-replace-staged"
                        title={t('secrets.actions.replace')}
                        subtitle={keyLabel(replacing)}
                        detail={t('common.cancel')}
                        accessibilityLabel={[
                            t('secrets.actions.replace'),
                            keyLabel(replacing),
                            t('common.cancel'),
                        ].join(', ')}
                        disabled={operationBusy}
                        onPress={() => setReplacing(null)}
                        showChevron={false}
                    />
                ) : null}
                <SectionContentRow>
                    <FieldTextInput
                        testID="team-credential-external-label"
                        value={label}
                        onChangeText={setLabel}
                        placeholder={t('teams.credentials.externalApi.labelPlaceholder')}
                        accessibilityLabel={t('teams.credentials.externalApi.labelPlaceholder')}
                        editable={!operationBusy && keyListTrusted}
                        maxLength={KEY_LABEL_MAX_LENGTH}
                        autoCapitalize="sentences"
                    />
                </SectionContentRow>
                {membershipId ? (
                    <Item
                        testID={`team-credential-external-member:${membershipId}`}
                        title={membershipName ?? memberNames.get(membershipId) ?? t('teams.credentials.limits.unknownSubject')}
                        accessibilityLabel={[
                            t('teams.credentials.externalApi.assignLabel'),
                            membershipName ?? memberNames.get(membershipId) ?? t('teams.credentials.limits.unknownSubject'),
                        ].join(', ')}
                        selected
                        disabled={operationBusy || !keyListTrusted}
                        onPress={() => {
                            setMembershipId(null);
                            setMembershipName(null);
                        }}
                        showChevron={false}
                    />
                ) : null}
                <TeamCredentialAudiencePicker
                    scope={context.scope}
                    address={context.address}
                    excludedGroupIds={[]}
                    excludedMemberIds={[]}
                    allowedKinds={['member']}
                    label={t('teams.credentials.externalApi.assignLabel')}
                    disabled={operationBusy || !keyListTrusted}
                    onChoose={(principal) => {
                        if (principal.kind !== 'member') return;
                        setMembershipId(principal.id);
                        setMembershipName(principal.name);
                    }}
                    testID="team-credential-external-assignee"
                />
                {EXPIRY_PRESETS.map((preset) => (
                    <Item
                        key={preset}
                        testID={`team-credential-external-expiry:${preset}`}
                        title={t(EXPIRY_LABELS[preset])}
                        selected={expiry === preset}
                        disabled={operationBusy}
                        onPress={() => setExpiry(preset)}
                        showChevron={false}
                    />
                ))}
                <Item
                    testID="team-credential-external-create"
                    title={t('common.create')}
                    loading={operationBusy}
                    disabled={operationBusy || !keyListTrusted || !membershipId || trimmedLabel.length === 0}
                    onPress={async () => {
                        if (!membershipId || trimmedLabel.length === 0 || operationBusy || !keyListTrusted) return;
                        // A new creation replaces the open reveal, and that
                        // reveal is the only copy of its bearer: ask the same
                        // one reveal-loss question leaving the screen asks.
                        if (!await runUnsavedChangesGuard(revealLossGuard, clearReveal)) return;
                        const requestedTargetKey = targetKey;
                        const signal = actionLifetime.current?.signal;
                        if (!signal || signal.aborted) return;
                        setBusy(true); setNotice(null);
                        try {
                            const keyId = randomUUID();
                            const sealedLabel = await createPrivateLabelClient(context.scope).seal({
                                owner: { kind: 'team', teamId: context.address.teamId },
                                binding: teamCredentialExternalApiKeyLabelBinding(keyId),
                                value: trimmedLabel,
                                signal,
                            });
                            if (currentTargetKey.current !== requestedTargetKey) return;
                            if (sealedLabel === null) {
                                setNotice(t('teams.errors.generic'));
                                return;
                            }
                            const outcome = await createTeamCredentialExternalApiKey({
                                scope: context.scope, resourceId, teamMembershipId: membershipId, keyId, label: sealedLabel,
                                expiresAt: resolveApiTokenExpiryInstant(expiry, Date.now()),
                                handlers: {
                                    // Creation's answer is the only copy of the
                                    // clear bearer. The approved execution must
                                    // flow through this exact mounted request;
                                    // a refresh can recover metadata, never the
                                    // one-time token.
                                    onApprovalSucceeded: (value) => {
                                        if (currentTargetKey.current !== requestedTargetKey) return;
                                        setKeys((current) => [
                                            value.key,
                                            ...current.filter((key) => key.keyId !== value.key.keyId),
                                        ]);
                                        setReveal({ token: value.token, replacedKey: replacing });
                                        setSecretCopied(false);
                                        creationBaseline.current = { membershipId, expiry };
                                        setLabel('');
                                        setReplacing(null);
                                    },
                                    onApprovalFailed: (code) => {
                                        if (currentTargetKey.current !== requestedTargetKey) return;
                                        setNotice(credentialApprovalFailureMessage(code));
                                    },
                                },
                            });
                            if (currentTargetKey.current !== requestedTargetKey) return;
                            if (outcome.kind === 'succeeded') {
                                setKeys((current) => [
                                    outcome.value.key,
                                    ...current.filter((key) => key.keyId !== outcome.value.key.keyId),
                                ]);
                                setReveal({ token: outcome.value.token, replacedKey: replacing });
                                setSecretCopied(false);
                                creationBaseline.current = { membershipId, expiry };
                                setLabel('');
                                setReplacing(null);
                            } else applyMutationFailure(outcome.failure);
                        } catch (cause) {
                            if (currentTargetKey.current !== requestedTargetKey) return;
                            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
                            else setNotice(t('teams.errors.generic'));
                        } finally {
                            if (currentTargetKey.current === requestedTargetKey) setBusy(false);
                        }
                    }}
                    showChevron={false}
                />
            </ItemGroup>

            : null}

            <ItemGroup
                title={t('teams.credentials.externalApi.keysTitle')}
                description={!view.canManage && notice ? notice : view.canManage && keyListTrusted && keys.length === 0
                    ? t('teams.credentials.externalApi.keysEmptyBody')
                    : undefined}
            >
                {!resolved && retainedKeys === undefined ? <Item testID="team-credential-external-loading" title={t('common.loading')} loading showChevron={false} /> : null}
                {retainedKeys !== undefined && keys.length === 0 ? (
                    <Item
                        testID="team-credential-external-empty"
                        title={t('teams.credentials.externalApi.keysEmpty')}
                        showChevron={false}
                    />
                ) : null}
                {keys.map((key) => (
                    <Item
                        key={key.keyId}
                        testID={`team-credential-external-key:${key.keyId}`}
                        title={keyLabel(key)}
                        // The safe prefix is the only part of a key that may be
                        // shown again; it is enough to tell two keys apart.
                        subtitle={`${key.displayPrefix} · ${keyStatusLine(key, now)}`}
                        detail={view.canManage ? `${t('teams.credentials.externalApi.assignLabel')} ${memberNames.get(key.teamMembershipId) ?? t('teams.credentials.limits.unknownSubject')}` : undefined}
                        accessibilityLabel={[keyLabel(key), keyStatusLine(key, now), ...(view.canManage ? [memberNames.get(key.teamMembershipId) ?? t('teams.credentials.limits.unknownSubject')] : [])].join(', ')}
                        disabled={operationBusy}
                        showChevron={false}
                    />
                ))}
                {keys.filter((key) => key.canAuthorize && key.authenticationStatus === 'authentication_required').map((key) => (
                    <Item
                        key={`authorize:${key.keyId}`}
                        testID={`team-credential-external-authorize:${key.keyId}`}
                        title={t('teams.credentials.externalApi.authorize')}
                        subtitle={keyLabel(key)}
                        disabled={operationBusy || !keyListTrusted || !context.canMutate}
                        onPress={() => void authorizeKey(key)}
                        showChevron={false}
                    />
                ))}
                {view.canManage ? keys.flatMap((key) => [
                    <Item
                        key={`replace:${key.keyId}`}
                        testID={`team-credential-external-replace:${key.keyId}`}
                        title={t('secrets.actions.replace')}
                        disabled={operationBusy || !keyListTrusted}
                        onPress={() => {
                            setReplacing(key);
                            setLabel(openedKeyLabels[key.keyId] ?? '');
                            setMembershipId(key.teamMembershipId);
                            setMembershipName(memberNames.get(key.teamMembershipId) ?? null);
                        }}
                        showChevron={false}
                    />,
                    <Item
                        key={`revoke:${key.keyId}`}
                        testID={`team-credential-external-revoke:${key.keyId}`}
                        title={t('common.remove')}
                        destructive
                        disabled={operationBusy || !keyListTrusted}
                        onPress={() => void revokeKey(key)}
                        showChevron={false}
                    />,
                ]) : null}
                {showListRefusal ? <Item
                    testID={listRefusal.action?.testID ?? 'team-credential-external-list-error'}
                    title={listRefusal.message}
                    subtitle={listRefusal.action?.label}
                    loading={listing}
                    disabled={listing}
                    onPress={listing ? undefined : listRefusal.action?.onPress}
                    showChevron={false}
                /> : null}
            </ItemGroup>

            {refusalLine}

            {view.canManage && keys.length > 0 ? (
                // Revoking every key turns external access off: the page's closing quiet button row.
                <ItemGroup surface="none">
                    <SectionButtonRow>
                    <RoundButton
                        testID="team-credential-external-revoke-all"
                        size="small"
                        display="destructive"
                        title={t('teams.credentials.externalApi.revokeAll')}
                        loading={operationBusy}
                        disabled={operationBusy || !keyListTrusted}
                        onPress={async () => {
                            if (operationBusy || !keyListTrusted) return;
                            const signal = actionLifetime.current?.signal;
                            if (!signal || signal.aborted) return;
                            const requestedTargetKey = targetKey;
                            setBusy(true); setNotice(null);
                            try {
                                const outcome = await revokeAllTeamCredentialExternalApiKeys({
                                    scope: context.scope, resourceId, signal,
                                    handlers: {
                                        onApprovalSucceeded: (value) => {
                                            if (currentTargetKey.current !== requestedTargetKey) return;
                                            if (value.resourceId === resourceId) setKeys([]);
                                        },
                                        onApprovalFailed: (code) => {
                                            if (currentTargetKey.current !== requestedTargetKey) return;
                                            setNotice(credentialApprovalFailureMessage(code));
                                        },
                                    },
                                });
                                if (currentTargetKey.current !== requestedTargetKey) return;
                                if (outcome.kind === 'succeeded') setKeys([]);
                                else applyMutationFailure(outcome.failure);
                            } catch (cause) {
                                if (currentTargetKey.current !== requestedTargetKey) return;
                                if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
                                else setNotice(t('teams.errors.generic'));
                            } finally {
                                if (currentTargetKey.current === requestedTargetKey) setBusy(false);
                            }
                        }}
                    />
                    </SectionButtonRow>
                </ItemGroup>
            ) : null}
        </>
    );
});

export const TeamCredentialExternalApiScreen = React.memo(function TeamCredentialExternalApiScreen(props: Readonly<{
    serverId: string; teamId: string; resourceId: string;
}>) {
    return <TeamSection serverId={props.serverId} teamId={props.teamId} title={t('teams.credentials.externalApi.title')} description={t('teams.pages.credentialExternalApi')}>
        {(context) => <ExternalApiContent context={context} resourceId={props.resourceId} />}
    </TeamSection>;
});
