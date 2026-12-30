import * as React from 'react';
import type { RegistryItemPointerV1 } from '@happier-dev/protocol/registries';
import { PluginGitSourceV1Schema, type PluginGitSourceV1 } from '@happier-dev/protocol/plugins/source-spec';

import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { CapabilityAddDetailAction, CapabilityAddFooter, CapabilityAddModalBody, openCapabilityAddModalHost, useAddDialogEdge, type CapabilityAddInputContext, type CapabilityAddModalConfig } from '@/components/capabilities/add/CapabilityAddModal';
import { CapabilityDetailHeader } from '@/components/capabilities/detail/CapabilityDetailHeader';
import { buildCapabilityCollectionAnatomy } from '@/components/capabilities/row/buildCapabilityCollectionAnatomy';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useRegistrySources } from '@/registries/useRegistrySources';
import { useRegistrySourcesSlotWithSources } from '@/registries/useRegistrySourcesSlot';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';

import { PluginMark } from '../PluginMark';
import { PluginListingAddsSection, PluginListingFacts } from '../listing/PluginListingFacts';
import { catalogReviewStatusLabel, describePluginContentCounts, describePluginContentOmissions, describePluginGitCoordinate, pluginGitRepositoryLabel } from '../model/pluginMarketplaceModel';
import { buildPluginListingRoute, type PluginListingRouteParams, type PluginsSurfaceHost } from '../model/pluginsSurfaceRoutes';
import { usePluginCatalogWithSources } from '../model/usePluginCatalog';
import type { PluginGitPreviewFailure } from '../model/pluginGitPreviewFailure';
import type { PluginGitSourcePreviewResult } from '../model/usePluginSettingsScreenState';
import type { PluginMarketplaceCatalogEntry } from '../readPluginMarketplaceCatalog';

export type OpenPluginAddModalParams = Readonly<{
    host?: PluginsSurfaceHost;
    initialSelection?: RegistryItemPointerV1;
    /** Reads what a Git link resolves to before Review (`plugins.git.preview`); absent where the host has no Machine. */
    onPreviewGit?: (source: PluginGitSourceV1) => Promise<PluginGitSourcePreviewResult | null>;
    gitAccount?: ActiveServerAccountScopeLifetime;
}>;
const TEST_ID = 'plugins.add';
const keyOf = (entry: PluginMarketplaceCatalogEntry) => `${entry.sourceId}|${entry.itemId}`;
type Selection = Readonly<{ key: string; pointer: PluginListingRouteParams | null }>;

/** Presentation only. Installation, target selection and trust stay with the existing listing owner. */
export function openPluginAddModal(params: OpenPluginAddModalParams = {}) {
    return openCapabilityAddModalHost(PluginAddModal, { params }, {
        title: t('settingsPlugins.catalog.addTitle'), testID: TEST_ID,
    });
}

