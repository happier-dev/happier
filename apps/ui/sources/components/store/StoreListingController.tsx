import * as React from 'react';
import { storePublisherLine } from './catalog/StoreVerifiedBadge';
import { isStorePublisherVerified } from './catalog/storeCommunityFacts';
import type { MarketplaceCatalogReferenceV1 } from '@happier-dev/protocol/marketplace';
import { isRegistryVersionUpdateV1 } from '@happier-dev/protocol/registries';
import { isWave2CommunityArtifactKindV1,
    type RegistryItemPointerV1, type RegistryItemV1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { PortableCrewContents } from '@/components/settings/crews/PortableCrewContents';
import { useOpenCrewDraft } from '@/components/settings/crews/useOpenCrewDraft';
import { crewRoute, crewSettingsHref } from '@/components/settings/crews/crewCollectionRoutes';
import { crewStoreCopyActions, indexCrewStoreCopies, matchCrewStoreCopy } from '@/components/settings/crews/crewStoreCopy';
import { useCrewChanges, useCrewCollection, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CapabilityAddDetailAction, type CapabilityListingConfig } from '@/components/capabilities/add/CapabilityAddModal';
import { CapabilityDetailHeader } from '@/components/capabilities/detail/CapabilityDetailHeader';
import { describeRegistrySourceFailure } from '@/registries/describeRegistrySourceStatus';
import { useRegistryItem } from '@/registries/useRegistryItem';
import { useRegistryActionRead } from '@/registries/useRegistryActionRead';
import { useRegistrySourceDescriptor } from '@/registries/useRegistrySourceRevision';
import { PluginListingFacts } from '@/components/settings/plugins/listing/PluginListingFacts';
import { admitRegistrySummaryMark } from '@/registries/registryBrandMark';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { t } from '@/text';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { useStoreBrowserProfileScope, useStoreChosenMachine } from '@/components/settings/plugins/model/useStoreMachineScope';
import { mcpServerRoute } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { skillHref } from '@/components/settings/skills/skillsCollectionModel';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { buildBotTemplateRecipientRoute } from '@/components/sessions/bots/templates/botTemplateRecipientDestination';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { StoreMcpListing, type StoreMcpListingState } from './StoreMcpListing';
import { StoreSkillListing, type StoreSkillListingState } from './StoreSkillListing';
import { StoreAgentListing, type StoreAgentListingState } from './StoreAgentListing';
import { StorePluginListing, type StorePluginListingState } from './StorePluginListing';
import { resolveStoreContributionRoute } from './catalog/useStoreOpenReference';
import { getStoreKindBinding } from './catalog/storeKinds';
import { storeListingVersion } from './catalog/storeListingVersion';
import type { StoreListingReference } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import type { SurfaceStateSize } from '@/components/ui/surfaces/SurfaceStateCard';
import { StoreSoftwareRouteListing } from './StoreSoftwarePage';
import { StoreKindSurface } from './StoreKindSurface';
import { StorePetListingController } from './StorePetListingController';
import { StorePluginThemeListingController } from './StorePluginThemeListingController';
import { StoreThemeListing } from './StoreThemeListing';
import { StoreStarterListing, type StoreStarterListingState } from './StoreStarterListing';
import { StorePayloadPreview } from './catalog/StorePayloadPreviewView';
import { isStoreArtifactPayload, isStoreExactDocumentPayload, isStorePreviewPayload, openStoreCrewCopy } from './catalog/storePayloadPreview';
import { StoreListingFacts, type StoreListingFactRow } from './StoreListingFacts';
import { StoreListingDetails } from './StoreListingDetails';
import { StoreListingGallery } from './StoreListingGallery';
import { storeReportMenuAction } from './community/showStoreReportSheet';
import { useCommunityReportTarget } from './community/useCommunityReportScope';
import { useStorePublishDestinations } from './publish/useStorePublishDestinations';
import { storePublishDestinationForSource,
    type StorePublishDestination } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { StoreItemMark } from './catalog/StoreItemMark';
import { useInstalledAssetCopy } from './catalog/storeAssetsInstalled';
import { HappyError } from '@/utils/errors/errors';
import { openStoreWorkflowDraft, readStoreWorkflowSetup, STORE_WORKFLOW_SETUP_MESSAGE } from './community/storeWorkflowDraft';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { storeCopyHref, useHeldStoreCopy } from './community/useHeldStoreCopy';
import { openStoreBotCopy, useStoreBotCopies } from './community/storeBotCopies';
import { StoreAssetPackInstalled } from './StoreAssetPackInstalled';
import { storeKindWord } from './catalog/storeKindCopy';
import { StoreListingByline, StoreListingLikeButton } from './community/StoreListingByline';
import { presentBrowserExtensionInstallForm } from './submitBrowserExtensionMutation';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useStoreListingEngagement } from './community/useStoreListingEngagement';
import { Modal } from '@/modal';
import { StoreThemeListingController, type StoreRegistryThemeListingState } from './StoreThemeListingController';

