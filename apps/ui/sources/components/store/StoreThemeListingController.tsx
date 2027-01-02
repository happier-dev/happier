import * as React from 'react';
import { useColorScheme } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { getThemePresetSourceReferenceId } from '@/components/settings/appearance/themeProfiles/themeProfilePresetOptions';
import { useRegistryUpdateCheck } from '@/registries/useRegistryUpdateCheck';
import { buildStoreUpdates, captureStoreUpdateBasis } from './updates/storeUpdatesModel';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { ThemeInstallResultSchema, type ThemeActionOutput } from '@happier-dev/protocol/actions/themeActionFamily';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ThemeLibraryEntry } from '@happier-dev/protocol/account/settings/themeProfiles';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';
import { useThemeLibraryArtifactInventory } from '@/sync/store/useThemeProfiles';
import { useRegistrySourceDescriptor } from '@/registries/useRegistrySourceRevision';
import { getThemeRegistryLifecycle, getThemeTryOnOwner } from '@/theme/profiles/themeTryOnRuntime';
import { projectThemeLibraryEntry } from '@/theme/profiles/themeProfilePresentation';
import { resolveThemeRuntimeVisualTheme } from '@/theme/profiles/themeProfileRuntime';
import { t } from '@/text';
import { describeStoreThemeModes, groupInstalledStoreThemes, projectStoreThemeListingFacts, projectInstalledStoreThemeRows, type InstalledStoreThemeEntry } from './catalog/storeThemes';
import { readActionErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { Modal } from '@/modal';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readRegistryFailureStatus, type RegistryFailureStatus } from '@/registries/describeRegistrySourceStatus';
import type { StoreThemeListingViewProps } from './storeThemeViewTypes';
import { StoreListingByline, StoreListingLikeButton } from './community/StoreListingByline';
import { StoreListingGallery } from './StoreListingGallery';
import { storeReportMenuAction } from './community/showStoreReportSheet';
import { useCommunityReportTarget } from './community/useCommunityReportScope';
import { useStoreListingEngagement } from './community/useStoreListingEngagement';
import { useStorePublishDestinations } from './publish/useStorePublishDestinations';
import { storePublishDestinationForSource } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';

type Opened = ThemeActionOutput<typeof THEME_ACTION_IDS.storeGet>;
type Listing = Readonly<{ sourceId: string; itemId: string; version?: string }>;
type ThemeRestriction = Extract<RegistryFailureStatus, { state: 'restricted' }>;
type AcquisitionFailure = Readonly<{ message: string; restriction?: ThemeRestriction; gone?: true }>;
export type StoreRegistryThemeListingState =
    | Readonly<{ kind: 'theme'; view: StoreThemeListingViewProps }>
    | Readonly<{ kind: 'restricted'; status: ThemeRestriction }>
    | Readonly<{ kind: 'removed' }>;

const noInstalledEntries: readonly InstalledStoreThemeEntry[] = [];
const noRefresh = () => {};


