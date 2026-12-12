import * as React from 'react';
import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { MarketplaceCatalogReferenceV1 } from '@happier-dev/protocol/marketplace';
import { CommunityIndexEngagementV1Schema, isWave2CommunityArtifactKindV1, type CommunityIndexEngagementV1,
    type RegistryItemV1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { CapabilityAddDetailAction, type CapabilityListingConfig } from '@/components/capabilities/add/CapabilityAddModal';
import { CapabilityDetailHeader } from '@/components/capabilities/detail/CapabilityDetailHeader';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { useRegistryItem } from '@/registries/useRegistryItem';
import { useRegistrySourceDescriptor } from '@/registries/useRegistrySourceRevision';
import { PluginListingFacts } from '@/components/settings/plugins/listing/PluginListingFacts';
import { admitRegistrySummaryMark } from '@/registries/registryBrandMark';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { t } from '@/text';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useStoreBrowserProfileScope, useStoreMachineScope } from '@/components/settings/plugins/model/useStoreMachineScope';
import { mcpServerRoute } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { skillHref } from '@/components/settings/skills/skillsCollectionModel';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { StoreMcpListing, type StoreMcpListingState } from './StoreMcpListing';
import { StoreSkillListing, type StoreSkillListingState } from './StoreSkillListing';
import { StoreAgentListing, type StoreAgentListingState } from './StoreAgentListing';
import { StorePluginListing, type StorePluginListingState } from './StorePluginListing';
import { resolveStoreContributionRoute } from './catalog/useStoreOpenReference';
import { StoreStarterListing, type StoreStarterListingState } from './StoreStarterListing';
import { StorePayloadPreview } from './catalog/StorePayloadPreviewView';
import { isStoreArtifactPayload, isStoreExactDocumentPayload } from './catalog/storePayloadPreview';
import { StoreListingFacts, type StoreListingFactRow } from './StoreListingFacts';
import { showStoreReportSheet } from './community/showStoreReportSheet';
import { useCommunityReportTarget } from './community/useCommunityReportScope';
import { StoreItemMark } from './catalog/StoreItemMark';
import { storeKindWord } from './catalog/storeKindCopy';
import { storeCommunityFacts } from './catalog/storeCommunityFacts';
import { presentBrowserExtensionInstallForm } from './submitBrowserExtensionMutation';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { presentActionExecutionResult } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { Modal } from '@/modal';
import { StoreThemeListingController } from './StoreThemeListingController';
import type { StoreThemeListingViewProps } from './storeThemeViewTypes';

type RegistryListingState = Readonly<{
    config: CapabilityListingConfig<RegistryItemV1>;
    item: RegistryItemV1 | null;
    resolving: boolean;
    error: ReturnType<typeof useRegistryItem>['error'];
    status: ReturnType<typeof useRegistryItem>['status'];
    refresh: ReturnType<typeof useRegistryItem>['refresh'];
}>;

/** Every reviewable frozen copy is adoptable (an asset pack installs as the Account's pack), except a Workflow published before the bundled Store format. */
function isAdoptableStoreArtifact(payload: RegistryItemV1['payload']) {
    if (isWave2CommunityArtifactKindV1(payload.kind) || payload.kind === 'asset') return true;
    return isStoreArtifactPayload(payload) && (payload.kind !== 'workflow' || 'format' in payload);
}

/** A Community listing's byline and the index's factual adoption counts, as header facts (the cards' own words). */
function storeListingFacts(summary: RegistryItemV1['summary']): string[] {
    const { creator, counts } = storeCommunityFacts(summary);
    return [...creator, ...counts];
}

