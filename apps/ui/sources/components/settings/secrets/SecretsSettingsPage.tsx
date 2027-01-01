import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SavedSecretCatalogCorruptEntryV1, SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { parseSavedSecretCatalogReferenceV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { SavedSecretExternalSourceV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { SavedSecretVaultFields, SavedSecretVaultFieldChoice, useSavedSecretVaultChoice } from '@/components/secrets/vault/SavedSecretVaultFields';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import {
    fetchAccountEncryptionMode,
    getAccountEncryptionModeCacheRevision,
    getAccountEncryptionModeScopeKey,
    subscribeAccountEncryptionModeCacheInvalidation,
} from '@/sync/api/account/apiAccountEncryptionMode';
import type { AccountSettingsSavedSecretReference } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import type { SavedSecretUnreadableImportV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { NO_UNREADABLE_OLDER_SECRETS } from '@/components/secrets/unreadableOlderSecrets';
import { savedSecretAudienceSummary, savedSecretEntryKindLabel, savedSecretLinkedStorageLabel, savedSecretOwnedRowSummary, savedSecretUsedByCopy, sharedSecretProvenanceSegments, sharedSecretRowStatus,
    sharedSecretStatusLabel } from '@/components/secrets/savedSecretRowCopy';
import { useSavedSecretUsedBy, useSavedSecretUsedBySourcesDemand } from '@/components/secrets/useSavedSecretUsedBy';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { MACHINE_PRESETS_ROUTE, machinePresetCollectionHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { providerConnectionDetailRoute } from '@/components/settings/providers/collection/providerCollectionModel';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SavedSecretReplaceButton } from '@/components/secrets/SavedSecretReplaceButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import type { SavedSecret } from '@/sync/domains/settings/savedSecretTypes';
import type { SavedSecretReferenceResolution } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import type { ScopedSnapshotStatus } from '@/sync/domains/scope/scopedSnapshotFacts';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { HomeKeyUseSection } from '@/components/secrets/HomeKeyUseSection';
import { SharedSavedSecretHistory } from '@/components/secrets/SharedSavedSecretHistory';
import { SharedSavedSecretValueItem } from '@/components/secrets/SharedSavedSecretValueItem';
import { isSavedSecretVaultExportCandidate } from '@/components/secrets/vault/SavedSecretVaultExportSheet';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { CollectionStatusGlyph, type CollectionRowStatus } from '@/components/ui/lists/collection/CollectionStatusGlyph';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import type { PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { useHappierCollectionIndexView } from '@happier-dev/plugin-ui/presentation';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import type { SavedSecretSourceOption } from '@/sync/api/account/savedSecretCatalogPresentation';
import { SavedSecretConnectionTest } from './SavedSecretConnectionTest';
import { useHomeAuditList } from '@/hooks/home/useHomePagedList';
import { HomeActivityRow } from '@/components/settings/home/governance/HomeAdministrationActivityScreen';

type CorruptOwnerEntry = Extract<SavedSecretCatalogCorruptEntryV1, { relationship: 'owner' }>;

function SavedSecretApprovalItem({ onPress }: { onPress: () => void }) {
    useCurrentUiContextLocalCommands([
        { key: 'approval.review.open', title: t('approvals.title'), invoke: onPress },
    ], { contextKey: 'saved-secret-approval' });
    return <Item
        testID="saved-secret-approval"
        icon={<Icon name="shield-check" />}
        title={t('approvals.title')}
        subtitle={t('secrets.catalog.approvalPending')}
        subtitleLines={0}
        accessibilityLiveRegion="polite"
        onPress={onPress}
    />;
}

export type SecretsSettingsPageProps = Readonly<{
    /** The Account the shared rows belong to; their person-only Reveal and history run in it. Absent: no Reveal. */
    scope?: ServerAccountScope | null;
    personalSecrets: readonly SavedSecret[];
    renderTeamAutomationSharing?: (entry: SavedSecretCatalogEntryV1) => React.ReactNode;
    sharedEntries: readonly SavedSecretCatalogEntryV1[];
    /** Settings-only repair projection: rows the Home cannot read, with the owner's delete. */
    corruptEntries: readonly SavedSecretCatalogCorruptEntryV1[];
    resolveSharedReference: (ref: string) => SavedSecretReferenceResolution;
    /** The shared catalog is showing last-known rows because a refresh failed. */
    sharedCatalogStale: boolean;
    sharedCatalogError?: import('@/sync/domains/scope/scopedSnapshotFacts').ScopedSnapshotError | null;
    /** Older secrets this Account can't open; listed by name, with their old copy untouched. */
    unreadableOlderSecrets?: readonly SavedSecretUnreadableImportV1[];
    onDeleteUnreadableOlder?: (secret: SavedSecretUnreadableImportV1) => void | Promise<void>;
    sharedCatalogStatus: ScopedSnapshotStatus;
    onRetrySharedCatalog?: () => void;

    onRenamePersonal: (secret: SavedSecret, name: string) => Promise<boolean>;
    onRotatePersonal: (secret: SavedSecret, value: string) => Promise<boolean>;
    onDeletePersonal: (secret: SavedSecret) => Promise<boolean>;
    /** Retires the screen's clean create/access editor before a name or value editor opens. */
    onBeginEdit?: () => void;

    onRenameShared?: (entry: SavedSecretCatalogEntryV1, name: string) => boolean | void | Promise<boolean | void>;
    onRotateShared?: (entry: SavedSecretCatalogEntryV1, value: string) => boolean | void | Promise<boolean | void>;
    onRelinkShared?: (entry: SavedSecretCatalogEntryV1, source: SavedSecretExternalSourceV1) => boolean | void | Promise<boolean | void>;
    onVaultApprovalPending?: (registration: ActionApprovalRegistration) => void;
    /** Converts an owned end-to-end encrypted resource to Home-managed storage; absent where not allowed. */
    onMakeSharedHomeManaged?: (entry: SavedSecretCatalogEntryV1) => void;
    /** Converts an owned Home-managed resource to end-to-end encrypted storage; absent where not allowed. */
    onEncryptShared?: (entry: SavedSecretCatalogEntryV1) => void;
    onManageAccessShared?: (entry: SavedSecretCatalogEntryV1) => void;
    /** Settles once the deletion is over: what still uses the secret is read before the question can be asked. */
    onDeleteShared?: (entry: SavedSecretCatalogEntryV1) => void | Promise<void>;
    onDeleteCorruptShared?: (entry: CorruptOwnerEntry) => void | Promise<void>;
    /** Moves a private value into a vault ("Move to 1Password"), one per source that can store. */
    moveToVault?: readonly SecretVaultMove[];
    vaultSources?: readonly SavedSecretSourceOption[];
    sharedMutationsDisabled: boolean;

    approvalId: string | null;
    onOpenApproval?: () => void;

    /** Opens the draft row at the top of the collection. */
    onAdd: () => void;
    onCancelAdd: () => void;
    /** The one create editor, rendered in the draft row while adding. */
    createEditor: React.ReactNode | null;
    /** The one secret whose recipients are being chosen, with its editor, shown inside its row. */
    accessEditor: Readonly<{ key: string; element: React.ReactNode }> | null;
    /** Opens one of your secrets as its own page (the route's `secret`), where the page is their list. */
    onOpenSecret?: (ref: string) => void;
    /** The secret the Credentials rail selected (route `secret`): the page becomes that secret's page. */
    selectedRef?: string | null;
    /** Opens what uses a secret, from its Used by section. */
    onOpenUsedBy?: (route: string) => void;
}>;

/** A secret's type; shared rows the Home cannot fully read may not carry one. */
function kindLabel(kind: SavedSecret['kind'] | null): string | null {
    return kind ? t(`secrets.catalog.kinds.${kind}`) : null;
}

/** The installed source a linked resource reads from, named by its admitted declaration; null when unknown. */
function linkedProvider(entry: SavedSecretCatalogEntryV1): string | null {
    return entry.storage?.kind === 'external' ? entry.storage.providerLabel ?? null : null;
}

export type SecretVaultMove = Readonly<{ sourceKey: string; label: string; onMove: (entry: SavedSecretCatalogEntryV1) => void }>;

/** Where the value lives: a vault-linked resource keeps only which field to read, under the Account's mode. */
function entryStorageLabel(entry: SavedSecretCatalogEntryV1): string | null {
    return savedSecretLinkedStorageLabel(entry) ?? storageLabel(entry.encryptionMode);
}

function sharedRowStatus(resolution: SavedSecretReferenceResolution, entry: SavedSecretCatalogEntryV1) {
    return resolution.displayStatus ?? resolution.status ?? entry.materialStatus;
}


function storageLabel(mode: SavedSecretCatalogEntryV1['encryptionMode']): string | null {
    if (mode === 'e2ee') return t('secretsSettings.storageE2ee');
    if (mode === 'plain') return t('secretsSettings.storagePlain');
    return null;
}

/** Observe the mode reader, without treating device-local SecretString sealing as Account E2EE. */
function usePersonalSecretStorageMode(enabled: boolean): SavedSecretCatalogEntryV1['encryptionMode'] {
    const credentials = useOptionalAuth()?.credentials ?? null;
    const snapshot = useActiveServerSnapshot(enabled && credentials !== null);
    const serverId = snapshot.serverId;
    const subscribe = React.useCallback((listener: () => void) =>
        subscribeAccountEncryptionModeCacheInvalidation(listener, serverId), [serverId]);
    const getRevision = React.useCallback(() => getAccountEncryptionModeCacheRevision(serverId), [serverId]);
    const revision = React.useSyncExternalStore(
        subscribe,
        getRevision,
        getRevision,
    );
    const scopeKey = enabled && credentials ? getAccountEncryptionModeScopeKey(credentials, snapshot) : null;
    const [read, setRead] = React.useState<Readonly<{
        scopeKey: string;
        revision: number;
        mode: 'plain' | 'e2ee';
    }> | null>(null);
    React.useEffect(() => {
        if (!scopeKey || !credentials) return;
        let retired = false;
        void fetchAccountEncryptionMode(credentials).then(
            ({ mode }) => { if (!retired) setRead({ scopeKey, revision, mode }); },
            () => { if (!retired) setRead(null); },
        );
        return () => { retired = true; };
    }, [credentials, scopeKey, revision]);
    // Withdraw old disclosures immediately on Account/Home changes or owner invalidation.
    return read && read.scopeKey === scopeKey && read.revision === revision ? read.mode : null;
}

/** The storage explanation is shared by personal and owned resource rows. */
function SecretStorageRow(props: Readonly<{
    mode: SavedSecretCatalogEntryV1['encryptionMode'];
    /** A linked resource's source: its declared name, or null while that is unknown. */
    linked?: Readonly<{ provider: string | null }>;
    action?: React.ReactNode;
}>) {
    const provider = props.linked?.provider ?? null;
    const storage = props.linked
        ? provider ? t('secretsSettings.storageLinkedTo', { provider }) : t('secretsSettings.storageLinked')
        : storageLabel(props.mode);
    if (!storage) return null;
    const linkedDescription = provider ? t('secretsSettings.storageLinkedToDescription', { provider })
        : t('secretsSettings.storageLinkedDescription');
    return <Item
        title={t('secretsSettings.storageTitle')}
        subtitle={`${storage}. ${props.linked ? linkedDescription : props.mode === 'e2ee'
            ? t('secretsSettings.storageE2eeDescription')
            : t('secretsSettings.storagePlainDescription')}`}
        subtitleLines={0}
        accessoryLayout="adaptive"
        showChevron={false}
        showDivider={false}
        rightElement={props.action}
    />;
}

/**
 * Settings → Secrets: the Account's Saved Secrets as a shallow collection. Each secret expands in
 * place to show its value (masked; a person who manages a shared secret can reveal and copy it, and
 * sees who did), where it is kept and who can use it, with the actions its capabilities allow.
 * Adding opens a draft row at the top with the one create editor; choosing recipients opens the
 * access editor inside the secret's own row.
 */
export const SecretsSettingsPage = React.memo(function SecretsSettingsPage(props: SecretsSettingsPageProps) {
    const personalStorageMode = usePersonalSecretStorageMode(true);
    const [expandedKey, setExpandedKey] = React.useState<string | null>(props.selectedRef ?? null);
    const selectedRef = props.selectedRef ?? null;
    React.useEffect(() => { if (selectedRef) setExpandedKey(selectedRef); }, [selectedRef]);
    const adding = props.createEditor !== null;
    usePublishPageCreateAction(adding ? null : { label: t('secretsSettings.add'), testID: 'saved-secret-add', onPress: props.onAdd });
    const accessKey = props.accessEditor?.key ?? null;
    const isExpanded = (key: string) => key === accessKey || key === expandedKey;
    const toggle = React.useCallback((key: string, next: boolean) => {
        void runGuardedNavigation(() => setExpandedKey((current) => (next ? key : current === key ? null : current)));
    }, []);

    const ownerShared = props.sharedEntries.filter((entry) => entry.relationship === 'owner');
    const recipientShared = props.sharedEntries.filter((entry) => entry.relationship === 'recipient');
    const ownerCorrupt = props.corruptEntries.filter((entry): entry is CorruptOwnerEntry => entry.relationship === 'owner');
    const recipientCorrupt = props.corruptEntries.filter((entry) => entry.relationship === 'recipient');
    const unreadableOlder = props.unreadableOlderSecrets ?? NO_UNREADABLE_OLDER_SECRETS;
    const yoursEmpty = props.personalSecrets.length === 0 && ownerShared.length === 0 && ownerCorrupt.length === 0
        && unreadableOlder.length === 0;
    // Your secrets are listed in the Credentials rail; this section keeps Add, its draft and what needs a repair.
    // Beside the rail the page leaves your secrets to it ('land'); where no rail stands beside it, the page is their list.
    const indexView = useHappierCollectionIndexView();
    const listsOwned = indexView === 'list';
    const yoursHasRows = adding || props.sharedCatalogStatus === 'loading' || props.personalSecrets.length > 0
        || ownerCorrupt.length > 0 || unreadableOlder.length > 0 || (listsOwned && ownerShared.length > 0) || (yoursEmpty && props.sharedCatalogStatus === 'ready');
    // How Happier keeps them is what every one of your secrets shares: said once, for the section.
    const yoursStorage = storageLabel(personalStorageMode);
    const storageDefault = `${yoursStorage}. ${personalStorageMode === 'e2ee'
        ? t('secretsSettings.storageE2eeDescription') : t('secretsSettings.storagePlainDescription')}`;
    // One page for every shared secret, yours or shared with you: its capabilities decide what it offers.
    const openEntry = selectedRef ? props.sharedEntries.find((entry) => entry.ref === selectedRef) ?? null : null;
    const visibleError = props.sharedCatalogError ?? (openEntry ? props.resolveSharedReference(openEntry.ref).errorCause : null);
    const pageNotices = (
        <>
            {props.approvalId && props.onOpenApproval ? (
                <ItemGroup>
                    <SavedSecretApprovalItem onPress={props.onOpenApproval} />
                </ItemGroup>
            ) : null}
            {(props.sharedCatalogStale || visibleError) && props.onRetrySharedCatalog ? (
                // Last-known rows stay at full strength; one quiet line says they are stale, with Retry.
                <SurfaceFreshnessLine
                    testID="saved-secret-catalog-retry"
                    reason={resolveActionExecutionErrorMessage(visibleError, t('secretsSettings.staleTitle'), { safeToRetry: true })}
                    action={{ label: t('common.retry'), testID: 'saved-secret-catalog-retry-button', onPress: props.onRetrySharedCatalog }}
                />
            ) : null}
        </>
    );

    // A selected secret is its own page (lab `crDetail-secret`, `crDetail-recip`), beside the Credentials rail.
    if (openEntry) {
        return (
            <ItemList keyboardShouldPersistTaps="handled">
                <SharedSecretPage
                    key={openEntry.ref}
                    scope={props.scope ?? null}
                    entry={openEntry}
                    status={sharedRowStatus(props.resolveSharedReference(openEntry.ref), openEntry)}
                    notices={pageNotices}
                    teamAutomationSharing={props.renderTeamAutomationSharing?.(openEntry)}
                    accessEditor={accessKey === openEntry.ref ? props.accessEditor?.element ?? null : null}
                    disabled={props.sharedMutationsDisabled}
                    onRename={props.onRenameShared}
                    onRotate={props.onRotateShared}
                    onRelink={props.onRelinkShared}
                    onVaultApprovalPending={props.onVaultApprovalPending}
                    onBeginEdit={props.onBeginEdit}
                    onMakeHomeManaged={props.onMakeSharedHomeManaged}
                    onEncrypt={props.onEncryptShared}
                    onManageAccess={props.onManageAccessShared}
                    onDelete={props.onDeleteShared}
                    onOpenUsedBy={props.onOpenUsedBy}
                    moveToVault={isSavedSecretVaultExportCandidate(openEntry) ? props.moveToVault : undefined}
                    vaultSources={props.vaultSources}
                />
            </ItemList>
        );
    }

    if (selectedRef && !props.personalSecrets.some((secret) => secret.id === selectedRef)) {
        const loading = props.sharedCatalogStatus === 'loading';
        return (
            <ItemList keyboardShouldPersistTaps="handled">
                <SurfaceStateCard
                    testID={loading ? 'saved-secret-catalog-loading' : 'saved-secret-unavailable'}
                    kind={loading ? 'loading' : 'unavailable'}
                    title={t(loading ? 'common.loading' : 'secrets.catalog.goneTitle')}
                    {...(loading ? {} : { reason: t('secrets.catalog.goneReason') })}
                    accessibilitySemantics="status"
                />
            </ItemList>
        );
    }

    return (
        <ItemList keyboardShouldPersistTaps="handled">
            <SettingsPageHeader description={t('secretsSettings.purpose')} />
            {pageNotices}

            {/* Nothing of yours only this page can hold: one state that asks for a secret, with Add as its next step. */}
            {!yoursHasRows && indexView === 'land' ? (
                <EmptyState
                    testID="saved-secret:pick"
                    layout="page"
                    iconName="key"
                    title={t('secretsSettings.pickTitle')}
                    subtitle={yoursStorage ? `${t('secretsSettings.pickDescription')} ${storageDefault}` : t('secretsSettings.pickDescription')}
                    primaryAction={{ label: t('secretsSettings.add'), testID: 'saved-secret:pick-add', shortcutCommandId: 'session.new', onPress: props.onAdd }}
                />
            ) : null}
            {yoursHasRows ? (
            <ItemGroup
                title={t('secretsSettings.yoursTitle')}
                description={yoursStorage ? `${t('secretsSettings.yoursDescription')} ${storageDefault}` : t('secretsSettings.yoursDescription')}
                actionLayout="adaptive"
                action={<AddSecretAction disabled={adding} onPress={props.onAdd} />}
            >
                {adding ? (
                    <ExpandableItem
                        testID="saved-secret-draft"
                        expanded
                        onExpandedChange={(next) => { if (!next) props.onCancelAdd(); }}
                        header={({ headerProps }) => (
                            <Item {...headerProps} title={t('secretsSettings.newSecret')} />
                        )}
                    >
                        {props.createEditor}
                    </ExpandableItem>
                ) : null}
                {props.sharedCatalogStatus === 'loading' ? (
                    <SectionContentRow>
                        <SurfaceStateCard
                            testID="saved-secret-catalog-loading"
                            kind="loading"
                            size="line"
                            title={t('common.loading')}
                            accessibilitySemantics="status"
                            action={props.onRetrySharedCatalog ? {
                                label: t('common.retry'),
                                testID: 'saved-secret-catalog-retry-button',
                                onPress: props.onRetrySharedCatalog,
                            } : undefined}
                        />
                    </SectionContentRow>
                ) : null}
                {yoursEmpty && !adding && props.sharedCatalogStatus === 'ready' ? (
                    <EmptyState
                        testID="saved-secret:empty"
                        layout="line"
                        title={t('secretsSettings.emptyTitle')}
                        subtitle={t('secretsSettings.emptyDescription')}
                    />
                ) : null}
                {props.personalSecrets.map((secret) => (
                    <PersonalSecretRow
                        key={secret.id}
                        secret={secret}
                        storageMode={personalStorageMode}
                        expanded={isExpanded(secret.id)}
                        onExpandedChange={(next) => toggle(secret.id, next)}
                        onRename={props.onRenamePersonal}
                        onRotate={props.onRotatePersonal}
                        onDelete={props.onDeletePersonal}
                        onBeginEdit={props.onBeginEdit}
                    />
                ))}
                {listsOwned ? ownerShared.map((entry) => (
                    <OwnedSecretRow
                        key={entry.ref}
                        entry={entry}
                        status={sharedRowStatus(props.resolveSharedReference(entry.ref), entry)}
                        onOpen={props.onOpenSecret}
                    />
                )) : null}
                {ownerCorrupt.map((entry, idx) => (
                    <CorruptSecretRow
                        key={`owner:${entry.repair.resourceId}`}
                        testID={`saved-secret-corrupt:owner:${idx}`}
                        relationship="owner"
                        onDelete={props.onDeleteCorruptShared ? () => props.onDeleteCorruptShared?.(entry) : undefined}
                        deleteTestID={`saved-secret-corrupt:owner:${idx}:delete`}
                        disabled={props.sharedMutationsDisabled}
                    />
                ))}
                {unreadableOlder.map(secret => (
                    <CorruptSecretRow key={`older:${secret.secretId}`} testID={`saved-secret-older-unreadable:${secret.secretId}`}
                        relationship="owner" name={secret.name} status={t('secrets.catalog.olderNotMoved')} disabled={props.sharedMutationsDisabled}
                        onDelete={props.onDeleteUnreadableOlder ? () => props.onDeleteUnreadableOlder?.(secret) : undefined} />
                ))}
            </ItemGroup>
            ) : null}

            {recipientShared.length + recipientCorrupt.length > 0 ? (
                <ItemGroup
                    title={t('secretsSettings.sharedWithYouTitle')}
                    description={t('secretsSettings.sharedWithYouDescription')}
                >
                    {recipientShared.map((entry) => (
                        <RecipientSecretRow
                            key={entry.ref}
                            entry={entry}
                            status={sharedRowStatus(props.resolveSharedReference(entry.ref), entry)}
                            onOpen={props.onOpenSecret}
                        />
                    ))}
                    {recipientCorrupt.map((_entry, idx) => (
                        <CorruptSecretRow
                            key={`recipient:${idx}`}
                            testID={`saved-secret-corrupt:recipient:${idx}`}
                            relationship="recipient"
                        />
                    ))}
                </ItemGroup>
            ) : null}
            {props.scope ? <HostedSecretUseActivity scope={props.scope} /> : null}
        </ItemList>
    );
});

function HostedSecretUseActivity({ scope }: Readonly<{ scope: ServerAccountScope }>) {
    const audit = useHomeAuditList({ scope, targetId: scope.accountId, enabled: true, lifetime: undefined });
    const rows = audit.rows.filter((event) => event.action === 'hosted_worker.secret_used');
    const now = React.useMemo(() => Date.now(), [rows[0]?.id]);
    if (rows.length === 0 && audit.status === 'ready' && !audit.failure && !audit.hasMore) return null;
    return (
        <ItemGroup title={t('homeGovernance.activity.areaSecrets')}>
            {rows.map((event) => <HomeActivityRow key={event.id} event={event} now={now} scope={scope} />)}
            {audit.failure ? <SectionButtonRow><RoundButton title={t('common.retry')} size="small" onPress={audit.reload} /></SectionButtonRow> : null}
            {audit.hasMore ? <SectionButtonRow><RoundButton testID="hosted-secret-show-older" title={t('homeGovernance.activity.showOlder')} size="small" onPress={audit.loadMore} /></SectionButtonRow> : null}
        </ItemGroup>
    );
}

function AddSecretAction(props: Readonly<{ disabled: boolean; onPress: () => void }>) {
    return (
        <SectionActionButton
            testID="saved-secret-add" shortcutCommandId="session.new"
            icon="plus"
            title={t('secretsSettings.add')}
            disabled={props.disabled}
            onPress={props.onPress}
        />
    );
}

/** The value row every secret shares: saved, never shown, replaceable when the capability allows. */
function SecretValueRow(props: Readonly<{ replaceTestID: string; onReplace?: () => void; disabled?: boolean; subtitle?: string }>) {
    return (
        <Item
            title={t('secretsSettings.valueTitle')}
            subtitle={props.subtitle ?? t('secretsSettings.valueSaved')}
            subtitleLines={0}
            showChevron={false}
            showDivider={false}
            rightElement={props.onReplace ? (
                <SavedSecretReplaceButton
                    testID={props.replaceTestID}
                    disabled={props.disabled}
                    onPress={props.onReplace}
                />
            ) : undefined}
        />
    );
}

/** Names and replacement values share this row-local input; saved values are never read into it. */
function SecretFieldEditor(props: Readonly<{
    testID: string;
    mode: 'rename' | 'rotate';
    name: string;
    disabled?: boolean;
    onSave: (value: string) => boolean | void | Promise<boolean | void>;
    onCancel: () => void;
}>) {
    const navigation = useNavigation();
    const [value, setValue] = React.useState(props.mode === 'rename' ? props.name : '');
    const [pending, setPending] = React.useState(false);
    const label = t(props.mode === 'rename' ? 'secrets.fields.name' : 'secrets.fields.value');
    useUnsavedDraftNavigationGuard({ navigation, isDirty: value !== (props.mode === 'rename' ? props.name : ''),
        onDiscard: props.onCancel, tag: 'saved-secret-field-draft' });
    return <>
        <Item title={label} showChevron={false} accessoryLayout="adaptive"
            rightElement={<FieldTextInput testID={`${props.testID}:edit-input`} accessibilityLabel={label}
                value={value} onChangeText={setValue} secureTextEntry={props.mode === 'rotate'}
                autoCapitalize="none" autoFocus editable={!pending && !props.disabled} />} />
        <SectionContentRow><SectionButtonRow>
            <RoundButton testID={`${props.testID}:edit-save`} title={t('common.save')} size="small"
                loading={pending} disabled={pending || props.disabled || !value.trim()}
                onPress={() => { void (async () => {
                    setPending(true);
                    try { if (await props.onSave(value)) { setValue(''); props.onCancel(); } }
                    finally { setPending(false); }
                })(); }} />
            <RoundButton testID={`${props.testID}:edit-cancel`} title={t('common.cancel')} size="small" display="secondary"
                disabled={pending || props.disabled} onPress={props.onCancel} />
        </SectionButtonRow></SectionContentRow>
    </>;
}

function LinkedVaultFieldEditor(props: Readonly<{
    scope: ServerAccountScope;
    source: SavedSecretSourceOption;
    disabled: boolean;
    testID: string;
    onApprovalPending?: (registration: ActionApprovalRegistration) => void;
    onSave: (source: SavedSecretExternalSourceV1) => boolean | void | Promise<boolean | void>;
    onCancel: () => void;
}>) {
    const navigation = useNavigation();
    const choice = useSavedSecretVaultChoice({ scope: props.scope, source: props.source, onApprovalPending: props.onApprovalPending });
    const [selected, setSelected] = React.useState<(typeof choice.fields)[number] | null>(null);
    const field = choice.target && selected && choice.fields.includes(selected) ? selected : null;
    useUnsavedDraftNavigationGuard({ navigation, isDirty: choice.dirty, onDiscard: props.onCancel, tag: 'saved-secret-vault-field-draft' });
    return <>
        <SavedSecretVaultFields choice={choice} provider={props.source.title} disabled={props.disabled} testID={`${props.testID}:relink-vault`} />
        <SavedSecretVaultFieldChoice fields={choice.target ? choice.fields : []} reference={field?.reference ?? ''}
            onChange={(reference) => setSelected(choice.fields.find(candidate => candidate.reference === reference) ?? null)}
            disabled={props.disabled} testID={`${props.testID}:relink-field`} />
        <SectionContentRow><SectionButtonRow>
            <RoundButton testID={`${props.testID}:relink-save`} title={t('common.save')} size="small" disabled={props.disabled || !field}
                action={async () => {
                    if (field && await props.onSave({ kind: 'external', contribution: props.source.contribution,
                        account: field.account, reference: field.reference })) props.onCancel();
                }} />
            <RoundButton testID={`${props.testID}:relink-cancel`} title={t('common.cancel')} size="small" display="secondary"
                disabled={props.disabled} onPress={props.onCancel} />
        </SectionButtonRow></SectionContentRow>
    </>;
}

/** Rare operations close the expanded row: quiet ones first, the irreversible delete at the end. */
function SecretActionsRow(props: Readonly<{ children: React.ReactNode; destructive?: React.ReactNode }>) {
    const styles = stylesheet;
    return (
        <View style={styles.actions}>
            {props.children}
            {props.destructive ? <View style={styles.destructive}>{props.destructive}</View> : null}
        </View>
    );
}

function DeleteButton(props: Readonly<{ testID: string; onDelete: () => void | Promise<unknown>; disabled?: boolean }>) {
    return (
        <RoundButton
            testID={props.testID}
            size="small"
            display="destructive"
            title={t('common.delete')}
            disabled={props.disabled}
            action={async () => props.onDelete()}
        />
    );
}

function RenameButton(props: Readonly<{ testID: string; onPress: () => void; disabled?: boolean }>) {
    return (
        <RoundButton
            testID={props.testID}
            size="small"
            display="secondary"
            title={t('common.rename')}
            disabled={props.disabled}
            onPress={props.onPress}
        />
    );
}

const PersonalSecretRow = React.memo(function PersonalSecretRow(props: Readonly<{
    secret: SavedSecret;
    storageMode: SavedSecretCatalogEntryV1['encryptionMode'];
    expanded: boolean;
    onExpandedChange: (next: boolean) => void;
    onRename: (secret: SavedSecret, name: string) => Promise<boolean>;
    onRotate: (secret: SavedSecret, value: string) => Promise<boolean>;
    onDelete: (secret: SavedSecret) => Promise<boolean>;
    onBeginEdit?: () => void;
}>) {
    const { secret } = props;
    const [editing, setEditing] = React.useState<'rename' | 'rotate' | null>(null);
    React.useEffect(() => { if (!props.expanded) setEditing(null); }, [props.expanded]);
    const beginEdit = (mode: 'rename' | 'rotate') => { void runGuardedNavigation(() => { props.onBeginEdit?.(); setEditing(mode); }); };
    return (
        <ExpandableItem
            testID={`saved-secret:${secret.id}`}
            expanded={props.expanded}
            onExpandedChange={props.onExpandedChange}
            // The header's own disclosure glyph (Item draws it from the expanded state) says the row opens.
            header={({ headerProps }) => (
                <Item
                    {...headerProps}
                    testID={`saved-secret:${secret.id}:header`}
                    title={secret.name}
                    // How it is stored and "only you" are every row's defaults, said once by the section.
                    subtitle={kindLabel(secret.kind) ?? undefined}
                />
            )}
        >
            <SecretValueRow replaceTestID={`saved-secret:${secret.id}:replace`} onReplace={() => beginEdit('rotate')} />
            {editing ? <SecretFieldEditor key={editing} testID={`saved-secret:${secret.id}`} mode={editing} name={secret.name}
                onSave={(value) => editing === 'rename' ? props.onRename(secret, value) : props.onRotate(secret, value)}
                onCancel={() => setEditing(null)} /> : null}
            <SecretStorageRow mode={props.storageMode} />
            <SecretActionsRow
                destructive={<DeleteButton testID={`saved-secret:${secret.id}:delete`} onDelete={() => props.onDelete(secret)} />}
            >
                <RenameButton testID={`saved-secret:${secret.id}:rename`} onPress={() => beginEdit('rename')} />
            </SecretActionsRow>
        </ExpandableItem>
    );
});

/** One of your secrets where the page is their list (no rail beside it): the rail's row copy, opening its page. */
const OwnedSecretRow = React.memo(function OwnedSecretRow(props: Readonly<{
    entry: SavedSecretCatalogEntryV1;
    status: SavedSecretCatalogEntryV1['materialStatus'];
    onOpen?: (ref: string) => void;
}>) {
    const { entry, status, onOpen } = props;
    const name = entry.name ?? t('secrets.catalog.unavailableName');
    const summary = savedSecretOwnedRowSummary(entry);
    return (
        <Item
            testID={`saved-secret:${entry.ref}:header`}
            title={name}
            subtitle={summary || undefined}
            rightElement={secretStatusGlyph(entry.ref, sharedSecretRowStatus(status), sharedSecretStatusLabel(status))}
            keepChevronWithRightElement
            accessibilityLabel={[name, t('secrets.catalog.relationship.owner'), summary, ...statusWords(status)].filter(Boolean).join(', ')}
            onPress={onOpen ? () => onOpen(entry.ref) : undefined}
        />
    );
});

/** Each kind of thing that can hold a secret: its mark, and the page it lives on when the census names no exact one. */
const USED_BY_KINDS: Readonly<Record<AccountSettingsSavedSecretReference['owner'], Readonly<{ icon: IconName; route: string | null }>>> = {
    provider: { icon: 'cube', route: SETTINGS_ROUTES.providers },
    connectedAccountCredential: { icon: 'key', route: SETTINGS_ROUTES.connectedServices },
    connectedAccountConfiguration: { icon: 'key', route: SETTINGS_ROUTES.connectedServices },
    profile: { icon: 'sliders-horizontal', route: SETTINGS_ROUTES.profiles },
    voice: { icon: 'microphone', route: SETTINGS_ROUTES.voice },
    mcp: { icon: 'puzzle-piece', route: SETTINGS_ROUTES.mcp },
    acp: { icon: 'sparkle', route: SETTINGS_ROUTES.agents },
    plugin: { icon: 'cube', route: SETTINGS_ROUTES.plugins },
    remoteHost: { icon: 'hard-drives', route: SETTINGS_ROUTES.remoteHosts },
    notificationChannel: { icon: 'bell', route: SETTINGS_ROUTES.notifications },
    registrySource: { icon: 'books', route: SETTINGS_ROUTES.prompts },
    deploymentEnvironment: { icon: 'cube', route: null },
    machinePreset: { icon: 'hard-drives', route: MACHINE_PRESETS_ROUTE },
    unknown: { icon: 'question', route: null },
};

/**
 * Who relies on this secret, from the held reference census. One thing reading it through two fields
 * is one row. Unknown stays a line of its own: it is never shown as "not used".
 */
export const SecretUsedBySection = React.memo(function SecretUsedBySection(props: Readonly<{
    testID: string;
    usedBy: readonly AccountSettingsSavedSecretReference[] | null;
    /** Whether this viewer can delete the secret: only then does an unknown census promise Delete's own check. */
    deletable: boolean;
    /** The Home the secret is on: a machine preset's page names it. */
    serverId?: string;
    onOpen?: (route: string) => void;
}>) {
    const empty = useSecretUsedByRows(props.usedBy).length === 0;
    return (
        <ItemGroup title={t('secretsSettings.usedByTitle')}>
            {empty ? (
                // The same two lines as a row, so the section keeps its height when the census arrives.
                <Item
                    testID={props.testID}
                    title={props.usedBy === null ? t('secretsSettings.usedByUnknown') : t('secretsSettings.usedByEmpty')}
                    subtitle={props.usedBy !== null ? t('secretsSettings.usedByEmptyDetail')
                        : props.deletable ? t('secretsSettings.usedByUnknownDetail') : undefined}
                    mode="info"
                    showChevron={false}
                />
            ) : <SecretUsedByRows testID={props.testID} usedBy={props.usedBy} serverId={props.serverId} onOpen={props.onOpen} />}
        </ItemGroup>
    );
});

/** The census as rows, one per referrer; `exclude` drops the referrer whose page hosts them. */
function useSecretUsedByRows(
    usedBy: readonly AccountSettingsSavedSecretReference[] | null,
    exclude?: Readonly<{ kind: AccountSettingsSavedSecretReference['owner']; id: string }>,
    serverId?: string,
) {
    const excludeKind = exclude?.kind;
    const excludeId = exclude?.id;
    return React.useMemo(() => {
        const unique = new Map<string, Readonly<{ key: string; title: string; subtitle: string; icon: IconName; route: string | null }>>();
        for (const reference of usedBy ?? []) {
            const kind = reference.referrer?.kind ?? reference.owner;
            if (kind === excludeKind && reference.referrer?.id === excludeId) continue;
            const { title, subtitle } = savedSecretUsedByCopy(reference);
            const route = kind === 'provider' && reference.referrer ? providerConnectionDetailRoute(reference.referrer.id)
                : kind === 'plugin' && reference.referrer ? `${SETTINGS_ROUTES.plugins}/${encodeURIComponent(reference.referrer.id)}`
                : kind === 'machinePreset' && reference.referrer && serverId ? machinePresetCollectionHref({ serverId, presetId: reference.referrer.id }) : USED_BY_KINDS[kind].route;
            const key = JSON.stringify([kind, reference.referrer?.id ?? reference.path]);
            if (!unique.has(key)) unique.set(key, { key, title, subtitle, icon: USED_BY_KINDS[kind].icon, route });
        }
        return [...unique.values()];
    }, [excludeId, excludeKind, serverId, usedBy]);
}

/**
 * The census rows without their section, for a page that holds the secret inside its own anatomy
 * (a Connected Account's key). Same rows as the Secret page's Used by.
 */
export const SecretUsedByRows = React.memo(function SecretUsedByRows(props: Readonly<{
    testID: string;
    usedBy: readonly AccountSettingsSavedSecretReference[] | null;
    exclude?: Readonly<{ kind: AccountSettingsSavedSecretReference['owner']; id: string }>;
    serverId?: string;
    onOpen?: (route: string) => void;
}>) {
    const { theme } = useUnistyles();
    const rows = useSecretUsedByRows(props.usedBy, props.exclude, props.serverId);
    return (
        <>
            {rows.map((row) => (
                <Item
                    key={row.key}
                    testID={`${props.testID}:row`}
                    icon={<Icon name={row.icon} size={18} color={theme.colors.text.secondary} />}
                    title={row.title}
                    subtitle={row.subtitle || undefined}
                    {...(row.route && props.onOpen ? { onPress: () => props.onOpen?.(row.route!) } : { mode: 'info' as const, showChevron: false })}
                />
            ))}
        </>
    );
});

/**
 * A shared secret as its own page (lab `crDetail-secret`; shared with you, `crDetail-recip`): who it is,
 * its value, where it is used, who can use it, who revealed it, and Delete last with what deleting does.
 * Every part is gated on the entry's capabilities, never on who owns it, so a secret shared with you
 * reads as who shared it, a use-only value and where you use it. Rare operations (rename, where it is
 * kept, moving it to a vault) sit in the header's ⋯.
 */
const SharedSecretPage = React.memo(function SharedSecretPage(props: Readonly<{
    scope: ServerAccountScope | null;
    entry: SavedSecretCatalogEntryV1;
    status: SavedSecretCatalogEntryV1['materialStatus'];
    notices: React.ReactNode;
    accessEditor: React.ReactNode | null;
    teamAutomationSharing?: React.ReactNode;
    disabled: boolean;
    onRename?: (entry: SavedSecretCatalogEntryV1, name: string) => boolean | void | Promise<boolean | void>;
    onRotate?: (entry: SavedSecretCatalogEntryV1, value: string) => boolean | void | Promise<boolean | void>;
    onRelink?: (entry: SavedSecretCatalogEntryV1, source: SavedSecretExternalSourceV1) => boolean | void | Promise<boolean | void>;
    onVaultApprovalPending?: (registration: ActionApprovalRegistration) => void;
    onBeginEdit?: () => void;
    onMakeHomeManaged?: (entry: SavedSecretCatalogEntryV1) => void;
    onEncrypt?: (entry: SavedSecretCatalogEntryV1) => void;
    onManageAccess?: (entry: SavedSecretCatalogEntryV1) => void;
    onDelete?: (entry: SavedSecretCatalogEntryV1) => void | Promise<void>;
    onOpenUsedBy?: (route: string) => void;
    moveToVault?: readonly SecretVaultMove[];
    vaultSources?: readonly SavedSecretSourceOption[];
}>) {
    const { entry, status } = props;
    const { theme } = useUnistyles();
    useSavedSecretUsedBySourcesDemand(props.scope);
    const usedBy = useSavedSecretUsedBy(props.scope, entry.ref);
    const inUse = usedBy !== null && usedBy.some(reference => !reference.endsOnDeletion);
    const [editing, setEditing] = React.useState<'rename' | 'rotate' | 'relink' | null>(null);
    React.useEffect(() => { if (props.accessEditor) setEditing(null); }, [props.accessEditor]);
    const beginEdit = (mode: 'rename' | 'rotate' | 'relink') => { void runGuardedNavigation(() => { props.onBeginEdit?.(); setEditing(mode); }); };
    const name = entry.name ?? t('secrets.catalog.unavailableName');
    const passkey = entry.storage?.kind === 'passkey';
    const linked = entry.storage?.kind === 'external';
    const provider = linkedProvider(entry);
    const testID = `saved-secret:${entry.ref}`;
    // Conversion rewrites the resource's content through the same update a rotation uses, so it is
    // offered exactly where a rotation is, out of the row's known current mode, and only where the
    // screen allows that direction.
    const convert = entry.encryptionMode === 'e2ee' ? props.onMakeHomeManaged
        : entry.encryptionMode === 'plain' ? props.onEncrypt
            : undefined;
    const canConvert = entry.capabilities.rotate && Boolean(convert) && !linked;
    const canRename = entry.capabilities.rename && Boolean(props.onRename);
    const canDelete = entry.capabilities.delete && Boolean(props.onDelete);
    const canShare = entry.capabilities.manageAccess && Boolean(props.onManageAccess);
    const shared = (entry.audience?.accounts.length ?? 0) + (entry.audience?.teams.length ?? 0) + (entry.audience?.groups.length ?? 0) > 0;
    const parsedRef = parseSavedSecretCatalogReferenceV1(entry.ref);
    const resourceId = parsedRef?.kind === 'shared_resource' ? parsedRef.id : null;
    const sourceKey = entry.storage?.kind === 'external' ? buildQualifiedPluginContributionKey(entry.storage.provider) : null;
    const vaultSource = sourceKey ? props.vaultSources?.find(source => source.key === sourceKey) : undefined;
    const canRelink = entry.capabilities.rotate && vaultSource?.capabilities?.list && props.onRelink;
    const onReplace = !passkey && entry.capabilities.rotate && props.onRotate ? () => beginEdit('rotate') : undefined;

    // Who it is, on one line: its type and where it is kept; a secret in trouble says so once, here.
    // Shared with you, who shared it replaces where it is kept (the owner decides that), and the value
    // row says its trouble instead.
    const recipient = entry.relationship === 'recipient';
    const provenance = recipient ? sharedSecretProvenanceSegments(entry).join(' · ') : '';
    const meta: PageHeaderMetaFact[] = [
        ...(savedSecretEntryKindLabel(entry) ? [{ key: 'kind', text: savedSecretEntryKindLabel(entry)! }] : []),
        ...(recipient ? provenance ? [{ key: 'provenance', text: provenance }] : []
            : entryStorageLabel(entry) ? [{ key: 'storage', text: entryStorageLabel(entry)!,
                ...(entry.encryptionMode === 'e2ee' && !linked ? { icon: 'lock' as const } : {}) }] : []),
        ...(status !== 'ready' && !recipient ? [{ key: 'status', testID: `${testID}:status`, text: sharedSecretStatusLabel(status), icon: 'warning' as const }] : []),
    ];
    const moreActions: PageHeaderMenuAction[] = [
        ...(canRename ? [{ id: 'rename', testID: `${testID}:menu-rename`, title: t('common.rename'), disabled: props.disabled,
            onSelect: () => beginEdit('rename') }] : []),
        ...(canConvert ? [{ id: 'convert', testID: `${testID}:convertMode`, disabled: props.disabled,
            title: entry.encryptionMode === 'e2ee' ? t('secrets.catalog.actions.convertToPlain') : t('secrets.catalog.actions.convertToE2ee'),
            onSelect: () => convert?.(entry) }] : []),
        ...(props.moveToVault ?? []).map(({ sourceKey: key, label, onMove }) => ({ id: `move:${key}`, testID: `${testID}:moveToVault:${key}`, title: label,
            disabled: props.disabled, onSelect: () => onMove(entry) })),
    ];

    return (
        <>
            <SettingsPageHeader
                testID={`${testID}:page-header`}
                title={name}
                alwaysShowTitle
                compactPresentation="centered"
                leading={(
                    <PageHeaderMarkIcon name="key" />
                )}
                meta={meta}
                // Renaming is rare: the pencil beside the name (as on pools and accounts), and in ⋯.
                titleAccessory={canRename ? (
                    <IconButton
                        testID={`${testID}:rename`}
                        accessibilityLabel={t('common.rename')}
                        iconName="pencil-simple"
                        variant="plain"
                        iconSize={15}
                        disabled={props.disabled}
                        onPress={() => beginEdit('rename')}
                    />
                ) : undefined}
                actions={canShare || moreActions.length > 0 ? (
                    <View style={stylesheet.headerActions}>
                        {/* While the access editor is open below, it is the way to change who can use it. */}
                        {canShare && !props.accessEditor ? (
                            <RoundButton
                                testID={`${testID}:manageAccess`}
                                size="small"
                                display="secondary"
                                title={t('secretsSettings.share')}
                                leading={<Icon name="share" size={14} color={theme.colors.text.primary} />}
                                disabled={props.disabled}
                                onPress={() => props.onManageAccess?.(entry)}
                            />
                        ) : null}
                        {moreActions.length > 0 ? (
                            <PageHeaderMenu actions={moreActions} triggerTestID={`${testID}:more`} />
                        ) : null}
                    </View>
                ) : undefined}
            />
            {props.notices}
            {editing === 'rename' ? (
                <ItemGroup>
                    <SecretFieldEditor key="rename" testID={testID} mode="rename" name={name} disabled={props.disabled}
                        onSave={(value) => props.onRename?.(entry, value)}
                        onCancel={() => setEditing(null)} />
                </ItemGroup>
            ) : null}

            <ItemGroup>
                {passkey || linked || !props.scope ? (
                    // A passkey's key is never shown or replaced; a linked value lives in the vault, and
                    // replacing it stores a value in Happier instead.
                    <SecretValueRow
                        replaceTestID={`${testID}:rotate`}
                        subtitle={passkey ? t('secretsSettings.valuePasskey') : linked ? provider
                            ? t('secretsSettings.valueLinkedTo', { provider })
                            : t('secretsSettings.valueLinked') : undefined}
                        onReplace={onReplace}
                        disabled={props.disabled}
                    />
                ) : (
                    <SharedSavedSecretValueItem
                        testID={`${testID}:value`}
                        scope={props.scope}
                        entry={entry}
                        active
                        replaceTestID={`${testID}:rotate`}
                        onReplace={onReplace}
                        disabled={props.disabled}
                    />
                )}
                {editing === 'rotate' ? (
                    <SecretFieldEditor key="rotate" testID={testID} mode="rotate" name={name} disabled={props.disabled}
                        onSave={(value) => props.onRotate?.(entry, value)}
                        onCancel={() => setEditing(null)} />
                ) : null}
                {canRelink && props.scope && vaultSource ? editing === 'relink' ? (
                    <LinkedVaultFieldEditor scope={props.scope} source={vaultSource} disabled={props.disabled} testID={testID}
                        onApprovalPending={props.onVaultApprovalPending} onSave={source => props.onRelink?.(entry, source)}
                        onCancel={() => setEditing(null)} />
                ) : <Item testID={`${testID}:relink`} title={t('secretsSettings.vaultRelink')} disabled={props.disabled}
                    onPress={() => beginEdit('relink')} /> : null}
                {sourceKey && props.vaultSources && props.scope && resourceId && entry.capabilities.use && entry.revision !== null ? (
                    <SavedSecretConnectionTest
                        key={JSON.stringify([sourceKey, entry.revision])}
                        scope={props.scope}
                        subject={{ kind: 'saved', secretId: resourceId, revision: entry.revision }}
                        source={vaultSource}
                        testID={`${testID}:test-connection`}
                    />
                ) : null}
            </ItemGroup>

            {props.scope ? <HomeKeyUseSection testID={`${testID}:home-use`} scope={props.scope} entry={entry} disabled={props.disabled} /> : null}

            <SecretUsedBySection testID={`${testID}:used-by`} usedBy={usedBy} serverId={props.scope?.serverId} deletable={canDelete} onOpen={props.onOpenUsedBy} />

            {canShare ? (
                // The access editor says what the chosen people get; the page keeps one line, and only once it is shared.
                <ItemGroup title={t('secretsSettings.sharingTitle')} description={shared ? t('secretsSettings.sharingNote') : undefined}>
                    <Item
                        testID={`${testID}:access`}
                        title={savedSecretAudienceSummary(entry)}
                        mode="info"
                        showChevron={false}
                        showDivider={false}
                    />
                    {props.accessEditor}
                </ItemGroup>
            ) : null}

            {props.teamAutomationSharing}

            {/* Reveal history lists who saw the value; a passkey's key is never shown, so it has none. */}
            {props.scope && resourceId && entry.capabilities.manageAccess && !passkey ? (
                <ItemGroup title={t('secretsSettings.historyTitle')}>
                    <SharedSavedSecretHistory
                        testID={`${testID}:history`}
                        scope={props.scope}
                        resourceId={resourceId}
                        enabled
                    />
                </ItemGroup>
            ) : null}

            {canDelete ? (
                // The irreversible action closes the page. Its consequence is said once, by the confirmation it opens;
                // beneath it stands only why it is unavailable (a denied action says why).
                <ItemGroup surface="none">
                    <View style={stylesheet.exit}>
                        <RoundButton
                            testID={`${testID}:delete`}
                            size="small"
                            display="destructive"
                            title={t('secretsSettings.deleteSecret')}
                            disabled={props.disabled || inUse}
                            action={async () => props.onDelete?.(entry)}
                        />
                        {inUse ? <Text style={stylesheet.exitNote}>{t('secretsSettings.deleteInUseNote')}</Text> : null}
                    </View>
                </ItemGroup>
            ) : null}
        </>
    );
});

/** A secret someone shared with this Account: who shared it and through what, never its value; it opens its page. */
function RecipientSecretRow(props: Readonly<{
    entry: SavedSecretCatalogEntryV1;
    status: SavedSecretCatalogEntryV1['materialStatus'];
    onOpen?: (ref: string) => void;
}>) {
    const { entry, status, onOpen } = props;
    const name = entry.name ?? t('secrets.catalog.unavailableName');
    const summary = sharedSecretProvenanceSegments(entry).join(' · ');
    return (
        <Item
            testID={`saved-secret:${entry.ref}`}
            title={name}
            subtitle={summary}
            subtitleLines={0}
            rightElement={secretStatusGlyph(entry.ref, sharedSecretRowStatus(status), sharedSecretStatusLabel(status))}
            accessibilityLabel={[name, t('secrets.catalog.relationship.recipient'), summary, ...statusWords(status)].join(', ')}
            keepChevronWithRightElement
            {...(onOpen ? { onPress: () => onOpen(entry.ref) } : { mode: 'info' as const, showChevron: false })}
        />
    );
}

/** A troubled secret's status in its row's end slot: icon only, the word in the tooltip (P8); a ready secret has none. */
function secretStatusGlyph(ref: string, status: CollectionRowStatus | null, label: string): React.ReactNode {
    return status ? <CollectionStatusGlyph testID={`saved-secret:${ref}:status`} status={status} label={label} /> : undefined;
}

/** The status word an assistive reader still hears, since the sighted row draws only the glyph. */
function statusWords(status: SavedSecretCatalogEntryV1['materialStatus']): readonly string[] {
    return status === 'ready' ? [] : [sharedSecretStatusLabel(status)];
}

/** A secret the Home cannot read: informational, with the owner's delete as the only repair. */
function CorruptSecretRow(props: Readonly<{
    testID: string;
    relationship: 'owner' | 'recipient';
    /** Known only for a secret whose name is stored readable beside its value. */
    name?: string;
    /** Why it can’t be used, when its data isn’t known to be damaged. */
    status?: string;
    onDelete?: () => void | Promise<void>;
    deleteTestID?: string;
    disabled?: boolean;
}>) {
    const name = props.name ?? t('secrets.catalog.unavailableName');
    const status = props.status ?? t('secrets.catalog.status.resource_corrupt');
    return (
        <Item
            testID={props.testID}
            title={name}
            subtitle={status}
            accessibilityLabel={[
                name,
                props.relationship === 'owner'
                    ? t('secrets.catalog.relationship.owner')
                    : t('secrets.catalog.relationship.recipient'),
                status,
            ].join(', ')}
            mode="info"
            showChevron={false}
            rightElementOutsidePressable={Boolean(props.onDelete)}
            rightElement={props.onDelete ? (
                <View style={stylesheet.endSlot}>
                    <CollectionStatusGlyph status="failed" label={status} />
                    <DeleteButton testID={props.deleteTestID ?? `${props.testID}:delete`} disabled={props.disabled} onDelete={props.onDelete} />
                </View>
            ) : <CollectionStatusGlyph status="failed" label={status} />}
        />
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    endSlot: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 16,
        paddingTop: 4,
        paddingBottom: 16,
    },
    destructive: {
        marginLeft: 'auto',
    },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    exit: {
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
    exitNote: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));