type RegistryListingState = Readonly<{
    config: CapabilityListingConfig<RegistryItemV1>;
    item: RegistryItemV1 | null;
    resolving: boolean;
    error: ReturnType<typeof useRegistryItem>['error'];
    status: ReturnType<typeof useRegistryItem>['status'];
    refresh: ReturnType<typeof useRegistryItem>['refresh'];
}>;

/** Every reviewable frozen copy is adoptable (an asset pack installs as the Account's pack), except a Workflow published before the bundled Store format. */
function isAdoptableStoreArtifact(payload: RegistryItemV1['payload']): payload is Extract<RegistryItemV1['payload'], { version: unknown }> {
    if (isWave2CommunityArtifactKindV1(payload.kind) || payload.kind === 'asset') return true;
    return isStoreArtifactPayload(payload) && (payload.kind !== 'workflow' || 'format' in payload);
}

/** What the listing states below its content: its version and date, terms, where it comes from and its source. */
function storeListingFactRows(item: RegistryItemV1, sourceTitle: string | undefined): StoreListingFactRow[] {
    const { summary } = item;
    const version = storeListingVersion(item);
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
    const seedMachineId = useStoreChosenMachine()?.machineId ?? null;
    const seedProfileId = useStoreBrowserProfileScope();
    const config = React.useMemo<CapabilityListingConfig<RegistryItemV1>>(() => ({
        catalog: { itemKey: item => item.summary.itemId },
        renderDetail: item => <><CapabilityDetailHeader title={item.summary.title} purpose={item.summary.description}
            details={isStorePublisherVerified(item.summary.publisher)
                ? storePublisherLine(item.summary.publisher, item.summary.publisher?.name ?? '', 'store.listing.verified') : null}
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
                    source: item.payload.extension, execution: { binding, execute, getSignal }, seedMachineId, seedProfileId,
                    ...(item.payload.listing ? { shownPermissions: item.payload.listing } : {}) });
                return null;
            } } }),
        testID: 'store.browserExtension',
    }), [read.item, read.loading, execution.ready, binding, execute, getSignal, seedMachineId, seedProfileId, sourceTitle]);
    return children({ config, item: read.item, resolving: read.loading, error: read.error, status: read.status, refresh: read.refresh });
}

export type StoreListingState =
    | StoreRegistryThemeListingState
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
    gallery: { marginVertical: theme.space.s24 },
}));

type StoreArtifactListingContent = Readonly<{
    render: (item: RegistryItemV1, recipient: ServerAccountScope | null) => React.ReactNode;
    hint: string;
    actionLabel: string;
    adopt: (source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime,
        destination: StorePublishDestination | undefined, onRecorded: () => void) => Promise<void>;
}>;