/** What the listing states below its content: its version and date, terms, where it comes from and its source. */
function storeListingFactRows(item: RegistryItemV1, sourceTitle: string | undefined): StoreListingFactRow[] {
    const { summary, payload } = item;
    const version = 'version' in payload && payload.version ? String(payload.version) : summary.version;
    const { repository, website } = summary.links ?? {};
    return [
        ...(version ? [{ key: 'version', label: t('common.version'), value: version }] : []),
        ...(summary.updatedAt ? [{ key: 'published', label: t('settingsPets.store.published'), value: formatCalendarDate(summary.updatedAt) }] : []),
        ...(summary.license?.trim() ? [{ key: 'licence', label: t('settingsPets.store.licence'), value: summary.license.trim() }] : []),
        ...(sourceTitle ? [{ key: 'source', label: t('settingsPlugins.surfaces.listingSource'), value: sourceTitle }] : []),
        ...(repository ? [{ key: 'repository', label: t('settingsPlugins.catalog.repository'), value: repository, url: repository }] : []),
        ...(website ? [{ key: 'website', label: t('settingsPlugins.catalog.homepage'), value: website, url: website }] : []),
    ];
}

type StoreListingEngagementMutation =
    | Readonly<{ kind: 'like'; actionId: typeof COMMUNITY_INDEX_ACTION_IDS_V1.like; input: Readonly<{ slug: string; liked: boolean }> }>
    | Readonly<{ kind: 'follow'; actionId: typeof COMMUNITY_INDEX_ACTION_IDS_V1.follow; input: Readonly<{ accountId: string; following: boolean }> }>;

type StoreListingEngagement = Readonly<{ identity: string; value: CommunityIndexEngagementV1 }>;

/**
 * Store detail invokes the Index's typed actions only through the Account whose
 * Home actually serves this listing. The checked state comes from that same
 * Home's private read rather than the public Registry representation.
 */
function useStoreListingEngagementMenu(
    scope: ServerAccountScope | null,
    summary: RegistryItemV1['summary'] | null | undefined,
): readonly PageHeaderMenuAction[] {
    const { executeForPresentation, executeValue, ready } = useMountedActionExecution(scope);
    const engagementIdentity = React.useMemo(() => scope && summary
        ? JSON.stringify([scope.serverId, scope.accountId, summary.itemId, summary.publisher?.accountId ?? null])
        : null, [scope, summary]);
    const [busy, setBusy] = React.useState<Readonly<{ kind: 'like' | 'follow'; identity: string }> | null>(null);
    const [engagement, setEngagement] = React.useState<StoreListingEngagement | null>(null);
    const engagementIdentityRef = React.useRef(engagementIdentity);
    engagementIdentityRef.current = engagementIdentity;
    const likeId = COMMUNITY_INDEX_ACTION_IDS_V1.like;
    const followId = COMMUNITY_INDEX_ACTION_IDS_V1.follow;
    const engagementReadId = COMMUNITY_INDEX_ACTION_IDS_V1.engagementRead;
    const readEngagement = React.useCallback(async () => {
        if (!scope || !summary || !ready) return null;
        return CommunityIndexEngagementV1Schema.parse(await executeValue(engagementReadId, { slug: summary.itemId }));
    }, [engagementReadId, executeValue, ready, scope, summary]);
    React.useEffect(() => {
        let active = true;
        const identity = engagementIdentity;
        setEngagement(null);
        void readEngagement().then(
            next => { if (active) setEngagement(next && identity ? { identity, value: next } : null); },
            () => { if (active) setEngagement(null); },
        );
        return () => { active = false; };
    }, [readEngagement]);
    const run = React.useCallback(async (mutation: StoreListingEngagementMutation) => {
        if (!ready || !engagementIdentity) return;
        const pending = { kind: mutation.kind, identity: engagementIdentity } as const;
        setBusy(pending);
        try {
            const result = await executeForPresentation(mutation.actionId, mutation.input);
            if (result && engagementIdentityRef.current === pending.identity) {
                presentActionExecutionResult(result);
                if (result.ok) setEngagement(current => current?.identity === pending.identity ? {
                    ...current,
                    value: mutation.kind === 'like'
                        ? { ...current.value, liked: mutation.input.liked }
                        : { ...current.value, following: mutation.input.following },
                } : current);
            }
        } catch (error) {
            if (engagementIdentityRef.current === pending.identity) {
                Modal.alert(t('common.error'), error instanceof Error ? error.message : t('common.unknown'));
            }
        } finally {
            setBusy(current => current === pending ? null : current);
        }
    }, [engagementIdentity, executeForPresentation, ready]);
    return React.useMemo(() => {
        if (!scope || !summary || !engagement || engagement.identity !== engagementIdentity) return [];
        const value = engagement.value;
        const menu: PageHeaderMenuAction[] = [{
            id: 'like', title: getActionSpec(likeId).title, testID: 'store.listing.like',
            checked: value.liked, disabled: !ready, loading: busy?.identity === engagementIdentity && busy.kind === 'like',
            onSelect: () => run({ kind: 'like', actionId: likeId, input: { slug: summary.itemId, liked: !value.liked } }),
        }];
        const creatorAccountId = summary.publisher?.accountId;
        if (creatorAccountId && creatorAccountId !== scope.accountId) menu.push({
            id: 'follow', title: value.following ? t('session.follow.unfollow') : getActionSpec(followId).title,
            testID: 'store.listing.follow',
            disabled: !ready, loading: busy?.identity === engagementIdentity && busy.kind === 'follow',
            onSelect: () => run({ kind: 'follow', actionId: followId, input: { accountId: creatorAccountId, following: !value.following } }),
        });
        return menu;
    }, [busy, engagement, engagementIdentity, followId, likeId, ready, run, scope, summary]);
}

