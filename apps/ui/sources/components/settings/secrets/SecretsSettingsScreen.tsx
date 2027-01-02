import * as React from 'react';
import type { SavedSecretUnreadableImportV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { useLocalSearchParams, useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useFocusEffect } from '@/components/appShell/workspace/destinationRoute';
import { formatSavedSecretCatalogReferenceV1, parseSavedSecretCatalogReferenceV1, type SavedSecretCatalogCorruptEntryV1, type SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

import { SavedSecretAccessEditor } from '@/components/secrets/SavedSecretAccessEditor';
import { SavedSecretCreateEditor } from '@/components/secrets/SavedSecretCreateEditor';
import { isSavedSecretVaultExportCandidate, presentSavedSecretVaultExportSheet } from '@/components/secrets/vault/SavedSecretVaultExportSheet';
import { useSavedSecretSources } from '@/components/secrets/vault/useSavedSecretSources';
import { SecretsSettingsPage } from '@/components/settings/secrets/SecretsSettingsPage';
import { reviewManagedResourceRemoval } from '@/components/settings/machines/managed/reviewManagedResourceRemoval';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';
import { SavedSecretAutomationScopeSharing } from '@/components/secrets/SavedSecretAutomationScopeSharing';
import { alertSavedSecretDeleteRefusal, alertSavedSecretOperationFailure } from '@/components/secrets/savedSecretFailureAlerts';
import { buildCredentialsSecretRoute } from '@/components/settings/connectedServices/collection/connectedServicesCollectionRoutes';
import { Modal } from '@/modal';
import { joinList } from '@/utils/text/joinList';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { readKnownServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import {
    deleteSavedSecretResource,
    projectSavedSecretResourceOperationError,
    repairCustodiedSavedSecretResourceEnvelopesBestEffort,
    type SavedSecretResourceDeleteResult,
    type SavedSecretResourceUpdateResult,
} from '@/sync/ops/settings/savedSecretResourceOperations';
import type { SavedSecretDeletionFacts } from '@/sync/ops/settings/savedSecretDeletion';
import type { SavedSecret } from '@/sync/domains/settings/savedSecretTypes';
import { deleteUnreadableOlderSecret } from '@/sync/ops/settings/savedSecretDeletion';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';

/**
 * Settings → Secrets: owns the catalog, the shared-secret mutations and their approval continuation,
 * and renders them as one page ({@link SecretsSettingsPage}).
 */
export const SecretsSettingsScreen = React.memo(function SecretsSettingsScreen() {
    const router = useRouter();
    const navigation = useNavigation();
    const params = useLocalSearchParams<{ secret?: string; add?: string; serverId?: string; sharedWithTeamId?: string }>();
    const homeId = typeof params.serverId === 'string' ? params.serverId.trim() || null : null;
    const sharedWithTeamId = typeof params.sharedWithTeamId === 'string' ? params.sharedWithTeamId.trim() || null : null;
    const activeScope = useAccountSettingsScope();
    const { binding } = useServerCredentialAccountScopeBinding(homeId);
    const scope = homeId ? binding?.scope ?? null : activeScope;
    const captureMutationLifetime = React.useCallback(() => {
        const lifetime = homeId ? binding : captureActiveServerAccountScopeLifetime();
        return lifetime && scope && areServerAccountScopesEqual(lifetime.scope, scope) && lifetime.isCurrent()
            ? lifetime : null;
    }, [binding, homeId, scope]);
    const catalog = useSavedSecretCatalog({ scope });
    const scopeKey = scope ? `${scope.serverId}:${scope.accountId}` : null;
    const currentScopeKey = React.useRef(scopeKey);
    currentScopeKey.current = scopeKey;
    const [creating, setCreating] = React.useState(false);
    const [editorDirty, setEditorDirty] = React.useState(false);
    const editorDirtyRef = React.useRef(false);
    const updateEditorDirty = React.useCallback((dirty: boolean) => {
        editorDirtyRef.current = dirty;
        setEditorDirty(dirty);
    }, []);
    const [sharedMutationPending, setSharedMutationPending] = React.useState(false);
    const [accessSelection, setAccessSelection] = React.useState<Readonly<{ scopeKey: string; ref: string }> | null>(null);
    const clearEditors = React.useCallback(() => {
        // A successful create navigates before React commits the editor closure.
        editorDirtyRef.current = false;
        setAccessSelection(null);
        setCreating(false);
        setEditorDirty(false);
    }, []);
    useUnsavedDraftNavigationGuard({
        navigation,
        isDirty: editorDirty,
        isDirtyRef: editorDirtyRef,
        onDiscard: clearEditors,
        tag: 'SecretsSettingsScreen.beforeRemove',
    });
    const selectEditor = (select: () => void) => {
        void runGuardedNavigation(() => {
            clearEditors();
            select();
        });
    };
    // Credentials' rail and Secrets section select a secret (`secret`) or open the new-secret draft (`add`).
    const selectedRef = typeof params.secret === 'string' && params.secret.length > 0 ? params.secret : null;
    const selectedRefNow = React.useRef(selectedRef);
    selectedRefNow.current = selectedRef;
    const addParam = params.add === '1';
    const cancelAdd = () => selectEditor(() => {
        if (!addParam) return;
        if (router.canGoBack()) router.back();
        else router.replace(buildCredentialsSecretRoute({ serverId: homeId ?? undefined }) as never);
    });
    const accessEntry = accessSelection === null || accessSelection.scopeKey !== scopeKey
        ? null
        : catalog.entries.find((entry) => entry.ref === accessSelection.ref) ?? null;
    const approval = useActionApprovalContinuation({
        scopeKey: scopeKey ?? 'unbound:saved-secrets',
        serverId: scope?.serverId ?? '',
        onExecuted: () => { void catalog.reload().catch(() => undefined); },
    });
    const approvalId = approval.approvalId;
    // A conversion is offered only in a direction that can succeed. Into
    // Plain, the Home's storage policy must admit Plain content (plan 10.08
    // §10.5 "subject to Home policy"); into E2EE, this Account must hold the
    // content key that seals the owner's envelope.
    const plaintextStorageEnabled = useFeatureEnabled('encryption.plaintextStorage', {
        scopeKind: 'spawn',
        serverId: scope?.serverId,
    });
    const accountHoldsContentKey = getSyncSingleton().encryption !== null;

    React.useEffect(() => {
        clearEditors();
        setSharedMutationPending(false);
    }, [clearEditors, scopeKey]);

    // Recipients this Account custodies can be waiting on an envelope no
    // mutation is coming to write: they became E2EE-ready, or rotated their
    // content key, after the last grant change. Opening Saved Secrets is the
    // moment the custodian is present to close that, so prepare what is owed
    // here. Nothing is mutated and nothing is shown: the sweep either has
    // work and does it, or asks the census once and stops.
    // Leaving Saved Secrets stops the sweep: the custodian is no longer present for it.
    useFocusEffect(React.useCallback(() => {
        const encryption = getSyncSingleton().encryption;
        if (!scope || !encryption || !catalog.sharedEnabled) return;
        const presence = new AbortController();
        void repairCustodiedSavedSecretResourceEnvelopesBestEffort({
            scope,
            encryption,
            signal: presence.signal,
        }).catch(() => undefined);
        return () => presence.abort();
    }, [catalog.sharedEnabled, scope]));

    const updateResource = React.useCallback(async (
        entry: SavedSecretCatalogEntryV1,
        update: Pick<Parameters<typeof catalog.updateResource>[0], 'nextName' | 'nextValue' | 'nextSource' | 'toMode'>,
    ) => {
        const parsed = parseSavedSecretCatalogReferenceV1(entry.ref);
        if (!scope || parsed?.kind !== 'shared_resource' || entry.revision === null) return;
        if (sharedMutationPending || approval.approvalPending) return;
        const lifetime = captureMutationLifetime();
        if (!lifetime) return;
        const requestedScopeKey = scopeKey;
        const isCurrent = () => lifetime.isCurrent() && currentScopeKey.current === requestedScopeKey;
        setSharedMutationPending(true);
        try {
        let toMode = update.toMode;
        if (!toMode && update.nextValue !== undefined && entry.encryptionMode === 'plain') {
            const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
            try {
                if (await account.resolveAccountMode() === 'e2ee') {
                    // No default: the Home can't be asked whether the person let it use the key before.
                    if (!plaintextStorageEnabled) {
                        if (await Modal.confirm(t('secretsSettings.storageTitle'), t('secretsSettings.encryptOnSaveDescription'),
                            { cancelText: t('common.cancel'), confirmText: t('secretsSettings.encryptStorage') })) toMode = 'e2ee';
                    } else await Modal.alertAsync(t('secretsSettings.storageTitle'), t('secretsSettings.editStorageDescription'), [
                        { text: t('secretsSettings.keepHomeManaged'), onPress: () => { toMode = 'plain'; } },
                        { text: t('secretsSettings.encryptStorage'), onPress: () => { toMode = 'e2ee'; } },
                        { text: t('common.cancel'), style: 'cancel' },
                    ]);
                    if (!toMode) {
                        if (currentScopeKey.current === requestedScopeKey) setSharedMutationPending(false);
                        return;
                    }
                    account.assertCurrent();
                }
            } finally {
                account.dispose();
            }
            if (!isCurrent()) return;
        }
        // A recipient without a key can't use the changed secret: show the person who, where they can finish sharing.
        const showUpdateResult = (settled: Pick<Extract<SavedSecretResourceUpdateResult, { ok: true }>, 'preparation'>) => {
            if (settled.preparation && requestedScopeKey && !editorDirtyRef.current) {
                setAccessSelection({ scopeKey: requestedScopeKey, ref: entry.ref });
            }
            if (update.toMode === 'e2ee' && entry.encryptionMode === 'plain') {
                Modal.alert(t('secretsSettings.storageTitle'), t('secrets.catalog.encryptedRotationAdvice'));
            }
        };
        const finish: NonNullable<Parameters<typeof catalog.updateResource>[0]['onApprovalSucceeded']> = async (value) => {
            if (!isCurrent()) return;
            setSharedMutationPending(false);
            showUpdateResult(value);
        };
        const request: Parameters<typeof catalog.updateResource>[0] = {
            resourceId: parsed.id,
            expectedRevision: entry.revision,
            ...update,
            ...(toMode ? { toMode } : {}),
            onApprovalSucceeded: finish,
            onApprovalFailed: (_code, result) => { void settleResult(result); },
        };
        const settleResult = async (result: SavedSecretResourceUpdateResult) => {
            if (!isCurrent()) return;
            setSharedMutationPending(false);
            // Replace refused because backups still use this value: the owner-approved re-key, inside this same Replace.
            if (!result.ok && result.reason === 'backup_rekey_required' && update.nextValue !== undefined) {
                const { reviewSavedSecretBackupRekey } = await import('./SavedSecretBackupRekey');
                if (!isCurrent()) return;
                const replaced = await reviewSavedSecretBackupRekey({
                    lifetime, secretName: entry.name ?? t('secrets.catalog.unavailableName'), value: update.nextValue,
                    details: result.details, failure: result.failure?.actionFailure,
                    retryReplace: async () => catalog.updateResource(request),
                });
                return replaced || undefined;
            }
            if (!result.ok) {
                if (result.reason === 'outcome_unknown') await catalog.reload().catch(() => {});
                alertSavedSecretOperationFailure(result.reason, 'failure' in result ? result.failure : undefined);
                return;
            }
            showUpdateResult(result);
            return true;
        };
        return await settleResult(await catalog.updateResource(request));
        } catch (cause) {
            if (!isCurrent()) return;
            if (isTeamActionApprovalPendingError(cause)) {
                approval.requestApproval(cause.registration);
                return true;
            }
            setSharedMutationPending(false);
            const result = projectSavedSecretResourceOperationError(cause);
            alertSavedSecretOperationFailure(result.reason, result.failure);
        }
    }, [approval, captureMutationLifetime, catalog, plaintextStorageEnabled, scope, scopeKey, sharedMutationPending]);

    const renameShared = React.useCallback(async (entry: SavedSecretCatalogEntryV1, nextName: string) => {
        const normalized = nextName.trim();
        if (!normalized) return;
        if (normalized === entry.name) return true;
        return updateResource(entry, { nextName: normalized });
    }, [updateResource]);

    const rotateShared = React.useCallback(async (entry: SavedSecretCatalogEntryV1, nextValue: string) => {
        if (nextValue.length === 0) return;
        return updateResource(entry, { nextValue });
    }, [updateResource]);

    // Changing where a shared secret is kept is an explicit owner intent on the
    // same resource, carried by the one update flow rather than by a second
    // write path. Handing an end-to-end encrypted value to the Home lowers its
    // trust level, so that direction is confirmed first; raising protection is
    // not a disclosure and asks nothing.
    const convertSharedMode = React.useCallback(async (
        entry: SavedSecretCatalogEntryV1,
        toMode: 'plain' | 'e2ee',
    ) => {
        if (entry.encryptionMode === null || entry.encryptionMode === toMode) return;
        if (toMode === 'plain') {
            const snapshot = scope ? readKnownServerFeaturesSnapshot({ serverId: scope.serverId }) : null;
            const custody = snapshot?.status === 'ready' ? snapshot.features.capabilities.encryption.plainAccountCredentialsAtRest : undefined;
            const description = custody === 'server_sealed'
                ? t('secrets.catalog.convertToPlainBodyServerSealed')
                : custody === 'none'
                    ? t('secrets.catalog.convertToPlainBodyUnencrypted')
                    : t('secrets.catalog.convertToPlainBody');
            const confirmed = await Modal.confirm(
                t('secrets.catalog.convertToPlainTitle'),
                description,
                {
                    cancelText: t('common.cancel'),
                    confirmText: t('secrets.catalog.convertToPlainConfirm'),
                },
            );
            if (!confirmed) return;
        }
        await updateResource(entry, { toMode });
    }, [scope, updateResource]);

    const removeSharedResource = React.useCallback(async (resourceId: string, expectedRevision: number, confirmation: Readonly<{
        /** The secret's name, or null when the Home cannot read it. */
        name: string | null;
        shared: boolean;
        external?: boolean;
    }>) => {
        if (!scope) return;
        if (sharedMutationPending || approval.approvalPending) return;
        const lifetime = captureMutationLifetime();
        if (!lifetime) return;
        const requestedScopeKey = scopeKey;
        const isCurrent = () => lifetime.isCurrent() && currentScopeKey.current === requestedScopeKey;
        if (!isCurrent()) return;
        setSharedMutationPending(true);
        const handleFailure = (cause: unknown) => {
            if (!isCurrent()) return;
            if (isTeamActionApprovalPendingError(cause)) {
                approval.requestApproval(cause.registration);
                return;
            }
            setSharedMutationPending(false);
            const result = projectSavedSecretResourceOperationError(cause);
            alertSavedSecretOperationFailure(result.reason, result.failure);
        };
        try {
            const operation = {
                scope, resourceId, expectedRevision,
                // The deletion owner combines census warnings with the ordinary Action confirmation.
                confirmDeletion: ({ warning, cloudRunsPresets, brokerWithdrawalUnavailable, allowedForDeployments }: SavedSecretDeletionFacts) => Modal.confirm(
                    t('secretsSettings.deleteConfirmTitle', { name: confirmation.name ?? t('secrets.catalog.unavailableName') }),
                    [...(cloudRunsPresets.length ? [t('secretsSettings.deleteStopsCloudRuns', { presets: joinList(cloudRunsPresets.map(preset => preset.name)) })] : []),
                        ...(allowedForDeployments ? [t('secretsSettings.deleteStopsAppUpdates')] : []),
                        warning ? t('secretsSettings.deleteUnreadableReferencesBody', { count: warning.count })
                        // The one destructive wording; a shared Secret also says who else loses it, which the page note told before.
                        : confirmation.shared ? t('secretsSettings.deleteNoteShared') : t('approvals.irreversibleNote'),
                        ...(brokerWithdrawalUnavailable ? [t('secretsSettings.deleteBrokerWithdrawalUnavailable')] : []),
                        ...(confirmation.external ? [t('secretsSettings.deleteVaultItemStays')] : [])].join('\n\n'),
                    { cancelText: t('common.cancel'), confirmText: t('common.delete'), destructive: true },
                ),
                onApprovalSucceeded: () => {
                    if (!isCurrent()) return;
                    setSharedMutationPending(false);
                },
                onApprovalFailed: (_code: string, result: Exclude<SavedSecretResourceDeleteResult, Readonly<{ ok: true }>>) => {
                    void settleResult(result);
                },
            } as const;
            // Immediate replies and Inbox-executed refusals carry the same
            // owner-decoded result, and retain the original operation operands.
            const settleResult = async (initialResult: SavedSecretResourceDeleteResult) => {
                try {
                    let result = initialResult;
                    while (!result.ok && result.reason === 'managed_resources_review_required') {
                        if (!isCurrent()) return;
                        const dispositions = await reviewManagedResourceRemoval(result.resources, undefined, { accountId: scope?.accountId });
                        if (!isCurrent()) return;
                        if (!dispositions) {
                            setSharedMutationPending(false);
                            return;
                        }
                        result = await deleteSavedSecretResource({ ...operation, managedResourceDispositions: dispositions });
                    }
                    if (!isCurrent()) return;
                    setSharedMutationPending(false);
                    if (!result.ok) {
                        if (result.reason === 'outcome_unknown') await catalog.reload().catch(() => {});
                        alertSavedSecretDeleteRefusal(result);
                    } else if (selectedRefNow.current === formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId })) {
                        // Its page has nothing left to show: back to the person's secrets.
                        router.setParams({ secret: undefined });
                    }
                } catch (cause) {
                    handleFailure(cause);
                }
            };
            await settleResult(await deleteSavedSecretResource(operation));
        } catch (cause) {
            handleFailure(cause);
        }
    }, [approval, captureMutationLifetime, catalog, router, scope, scopeKey, sharedMutationPending]);

    const removeShared = React.useCallback(async (entry: SavedSecretCatalogEntryV1) => {
        const parsed = parseSavedSecretCatalogReferenceV1(entry.ref);
        if (parsed?.kind !== 'shared_resource' || entry.revision === null) return;
        const audience = entry.audience;
        await removeSharedResource(parsed.id, entry.revision, { name: entry.name, external: entry.storage?.kind === 'external',
            shared: Boolean(audience && audience.accounts.length + audience.teams.length + audience.groups.length > 0) });
    }, [removeSharedResource]);

    const removeCorruptShared = React.useCallback(async (
        entry: Extract<SavedSecretCatalogCorruptEntryV1, { relationship: 'owner' }>,
    ) => {
        await removeSharedResource(entry.repair.resourceId, entry.repair.expectedRevision, { name: null, shared: false });
    }, [removeSharedResource]);

    const removeUnreadableOlder = React.useCallback(async (secret: SavedSecretUnreadableImportV1) => {
        if (!scope || !await Modal.confirm(t('secretsSettings.deleteConfirmTitle', { name: secret.name }), t('approvals.irreversibleNote'),
            { cancelText: t('common.cancel'), confirmText: t('common.delete'), destructive: true })) return;
        try { await deleteUnreadableOlderSecret(scope, secret); }
        catch (error) { Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('secrets.catalog.operationFailed'))); }
    }, [scope]);

    // A secret opens as its own page, the same route the Credentials rail selects.
    const openSecret = React.useCallback((ref: string) => {
        router.push(buildCredentialsSecretRoute({ ref, serverId: homeId ?? undefined }) as never);
    }, [homeId, router]);

    const openApproval = approvalId && scope ? () => router.pushRetainingCurrent(
        `/inbox/approvals/${encodeURIComponent(approvalId)}?serverId=${encodeURIComponent(scope.serverId)}`,
    ) : undefined;

    // The selected resource owns the share draft and its revision.
    const accessEditor = (() => {
        if (!catalog.sharedEnabled || !scope) return null;
        if (accessEntry) {
            return {
                key: accessEntry.ref,
                element: (
                    <SavedSecretAccessEditor
                        key={`${scope.serverId}:${scope.accountId}:${accessEntry.ref}`}
                        target={{ kind: 'shared', entry: accessEntry }}
                        scope={scope}
                        onClose={clearEditors}
                        onDirtyChange={updateEditorDirty}
                        onSaved={catalog.reload}
                        onMakeHomeManaged={plaintextStorageEnabled && accessEntry.capabilities.rotate
                            ? () => { void convertSharedMode(accessEntry, 'plain'); }
                            : undefined}
                        approvalPending={approval.approvalPending}
                        approvalId={approvalId}
                        requestApproval={approval.requestApproval}
                        onOpenApproval={openApproval}
                    />
                ),
            };
        }
        return null;
    })();

    // Every source that lists and stores can take a private value: the secret offers to move there.
    const vaultSources = useSavedSecretSources(scope, catalog.personalMutationsAvailable);
    const moveToVault = scope && catalog.personalMutationsAvailable ? vaultSources.filter(source => source.capabilities?.list && source.capabilities.store).map(source => ({
        sourceKey: source.key,
        label: t('secretsSettings.exportAction', { provider: source.title }),
        onMove: (entry: SavedSecretCatalogEntryV1) => presentSavedSecretVaultExportSheet({
            scope, source, initialRef: entry.ref,
            candidates: catalog.entries.filter(isSavedSecretVaultExportCandidate),
            exportResources: catalog.exportResourcesToVault, requestApproval: approval.requestApproval,
            onSettled: () => { void catalog.reload().catch(() => undefined); },
        }),
    })) : undefined;

    const createEditor = (creating || (addParam && scope)) ? (
        <SavedSecretCreateEditor
            scope={scope}
            enableSourceConnectionTest
            onCreatePersonal={catalog.personalMutations.create}
            onLinkVault={catalog.personalMutationsAvailable ? catalog.linkVaultItems : undefined}
            sharedAvailable={catalog.sharedEnabled}
            approvalPending={approval.approvalPending}
            approvalId={approvalId}
            requestApproval={approval.requestApproval}
            onOpenApproval={openApproval}
            onCancel={cancelAdd}
            onDirtyChange={updateEditorDirty}
            onCreated={async (ref, storage) => {
                clearEditors();
                if (!scope) return;
                // A new secret opens as its page; a shared one opens on who can use it, as sharing is why it
                // was created.
                if (storage !== 'personal') setAccessSelection({ scopeKey: `${scope.serverId}:${scope.accountId}`, ref });
                if (addParam) router.replace(buildCredentialsSecretRoute({ ref, serverId: homeId ?? undefined }) as never);
                else openSecret(ref);
            }}
        />
    ) : null;

    return (
        <SecretsSettingsPage
            key={scopeKey}
            scope={scope}
            vaultSources={vaultSources}
            onBeginEdit={clearEditors}
            // Every current secret is a resource. Keep its storage and access
            // controls; the catalog routes private edits to the personal Action.
            personalSecrets={EMPTY_PERSONAL_SECRETS}
            renderTeamAutomationSharing={scope && sharedWithTeamId ? entry => entry.relationship === 'recipient' ? (
                <SavedSecretAutomationScopeSharing key={JSON.stringify([sharedWithTeamId, entry.ref, entry.revision])}
                    scope={scope} entry={entry} sharedWithTeamId={sharedWithTeamId}
                    disabled={sharedMutationPending || approval.approvalPending}
                    onSaved={catalog.reload} requestApproval={approval.requestApproval} />
            ) : null : undefined}
            sharedEntries={catalog.entries}
            corruptEntries={catalog.corruptEntries}
            resolveSharedReference={catalog.resolveReference}
            sharedCatalogStatus={catalog.status}
            sharedCatalogError={catalog.errorCause}
            unreadableOlderSecrets={catalog.unreadableOlderSecrets}
            onDeleteUnreadableOlder={removeUnreadableOlder}
                sharedCatalogStale={catalog.status === 'error' || (catalog.status === 'ready' && catalog.stale)}
            onRetrySharedCatalog={catalog.sharedEnabled || catalog.collisionMigrationStatus === 'failed'
                ? () => { void catalog.reload().catch(() => {}); }
                : undefined}
            onRenamePersonal={catalog.personalMutations.rename}
            onRotatePersonal={catalog.personalMutations.rotate}
            onDeletePersonal={catalog.personalMutations.delete}
            sharedMutationsDisabled={sharedMutationPending || approval.approvalPending}
            approvalId={catalog.sharedEnabled ? approvalId : null}
            onOpenApproval={catalog.sharedEnabled ? openApproval : undefined}
            onRenameShared={catalog.sharedEnabled ? renameShared : undefined}
            onRotateShared={catalog.sharedEnabled ? rotateShared : undefined}
            onRelinkShared={catalog.sharedEnabled ? (entry, nextSource) => updateResource(entry, { nextSource }) : undefined}
            onVaultApprovalPending={approval.requestApproval}
            onMakeSharedHomeManaged={catalog.sharedEnabled && plaintextStorageEnabled
                ? (entry) => { void convertSharedMode(entry, 'plain'); }
                : undefined}
            onEncryptShared={catalog.sharedEnabled && accountHoldsContentKey
                ? (entry) => { void convertSharedMode(entry, 'e2ee'); }
                : undefined}
            onManageAccessShared={catalog.sharedEnabled && scopeKey
                ? (entry) => selectEditor(() => setAccessSelection({ scopeKey, ref: entry.ref })) : undefined}
            onDeleteShared={catalog.sharedEnabled ? removeShared : undefined}
            onDeleteCorruptShared={catalog.sharedEnabled ? removeCorruptShared : undefined}
            moveToVault={moveToVault}
            onAdd={() => selectEditor(() => {
                if (selectedRef) router.push(buildCredentialsSecretRoute({ add: true, serverId: homeId ?? undefined }) as never);
                else setCreating(true);
            })}
            onCancelAdd={cancelAdd}
            createEditor={createEditor}
            accessEditor={accessEditor}
            onOpenSecret={openSecret}
            selectedRef={selectedRef}
            onOpenUsedBy={(route) => { router.push(route as never); }}
        />
    );
});

const EMPTY_PERSONAL_SECRETS: readonly SavedSecret[] = Object.freeze([]);