function StoreArtifactListing({ kind, reference, openRoute, children, content, presented = true }: Readonly<{
    kind: 'designTemplate' | 'designSystem' | 'asset' | 'workflow' | Wave2CommunityArtifactKindV1;
    reference: Extract<MarketplaceCatalogReferenceV1, { type: 'registryItem' }>;
    openRoute: (href: Href) => void;
    children: (state: RegistryListingState) => React.ReactNode;
    content?: StoreArtifactListingContent;
    presented?: boolean;
}>): React.ReactNode {
    const reportTarget = useCommunityReportTarget(reference.sourceId);
    const read = useRegistryItem({ kind, sourceId: reference.sourceId, itemId: reference.itemId,
        ...(reference.version ? { version: reference.version } : {}),
        ...(reportTarget ? { creatorProfile: true } : {}),
        ...(reportTarget ? { listingDetails: true } : {}) });
    const recipient = useActiveServerAccountScope();
    const botSource = React.useMemo(() => {
        const item = read.item;
        return presented && item?.payload.kind === 'botTemplate' ? {
            sourceId: item.summary.sourceId, itemId: item.summary.itemId, version: item.payload.version,
        } : null;
    }, [presented, read.item]);
    const { copies: botCopies, resolving: botCopiesResolving, retry: retryBotCopies } = useStoreBotCopies(recipient, botSource);
    const source = useRegistrySourceDescriptor(reference.sourceId);
    const sourceTitle = source?.title;
    const publicContents = reportTarget !== null && source !== undefined && !('token' in source && source.token);
    const storeScope = useAccountSettingsScope(!!reportTarget);
    const { destinations } = useStorePublishDestinations(storeScope);
    const destination = storePublishDestinationForSource(destinations, source);
    const refreshListing = React.useCallback(() => {
        fireAndForget(read.refresh(), { tag: 'store.listing.refresh' });
    }, [read.refresh]);
    const engagement = useStoreListingEngagement(destination, read.item?.summary, refreshListing);
    // The Like button beside Use carries the public count only when the footer shows it; otherwise the byline does.
    const likeInFooter = Boolean(recipient) && engagement.like !== null;
    const listedVersion = read.item?.payload.kind === 'asset' ? read.item.payload.version : reference.version;
    const { copy: packCopy, exact: packAdded, resolving: packResolving, retry: retryPack } = useInstalledAssetCopy(
        kind === 'asset' && recipient ? reference : null, listedVersion);
    // Prefer the copy made on this page while it is still in the Account's inventory.
    const listingKey = JSON.stringify([recipient, reference]);
    const [made, setMade] = React.useState<Readonly<{ listingKey: string; artifactId: string; version: string }> | null>(null);
    const openedVersion = read.item && 'version' in read.item.payload ? read.item.payload.version : null;
    const preferredArtifactId = made?.listingKey === listingKey && made.version === openedVersion ? made.artifactId : undefined;
    const { copy: heldCopy, resolving: heldCopyResolving, retry: retryHeldCopy, editorArtifactKind } =
        useHeldStoreCopy(read.item, recipient !== null, preferredArtifactId);
    const copyResolving = packResolving || heldCopyResolving;
    const retryCopy = retryPack ?? retryHeldCopy;
    const checksCopyUpdate = heldCopy !== null && editorArtifactKind === null && openedVersion !== null
        && heldCopy.version !== openedVersion;
    const copyUpdate = useRegistryActionRead('registries.updates.check', checksCopyUpdate ? {
        kind, source: { sourceId: reference.sourceId, itemId: reference.itemId, version: heldCopy.version },
    } : {}, value => value.results[0]?.upstream, undefined, checksCopyUpdate);
    const canUpdateCopy = checksCopyUpdate && isRegistryVersionUpdateV1(copyUpdate.value ?? undefined, openedVersion);
    const opensHeldCopy = heldCopy !== null && !canUpdateCopy;
    const uncheckedUpdate = checksCopyUpdate && copyUpdate.value?.state === 'unchecked' ? copyUpdate.value.reason : null;
    // Without an answer the listing can't say whether its version is the update; the copy still opens.
    const updateFailure = opensHeldCopy && checksCopyUpdate && (uncheckedUpdate !== null || copyUpdate.error !== null)
        ? describeRegistrySourceFailure(copyUpdate.status ?? uncheckedUpdate, sourceTitle) : null;
    const updatePending = checksCopyUpdate && copyUpdate.loading && updateFailure === null;
    const refreshUpdate = copyUpdate.refresh;
    const config = React.useMemo<CapabilityListingConfig<RegistryItemV1>>(() => ({
        testID: `store.${kind}`,
        catalog: { itemKey: item => item.summary.itemId },
        renderDetail: item => {
        // Only a kind that draws its own content (a design, a Workflow, a pack) shows that before the publisher's pictures.
        const galleryLeads = isStoreExactDocumentPayload(item.payload);
        const gallery = reportTarget && item.listingDetails?.galleryKeys ? <StoreListingGallery index={reportTarget}
            slug={item.summary.itemId} galleryKeys={item.listingDetails.galleryKeys} style={galleryLeads ? styles.content : styles.gallery} /> : null;
        return <>
            <CapabilityDetailHeader title={item.summary.title} purpose={item.summary.description}
                mark={<StoreItemMark facts={{ kind, title: item.summary.title, brand: item.payload.kind === 'asset' ? admitRegistrySummaryMark(item.summary).brandMark : undefined,
                    packArtwork: item.payload.kind === 'asset' ? item.payload.items[0] : undefined }} size={40} />}
                facts={{}} testID={`store.${kind}.header`}
                details={<StoreListingByline summary={item.summary} creatorProfile={item.creatorProfile}
                    follow={engagement.follow} showLikes={!likeInFooter} onRetryEngagement={engagement.retry} />}
                {...(reportTarget ? { menuItems: [storeReportMenuAction({
                    target: reportTarget, slug: item.summary.itemId, name: item.summary.title })], menuInPhoneBar: true } : {})} />
            {recipient && !packAdded && (opensHeldCopy || isAdoptableStoreArtifact(item.payload)) ? <CapabilityAddDetailAction /> : null}
            {packCopy ? <StoreAssetPackInstalled copy={packCopy} title={item.summary.title}
                {...(packAdded && engagement.like ? { accessory: <StoreListingLikeButton like={engagement.like}
                    likes={item.summary.adoption?.likes ?? null} /> } : {})} /> : null}
            {galleryLeads ? gallery : null}
            {content ? content.render(item, recipient) : item.payload.kind === 'asset' || isStorePreviewPayload(item.payload)
                ? <View style={styles.content}><StorePayloadPreview payload={item.payload} title={item.summary.title}
                    exact={isStoreExactDocumentPayload(item.payload)} published={publicContents}
                    exactLabel={publicContents ? undefined : t('tools.agentTeamView.content')} /></View> : null}
            {galleryLeads ? null : gallery}
            <StoreListingFacts facts={storeListingFactRows(item, sourceTitle)} testID={`store.${kind}.facts`} />
            <StoreListingDetails details={item.listingDetails} />
        </>;
        },
        ...(recipient && !packAdded ? { detailFooter: (item: RegistryItemV1) => {
            const { payload } = item;
            const workflowSetup = readStoreWorkflowSetup(payload);
            const migrationReason = workflowSetup === 'legacy_run_when_requires_manual_migration'
                ? t(STORE_WORKFLOW_SETUP_MESSAGE[workflowSetup]) : null;
            const canOpenCopy = opensHeldCopy || (heldCopy !== null && migrationReason !== null);
            const openBot = (version: string) => openRoute(buildBotTemplateRecipientRoute({
                kind: 'registry', registryItem: { sourceId: item.summary.sourceId, itemId: item.summary.itemId, version },
            }, recipient.serverId));
            const adopt = async () => {
                if (!isAdoptableStoreArtifact(payload)) return null;
                const source = { sourceId: item.summary.sourceId, itemId: item.summary.itemId, version: payload.version };
                const lifetime = captureActiveServerAccountScopeLifetime();
                if (!lifetime || lifetime.scope.serverId !== recipient.serverId || lifetime.scope.accountId !== recipient.accountId) return null;
                if (content) {
                    await content.adopt(source, lifetime, destination, refreshListing);
                    return null;
                }
                if (migrationReason) throw new HappyError(migrationReason, false, { code: workflowSetup });
                if (workflowSetup === 'unavailable') {
                    throw new HappyError(t(STORE_WORKFLOW_SETUP_MESSAGE.unavailable), false);
                }
                if (workflowSetup === 'draft') {
                    const draft = await openStoreWorkflowDraft(item, source, lifetime, destination);
                    if (!draft) throw new HappyError(t(STORE_WORKFLOW_SETUP_MESSAGE.unavailable), false);
                    openRoute(draft);
                    return null;
                }
                const adoption = await import('./community/adoptStoreItem');
                const itemId = payload.kind === 'workflow'
                    ? await adoption.adoptStoreWorkflow(source, lifetime)
                    : isWave2CommunityArtifactKindV1(payload.kind) && payload.kind !== 'crew'
                        ? heldCopy ? await adoption.updateStoreCopy(payload.kind, source, heldCopy.artifactId, lifetime, item.summary.title)
                            : await adoption.adoptStoreWave2Artifact(payload.kind, source, lifetime)
                        : payload.kind === 'designTemplate' || payload.kind === 'designSystem'
                            ? await adoption.adoptStoreDesign(payload.kind, source, lifetime)
                            : payload.kind === 'asset'
                                ? await adoption.adoptStoreAssetPack(source, lifetime)
                                : null;
                if (!itemId) return null;
                if (payload.kind === 'designTemplate' || payload.kind === 'designSystem') {
                    adoption.recordStoreUse(destination, source, refreshListing);
                } else if (destination && lifetime.isCurrent()) {
                    refreshListing();
                }
                if (payload.kind !== 'asset' && lifetime.isCurrent()) {
                    setMade({ listingKey, artifactId: itemId, version: payload.version });
                    if (payload.kind === 'botTemplate') openBot(source.version);
                }
                return null;
            };
            const canAddSeparateCopy = editorArtifactKind !== null && opensHeldCopy && isAdoptableStoreArtifact(payload);
            const hasBotCopy = botCopies.length > 0;
            const retry = retryBotCopies ?? (!hasBotCopy && !heldCopy ? retryCopy : null);
            const copyReadFailure = retry ? t('artifacts.browser.loadFailedTitle') : null;
            return {
                provenance: <Text variant="meta" style={styles.consequence}>{copyReadFailure ?? (hasBotCopy
                    ? t('botTemplates.yourCopy') : heldCopy
                    ? canOpenCopy ? `${t('capabilities.store.added')} · ${t('capabilities.store.community.mine.versionLabel', { version: heldCopy.version })}${migrationReason || updateFailure ? ` · ${migrationReason ?? updateFailure}` : ''}`
                        : t('capabilities.store.community.listing.updatesCopy', { version: heldCopy.version }) : content?.hint ?? t(payload.kind === 'asset'
                    ? 'capabilities.store.community.listing.useAddsPack' : payload.kind === 'workflow'
                        ? STORE_WORKFLOW_SETUP_MESSAGE[workflowSetup] : 'capabilities.store.community.listing.useCopies'))}</Text>,
                ...(engagement.like || canAddSeparateCopy || copyReadFailure || updateFailure ? { secondary: <>
                    {updateFailure ? <RoundButton testID={`store.${kind}:retry-update`} display="secondary"
                        title={t('common.retry')} action={refreshUpdate} /> : null}
                    {retry ? <RoundButton testID={`store.${kind}:retry-copy`} display="secondary"
                        title={t('common.retry')} onPress={retry} /> : null}
                    {canAddSeparateCopy ? <RoundButton testID={`store.${kind}.duplicate`} display="secondary"
                        title={t('capabilities.store.community.listing.addSeparateCopy')} titleNumberOfLines="complete" action={async () => {
                            try { await adopt(); }
                            catch (error) { Modal.alert(t('common.error'), error instanceof Error ? error.message : t('capabilities.add.addFailed')); }
                        }} /> : null}
                    {engagement.like ? <StoreListingLikeButton like={engagement.like} likes={item.summary.adoption?.likes ?? null} /> : null}
                </> } : {}),
                primary: {
                    ...(migrationReason && !heldCopy ? { disabledReason: migrationReason }
                        : copyReadFailure ? { disabledReason: copyReadFailure }
                        : botCopiesResolving || (!hasBotCopy && (updatePending && !migrationReason || copyResolving && !heldCopy))
                            ? { disabledReason: t('common.loading') } : {}),
                    label: content?.actionLabel ?? t(hasBotCopy || canOpenCopy ? 'common.open' : heldCopy ? 'common.update' : 'common.use'),
                    onPress: hasBotCopy ? async () => {
                        openStoreBotCopy(botCopies, recipient, openRoute);
                        return null;
                    } : !content && heldCopy && canOpenCopy ? async () => {
                        if (payload.kind === 'workflow') {
                            openRoute(createWorkflowDefinitionRoute(heldCopy.artifactId, recipient.serverId));
                        } else if (payload.kind === 'botTemplate') {
                            openBot(heldCopy.version);
                        } else if (editorArtifactKind) {
                            const lifetime = captureActiveServerAccountScopeLifetime();
                            const design = await import('@happier-dev/plugins-design/studio-paths');
                            if (!lifetime?.isCurrent() || lifetime.scope.serverId !== recipient.serverId || lifetime.scope.accountId !== recipient.accountId) return null;
                            const subPath = design.resolveDesignStudioArtifactPath(
                                editorArtifactKind, heldCopy.artifactId);
                            if (subPath) openRoute(buildPluginAppPageRoutePath({ pluginId: design.DESIGN_PLUGIN_ID, localId: design.DESIGN_STUDIO_ID, subPath }) as Href);
                        } else {
                            openRoute(storeCopyHref(payload.kind, heldCopy.artifactId, recipient.serverId) as Href);
                        }
                        return null;
                    } : adopt,
                },
            };
        } } : {}),
    }), [botCopies, botCopiesResolving, content, copyResolving, editorArtifactKind, engagement, heldCopy, kind, likeInFooter, listingKey, openRoute, opensHeldCopy, packAdded, packCopy, recipient, destination, publicContents, refreshListing, reportTarget, retryBotCopies, retryCopy, sourceTitle, updateFailure, refreshUpdate, updatePending]);
    return children({ config, item: read.item, resolving: read.loading, error: read.error, status: read.status, refresh: read.refresh });
}