/** Catalog selection and presentation only; the existing browser Action owns acquisition, review and restart. */
function StoreBrowserExtensionListing({ reference, children }: Readonly<{
    reference: Extract<MarketplaceCatalogReferenceV1, { type: 'registryItem' }>;
    children: (state: RegistryListingState) => React.ReactNode;
}>): React.ReactNode {
    const read = useRegistryItem({ kind: 'browserExtension', sourceId: reference.sourceId,
        itemId: reference.itemId, ...(reference.version ? { version: reference.version } : {}) });
    const sourceTitle = useRegistrySourceDescriptor(reference.sourceId)?.title;
    const scope = useAccountSettingsScope();
    const execution = useMountedActionExecution(scope);
    const { binding, execute, getSignal } = execution;
    // A profile's Extensions section opened the Store for one Machine and profile: the form starts there.
    const seedMachineId = useStoreMachineScope()?.machineId ?? null;
    const seedProfileId = useStoreBrowserProfileScope();
    const config = React.useMemo<CapabilityListingConfig<RegistryItemV1>>(() => ({
        catalog: { itemKey: item => item.summary.itemId },
        renderDetail: item => <><CapabilityDetailHeader title={item.summary.title} purpose={item.summary.description}
            mark={<StoreItemMark facts={{ kind: 'browserExtension', title: item.summary.title,
                brand: admitRegistrySummaryMark(item.summary).brandMark }} size={40} />}
            facts={{ extra: [storeKindWord('browserExtension')] }} testID="store.browserExtension.header" /><CapabilityAddDetailAction />
            {item.payload.kind === 'browserExtension' ? <PluginListingFacts browserExtension={item.payload.listing ?? {}}
                publisher={item.summary.publisher?.name} sourceTitle={sourceTitle} testID="store.browserExtension.facts" /> : null}</>,
        detailFooter: item => ({ primary: { label: t('capabilities.store.add'),
            ...(!execution.ready ? { disabledReason: t('common.loading') } : {}),
            onPress: async () => {
                if (item.payload.kind !== 'browserExtension') return null;
                presentBrowserExtensionInstallForm({ title: item.summary.title, description: item.summary.description ?? null,
                    source: item.payload.extension, execution: { binding, execute, getSignal }, seedMachineId, seedProfileId });
                return null;
            } } }),
        testID: 'store.browserExtension',
    }), [read.item, read.loading, execution.ready, binding, execute, getSignal, seedMachineId, seedProfileId, sourceTitle]);
    return children({ config, item: read.item, resolving: read.loading, error: read.error, status: read.status, refresh: read.refresh });
}

