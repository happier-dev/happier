import * as React from 'react';
import { parseSavedSecretCatalogReferenceV1, type SavedSecretCatalogEntryV1, type SavedSecretResourceEnvelopeCensusRecipientV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { SharedSavedSecretRepairOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';

import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDeploymentCustody } from '@/components/projects/deployments/useDeploymentCustody';
import { useSavedSecretTeamUse } from '@/components/projects/deployments/useSavedSecretTeamUse';
import { teamCredentialCreatePath } from '@/components/settings/teams/teamsRoutes';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { SavedSecretAutomationScopeSharing } from './SavedSecretAutomationScopeSharing';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    readSavedSecretResourceRecipientReadiness,
    setSavedSecretResourceGrants,
} from '@/sync/ops/settings/savedSecretResourceOperations';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { isTeamActionApprovalPendingError, runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { recordItemShare } from '@/sync/ops/teams/shareRecordTransport';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { t } from '@/text';
import {
    sameSavedSecretGrantDraft,
    savedSecretGrantDraftFromAudience,
    savedSecretGrantInputs,
    type SavedSecretGrantDraft,
} from '@/components/sharing/secrets/savedSecretGrantDraft';
import { SavedSecretShareSheet } from '@/components/sharing/secrets/SavedSecretShareSheet';
import { useSavedSecretAudiencePresentations } from '@/components/sharing/secrets/useSavedSecretShareController';
import { announceShareGrantRemovals } from '@/components/sharing/shareAnnouncements';

/** Whose Saved Secret this is and who it reaches. A secret nobody else uses yet is the same target with an empty audience. */
export type SavedSecretAccessTarget = Readonly<{ kind: 'shared'; entry: SavedSecretCatalogEntryV1 }>;

function draftFromTarget(target: SavedSecretAccessTarget): SavedSecretGrantDraft {
    return savedSecretGrantDraftFromAudience(target.entry.audience);
}

/** What one recipient can do with an E2EE secret, in the owner's words. */
function recipientReadinessLabel(recipient: SavedSecretResourceEnvelopeCensusRecipientV1): string {
    if (recipient.readiness.status === 'available') {
        return recipient.envelopeStatus === 'prepared'
            ? t('secrets.catalog.status.ready')
            : t('secrets.catalog.status.preparing_encrypted_access');
    }
    switch (recipient.readiness.reason) {
        case 'plain_account': return t('secrets.catalog.recipientHomeManagedRequired');
        case 'encryption_setup_required': return t('secrets.catalog.recipientEncryptionSetupRequired');
        case 'encryption_inconsistent': return t('secrets.catalog.recipientEncryptionRepairRequired');
    }
}

type RecipientReadinessState =
    | Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'ready'; revision: number; recipients: readonly SavedSecretResourceEnvelopeCensusRecipientV1[] }>
    | Readonly<{ status: 'error'; failure?: HomeDomainFailure<string> }>;

/**
 * The owner's per-recipient view of one E2EE secret, read from the Home's
 * envelope census (plan 10.08 §0.5, §10.5, §13.4). A Home-managed secret has
 * no envelopes, so it asks nothing.
 */
function useSavedSecretRecipientReadiness(input: Readonly<{
    scope: ServerAccountScope;
    resourceId: string | null;
    /** The census belongs to one revision; a new revision is a new read. */
    revision: number | null;
}>): Readonly<{ state: RecipientReadinessState | null; reload: () => void }> {
    const [state, setState] = React.useState<RecipientReadinessState | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const { serverId, accountId } = input.scope;
    React.useEffect(() => {
        if (input.resourceId === null) {
            setState(null);
            return;
        }
        let current = true;
        setState((previous) => previous?.status === 'ready' ? previous : { status: 'loading' });
        void readSavedSecretResourceRecipientReadiness({
            scope: { serverId, accountId },
            resourceId: input.resourceId,
        }).then((result) => {
            if (!current) return;
            setState(result.ok
                ? { status: 'ready', revision: result.revision, recipients: result.recipients }
                : { status: 'error', ...('failure' in result ? { failure: result.failure } : {}) });
        }, () => {
            if (current) setState({ status: 'error' });
        });
        return () => { current = false; };
    }, [accountId, attempt, input.resourceId, input.revision, serverId]);
    const reload = React.useCallback(() => setAttempt((value) => value + 1), []);
    return { state, reload };
}