export type StoreKindListingProps = Readonly<{
    reference: StoreListingReference;
    onClose: () => void;
    onOpen?: (href: Href) => void;
    continuationId?: string;
    children: (state: StoreListingState) => React.ReactNode;
    size: SurfaceStateSize;
    pushed: boolean;
    presented: boolean;
}>;
type RegistryListingReference = Extract<StoreListingReference, { type: 'registryItem' }>;
export type RegistryListingProps = StoreKindListingProps & Readonly<{ reference: RegistryListingReference }>;

function useOpenStoreListingRoute({ onClose, onOpen }: Pick<StoreKindListingProps, 'onClose' | 'onOpen'>) {
    const router = useRouter();
    return React.useCallback((href: Href) => {
        if (onOpen) return onOpen(href);
        const result = runGuardedNavigation(() => {
            onClose();
            router.push(href);
        });
        if (result !== true) fireAndForget(result, { tag: 'StoreListingController.open' });
    }, [onClose, onOpen, router]);
}

export function StoreMcpKindListing(props: RegistryListingProps) {
    const { reference, onClose, continuationId, children } = props;
    const openRoute = useOpenStoreListingRoute(props);
    const openMcp = React.useCallback<NonNullable<React.ComponentProps<typeof StoreMcpListing>['onAdded']>>((serverId, options) =>
        openRoute(mcpServerRoute(serverId, options) as Href), [openRoute]);
    return <StoreMcpListing selection={reference} onClose={onClose} onAdded={openMcp} continuationId={continuationId}>
        {state => children({ kind: 'mcpServer', ...state })}
    </StoreMcpListing>;
}