export type StoreListingState =
    | Readonly<{ kind: 'theme'; view: StoreThemeListingViewProps }>
    | (Readonly<{ kind: 'mcpServer' }> & StoreMcpListingState)
    | (Readonly<{ kind: 'skill' }> & StoreSkillListingState)
    | (Readonly<{ kind: 'agent' }> & StoreAgentListingState)
    | (Readonly<{ kind: 'plugin' }> & StorePluginListingState)
    | (Readonly<{ kind: 'browserExtension' | 'designTemplate' | 'designSystem' | 'asset' | 'workflow' | Wave2CommunityArtifactKindV1 }> & RegistryListingState)
    | (Readonly<{ kind: 'starter' }> & StoreStarterListingState)
    | Readonly<{ kind: 'continuation'; href: string }>
    | Readonly<{ kind: 'unavailable' }>;

const styles = StyleSheet.create(theme => ({
    consequence: { color: theme.colors.text.secondary },
    content: { marginTop: theme.space.s24 },
}));

function StoreArtifactListing({ kind, reference, children }: Readonly<{
    kind: 'designTemplate' | 'designSystem' | 'asset' | 'workflow' | Wave2CommunityArtifactKindV1;
    reference: Extract<MarketplaceCatalogReferenceV1, { type: 'registryItem' }>;
    children: (state: RegistryListingState) => React.ReactNode;
}>): React.ReactNode {
    const read = useRegistryItem({ kind, sourceId: reference.sourceId, itemId: reference.itemId,
        ...(reference.version ? { version: reference.version } : {}) });
    const reportTarget = useCommunityReportTarget(reference.sourceId);
    const reportScope = reportTarget?.kind === 'governed' ? reportTarget.scope : null;
    const recipient = useActiveServerAccountScope();
    const sourceTitle = useRegistrySourceDescriptor(reference.sourceId)?.title;
    const engagementMenu = useStoreListingEngagementMenu(reportScope, read.item?.summary);
    const config = React.useMemo<CapabilityListingConfig<RegistryItemV1>>(() => ({
        testID: `store.${kind}`,
        catalog: { itemKey: item => item.summary.itemId },
        renderDetail: item => <>
            <CapabilityDetailHeader title={item.summary.title} purpose={item.summary.description}
                mark={<StoreItemMark facts={{ kind, title: item.summary.title }} size={40} />}
                facts={{ extra: storeListingFacts(item.summary) }} testID={`store.${kind}.header`}
                {...(engagementMenu.length > 0 || reportTarget ? { menuItems: [
                    ...engagementMenu,
                    ...(reportTarget ? [{ id: 'report', title: t('capabilities.store.community.report.entry'),
                        icon: 'flag' as const, testID: 'store.listing.report', onSelect: () => showStoreReportSheet({
                            target: reportTarget, slug: item.summary.itemId, name: item.summary.title }) }] : []),
                ] } : {})} />
            {recipient && isAdoptableStoreArtifact(item.payload) ? <CapabilityAddDetailAction /> : null}
            {item.payload.kind === 'asset' || isStoreArtifactPayload(item.payload) || isStoreExactDocumentPayload(item.payload)
                ? <View style={styles.content}><StorePayloadPreview payload={item.payload} title={item.summary.title}
                    exact={isStoreExactDocumentPayload(item.payload)} /></View> : null}
            <StoreListingFacts facts={storeListingFactRows(item, sourceTitle)} testID={`store.${kind}.facts`} />
        </>,
        ...(recipient ? { detailFooter: (item: RegistryItemV1) => ({
            provenance: <Text variant="meta" style={styles.consequence}>{t(item.payload.kind === 'asset'
                ? 'capabilities.store.community.listing.useAddsPack' : 'capabilities.store.community.listing.useCopies')}</Text>,
            primary: { label: t('common.use'), onPress: async () => {
                const { payload } = item;
                if (!isAdoptableStoreArtifact(payload)) return null;
                const source = { sourceId: item.summary.sourceId, itemId: item.summary.itemId, version: payload.version };
                const lifetime = captureActiveServerAccountScopeLifetime();
                if (!lifetime || lifetime.scope.serverId !== recipient.serverId || lifetime.scope.accountId !== recipient.accountId) return null;
                const adoption = await import('./community/adoptStoreItem');
                const itemId = payload.kind === 'workflow'
                    ? await adoption.adoptStoreWorkflow(source, lifetime)
                    : isWave2CommunityArtifactKindV1(payload.kind)
                        ? await adoption.adoptStoreWave2Artifact(payload.kind, source, lifetime)
                        : payload.kind === 'designTemplate' || payload.kind === 'designSystem'
                            ? await adoption.adoptStoreDesign(payload.kind, source, lifetime)
                            : payload.kind === 'asset'
                                ? await adoption.adoptStoreAssetPack(source, lifetime)
                                : null;
                if (!itemId) return null;
                adoption.recordStoreUse(reportScope, source);
                return { itemId, then: 'stay' as const };
            } },
        }) } : {}),
    }), [engagementMenu, kind, recipient, reportScope, reportTarget, sourceTitle]);
    return children({ config, item: read.item, resolving: read.loading, error: read.error, status: read.status, refresh: read.refresh });
}