export function PluginAddModal(props: CustomModalInjectedProps & Readonly<{ params: OpenPluginAddModalParams }>) {
    const router = useRouter();
    const onPreviewGit = props.params.onPreviewGit;
    const [query, setQuery] = React.useState('');
    const [catalogDemanded, setCatalogDemanded] = React.useState(true);
    const [seedRequested, setSeedRequested] = React.useState(props.params.initialSelection !== undefined);
    const discardSeed = React.useCallback(() => setSeedRequested(false), []);
    const sources = useRegistrySources('plugin');
    const slot = useRegistrySourcesSlotWithSources('plugin', sources, { testID: `${TEST_ID}.registries`,
        onSelectionChange: discardSeed,
        ...(props.params.initialSelection ? { initialSelection: props.params.initialSelection.sourceId } : {}) });
    // A failed source is named once on its line, as the MCP and Skill catalogs name theirs.
    const catalog = usePluginCatalogWithSources({ enabled: catalogDemanded, browse: !seedRequested,
        ...(seedRequested ? { selection: props.params.initialSelection } : {}),
        query: { text: query, sourceId: slot.selection === 'all' ? null : slot.selection } }, sources);
    const seedEntry = seedRequested ? catalog.discoverEntries[0] : undefined;
    const items = React.useMemo(() => seedRequested ? seedEntry ? [seedEntry] : []
        : catalog.discoverEntries, [seedRequested, seedEntry, catalog.discoverEntries]);
    const changeQuery = React.useCallback((text: string) => { setQuery(text); setSeedRequested(false); }, []);
    const [selection, setSelection] = React.useState<Selection | null>(null);
    // The dialog mounts one mode at a time; the link and its preview outlive a look at Browse.
    const [gitDraft, setGitDraft] = React.useState<GitDraft>(EMPTY_GIT_DRAFT);
    const anatomy = React.useMemo(() => buildCapabilityCollectionAnatomy<PluginMarketplaceCatalogEntry>({
        title: entry => entry.title,
        description: entry => entry.description,
        mark: entry => <PluginMark title={entry.title} pluginId={entry.id} size="row" />,
        facts: entry => ({ source: { kind: 'registry', label: entry.sourceTitle },
            extra: [entry.publisher.displayName, entry.version].filter((fact): fact is string => Boolean(fact)) }),
        accessibilityLabel: entry => entry.title,
        testID: entry => `${TEST_ID}.row.${entry.sourceId}.${entry.itemId}`,
    }), []);
    const config: CapabilityAddModalConfig<PluginMarketplaceCatalogEntry> = {
        title: t('settingsPlugins.catalog.addTitle'), testID: TEST_ID,
        onCatalogDemandChange: setCatalogDemanded,
        modes: [{ key: 'catalog', kind: 'catalog', label: t('settingsPlugins.catalog.browse'), icon: 'cube' },
            ...(onPreviewGit ? [{ key: 'git', kind: 'input' as const, label: t('settingsPlugins.gitInstall.mode'), icon: 'link' as const,
                ownsTools: true,
                renderBody: (ctx: CapabilityAddInputContext) => <PluginGitSourceInput ctx={ctx} draft={gitDraft} onDraftChange={setGitDraft} onPreview={onPreviewGit}
                    onAccepted={props.onClose} gitAccount={props.params.gitAccount} /> }] : [])],
        sources: slot.sources,
        ...(seedEntry ? { initialItemKey: keyOf(seedEntry) } : {}),
        catalog: {
            query, onQueryChange: changeQuery, searchPlaceholder: t('settingsPlugins.discoverSearchPlaceholder'),
            items, itemKey: keyOf, anatomy, loading: catalog.loadingDiscover,
            ...(catalog.discoverHasNextPage ? { loadMore: { label: t('common.more'), loading: catalog.loadingMoreDiscover,
                onPress: async () => { catalog.loadMoreDiscover(); } } } : {}),
            sourceFailures: catalog.discoverDiagnostics.map(diagnostic => {
                const title = diagnostic.sourceTitle;
                return { sourceId: diagnostic.sourceId ?? diagnostic.id,
                    message: title ? `${title} · ${diagnostic.message}` : diagnostic.message,
                    onRetry: catalog.resolveDiscoverRetry(diagnostic.sourceId) ?? catalog.refreshDiscover };
            }),
            empty: <SurfaceStateCard kind={catalog.discoverError ? 'error' : seedRequested ? 'unavailable' : 'empty'} size="line"
                title={catalog.discoverError ?? t(seedRequested ? 'settingsPlugins.surfaces.listingNotFoundTitle' : 'settingsPlugins.surfaces.emptyTitle')}
                action={catalog.discoverError ? { label: t('common.retry'), onPress: catalog.refreshDiscover } : undefined} />,
        },
        renderDetail: entry => seedEntry
            ? <PluginAddDetail entry={seedEntry} detail={catalog} onSelection={setSelection} />
            : <PluginAddBrowseDetail entry={entry} sources={sources} onSelection={setSelection} />,
        detailFooter: entry => ({ primary: {
            label: t('settingsPlugins.pendingChangeReviewAction'),
            ...(!selection?.pointer || selection.key !== keyOf(entry) ? { disabledReason: t('common.loading') } : {}),
            onPress: async () => {
                if (!catalog.execution.isCurrent() || selection?.key !== keyOf(entry) || !selection.pointer) return null;
                props.onClose();
                router.push(buildPluginListingRoute(props.params.host ?? 'settings', selection.pointer));
                return null;
            },
        } }),
    };
    return <CapabilityAddModalBody {...props} config={config} />;
}

type GitDraft = Readonly<{
    locator: string;
    subdirectory: string;
    /** The preview belongs to the exact link it read; editing the link drops it. */
    preview: Readonly<{ key: string; result: PluginGitSourcePreviewResult | 'loading' }> | null;
}>;
const EMPTY_GIT_DRAFT: GitDraft = Object.freeze({ locator: '', subdirectory: '', preview: null });