function SavedSecretApprovalOpenButton(props: Readonly<{ onPress: () => void }>) {
    const title = t('approvals.title');
    useCurrentUiContextLocalCommands([{
        key: 'approval.review.open', title, invoke: props.onPress,
    }], { contextKey: 'saved-secret-access-approval' });
    return <RoundButton size="small" display="secondary" title={title} onPress={props.onPress} />;
}

/**
 * Lets a Team use a deploy key without seeing it. This only leads to the Team's own "share a credential" page with the
 * key already chosen; that page owns the share.
 */
function SavedSecretTeamUseRow(props: Readonly<{ scope: ServerAccountScope; resourceId: string; disabled: boolean }>) {
    const { scope, resourceId } = props;
    const router = useRouter();
    // Only the private service can let others use a key they never see.
    const { signedSavedSecrets } = useDeploymentCustody(scope.serverId, false);
    const shareable = useSavedSecretTeamUse({ scope, resourceId, enabled: signedSavedSecrets }) === 'shareable' && signedSavedSecrets;
    const serverIds = React.useMemo(() => [scope.serverId], [scope.serverId]);
    const teams = useTeamsDirectory({ enabled: shareable, requireComplete: true, serverIds }).rows;
    if (!shareable || teams.length === 0) return null;
    return <SavedSecretTeamUseChoice disabled={props.disabled} teams={teams.map(row => ({ id: row.team.id, name: row.team.name,
        open: () => router.push(teamCredentialCreatePath(row.address, resourceId)) }))} />;
}

/** One Team opens at once; with several the person picks which. */
export function SavedSecretTeamUseChoice(props: Readonly<{
    teams: readonly Readonly<{ id: string; name: string; open: () => void }>[];
    disabled: boolean;
}>) {
    const { teams } = props;
    const [open, setOpen] = React.useState(false);
    const title = t('shareSheet.credentials.levels.canUse');
    const subtitle = t('teams.credentials.share.deployKeyUse');
    if (teams.length === 1) {
        return <Item testID="saved-secret-team-use" title={title} subtitle={subtitle} subtitleLines={0} showDivider={false}
            disabled={props.disabled} onPress={teams[0]!.open} />;
    }
    return <DropdownMenu testID="saved-secret-team-use" open={open} onOpenChange={setOpen}
        items={teams.map(team => ({ id: team.id, title: team.name, testID: `saved-secret-team-use:${team.id}` }))}
        selectedId={null}
        onSelect={(teamId) => { setOpen(false); teams.find(team => team.id === teamId)?.open(); }}
        itemTrigger={{ title, subtitle, itemProps: { disabled: props.disabled, showDivider: false, subtitleLines: 0 } }} />;
}