export function StoreSkillKindListing(props: RegistryListingProps) {
    const { reference, onClose, children } = props;
    const openRoute = useOpenStoreListingRoute(props);
    const openSkill = React.useCallback((skillId: string) => openRoute(skillHref(skillId) as Href), [openRoute]);
    return <StoreSkillListing selection={reference} onClose={onClose} onAdded={openSkill}>
        {state => children({ kind: 'skill', ...state })}
    </StoreSkillListing>;
}

export function StoreAgentKindListing(props: StoreKindListingProps) {
    const openRoute = useOpenStoreListingRoute(props);
    if (props.reference.type === 'agentContribution') return <StoreContributionListing {...props} />;
    if (props.reference.type !== 'registryItem') return props.children({ kind: 'unavailable' });
    return <StoreAgentListing selection={props.reference} onClose={props.onClose} openRoute={openRoute}>
        {state => props.children({ kind: 'agent', ...state })}
    </StoreAgentListing>;
}

export function StorePluginKindListing({ reference, children }: RegistryListingProps) {
    return <StorePluginListing reference={reference}>
        {state => children({ kind: 'plugin', ...state })}
    </StorePluginListing>;
}

export function StoreStarterKindListing({ reference, children }: RegistryListingProps) {
    return <StoreStarterListing reference={reference}>
        {state => children({ kind: 'starter', ...state })}
    </StoreStarterListing>;
}

