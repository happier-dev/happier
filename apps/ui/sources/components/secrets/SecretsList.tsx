import React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { InlineAddExpander } from '@/components/ui/forms/InlineAddExpander';
import type { SavedSecret } from '@/sync/domains/settings/savedSecretTypes';
import { t } from '@/text';
import type { TextInput } from '@/components/ui/text/Text';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { COLLECTION_LIST_SEARCH_THRESHOLD } from '@/components/ui/lists/collection/CollectionList';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { Modal } from '@/modal';
import type { SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { ScopedSnapshotError } from '@/sync/domains/scope/scopedSnapshotFacts';
import type { SavedSecretReferenceResolution } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import type { SavedSecretUnreadableImportV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { OlderSecretsNotice, type OlderSecretsState } from './OlderSecretsNotice';
import { sharedSecretProvenanceSegments, sharedSecretStatusLabel } from './savedSecretRowCopy';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useModalContentId } from '@/modal/ModalProvider';


export interface SecretsListProps {
    secrets: readonly SavedSecret[];
    onCreatePersonal?: (input: Readonly<{ name: string; value: string }>) => Promise<string | null>;
    onRenamePersonal?: (secret: SavedSecret) => Promise<boolean>;
    onRotatePersonal?: (secret: SavedSecret) => Promise<boolean>;
    onDeletePersonal?: (secret: SavedSecret) => Promise<boolean>;

    title?: string;
    footer?: string | null;

    selectedId?: string;
    onSelectId?: (id: string) => void;
    /** Pending field/Session choices only, never a confidential approval or persisted default. */
    referenceCommands?: boolean;

    includeNoneRow?: boolean;
    noneSubtitle?: string;

    defaultId?: string | null;
    onSetDefaultId?: (id: string | null) => void;

    allowAdd?: boolean;
    allowEdit?: boolean;
    onAfterAddSelectId?: (id: string) => void;

    /** Shared-resource rows from the canonical Account-scoped catalog; pickers choose among them. */
    sharedEntries?: readonly SavedSecretCatalogEntryV1[];
    resolveSharedReference?: (ref: string) => SavedSecretReferenceResolution;
    sharedCatalogStale?: boolean;
    sharedCatalogError?: ScopedSnapshotError | null;
    onRetrySharedCatalog?: () => void;
    /** Older secrets still on their way into the list, so it can't call itself empty yet. */
    olderSecrets?: OlderSecretsState | null;
    /** Older secrets this Account can't open: named, never selectable. */
    unreadableOlderSecrets?: readonly SavedSecretUnreadableImportV1[];

    wrapInItemList?: boolean;
}

export function SecretsList(props: SecretsListProps) {
    const { theme } = useUnistyles();
    const mountedRef = useMountedRef();
    const styles = stylesheet;
    const {
        secrets,
        defaultId,
        onAfterAddSelectId,
        selectedId,
        onSelectId,
        onSetDefaultId,
        onCreatePersonal,
        onRenamePersonal,
        onRotatePersonal,
        onDeletePersonal,
    } = props;

    // A pick list long enough to need it gets the one search field; it narrows rows by name.
    const [query, setQuery] = React.useState('');
    const searchable = Boolean(onSelectId)
        && secrets.length + (props.sharedEntries?.length ?? 0) > COLLECTION_LIST_SEARCH_THRESHOLD;
    const needle = searchable ? query.trim().toLocaleLowerCase() : '';
    const matches = React.useCallback((name: string | null | undefined) => needle.length === 0
        || (name ?? '').toLocaleLowerCase().includes(needle), [needle]);

    const orderedSecrets = React.useMemo(() => {
        const shown = needle.length === 0 ? secrets : secrets.filter((secret) => matches(secret.name));
        const resolvedDefaultId = defaultId ?? null;
        if (!resolvedDefaultId) return shown;
        const defaultSecret = shown.find((k) => k.id === resolvedDefaultId) ?? null;
        if (!defaultSecret) return shown;
        const rest = shown.filter((k) => k.id !== resolvedDefaultId);
        return [defaultSecret, ...rest];
    }, [defaultId, matches, needle, secrets]);

    const [isAddExpanded, setIsAddExpanded] = React.useState(false);
    const [draftName, setDraftName] = React.useState('');
    const [draftValue, setDraftValue] = React.useState('');
    const addIntentRef = React.useRef<object | null>(null);
    const nameInputRef = React.useRef<React.ElementRef<typeof TextInput> | null>(null);

    const resetAddDraft = React.useCallback(() => {
        addIntentRef.current = null;
        setDraftName('');
        setDraftValue('');
        setIsAddExpanded(false);
    }, []);
    const changeAddExpanded = React.useCallback((open: boolean) => {
        if (!open) addIntentRef.current = null;
        setIsAddExpanded(open);
    }, []);

    const submitAddSecret = React.useCallback(async () => {
        const name = draftName.trim();
        const value = draftValue;
        if (!name) return;
        if (value.length === 0) return;
        const intent = {};
        addIntentRef.current = intent;
        const createdId = await onCreatePersonal?.({ name, value }).catch(error => {
            if (mountedRef.current && addIntentRef.current === intent) {
                Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('secrets.catalog.operationFailed')));
            }
            return null;
        });
        // Creation still persists if its picker closes or its add draft is canceled.
        if (!createdId || !mountedRef.current || addIntentRef.current !== intent) return;
        onAfterAddSelectId?.(createdId);
        resetAddDraft();
    }, [draftName, draftValue, mountedRef, onAfterAddSelectId, onCreatePersonal, resetAddDraft]);

    const deleteSecret = React.useCallback(async (secret: SavedSecret) => {
        if (!await onDeletePersonal?.(secret)) return;
        if (selectedId === secret.id) {
            onSelectId?.('');
        }
        if (defaultId === secret.id) {
            onSetDefaultId?.(null);
        }
    }, [defaultId, onDeletePersonal, onSelectId, onSetDefaultId, selectedId]);

    const groupTitle = props.title ?? ((props.sharedEntries?.length ?? 0) > 0
        ? t('secrets.catalog.relationship.owner')
        : t('settings.secrets'));
    const groupFooter = props.footer === undefined ? t('settings.secretsSubtitle') : (props.footer ?? undefined);
    const personalChoices = orderedSecrets.map(secret => {
        const ref = secret.id;
        return { secret, onPress: onSelectId ? () => onSelectId(ref) : undefined };
    });
    const sharedChoices = (props.sharedEntries ?? []).map(entry => {
        const resolution = props.resolveSharedReference?.(entry.ref);
        const resolvedStatus = resolution?.status ?? entry.materialStatus;
        const failureMessage = resolution?.errorCause
            ? resolveActionExecutionErrorMessage(resolution.errorCause, sharedSecretStatusLabel(resolvedStatus), { safeToRetry: true }) : null;
        // A passkey is a key for a browser profile, not a value a field can use: listed, not choosable.
        const passkey = entry.storage?.kind === 'passkey';
        const ready = resolvedStatus === 'ready' && entry.capabilities.use && !passkey;
        const provenance = [...(passkey ? [t('secretsSettings.kindPasskey')] : []), ...sharedSecretProvenanceSegments(entry)];
        const subtitle = [...provenance, ...(failureMessage ? [failureMessage] : resolvedStatus === 'temporarily_unavailable' ? [] : [sharedSecretStatusLabel(resolvedStatus)])].join(' · ') || undefined;
        return { entry, resolution, resolvedStatus, failureMessage, provenance, subtitle, ready,
            onPress: onSelectId && ready ? () => onSelectId(entry.ref) : undefined };
    });
    const ownerSharedEntries = sharedChoices.filter(({ entry }) => entry.relationship === 'owner' && matches(entry.name));
    const recipientSharedEntries = sharedChoices.filter(({ entry }) => entry.relationship === 'recipient' && matches(entry.name));
    const modalId = useModalContentId();
    const noMatches = needle.length > 0 && orderedSecrets.length === 0
        && ownerSharedEntries.length === 0 && recipientSharedEntries.length === 0;
    // A configured shared ref the Home no longer authorizes (revoked, deleted,
    // or not yet readable) has no catalog row. The binding itself survives, so
    // the picker keeps showing it — selected, with the canonical resolver's
    // reason, and not choosable — instead of silently dropping the selection.
    const unavailableSelection = (() => {
        const ref = props.selectedId;
        if (!ref || !props.onSelectId || !props.resolveSharedReference) return null;
        if (secrets.some((secret) => secret.id === ref)) return null;
        if ((props.sharedEntries ?? []).some((entry) => entry.ref === ref)) return null;
        const resolution = props.resolveSharedReference(ref);
        return resolution.kind === 'shared_resource' ? resolution : null;
    })();
    const unavailableSelectionReason = unavailableSelection
        ? resolveActionExecutionErrorMessage(unavailableSelection.errorCause, sharedSecretStatusLabel(unavailableSelection.status), { safeToRetry: true }) : null;
    useCurrentUiContextLocalCommands(props.referenceCommands ? [
        ...(unavailableSelection && unavailableSelectionReason ? [{
            key: unavailableSelection.ref, title: unavailableSelection.entry?.name ?? t('secrets.catalog.unavailableName'),
            description: unavailableSelectionReason,
            invoke: () => ({ ok: false as const, code: 'unavailable' as const, errorCode: 'unavailable', message: unavailableSelectionReason }),
        }] : []),
        ...personalChoices.flatMap(({ secret, onPress }) => onPress ? [{
            key: secret.id, title: secret.name, invoke: onPress,
        }] : []),
        ...[...ownerSharedEntries, ...recipientSharedEntries].flatMap(({ entry, subtitle, onPress }) => onSelectId && (onPress || subtitle) ? [{
            key: entry.ref, title: entry.name ?? t('secrets.catalog.unavailableName'),
            ...(onPress ? {} : { description: subtitle! }),
            invoke: onPress ?? (() => ({ ok: false as const, code: 'unavailable' as const, errorCode: 'unavailable', message: subtitle! })),
        }] : []),
    ] : [], { contextKey: 'savedSecret.pendingChoice', foregroundOverlay: modalId !== null });

    // A Home out of reach is one cause for every shared row: it is said once above the rows, not on each.
    const homeUnreachable = !props.sharedCatalogError && sharedChoices.some(({ resolvedStatus, resolution }) => resolvedStatus === 'temporarily_unavailable' && !resolution?.errorCause);
    const catalogFailure = props.sharedCatalogError ? presentActionExecutionFailure(homeDomainActionFailureFromDomainFailure(
        'secrets.shared.list', { ...props.sharedCatalogError, code: props.sharedCatalogError.code ?? null }),
        t('secrets.catalog.operationFailed'), { safeToRetry: true }) : null;
    const renderSharedEntry = ({ entry, resolvedStatus, failureMessage, provenance, subtitle, ready, onPress }: typeof sharedChoices[number], idx: number, total: number) => {
        return (
            <Item
                key={entry.ref}
                testID={`saved-secret:${entry.ref}`}
                title={entry.name ?? t('secrets.catalog.unavailableName')}
                // A pick list names each secret in full; similar names differ only at the end.
                titleLines={0}
                subtitle={subtitle}
                accessibilityLabel={[
                    entry.name ?? t('secrets.catalog.unavailableName'),
                    entry.relationship === 'owner'
                        ? t('secrets.catalog.relationship.owner')
                        : t('secrets.catalog.relationship.recipient'),
                    ...provenance,
                    failureMessage ?? sharedSecretStatusLabel(resolvedStatus),
                ].join(', ')}
                icon={<Icon name="key" size={29} color={theme.colors.button.secondary.tint} />}
                onPress={onPress}
                showChevron={false}
                selected={Boolean(props.onSelectId) && props.selectedId === entry.ref}
                showDivider={idx < total - 1}
                disabled={Boolean(props.onSelectId) && !ready}
            />
        );
    };

    // A group with no rows would be a label over a bare rule; a Home that only shares secrets with you starts at its group.
    const showsEmptyLine = !props.olderSecrets && !props.unreadableOlderSecrets?.length && !noMatches && !unavailableSelection && props.secrets.length === 0 && (props.sharedEntries?.length ?? 0) === 0;
    const ownGroupHasRows = (props.sharedCatalogStale && props.onRetrySharedCatalog) || Boolean(props.olderSecrets) || Boolean(props.unreadableOlderSecrets?.length) || homeUnreachable || props.includeNoneRow
        || unavailableSelection || noMatches || showsEmptyLine || personalChoices.length > 0 || ownerSharedEntries.length > 0;
    const group = (
        <>
            {searchable ? (
                <CompactSearchField
                    testID="saved-secret-search"
                    placement="page"
                    value={query}
                    onChangeText={setQuery}
                    placeholder={t('secrets.searchSaved')}
                />
            ) : null}
            {ownGroupHasRows ? <ItemGroup title={groupTitle}>
                {/* The one shared inline notice (OWNER-UI-1115B A2): what failed leads, Retry sits inline. */}
                {props.sharedCatalogStale && props.onRetrySharedCatalog ? (
                    <SurfaceStateCard
                        testID="saved-secret-catalog-failed"
                        size="line"
                        kind="error"
                        title={resolveActionExecutionErrorMessage(props.sharedCatalogError, t('secrets.catalog.operationFailed'), { safeToRetry: true })}
                        diagnosticDetail={catalogFailure?.technicalDetails.map(line => `${line.label}: ${line.value}`).join('\n')}
                        accessibilitySemantics="alert"
                        action={{ label: t('common.retry'), onPress: props.onRetrySharedCatalog, testID: 'saved-secret-catalog-retry' }}
                    />
                ) : null}
                {props.olderSecrets ? <OlderSecretsNotice state={props.olderSecrets} onRetry={props.onRetrySharedCatalog} /> : null}
                {homeUnreachable ? (
                    <SurfaceStateCard
                        testID="saved-secret-catalog-unreachable"
                        size="line"
                        kind="unavailable"
                        iconName="wifi-slash"
                        title={sharedSecretStatusLabel('temporarily_unavailable')}
                    />
                ) : null}
                {props.includeNoneRow && (
                    <Item
                        testID="saved-secret:none"
                        title={t('secrets.noneTitle')}
                        subtitle={props.noneSubtitle ?? t('secrets.noneSubtitle')}
                        // The alternatives to a saved secret are instructions: they wrap rather than cut.
                        subtitleLines={0}
                        icon={<Icon name="x-circle" size={29} color={theme.colors.text.secondary} />}
                        onPress={() => props.onSelectId?.('')}
                        showChevron={false}
                        selected={props.selectedId === ''}
                        showDivider
                    />
                )}

                {unavailableSelection ? (
                    <Item
                        testID={`saved-secret:${unavailableSelection.ref}`}
                        title={unavailableSelection.entry?.name ?? t('secrets.catalog.unavailableName')}
                        subtitle={unavailableSelectionReason}
                        accessibilityLabel={[
                            unavailableSelection.entry?.name ?? t('secrets.catalog.unavailableName'),
                            sharedSecretStatusLabel(unavailableSelection.status),
                        ].join(', ')}
                        icon={<Icon name="warning-circle" size={29} color={theme.colors.state.warning.foreground} />}
                        showChevron={false}
                        selected
                        disabled
                        showDivider
                    />
                ) : null}

                {noMatches ? (
                    <Item
                        testID="saved-secret:no-matches"
                        title={t('common.noMatches')}
                        showChevron={false}
                    />
                ) : showsEmptyLine ? (
                    <Item
                        testID="saved-secret:empty"
                        title={t('secrets.emptyTitle')}
                        subtitle={t('secrets.emptySubtitle')}
                        subtitleLines={0}
                        icon={<Icon name="key" size={29} color={theme.colors.text.secondary} />}
                        showChevron={false}
                    />
                ) : (
                    <>
                    {personalChoices.map(({ secret, onPress }, idx) => {
                        const isSelected = props.selectedId === secret.id;
                        const isDefault = props.defaultId === secret.id;
                        return (
                            <Item
                                key={secret.id}
                                testID={`saved-secret:${secret.id}`}
                                title={secret.name}
                                // A pick list names each secret in full; similar names differ only at the end.
                                titleLines={0}
                                subtitle={t('secrets.savedHiddenSubtitle')}
                                icon={<Icon name="key" size={29} color={theme.colors.button.secondary.tint} />}
                                onPress={onPress}
                                showChevron={false}
                                selected={Boolean(props.onSelectId) ? isSelected : false}
                                showDivider={idx < orderedSecrets.length - 1 || (props.sharedEntries?.length ?? 0) > 0}
                                // The accessory owns its own buttons (rename/replace/delete,
                                // set-default), so it must sit beside the row's activation
                                // owner rather than inside it. Without this the row stops
                                // being a button on web — `Item` drops the role to keep the
                                // markup valid — losing its accessible name and keyboard
                                // activation on every surface that embeds this list.
                                rightElementOutsidePressable
                                rightElement={(
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 }}>
                                        {props.onSetDefaultId && (
                                            <ItemRowActions
                                                title={t('secrets.defaultLabel')}
                                                overflowTriggerTestID={`saved-secret:${secret.id}:default-more`}
                                                compactActionIds={['default']}
                                                iconSize={18}
                                                actions={[
                                                    {
                                                        id: 'default',
                                                        inlineTestID: `saved-secret:${secret.id}:default`,
                                                        title: isDefault ? t('secrets.actions.unsetDefault') : t('secrets.actions.setDefault'),
                                                        icon: 'star',
                                                        color: isDefault ? theme.colors.button.primary.background : theme.colors.text.secondary,
                                                        onPress: () => props.onSetDefaultId?.(isDefault ? null : secret.id),
                                                    },
                                                ]}
                                            />
                                        )}

                                        {props.allowEdit !== false && (onRenamePersonal || onRotatePersonal || onDeletePersonal) && (
                                            <ItemRowActions
                                                title={secret.name}
                                                overflowTriggerTestID={`saved-secret:${secret.id}:more`}
                                                compactActionIds={['edit']}
                                                actions={[
                                                    ...(onRenamePersonal ? [{ id: 'edit', inlineTestID: `saved-secret:${secret.id}:rename`, title: t('common.rename'), icon: 'pencil' as const, onPress: () => { void onRenamePersonal(secret); } }] : []),
                                                    ...(onRotatePersonal ? [{ id: 'replace', inlineTestID: `saved-secret:${secret.id}:replace`, title: t('secrets.actions.replaceValue'), icon: 'arrow-clockwise' as const, onPress: () => { void onRotatePersonal(secret); } }] : []),
                                                    ...(onDeletePersonal ? [{ id: 'delete', inlineTestID: `saved-secret:${secret.id}:delete`, title: t('common.delete'), icon: 'trash' as const, destructive: true, onPress: () => { void deleteSecret(secret); } }] : []),
                                                ]}
                                            />
                                        )}

                                        {props.onSelectId && (
                                            <View style={{ width: 24, alignItems: 'center', justifyContent: 'center' }}>
                                                <Icon
                                                    name="check-circle"
                                                    size={24}
                                                    color={theme.colors.text.primary}
                                                    style={{ opacity: isSelected ? 1 : 0 }}
                                                />
                                            </View>
                                        )}
                                    </View>
                                )}
                            />
                        );
                    })}
                    {ownerSharedEntries.map((entry, idx) => renderSharedEntry(entry, idx, ownerSharedEntries.length))}
                    {props.unreadableOlderSecrets?.map(secret => (
                        <Item key={secret.secretId} testID={`saved-secret-older-unreadable:${secret.secretId}`} title={secret.name}
                            subtitle={t('secrets.catalog.status.resource_corrupt')} mode="info" disabled showChevron={false}
                            icon={<Icon name="key" size={29} color={theme.colors.text.secondary} />} />
                    ))}
                    </>
                )}
            </ItemGroup> : null}
            {recipientSharedEntries.length > 0 ? (
                <ItemGroup title={t('secrets.catalog.relationship.recipient')}>
                    {recipientSharedEntries.map((entry, idx) => renderSharedEntry(entry, idx, recipientSharedEntries.length))}
                </ItemGroup>
            ) : null}
            <ItemGroup description={groupFooter}>
                {props.allowAdd !== false && onCreatePersonal ? (
                    <InlineAddExpander
                        triggerTestID="saved-secret-add"
                        isOpen={isAddExpanded}
                        onOpenChange={changeAddExpanded}
                        title={t('common.add')}
                        subtitle={t('secrets.addSubtitle')}
                        onCancel={resetAddDraft}
                        onSave={submitAddSecret}
                        saveDisabled={!draftName.trim() || draftValue.length === 0}
                        cancelLabel={t('common.cancel')}
                        saveLabel={t('common.save')}
                        autoFocusRef={nameInputRef}
                    >
                        <View style={styles.fields}>
                            <FieldItem label={t('secrets.fields.name')}>
                                <FieldTextInput
                                    ref={nameInputRef}
                                    testID="saved-secret-add-name"
                                    accessibilityLabel={t('secrets.fields.name')}
                                    placeholder={t('secrets.placeholders.nameExample')}
                                    value={draftName}
                                    onChangeText={setDraftName}
                                />
                            </FieldItem>
                            <FieldItem label={t('secrets.fields.value')}>
                                <FieldTextInput
                                    testID="saved-secret-add-value"
                                    accessibilityLabel={t('secrets.fields.value')}
                                    placeholder={t('secrets.placeholders.valueExample')}
                                    value={draftValue}
                                    onChangeText={setDraftValue}
                                    secureTextEntry
                                    monospace
                                    textContentType={Platform.OS === 'ios' ? 'password' : undefined}
                                />
                            </FieldItem>
                        </View>
                    </InlineAddExpander>
                ) : null}
            </ItemGroup>
        </>
    );

    if (props.wrapInItemList === false) {
        return group;
    }

    return (
        <ItemList presentation="grouped" style={{ paddingTop: 0 }}>
            {group}
        </ItemList>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    // The add form's fields, spaced as the saved-secret create editor's.
    fields: {
        gap: theme.space.s12,
    },
}));
