import * as React from 'react';
import { parseSavedSecretCatalogReferenceV1, type SavedSecretCatalogEntryV1, type SavedSecretGrantAutomationScopeV1, type SavedSecretResourceEnvelopeCensusRecipientV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { SavedSecret } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { SharedSavedSecretRepairOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';

import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { Item } from '@/components/ui/lists/Item';
import { Switch } from '@/components/ui/forms/Switch';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    promotePersonalSavedSecretResource,
    readSavedSecretResourceRecipientReadiness,
    setSavedSecretResourceGrants,
} from '@/sync/ops/settings/savedSecretResourceOperations';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { isTeamActionApprovalPendingError, runTeamAction } from '@/sync/ops/teams/teamActionClient';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { t } from '@/text';
import {
    sameSavedSecretGrantDraft,
    savedSecretGrantDraftFromAudience,
    savedSecretGrantInputs,
    type SavedSecretGrantDraft,
} from '@/components/sharing/secrets/savedSecretGrantDraft';
import { SavedSecretShareSheet } from '@/components/sharing/secrets/SavedSecretShareSheet';
import { savedSecretAudiencePresentations } from '@/components/sharing/secrets/useSavedSecretShareController';
import { announceShareGrantRemovals } from '@/components/sharing/shareAnnouncements';
import { savedSecretShareDisclosureMessage } from '@/components/sharing/secrets/savedSecretShareDisclosure';
import { withProfileAccount } from '@/sync/api/account/apiProfileCatalog';
import { readSavedSecretCatalogMetadataInContext, readSavedSecretContentsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { sessionAccessSubjectKey } from '@/components/sessions/access/projectSessionAccessEditorSnapshot';

/**
 * Who a Saved Secret reaches — for a secret that is already shared, and for one
 * that is still personal and is being shared for the first time.
 *
 * Promotion is irreversible: it rewrites the Account-settings reference and
 * seals the value into a Home-side resource, and nothing demotes it again. So
 * the two cases are one editor rather than two: recipients are chosen first,
 * and the single write that follows carries them. Backing out of a personal
 * target leaves a personal secret.
 */
export type SavedSecretAccessTarget =
    | Readonly<{ kind: 'shared'; entry: SavedSecretCatalogEntryV1 }>
    | Readonly<{ kind: 'personal'; secret: SavedSecret; expectedSettingsVersion: number }>;

function draftFromTarget(target: SavedSecretAccessTarget): SavedSecretGrantDraft {
    return savedSecretGrantDraftFromAudience(target.kind === 'shared' ? target.entry.audience : null);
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
    const entry = target.kind === 'shared' ? target.entry : null;
    const parsed = entry === null ? null : parseSavedSecretCatalogReferenceV1(entry.ref);
    const [draft, setDraft] = React.useState(() => draftFromTarget(target));
    const [baselineDraft, setBaselineDraft] = React.useState(draft);
    const dirty = !sameSavedSecretGrantDraft(draft, baselineDraft);
    React.useEffect(() => { props.onDirtyChange?.(dirty); }, [dirty, props.onDirtyChange]);
    const [saving, setSaving] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const operationFailed = t('secrets.catalog.operationFailed');
    /** Confirmation belongs to the revision the person reviewed before submission. */
    const targetKey = entry === null
        ? `${props.scope.serverId}:${props.scope.accountId}:personal:${target.kind === 'personal' ? target.secret.id : ''}`
        : `${props.scope.serverId}:${props.scope.accountId}:${entry.ref}:${entry.revision ?? -1}`;
    const currentTargetKey = React.useRef(targetKey);
    currentTargetKey.current = targetKey;
    /**
     * Which secret is being edited — not which version of it.
     *
     * The draft used to be reset on the fenced key above, so an ordinary
     * background catalog refresh looked like a different target and silently
     * wiped an in-progress recipient selection (and any `outcome_unknown`
     * notice). Currentness is carried by `basis` instead, exactly as the Team
     * credential editor does it: seed once, keep the draft, offer an explicit
     * reload.
     */
    const targetIdentity = entry === null
        ? `${props.scope.serverId}:${props.scope.accountId}:personal:${target.kind === 'personal' ? target.secret.id : ''}`
        : `${props.scope.serverId}:${props.scope.accountId}:${entry.ref}`;
    const currentTargetIdentity = React.useRef(targetIdentity);
    currentTargetIdentity.current = targetIdentity;
    const targetMounted = React.useRef(false);
    /** The revision this draft was seeded from; the save is fenced on it. */
    const [basis, setBasis] = React.useState<number | null>(() => entry?.revision ?? null);
    const movedUnderEditor = entry !== null && basis !== null && entry.revision !== basis;
    const ownsEncryptedResource = entry !== null
        && entry.relationship === 'owner'
        && entry.encryptionMode === 'e2ee'
        && parsed?.kind === 'shared_resource';
    const readiness = useSavedSecretRecipientReadiness({
        scope: props.scope,
        resourceId: ownsEncryptedResource && parsed?.kind === 'shared_resource' ? parsed.id : null,
        revision: entry?.revision ?? null,
    });
    const [finishingSharing, setFinishingSharing] = React.useState(false);
    const [scopeRead, setScopeRead] = React.useState<Readonly<{
        targetKey: string; scopes: readonly SavedSecretGrantAutomationScopeV1[];
    }> | null>(null);
    const hasSharedAudience = entry?.audience !== null && entry?.audience !== undefined
        && (entry.audience.teams.length > 0 || entry.audience.accounts.length > 0 || entry.audience.groups.length > 0);
    const scopeResourceId = hasSharedAudience && parsed?.kind === 'shared_resource' ? parsed.id : null;
    const { serverId, accountId } = props.scope;
    const scopedRef = entry?.ref;
    React.useEffect(() => {
        if (scopeResourceId === null || scopedRef === undefined) return;
        const abort = new AbortController();
        // Request this metadata only while the resource's sharing editor is open.
        void withProfileAccount({ serverId, accountId }, abort.signal, context =>
            readSavedSecretCatalogMetadataInContext(context, abort.signal, { automationScopesResourceId: scopeResourceId }))
            .then(result => {
                if (abort.signal.aborted || !result.ok) return;
                const current = result.resources.find(row => 'ref' in row && row.ref === scopedRef);
                if (current && 'automationScopes' in current && current.automationScopes) {
                    setScopeRead({ targetKey, scopes: current.automationScopes });
                }
            }, () => {
                // Older Homes do not accept this projection. There is no scope toggle on those Homes.
            });
        return () => abort.abort();
    }, [accountId, scopeResourceId, scopedRef, serverId, targetKey]);
    const automationScopes = scopeRead?.targetKey === targetKey ? scopeRead.scopes : [];
    const scopePrincipals = automationScopes.length > 0 ? savedSecretAudiencePresentations(entry?.audience, accountId, null) : null;

    React.useEffect(() => {
        targetMounted.current = true;
        return () => { targetMounted.current = false; };
    }, [targetIdentity]);

    React.useEffect(() => {
        const nextDraft = draftFromTarget(props.target);
        setDraft(nextDraft);
        setBaselineDraft(nextDraft);
        setBasis(props.target.kind === 'shared' ? props.target.entry.revision : null);
        setSaving(false);
        setFailure(null);
    }, [targetIdentity]);

    if (entry !== null && (parsed?.kind !== 'shared_resource' || entry.revision === null || entry.encryptionMode === null)) {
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
        const requestedTargetKey = targetKey;
        const currentGrantCount = (entry?.audience?.accounts.length ?? 0)
            + (entry?.audience?.teams.length ?? 0)
            + (entry?.audience?.groups.length ?? 0);
        const nextGrantCount = draft.length;
        setSaving(true);
        setFailure(null);
        try {
        // Sharing a personal secret is itself the first
        // disclosure, so it is confirmed exactly like the first
        // external grant on an already-shared one.
        if ((currentGrantCount === 0 && nextGrantCount > 0) || target.kind === 'personal') {
            // Open the selected content at the disclosure boundary; the catalog's storage
            // descriptor is presentation metadata and cannot decide what will be shared.
            const referenceDisclosure = entry
                ? await withProfileAccount(props.scope, undefined, context => readSavedSecretContentsInContext(context,
                    [entry.ref], undefined, { expectedRevision: basis ?? entry.revision!, requireManage: true,
                        isCurrent: () => currentTargetKey.current === requestedTargetKey }))
                : null;
            if (referenceDisclosure && !referenceDisclosure.ok) { setFailure(operationFailed); return; }
            const content = referenceDisclosure?.ok ? referenceDisclosure.contents.get(entry!.ref)?.content : undefined;
            const source = content?.v === 2 && content.source.kind === 'external' ? content.source : undefined;
            const target = t('secrets.catalog.shareDisclosureTargetCount', { count: nextGrantCount });
            const confirmed = await Modal.confirm(
                t('secrets.catalog.shareDisclosureTitle'),
                savedSecretShareDisclosureMessage(source, entry?.storage?.kind === 'external' ? entry.storage.providerLabel : undefined),
                {
                    cancelText: t('common.cancel'),
                    confirmText: t('secrets.catalog.shareDisclosureConfirm', { target }),
                },
            );
            if (!confirmed || currentTargetKey.current !== requestedTargetKey) return;
        }
        const encryption = getSyncSingleton().encryption;
        const announceSavedAudience = () => announceShareGrantRemovals(
            Object.values(savedSecretAudiencePresentations(entry?.audience, props.scope.accountId, null)), draft);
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
        // One write either way: the personal target becomes a
        // shared resource carrying these grants, and the shared
        // one replaces its audience under its own revision fence.
        const result = target.kind === 'personal'
            ? await promotePersonalSavedSecretResource({
                scope: props.scope,
                expectedSettingsVersion: target.expectedSettingsVersion,
                secret: target.secret,
                ...savedSecretGrantInputs(draft),
                onApprovalSucceeded: finishApproved,
                onApprovalFailed,
            })
            : await setSavedSecretResourceGrants({
                scope: props.scope,
                resourceId: parsed!.id,
                expectedRevision: basis ?? entry!.revision!,
                encryptionMode: entry!.encryptionMode!,
                ...savedSecretGrantInputs(draft),
                decryptDataKeyEnvelope: (value) => encryption
                    ? encryption.decryptEncryptionKey(value, props.scope)
                    : Promise.resolve(null),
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

    const changeAutomationScope = async (automationScope: SavedSecretGrantAutomationScopeV1) => {
        if (entry?.revision == null || scopeResourceId === null
            || saving || props.approvalPending || dirty || movedUnderEditor) return;
        setSaving(true);
        setFailure(null);
        const finish = async () => {
            if (!targetMounted.current || currentTargetKey.current !== targetKey) return;
            const key = sessionAccessSubjectKey(automationScope.grant);
            setScopeRead(current => current?.targetKey === targetKey
                ? { ...current, scopes: current.scopes.map(item => sessionAccessSubjectKey(item.grant) === key ? automationScope : item) }
                : current);
            await props.onSaved();
        };
        try {
            const result = await setSavedSecretResourceGrants({
                scope: props.scope, resourceId: scopeResourceId, expectedRevision: entry.revision, automationScope,
                onApprovalSucceeded: finish,
            });
            if (!targetMounted.current || currentTargetKey.current !== targetKey) return;
            if (result.ok) await finish();
            else setFailure(resolveActionExecutionErrorMessage(result.failure, operationFailed));
        } catch (cause) {
            if (!targetMounted.current || currentTargetKey.current !== targetKey) return;
            if (isTeamActionApprovalPendingError(cause)) props.requestApproval?.(cause.registration);
            else setFailure(resolveActionExecutionErrorMessage(cause, operationFailed));
        } finally {
            if (targetMounted.current && currentTargetKey.current === targetKey) setSaving(false);
        }
    };

    const finishSharing = async (revision: number) => {
        if (!parsed || parsed.kind !== 'shared_resource') return;
        setFinishingSharing(true);
        try {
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
    // write. Nothing is shared until Save (or Share, for a still-personal secret) is pressed.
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
            <SavedSecretShareSheet
                scope={props.scope}
                draft={draft}
                onChange={setDraft}
                disabled={saving || props.approvalPending}
                retainedAudience={entry?.audience ?? undefined}
            />

            {automationScopes.map(({ grant, allowed }) => {
                const key = sessionAccessSubjectKey(grant);
                const principal = scopePrincipals?.[key];
                if (!principal) return null;
                return <Item key={key} title={t('secrets.catalog.allowTeamAutomations')} subtitle={principal.displayName}
                    rightElement={<Switch testID={`saved-secret-automation-scope-${key}`} value={allowed}
                        onValueChange={(next) => { void changeAutomationScope({ grant, allowed: next }); }}
                        disabled={saving || dirty || movedUnderEditor || props.approvalPending} />} />;
            })}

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
                                        disabled={busy}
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
                    title={target.kind === 'personal' ? t('secretsSettings.share') : t('common.save')}
                    loading={saving || props.approvalPending}
                    disabled={!dirty || saving || props.approvalPending || movedUnderEditor}
                    onPress={() => { void save(); }}
                />
                {movedUnderEditor && entry !== null ? (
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