export function StoreBrowserExtensionKindListing({ reference, children }: RegistryListingProps) {
    return <StoreBrowserExtensionListing reference={reference}>
        {state => children({ kind: 'browserExtension', ...state })}
    </StoreBrowserExtensionListing>;
}

export function StoreCrewKindListing(props: RegistryListingProps) {
    const { reference, children } = props;
    const openRoute = useOpenStoreListingRoute(props);
    const openDraft = useOpenCrewDraft();
    const crews = useScopedCrewActions(undefined, props.presented !== false);
    const collection = useCrewCollection(crews.api, crews.ready);
    useCrewChanges(crews, collection.refresh);
    const copies = React.useMemo(() => indexCrewStoreCopies(collection.items), [collection.items]);
    const content = React.useMemo<StoreArtifactListingContent>(() => ({
        render: (item, recipient) => {
            const copy = openStoreCrewCopy(item.payload);
            return copy ? <PortableCrewContents copy={copy} scope={recipient} testID="store.crew.contents" /> : null;
        },
        hint: t('crews.makeOwnHint'),
        actionLabel: t('crews.makeMyOwn'),
        adopt: async (source, recipient, destination, onRecorded) => {
            const { prepareStoreCrewDraft } = await import('./community/adoptStoreItem');
            openDraft(await prepareStoreCrewDraft(source, recipient, destination, onRecorded), recipient.scope);
        },
    }), [openDraft]);
    return <StoreArtifactListing kind="crew" reference={reference} openRoute={openRoute} content={content}>
        {state => {
            const baseFooter = state.config.detailFooter;
            const scope = crews.scope;
            if (!baseFooter || !scope) return children({ kind: 'crew', ...state });
            return children({ kind: 'crew', ...state, config: { ...state.config, detailFooter: item => {
                const footer = baseFooter(item);
                if (item.payload.kind !== 'crew') return footer;
                const { sourceId, itemId } = item.summary;
                const { copy, updateAvailable } = matchCrewStoreCopy(copies, { sourceId, itemId, version: item.payload.version });
                if (!copy) return footer;
                const { primary, other, hint } = crewStoreCopyActions(copy, updateAvailable, footer.primary,
                    () => openRoute(crewSettingsHref(crewRoute(copy.crewId), scope.serverId)));
                return {
                    ...footer,
                    primary,
                    provenance: <Text variant="meta" style={styles.consequence}>{hint}</Text>,
                    secondary: <>
                        <RoundButton testID="store.crew.another" display="secondary" title={other.label}
                            action={async () => { await other.onPress(); }} />
                        {footer.secondary}
                    </>,
                };
            } } });
        }}
    </StoreArtifactListing>;
}