/**
 * The Git mode of the shared Add dialog (lab ideas-1118-platform scene 1, "Add from GitHub"), in the dialog's own input
 * shape (`renderFound`, as Skills' link mode): the repository link with Preview beside it and the optional folder lead
 * the list; Preview shows what the link resolves to on the selected Machine (name, release or default branch, commit,
 * what it contains and what will not be imported) through `plugins.git.preview`, which installs nothing, as the found
 * row with its details beside it. The dialog's pinned footer carries the install note and the one primary, Review,
 * which leads to the listing's single evaluated confirmation through `plugins.install`.
 */
function PluginGitSourceInput({ ctx, draft, onDraftChange, onAccepted, onPreview, gitAccount }: Readonly<{
    ctx: CapabilityAddInputContext;
    draft: GitDraft;
    onDraftChange: React.Dispatch<React.SetStateAction<GitDraft>>;
    onAccepted: () => void;
    onPreview: (source: PluginGitSourceV1) => Promise<PluginGitSourcePreviewResult | null>;
    gitAccount?: ActiveServerAccountScopeLifetime | undefined;
}>) {
    const edge = useAddDialogEdge();
    const { theme } = useUnistyles();
    const { locator, subdirectory, preview } = draft;
    const parsed = PluginGitSourceV1Schema.safeParse({ locator: locator.trim(), subdirectory: subdirectory.trim() || undefined });
    const sourceKey = parsed.success ? JSON.stringify([parsed.data.locator, parsed.data.subdirectory ?? '']) : null;
    const current = preview && preview.key === sourceKey ? preview.result : null;
    const requestPreview = () => {
        if (!parsed.success || sourceKey === null) return;
        const key = sourceKey;
        onDraftChange(now => ({ ...now, preview: { key, result: 'loading' } }));
        // No result means the page's Account or Machine changed under the read: drop it, Preview stays beside the field.
        void onPreview(parsed.data).then((result) => onDraftChange((now) => now.preview?.key === key
            ? { ...now, preview: result ? { key, result } : null } : now));
    };
    const [reviewing, setReviewing] = React.useState(false);
    const ready = current !== null && current !== 'loading' && current.kind === 'preview';
    const review = async () => {
        if (!ready || reviewing) return;
        setReviewing(true);
        try {
            const refusal = await current.review(onAccepted);
            if (refusal) onDraftChange(now => now.preview?.result === current ? { ...now, preview: { key: now.preview.key, result: refusal } } : now);
        } finally {
            setReviewing(false);
        }
    };
    const previewed = ready ? current.preview : null;
    // A link resolves to one plugin, so its details are the answer: they open as each preview lands (a phone pushes them).
    const openDetail = ctx.openDetail;
    React.useEffect(() => {
        if (previewed) openDetail(GIT_PREVIEW_KEY);
    }, [previewed, openDetail]);
    const field = (
        <View style={gitStyles.fields}>
            <View style={gitStyles.fieldRow}>
                <View style={gitStyles.field}>
                    <FieldTextInput testID={`${TEST_ID}.git.url`} value={locator} onChangeText={next => onDraftChange(now => ({ ...now, locator: next }))}
                        accessibilityLabel={t('settingsPlugins.gitInstall.repository')} placeholder={t('settingsPlugins.gitInstall.repository')}
                        inputMode="url" autoCapitalize="none" autoFocus monospace returnKeyType="go"
                        onSubmitEditing={requestPreview} />
                </View>
                <RoundButton testID={`${TEST_ID}.git.preview`} size="normal" display="secondary"
                    title={t('settingsPlugins.gitInstall.preview')} disabled={!parsed.success}
                    loading={current === 'loading'} onPress={requestPreview} />
            </View>
            <FieldTextInput testID={`${TEST_ID}.git.subdirectory`} value={subdirectory} onChangeText={next => onDraftChange(now => ({ ...now, subdirectory: next }))}
                accessibilityLabel={t('settingsPlugins.gitInstall.subdirectory')} placeholder={t('settingsPlugins.gitInstall.subdirectory')}
                autoCapitalize="none" monospace onSubmitEditing={requestPreview} />
        </View>
    );
    // Before a preview the body under the link says only what is happening or what to fix.
    const empty = (
        <View style={[gitStyles.state, edge]}>
            {current === 'loading' && parsed.success ? (
                // Reading a repository can take a while: say what is happening, not only a busy button.
                <SurfaceStateCard testID={`${TEST_ID}.git.previewReading`} kind="loading" size="line"
                    title={t('settingsPlugins.gitInstall.previewReading', { repository: pluginGitRepositoryLabel(parsed.data.locator) })} />
            ) : null}
            {current && current !== 'loading' && current.kind === 'failed' ? current.needsMachine && gitAccount
                ? <PluginGitMachineRecovery account={gitAccount} failure={current} onRetry={requestPreview} />
                : <GitPreviewFailureCard failure={current} onRetry={requestPreview} /> : null}
        </View>
    );
    return ctx.renderFound<GitPreview>({
        field,
        items: previewed ? [previewed] : NO_GIT_PREVIEW,
        itemKey: gitPreviewKey,
        anatomy: GIT_PREVIEW_ANATOMY,
        empty,
        renderDetail: preview => <PluginGitPreviewSummary preview={preview} />,
        footer: (
            <CapabilityAddFooter testID={`${TEST_ID}.git.footer`}
                start={<Text variant="meta" style={{ color: theme.colors.text.secondary }}>{t('settingsPlugins.gitInstall.latestNote')}</Text>}>
                <RoundButton testID={`${TEST_ID}.git.review`} size="normal" title={t('settingsPlugins.pendingChangeReviewAction')}
                    disabled={!ready} loading={reviewing} onPress={() => { void review(); }} />
            </CapabilityAddFooter>
        ),
    });
}