export const SavedSecretAccessEditor = React.memo(function SavedSecretAccessEditor(props: Readonly<{
    target: SavedSecretAccessTarget;
    scope: ServerAccountScope;
    onClose: () => void;
    onSaved: () => Promise<void>;
    onDirtyChange?: (dirty: boolean) => void;
    approvalPending?: boolean;
    approvalId?: string | null;
    onOpenApproval?: () => void;
    requestApproval?: (registration: ActionApprovalRegistration) => void;
    /**
     * The owner's explicit, separately confirmed conversion to Home-managed
     * storage — the remedy for a recipient who cannot hold an envelope.
     * Absent where that direction is not allowed.
     */
    onMakeHomeManaged?: () => void;
}>) {
    const { theme } = useUnistyles();
    const target = props.target;
    const entry = target.entry;
    const parsed = parseSavedSecretCatalogReferenceV1(entry.ref);
    const [draft, setDraft] = React.useState(() => draftFromTarget(target));
    const [baselineDraft, setBaselineDraft] = React.useState(draft);
    const dirty = !sameSavedSecretGrantDraft(draft, baselineDraft);
    React.useEffect(() => { props.onDirtyChange?.(dirty); }, [dirty, props.onDirtyChange]);
    const [saving, setSaving] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const operationFailed = t('secrets.catalog.operationFailed');
    const targetKey = `${props.scope.serverId}:${props.scope.accountId}:${entry.ref}:${entry.revision ?? -1}`;
    /**
     * Which secret is being edited — not which version of it.
     *
     * The draft used to be reset on the revision key above, so an ordinary
     * background catalog refresh looked like a different target and silently
     * wiped an in-progress recipient selection (and any `outcome_unknown`
     * notice). Currentness is carried by `basis` instead, exactly as the Team
     * credential editor does it: seed once, keep the draft, offer an explicit
     * reload.
     */
    const targetIdentity = `${props.scope.serverId}:${props.scope.accountId}:${entry.ref}`;
    const currentTargetIdentity = React.useRef(targetIdentity);
    currentTargetIdentity.current = targetIdentity;
    const targetMounted = React.useRef(false);
    /** The revision this draft was seeded from; the save is fenced on it. */
    const [basis, setBasis] = React.useState<number | null>(() => entry.revision);
    const movedUnderEditor = basis !== null && entry.revision !== basis;
    const ownsEncryptedResource = entry.relationship === 'owner'
        && entry.encryptionMode === 'e2ee'
        && parsed?.kind === 'shared_resource';
    const readiness = useSavedSecretRecipientReadiness({
        scope: props.scope,
        resourceId: ownsEncryptedResource && parsed?.kind === 'shared_resource' ? parsed.id : null,
        revision: entry.revision,
    });
    const [finishingSharing, setFinishingSharing] = React.useState(false);
    React.useEffect(() => {
        targetMounted.current = true;
        return () => { targetMounted.current = false; };
    }, [targetIdentity]);

    React.useEffect(() => {
        const nextDraft = draftFromTarget(props.target);
        setDraft(nextDraft);
        setBaselineDraft(nextDraft);
        setBasis(props.target.entry.revision);
        setSaving(false);
        setFailure(null);
    }, [targetIdentity]);

    const retainedNames = useSavedSecretAudiencePresentations(props.scope, entry.audience);

    if (parsed?.kind !== 'shared_resource' || entry.revision === null || entry.encryptionMode === null) {
        return (
            <View style={styles.body}>
                <Text accessibilityRole="alert" style={[styles.notice, { color: theme.colors.state.danger.textForeground }]}>
                    {operationFailed}
                </Text>
                <View style={styles.formActions}>
                    <RoundButton size="small" display="secondary" title={t('common.cancel')} onPress={props.onClose} />
                </View>
            </View>
        );
    }

    const save = async () => {
        // The revision fence is a correctness rule: a press from
        // a stale render must not replace an audience somebody
        // else already changed.
        if (!dirty || saving || props.approvalPending || movedUnderEditor) return;
        setSaving(true);
        setFailure(null);
        try {
        const announceSavedAudience = () => announceShareGrantRemovals(
            Object.values(retainedNames), draft);
        const finishApproved = async () => {
            if (!targetMounted.current || currentTargetIdentity.current !== targetIdentity) return;
            setSaving(true);
            try {
                announceSavedAudience();
                await props.onSaved();
                if (targetMounted.current && currentTargetIdentity.current === targetIdentity) props.onClose();
            } finally {
                if (targetMounted.current && currentTargetIdentity.current === targetIdentity) setSaving(false);
            }
        };
        const onApprovalFailed = (code: string) => {
            if (!targetMounted.current || currentTargetIdentity.current !== targetIdentity) return;
            setSaving(false);
            setFailure(resolveActionExecutionErrorMessage({ code }, operationFailed));
        };
        const result = await setSavedSecretResourceGrants({
            scope: props.scope,
            resourceId: parsed.id,
            expectedRevision: basis ?? entry.revision!,
            encryptionMode: entry.encryptionMode!,
            ...savedSecretGrantInputs(draft),
            onApprovalSucceeded: finishApproved,
            onApprovalFailed,
        });
        // A successful write advances this row's revision. Completion belongs to
        // the resource, while the server's expectedRevision owns write admission.
        if (!targetMounted.current || currentTargetIdentity.current !== targetIdentity) return;
        if (!result.ok) {
            setSaving(false);
            setFailure(result.reason === 'outcome_unknown'
                ? t('secrets.catalog.outcomeUnknown')
                : resolveActionExecutionErrorMessage(result.failure, operationFailed));
            if (result.reason === 'outcome_unknown') {
                await props.onSaved().catch(() => undefined);
            }
            return;
        }
        announceSavedAudience();
        try {
            await props.onSaved();
        } catch (cause) {
            if (targetMounted.current && currentTargetIdentity.current === targetIdentity) {
                setFailure(resolveActionExecutionErrorMessage(cause, operationFailed));
            }
            return;
        }
        if (targetMounted.current && currentTargetIdentity.current === targetIdentity) props.onClose();
        } catch (cause) {
            if (!targetMounted.current || currentTargetIdentity.current !== targetIdentity) return;
            if (isTeamActionApprovalPendingError(cause)) {
                props.requestApproval?.(cause.registration);
                return;
            }
            setSaving(false);
            setFailure(resolveActionExecutionErrorMessage(cause, operationFailed));
        } finally {
            // The same editor owns the completed request's busy state.
            if (targetMounted.current && currentTargetIdentity.current === targetIdentity) setSaving(false);
        }
    };

    const finishSharing = async (revision: number) => {
        if (!parsed || parsed.kind !== 'shared_resource') return;
        setFinishingSharing(true);
        try {
            // The press confirms the people this editor shows.
            const { accountGrants, teamGrants, groupGrants } = savedSecretGrantInputs(baselineDraft);
            await recordItemShare(props.scope, 'saved_secret', { id: parsed.id,
                audience: { accountIds: accountGrants, teamIds: teamGrants, groupIds: groupGrants } });
            const outcome = await runTeamAction({
                scope: props.scope,
                actionId: 'secrets.shared.repair',
                input: { resourceId: parsed.id, expectedRevision: revision },
                parse: value => SharedSavedSecretRepairOutputV1Schema.parse(value),
                onApprovalSucceeded: () => readiness.reload(),
            });
            if (outcome.kind !== 'succeeded') setFailure(resolveActionExecutionErrorMessage(outcome.failure, operationFailed));
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) {
                props.requestApproval?.(cause.registration);
            } else setFailure(resolveActionExecutionErrorMessage(cause, operationFailed));
        } finally {
            setFinishingSharing(false);
            readiness.reload();
        }
    };

    const failureText = failure ?? (movedUnderEditor && !saving ? operationFailed : null);

    // Rendered inside the secret's expanded row: the recipients, what each one needs, then the one
    // write. Nothing is shared until Save is pressed.
    return (
        <View style={styles.body} testID="saved-secret-access-editor-body">
            {props.approvalId && props.onOpenApproval ? (
                <View style={styles.row} testID="saved-secret-access-approval">
                    <Text accessibilityLiveRegion="polite" style={[styles.notice, styles.grow, { color: theme.colors.text.secondary }]}>
                        {t('secrets.catalog.approvalPending')}
                    </Text>
                    <SavedSecretApprovalOpenButton onPress={props.onOpenApproval} />
                </View>
            ) : null}
            {entry.relationship === 'owner' ? <SavedSecretTeamUseRow scope={props.scope} resourceId={parsed.id}
                disabled={saving || Boolean(props.approvalPending)} /> : null}
            <SavedSecretShareSheet
                scope={props.scope}
                draft={draft}
                onChange={setDraft}
                disabled={saving || props.approvalPending}
                retainedNames={retainedNames}
                link={entry.storage?.kind === 'external' ? { provider: entry.storage.providerLabel ?? t('secretsSettings.vaultTitle'),
                    item: entry.name ?? t('secrets.catalog.unavailableName') } : null}
            />

            {entry.audience && (entry.audience.teams.length + entry.audience.accounts.length + entry.audience.groups.length > 0) ? (
                <SavedSecretAutomationScopeSharing key={targetKey} scope={props.scope} entry={entry}
                    disabled={saving || dirty || movedUnderEditor || Boolean(props.approvalPending)}
                    onPendingChange={setSaving} onSaved={props.onSaved} requestApproval={props.requestApproval} />
            ) : null}

            {readiness.state ? (() => {
                const state = readiness.state;
                if (state.status === 'error') {
                    const unavailable = t('secrets.catalog.recipientReadinessUnavailable');
                    const message = state.failure
                        ? presentActionExecutionFailure(homeDomainActionFailureFromDomainFailure(
                            'secrets.shared.recipients.list', state.failure), unavailable, { closedCodesOnly: true }).reason
                        : unavailable;
                    return (
                        <View style={styles.row}>
                            <Text style={[styles.notice, styles.grow, { color: theme.colors.text.secondary }]}>
                                {message}
                            </Text>
                            <RoundButton
                                testID="saved-secret-recipient-readiness-retry"
                                size="small"
                                display="secondary"
                                title={t('common.retry')}
                                onPress={readiness.reload}
                            />
                        </View>
                    );
                }
                const recipients = state.status === 'ready'
                    ? state.recipients.filter((recipient) => recipient.account.accountId !== props.scope.accountId)
                    : [];
                if (state.status === 'ready' && recipients.length === 0) return null;
                const owesEnvelopes = recipients.some((recipient) => (
                    recipient.readiness.status === 'available' && recipient.envelopeStatus !== 'prepared'
                ));
                const needsHomeManaged = recipients.some((recipient) => (
                    recipient.readiness.status === 'unavailable' && recipient.readiness.reason === 'plain_account'
                ));
                const busy = saving || finishingSharing || Boolean(props.approvalPending);
                return (
                    <View style={styles.readiness}>
                        <Text style={[styles.readinessTitle, { color: theme.colors.text.primary }]}>
                            {t('secrets.catalog.recipientReadinessTitle')}
                        </Text>
                        {state.status === 'loading' ? (
                            <Item title={t('secrets.catalog.recipientReadinessTitle')} loading showChevron={false} showDivider={false} />
                        ) : null}
                        {recipients.map((recipient) => (
                            <Item
                                key={recipient.account.accountId}
                                testID={`saved-secret-recipient:${recipient.account.accountId}`}
                                title={formatAccountDisplayName(recipient.account) ?? t('secrets.catalog.unavailableName')}
                                subtitle={recipientReadinessLabel(recipient)}
                                mode="info"
                                showChevron={false}
                                showDivider={false}
                            />
                        ))}
                        {(owesEnvelopes && state.status === 'ready') || (needsHomeManaged && props.onMakeHomeManaged) ? (
                            <View style={styles.actions}>
                                {owesEnvelopes && state.status === 'ready' ? (
                                    <RoundButton
                                        testID="saved-secret-recipient-finish-sharing"
                                        size="small"
                                        display="secondary"
                                        title={t('secrets.catalog.recipientFinishSharing')}
                                        loading={finishingSharing}
                                        disabled={busy || dirty || movedUnderEditor}
                                        onPress={() => { void finishSharing(state.revision); }}
                                    />
                                ) : null}
                                {needsHomeManaged && props.onMakeHomeManaged ? (
                                    <RoundButton
                                        testID="saved-secret-recipient-make-home-managed"
                                        size="small"
                                        display="secondary"
                                        title={t('secrets.catalog.actions.convertToPlain')}
                                        disabled={busy}
                                        onPress={props.onMakeHomeManaged}
                                    />
                                ) : null}
                            </View>
                        ) : null}
                    </View>
                );
            })() : null}

            {failureText ? (
                <Text
                    testID="saved-secret-access-failure"
                    accessibilityRole="alert"
                    accessibilityLiveRegion="polite"
                    style={[styles.notice, { color: theme.colors.state.danger.textForeground }]}
                >
                    {failureText}
                </Text>
            ) : null}
            <RoundButtonSizeScope size="normal" presentation="uniform"><View style={styles.formActions}>
                {/* Cancel leads and the primary closes the row, as every other form in the app. */}
                <RoundButton
                    testID="saved-secret-access-cancel"
                    display="secondary"
                    title={t('common.cancel')}
                    disabled={saving || props.approvalPending}
                    onPress={props.onClose}
                />
                <RoundButton
                    testID="saved-secret-access-save"
                    title={t('common.save')}
                    loading={saving || props.approvalPending}
                    disabled={!dirty || saving || props.approvalPending || movedUnderEditor}
                    onPress={() => { void save(); }}
                />
                {movedUnderEditor ? (
                    <RoundButton
                        testID="saved-secret-access-reload"
                        display="secondary"
                        title={t('common.retry')}
                        disabled={saving || props.approvalPending}
                        onPress={() => {
                            // Adopting the Home's current recipients is an
                            // explicit choice, never something a refresh does.
                            const nextDraft = draftFromTarget(props.target);
                            setDraft(nextDraft);
                            setBaselineDraft(nextDraft);
                            setBasis(entry.revision);
                            setFailure(null);
                        }}
                    />
                ) : null}
            </View></RoundButtonSizeScope>
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    body: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 16, gap: 14 },
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
    grow: { flexShrink: 1 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
    // The form's closing row ends at the trailing edge, as the add form's does (SavedSecretCreateEditor).
    formActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8 },
    readiness: { gap: 4 },
    readinessTitle: { fontSize: 14, lineHeight: 20 },
    notice: { fontSize: 13, lineHeight: 18 },
}));