/** Validated native ref in; native controller/props out. S40-UI (Apps: STORE-APP-UI) owns detail, pane and page composition. */
export function StoreListingController(props: Readonly<{
    reference: Exclude<MarketplaceCatalogReferenceV1, { type: 'software' }>;
    onClose: () => void;
    continuationId?: string;
    children: (state: StoreListingState) => React.ReactNode;
}>): React.ReactNode {
    const { reference, children, onClose } = props;
    const router = useRouter();
    const openMcp = React.useCallback<NonNullable<React.ComponentProps<typeof StoreMcpListing>['onAdded']>>((serverId, options) => {
        const result = runGuardedNavigation(() => router.push(mcpServerRoute(serverId, options) as never));
        if (result !== true) fireAndForget(result, { tag: 'StoreListingController.mcp' });
    }, [router]);
    const openSkill = React.useCallback((skillId: string) => {
        const result = runGuardedNavigation(() => router.push(skillHref(skillId) as never));
        if (result !== true) fireAndForget(result, { tag: 'StoreListingController.skill' });
    }, [router]);
    if (reference.type !== 'registryItem') {
        const href = resolveStoreContributionRoute(reference);
        return children(href ? { kind: 'continuation', href } : { kind: 'unavailable' });
    }
    const key = JSON.stringify([reference.kind, reference.sourceId, reference.itemId, reference.version ?? null]);
    const kind = reference.kind;
    switch (kind) {
        case 'theme': return <StoreThemeListingController key={key} listing={reference}>
            {view => children({ kind: 'theme', view })}</StoreThemeListingController>;
        case 'designTemplate':
        case 'designSystem':
        case 'workflow':
        case 'asset':
        case 'botTemplate':
        case 'prompt':
        case 'promptBundle':
        case 'role':
        case 'launchProfile':
        case 'board':
        case 'widget':
        case 'approvalProfile':
        case 'projectSetup': return <StoreArtifactListing key={key} kind={kind} reference={reference}>
            {state => children({ kind, ...state })}</StoreArtifactListing>;
        case 'starter': return <StoreStarterListing key={key} reference={reference}>
            {state => children({ kind: 'starter', ...state })}</StoreStarterListing>;
        case 'browserExtension': return <StoreBrowserExtensionListing key={key} reference={reference}>
            {state => children({ kind: 'browserExtension', ...state })}</StoreBrowserExtensionListing>;
        case 'mcpServer': return <StoreMcpListing key={key} selection={reference} onClose={onClose} onAdded={openMcp} continuationId={props.continuationId}>
            {state => children({ kind: 'mcpServer', ...state })}</StoreMcpListing>;
        case 'skill': return <StoreSkillListing key={key} selection={reference} onClose={onClose} onAdded={openSkill}>
            {state => children({ kind: 'skill', ...state })}</StoreSkillListing>;
        case 'agent': return <StoreAgentListing key={key} selection={reference} onClose={onClose}>
            {state => children({ kind: 'agent', ...state })}</StoreAgentListing>;
        case 'plugin': return <StorePluginListing key={key} reference={reference}>
            {state => children({ kind: 'plugin', ...state })}</StorePluginListing>;
        default: return children({ kind: 'unavailable' });
    }
}