function GitPreviewFailureCard({ failure, onRetry, retryDisabled }: Readonly<{
    failure: PluginGitPreviewFailure;
    onRetry: () => void;
    retryDisabled?: boolean;
}>) {
    return <SurfaceStateCard testID={`${TEST_ID}.git.previewFailed`} kind="error" size="line" title={failure.message}
        {...(failure.retryable ? { action: { label: t('common.retry'), onPress: onRetry, disabled: retryDisabled } } : {})} />;
}

/** Git recovery uses the Store's exact Machine selection while keeping the link in the open dialog. */
function PluginGitMachineRecovery({ account, failure, onRetry }: Readonly<{
    account: ActiveServerAccountScopeLifetime;
    failure: PluginGitPreviewFailure;
    onRetry: () => void;
}>) {
    const subscribe = React.useCallback((retired: () => void) => {
        const subscription = account.onRetire(retired);
        return () => subscription.dispose();
    }, [account]);
    const current = React.useSyncExternalStore(subscribe, account.isCurrent, account.isCurrent);
    const selection = useMachineAdministrationTargetSelection(MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins, {
        accountScope: account.scope, enabled: current,
    });
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    if (!current) return null;
    if (!selection.selectedTarget && selection.candidates.length === 0) {
        return <GitPreviewFailureCard failure={failure} onRetry={onRetry} />;
    }
    const machineLabel = t('settingsPlugins.administrationMachineTitle');
    return <View style={gitStyles.fields}>
        <HappierField label={machineLabel} theme={pluginTheme}>
            <MachineAdministrationTargetSelector presentation="field" selection={selection}
                testIDPrefix={`${TEST_ID}.git.machine`} chipLabel={machineLabel} />
        </HappierField>
        <GitPreviewFailureCard failure={failure} onRetry={onRetry} retryDisabled={!selection.canExecute} />
    </View>;
}

type GitPreview = Extract<PluginGitSourcePreviewResult, { kind: 'preview' }>['preview'];
const NO_GIT_PREVIEW: readonly GitPreview[] = Object.freeze([]);
// One link previews one plugin: its row is the found set of one.
const GIT_PREVIEW_KEY = 'git-preview';
const gitPreviewKey = () => GIT_PREVIEW_KEY;
const GIT_PREVIEW_ANATOMY = buildCapabilityCollectionAnatomy<GitPreview>({
    title: preview => preview.summary.title,
    description: preview => preview.summary.description ?? null,
    mark: preview => <PluginMark title={preview.summary.title} pluginId={preview.summary.itemId || preview.summary.title} size="row" />,
    facts: preview => ({ source: { kind: 'registry', label: pluginGitRepositoryLabel(preview.source.locator) },
        extra: [t('settingsPlugins.gitInstall.commit', { commit: preview.resolvedCommit.slice(0, 7) })] }),
    accessibilityLabel: preview => preview.summary.title,
    testID: () => `${TEST_ID}.git.row`,
});