export function StoreArtifactKindListing(props: RegistryListingProps) {
    const { reference, children } = props;
    const { kind } = reference;
    const openRoute = useOpenStoreListingRoute(props);
    if (kind !== 'designSystem' && kind !== 'asset' && kind !== 'designTemplate' && kind !== 'workflow'
        && !isWave2CommunityArtifactKindV1(kind)) return children({ kind: 'unavailable' });
    return <StoreArtifactListing kind={kind} reference={reference} openRoute={openRoute} presented={props.presented}>
        {state => children({ kind, ...state })}
    </StoreArtifactListing>;
}

export function StoreThemeKindListing({ reference, children }: StoreKindListingProps) {
    if (reference.type === 'pluginTheme') return <StorePluginThemeListingController reference={reference.reference}>
        {view => <StoreThemeListing {...view} />}
    </StorePluginThemeListingController>;
    return reference.type === 'registryItem'
        ? <StoreThemeListingController listing={reference}>{children}</StoreThemeListingController>
        : children({ kind: 'unavailable' });
}

export function StoreSoftwareKindListing({ reference, pushed, onClose, children }: StoreKindListingProps) {
    return reference.type === 'software' ? <StoreSoftwareRouteListing reference={reference} pushed={pushed} onClose={onClose} />
        : children({ kind: 'unavailable' });
}