/** Selected acquisition, Actions and the shared overlay feed the existing Store listing presentation. */
export function StoreThemeListingController(props: Readonly<{ listing: Listing;
    children(state: StoreRegistryThemeListingState): React.ReactNode }>) {
    const presented = useLayoutPresentationActive();
    const scope = useAccountSettingsScope();
    const { execute, executeForPresentation, ready, isCurrent } = useMountedActionExecution(scope);
    const router = useRouter();
    const owner = getThemeTryOnOwner();
    const { sourceId, itemId, version } = props.listing;
    const subscribePreview = React.useCallback((listener: () => void) => presented ? owner.subscribe(listener) : () => {}, [presented, owner]);
    const readPreview = React.useCallback(() => {
        const current = owner.read();
        return current?.origin.kind === 'store' && 'listing' in current.origin && current.origin.listing.sourceId === sourceId
            && current.origin.listing.itemId === itemId ? current : null;
    }, [owner, sourceId, itemId]);
    const matching = React.useSyncExternalStore(subscribePreview, readPreview, readPreview);
    React.useLayoutEffect(() => presented && matching ? owner.present(matching.previewRef) : undefined,
        [owner, presented, Boolean(matching), sourceId, itemId]);
    const selectInstalledEntries = React.useCallback((entries: readonly ThemeLibraryEntry[]) => groupInstalledStoreThemes(entries)
        .find(group => group.listing.sourceId === sourceId && group.listing.itemId === itemId)?.entries ?? noInstalledEntries, [sourceId, itemId]);
    const library = useThemeLibraryArtifactInventory(presented, selectInstalledEntries);
    const source = useRegistrySourceDescriptor(sourceId, presented);
    const preference = useLocalSetting('themePreference');
    const mode = resolveThemeRuntimeVisualTheme(preference, useColorScheme());
    const listing = React.useMemo(() => ({ sourceId, itemId, ...(version ? { version } : {}) }), [sourceId, itemId, version]);
    // A revalidation (a reconnect, a new scope) keeps the listing it last opened; only another listing starts empty.
    const [settled, setSettled] = React.useState<Readonly<{ listing: Listing; opened: Opened }> | null>(null);
    const opened = settled?.listing === listing ? settled.opened : null;
    const { destinations } = useStorePublishDestinations(scope, presented && Boolean(opened));
    const destination = storePublishDestinationForSource(destinations, source);
    const [listingRevision, refreshListing] = React.useReducer((revision: number) => revision + 1, 0);
    const { follow, like, retry: retryEngagement } = useStoreListingEngagement(destination, opened?.listing.summary, refreshListing);
    const reportTarget = useCommunityReportTarget(sourceId);
    const [failed, setFailed] = React.useState<AcquisitionFailure | null>(null);
    const rejectAcquisition = React.useCallback((failure: ActionExecuteFailure) => {
        const status = readRegistryFailureStatus(failure.details, failure.errorCode);
        if (status?.state === 'restricted') {
            setSettled(null);
            setFailed({ message: failure.error, restriction: status });
        } else {
            const gone = status?.state === 'not_found';
            if (gone) setSettled(null);
            setFailed({ message: failure.error, ...(gone ? { gone: true } : {}) });
        }
    }, []);
    const [busy, setBusy] = React.useState<StoreThemeListingViewProps['busy']>(null);
    const [failedInstall, setFailedInstall] = React.useState<Readonly<{
        kind: 'install' | 'update'; faces: NonNullable<StoreThemeListingViewProps['installFailures']>;
    }> | null>(null);
    React.useEffect(() => {
        if (!ready) return;
        const interest = new AbortController();
        setFailed(null);
        void execute(THEME_ACTION_IDS.storeGet, { listing }, { signal: interest.signal }).then(result => {
            if (interest.signal.aborted) return;
            // The front door settles the published output schema before returning success.
            if (result.ok) setSettled({ listing, opened: result.result as Opened });
            else rejectAcquisition(result);
        }).catch(error => {
            if (!interest.signal.aborted) setFailed({ message: error instanceof Error ? error.message : t('common.unknown') });
        });
        return () => {
            interest.abort();
            getThemeRegistryLifecycle().releaseOpened(listing, { expectedScope: scope });
        };
    }, [execute, ready, listing, listingRevision, scope, rejectAcquisition]);
    const faces = React.useMemo(() => opened?.faces.flatMap(document => {
        const source = document.profile.source;
        if (source?.kind !== 'store') return [];
        const entry = projectThemeLibraryEntry(document);
        const metadata = opened.listing.metadata.includes.find(face => face.key === source.contributionId);
        return [{ id: source.contributionId, name: entry.name, mode: metadata?.mode ?? entry.mode,
            miniature: entry.miniature, document }];
    }) ?? null, [opened]);
    const preferred = faces?.find(face => face.mode === mode) ?? faces?.[0];
    const tryingSource = matching?.document?.profile.source;
    const tryingFaceId = tryingSource?.kind === 'store' ? tryingSource.contributionId : null;
    const coverage = opened?.coverage.find(row => row.faceId === (tryingFaceId ?? preferred?.id))?.coverage;
    const installed = Boolean(faces?.length && faces.every(face => library.entries.some(entry => entry.source.contributionId === face.id)));
    const hasInstalledFaces = library.entries.length > 0;
    const installedRows = React.useMemo(() => scope ? projectInstalledStoreThemeRows(library.entries, scope) : [], [library.entries, scope]);
    const checkKeys = React.useMemo(() => library.entries.map(entry => entry.id), [library.entries]);
    const captureBasis = React.useCallback(() => captureStoreUpdateBasis(installedRows), [installedRows]);
    const { check, checkNow } = useRegistryUpdateCheck({ scopeKey: JSON.stringify(scope), execute, isCurrent,
        kind: 'theme', keys: checkKeys, retry: noRefresh, enabled: presented && hasInstalledFaces, captureBasis });
    const updates = React.useMemo(() => buildStoreUpdates(installedRows, check.results, check), [installedRows, check]);
    const updateAvailable = updates.sections.some(section => section.entries.some(entry => entry.state === 'available'));
    const duplicateEntry = library.entries.find(entry => entry.source.contributionId === (tryingFaceId ?? preferred?.id)) ?? library.entries[0];
    const run = async (kind: NonNullable<StoreThemeListingViewProps['busy']>, actionId: ActionId, input: unknown) => {
        setBusy(kind);
        try {
            const result = await executeForPresentation(actionId, input, kind === 'uninstall' ? { retainEffectResult: true } : undefined);
            if (!result) return;
            if (!result.ok) {
                if (kind === 'acquire') { rejectAcquisition(result); return; }
                if (kind !== 'install' && kind !== 'update') {
                    Modal.alert(t('common.error'), presentActionExecutionFailure(result).reason);
                    return;
                }
                const partial = result.errorCode === 'theme_install_partial' ? ThemeInstallResultSchema.safeParse(result.details) : null;
                setFailedInstall({ kind, faces: partial?.success ? partial.data.faces.flatMap(face => face.status === 'failed'
                    ? [{ faceName: faces?.find(candidate => candidate.id === face.faceId)?.name ?? face.faceId, code: face.error.code }] : [])
                    : [{ faceName: matching?.document?.profile.name ?? opened?.listing.summary.title ?? '', code: result.errorCode ?? 'action_failed' }] });
            } else {
                setFailedInstall(null);
                if (destination && (kind === 'install' || kind === 'update')) refreshListing();
                if (kind === 'acquire') { setSettled({ listing, opened: result.result as Opened }); setFailed(null); }
                if (kind === 'duplicate') {
                    const { entry } = result.result as ThemeActionOutput<typeof THEME_ACTION_IDS.duplicate>;
                    router.push({ pathname: '/settings/appearance/themes/[profileId]', params: { profileId: getThemePresetSourceReferenceId(entry.reference) } });
                }
            }
        } catch (error) {
            if (kind === 'acquire') { setFailed({ message: error instanceof Error ? error.message : t('common.unknown') }); return; }
            if (kind !== 'install' && kind !== 'update') {
                Modal.alert(t('common.error'), error instanceof Error ? error.message : t('common.unknown'));
                return;
            }
            setFailedInstall({ kind, faces: [{ faceName: matching?.document?.profile.name ?? opened?.listing.summary.title ?? '',
                code: readActionErrorCodeV1(error) ?? 'action_failed' }] });
        } finally { setBusy(null); }
    };
    const install = () => matching ? run('install', THEME_ACTION_IDS.keep, { previewRef: matching.previewRef })
        : opened ? run('install', THEME_ACTION_IDS.install, { listing: opened.listing.pointer }) : undefined;
    const update = () => run('update', THEME_ACTION_IDS.install, { listing: { sourceId, itemId } });
    if (failed?.restriction) return props.children({ kind: 'restricted', status: failed.restriction });
    if (failed?.gone && !opened) return props.children({ kind: 'removed' });
    return props.children({ kind: 'theme', view: {
        name: opened?.listing.summary.title ?? '', kicker: describeStoreThemeModes(faces?.map(face => face.mode) ?? []),
        byline: opened ? <StoreListingByline summary={opened.listing.summary} creatorProfile={opened.listing.creatorProfile}
            follow={follow} showLikes={!like} onRetryEngagement={retryEngagement} /> : undefined,
        like: opened && like ? <StoreListingLikeButton like={like} likes={opened.listing.summary.adoption?.likes ?? null} /> : undefined,
        report: opened && reportTarget ? storeReportMenuAction({ target: reportTarget,
            slug: opened.listing.summary.itemId, name: opened.listing.summary.title }) : undefined,
        meta: opened ? [source?.title, opened.listing.pointer.version].filter(Boolean).join(' · ') : '',
        description: opened?.listing.summary.description ?? null,
        markdownDescription: opened?.listing.listingDetails?.markdownDescription,
        gallery: reportTarget && opened?.listing.listingDetails?.galleryKeys ? <StoreListingGallery index={reportTarget}
            slug={opened.listing.summary.itemId} galleryKeys={opened.listing.listingDetails.galleryKeys} /> : undefined,
        faces, facesState: opened ? 'ready' : failed ? 'error' : 'loading', facesError: failed?.message ?? null, tryingFaceId,
        preferredFaceId: preferred?.id ?? null, here: t('themeDevices.here'), installed,
        facts: projectStoreThemeListingFacts(opened?.listing.metadata ?? null, coverage ?? null), busy: check.checking ? 'check' : busy, installFailures: failedInstall?.faces ?? [],
        updateAvailable, checkError: check.failed ? check.code : null,
        onTryFace: id => {
            const face = faces?.find(candidate => candidate.id === id);
            if (face) return run('try', THEME_ACTION_IDS.tryOn, { document: face.document, mode: face.mode, origin: { kind: 'store', listing: { sourceId, itemId } } });
        },
        onRevert: () => matching ? run('revert', THEME_ACTION_IDS.revert, { previewRef: matching.previewRef }) : undefined,
        onInstall: install, onRetryFaces: failedInstall?.kind === 'update' ? update : install,
        onRetryAcquisition: () => run('acquire', THEME_ACTION_IDS.storeGet, { listing }),
        onCheckUpdates: hasInstalledFaces ? checkNow : undefined,
        onUpdate: updateAvailable ? update : undefined,
        onDuplicate: duplicateEntry ? () => run('duplicate', THEME_ACTION_IDS.duplicate, { ref: duplicateEntry.reference }) : undefined,
        onUninstall: hasInstalledFaces ? () => run('uninstall', THEME_ACTION_IDS.uninstall, { listing: { sourceId, itemId } }) : undefined,
    } });
}