/** What the previewed link holds, in the listing's own words: identity, where it resolves, contents, what is left out. */
function PluginGitPreviewSummary({ preview }: Readonly<{ preview: GitPreview }>) {
    const { theme } = useUnistyles();
    const { summary } = preview;
    const facts = [
        summary.publisher?.name,
        describePluginGitCoordinate(preview.source).join(' · '),
        preview.release.kind === 'stableRelease'
            ? t('settingsPlugins.gitInstall.latestRelease', { tag: preview.release.tag })
            : t('settingsPlugins.gitInstall.defaultBranch'),
        t('settingsPlugins.gitInstall.commit', { commit: preview.resolvedCommit.slice(0, 7) }),
    ].filter((fact): fact is string => Boolean(fact));
    const contents = describePluginContentCounts(summary.vendorPlugin?.contentCounts);
    const omissions = describePluginContentOmissions(summary.vendorPlugin?.notImported);
    return (
        <View testID={`${TEST_ID}.git.previewSummary`} style={gitStyles.preview}>
            <CapabilityDetailHeader testID={`${TEST_ID}.git.previewHeader`} title={summary.title}
                purpose={summary.description ?? undefined}
                mark={<PluginMark title={summary.title} pluginId={summary.itemId || summary.title} size="page" />}
                facts={{ source: { kind: 'registry', label: facts[0] ?? summary.title }, extra: facts.slice(1) }}
                details={contents.length > 0 || omissions.length > 0 ? (
                    <View style={gitStyles.previewDetails}>
                        {contents.length > 0 ? (
                            <Text variant="body" style={{ color: theme.colors.text.primary }} testID={`${TEST_ID}.git.contents`}>{contents.join(' · ')}</Text>
                        ) : null}
                        {omissions.length > 0 ? (
                            <Text variant="meta" style={{ color: theme.colors.text.secondary }} testID={`${TEST_ID}.git.notImported`}>
                                {`${t('settingsPlugins.gitInstall.notImported')} · ${omissions.join(', ')}`}
                            </Text>
                        ) : null}
                    </View>
                ) : undefined} />
        </View>
    );
}

const gitStyles = StyleSheet.create((theme) => ({
    fields: { gap: theme.space.s12 },
    fieldRow: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    state: { paddingTop: theme.space.s16 },
    field: { flex: 1, minWidth: 0 },
    preview: { gap: theme.space.s8, paddingTop: theme.space.s8 },
    previewDetails: { gap: theme.space.s4 },
}));

function PluginAddBrowseDetail({ entry, sources, onSelection }: Readonly<{
    entry: PluginMarketplaceCatalogEntry;
    sources: ReturnType<typeof useRegistrySources>;
    onSelection: (selection: Selection) => void;
}>) {
    // Native identity and the published pin select one body; package/trust facts never come from a title or route guess.
    const detail = usePluginCatalogWithSources({ enabled: entry.itemId !== undefined, selection: { sourceId: entry.sourceId, itemId: entry.itemId ?? '',
        ...(entry.version ? { version: entry.version } : {}) } }, sources);
    return <PluginAddDetail entry={entry} detail={detail} onSelection={onSelection} />;
}

function PluginAddDetail({ entry, detail, onSelection }: Readonly<{
    entry: PluginMarketplaceCatalogEntry;
    detail: Pick<ReturnType<typeof usePluginCatalogWithSources>,
        'discoverEntries' | 'selectedItem' | 'current' | 'loadingDiscover' | 'discoverError' | 'refreshDiscover'>;
    onSelection: (selection: Selection) => void;
}>) {
    const selected = detail.discoverEntries[0];
    const selectedItem = detail.selectedItem;
    React.useEffect(() => {
        onSelection({ key: keyOf(entry), pointer: detail.current && selected && selectedItem && (selectedItem.summary.version || selected.gitCatalogItemId)
            ? { sourceId: selected.sourceId, pluginId: selected.id, itemId: selectedItem.summary.itemId, version: selectedItem.summary.version }
            : null });
    }, [entry.sourceId, entry.itemId, detail.current, selected, selectedItem, onSelection]);
    if (!selected) return <SurfaceStateCard kind={detail.loadingDiscover ? 'loading' : detail.discoverError ? 'error' : 'unavailable'} size="line"
        title={detail.loadingDiscover ? t('common.loading') : detail.discoverError ?? t('settingsPlugins.surfaces.listingNotFoundTitle')}
        action={{ label: t('common.retry'), onPress: detail.refreshDiscover }} />;
    return <>
        <CapabilityDetailHeader testID={`${TEST_ID}.detail.header`} title={selected.title} purpose={selected.description ?? undefined}
            mark={<PluginMark title={selected.title} pluginId={selected.id} size="page" />}
            facts={{ source: { kind: 'registry', label: selected.sourceTitle },
                extra: [selected.publisher.displayName, selected.version, catalogReviewStatusLabel(selected)].filter((fact): fact is string => Boolean(fact)) }} />
        <CapabilityAddDetailAction />
        <PluginListingAddsSection entry={selected} />
        <PluginListingFacts entry={selected} />
    </>;
}