export function StorePetKindListing({ reference, size, children }: StoreKindListingProps) {
    if (reference.type === 'builtInPet') return <StorePetListingController size={size} removed={null}
        reference={{ kind: 'builtIn', petId: reference.petId }} />;
    return reference.type === 'registryItem' ? <StorePetListingController size={size} removed={children({ kind: 'removed' })}
        reference={{ kind: 'registry', sourceId: reference.sourceId, itemId: reference.itemId,
            ...(reference.version ? { version: reference.version } : {}) }} /> : children({ kind: 'unavailable' });
}

export function StoreContributedKindListing({ reference, presented, pushed, onClose, size, children }: StoreKindListingProps) {
    if (reference.type !== 'storeKind' && reference.type !== 'registryItem') return children({ kind: 'unavailable' });
    return <StoreKindSurface kind={reference.kind} mode="listing" presented={presented}
        selection={{ sourceId: reference.sourceId, itemId: reference.itemId, ...(reference.version ? { version: reference.version } : {}) }}
        pushed={pushed} size={size} onClose={onClose} />;
}

export function StoreContributionListing({ reference, children }: StoreKindListingProps) {
    const href = reference.type === 'providerContribution' || reference.type === 'agentContribution'
        ? resolveStoreContributionRoute(reference) : null;
    return children(href ? { kind: 'continuation', href } : { kind: 'unavailable' });
}

/** Old artifact links remain readable even when the asset is not a browsable Store family. */
function StoreUnlistedKindListing(props: StoreKindListingProps) {
    if (props.reference.type === 'storeKind') return <StoreContributedKindListing {...props} />;
    if (props.reference.type === 'registryItem') return <StoreArtifactKindListing {...props} reference={props.reference} />;
    return props.children({ kind: 'unavailable' });
}

const DIRECT_LISTING_PRESENTATION = { size: 'details', pushed: false, presented: true } as const;

export function StoreListingController(props: Omit<StoreKindListingProps, 'size' | 'pushed' | 'presented'>
    & Partial<Pick<StoreKindListingProps, 'size' | 'pushed' | 'presented'>>) {
    const Listing = getStoreKindBinding(props.reference)?.openListing ?? StoreUnlistedKindListing;
    const { reference } = props;
    // Keep exact-item controller lifetimes isolated even when changing selection inside the same kind.
    const key = reference.type === 'registryItem'
        ? JSON.stringify([reference.kind, reference.sourceId, reference.itemId, reference.version ?? null])
        : undefined;
    return <Listing key={key} {...DIRECT_LISTING_PRESENTATION} {...props} />;
}
