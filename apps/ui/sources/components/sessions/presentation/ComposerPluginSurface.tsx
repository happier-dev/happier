import * as React from 'react';

import { ComposerSurfaceMountBindingV1Schema, type ComposerSnapshotV1, type ComposerSurfaceInputV1, type ComposerSurfaceRoleV1 } from '@happier-dev/protocol/plugins/ui/composer';
import type { DaemonPluginUiComposerSurfaceCatalogEntryV1, PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';
import type { PluginSurfaceTarget } from '@happier-dev/plugin-sdk/ui';

import type { PluginProjectionEntry } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import {
    createComposerPresentationHostHandlers,
    isScopedMountedComposerPresentationTargetReady,
    subscribeComposerPresentationTarget,
    type ComposerPresentationTransactionApplier,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import type {
    BoundPluginSurfaceMountedHostApiHandlersFactory,
    BoundPluginSurfaceMountLifetime,
} from '@/components/plugins/surfaces/boundPluginSurfaceController';
import type { PluginSurfaceOpenHandler } from '@/components/plugins/surfaces/openPluginSurface';
import {
    PluginSurfaceHost,
    type PluginSurfaceComposerSubscriptionPublisher,
} from '@/components/plugins/surfaces/PluginSurfaceHost';
import {
    readPluginSurfaceComposerMountBinding,
    type PluginSurfaceComposerMountBinding,
} from '@/components/plugins/surfaces/pluginSurfaceMountBinding';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { DaemonMergedProjectionInputs } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';

export type ComposerPluginSurfaceMountRequest = Readonly<{
    contribution: PluginContributionIdentityV1;
    occurrenceId: string;
    role: ComposerSurfaceRoleV1;
    input: ComposerSurfaceInputV1;
    instanceKey: string;
}>;

/**
 * The scope supplies its factual Composer input while the daemon catalog stays
 * the one renderer selector. Missing, stale, and duplicate catalog rows fail
 * before any physical host can observe a candidate.
 */
export function readComposerPluginSurfaceMountBinding(input: Readonly<{
    request: ComposerPluginSurfaceMountRequest;
    projectionGeneration: number;
    catalogEntries: readonly DaemonPluginUiComposerSurfaceCatalogEntryV1[];
}>): PluginSurfaceComposerMountBinding | null {
    const matchingEntries = input.catalogEntries.filter((entry) => (
        entry.contribution.pluginId === input.request.contribution.pluginId
        && entry.contribution.localId === input.request.contribution.localId
        && entry.occurrenceId === input.request.occurrenceId
        && entry.projectionGeneration === input.projectionGeneration
        && entry.role === input.request.role
    ));
    if (matchingEntries.length !== 1) return null;
    const catalogEntry = matchingEntries[0]!;
    const mount = ComposerSurfaceMountBindingV1Schema.safeParse({
        kind: 'composer',
        contribution: input.request.contribution,
        occurrenceId: input.request.occurrenceId,
        projectionGeneration: input.projectionGeneration,
        role: input.request.role,
        selectedRenderer: catalogEntry.selectedRenderer.identity,
        rendererChain: catalogEntry.rendererChain,
        composer: input.request.input.composer,
        instanceKey: input.request.instanceKey,
        input: input.request.input,
    });
    if (!mount.success) return null;
    return readPluginSurfaceComposerMountBinding({
        mount: mount.data,
        catalogEntries: input.catalogEntries,
    });
}

export type ComposerPluginSurfaceProps = Readonly<{
    scope?: ServerAccountScope | null;
    request: ComposerPluginSurfaceMountRequest;
    /** The scope's factual parent target; it is never synthesized from its ref. */
    physicalTarget: PluginSurfaceTarget;
    serverId?: string | null;
    projectionGeneration: number;
    catalogEntries: readonly DaemonPluginUiComposerSurfaceCatalogEntryV1[];
    pluginProjectionById: Readonly<Record<string, PluginProjectionEntry>>;
    pluginProjectionV2: PluginProjectionV2;
    pluginUiProjection: PluginUiProjectionModel;
    actionInputSelectionFacts: DaemonMergedProjectionInputs['composerSurfaceActionInputSelectionFacts'];
    machineId: string | null;
    parentLifetime: BoundPluginSurfaceMountLifetime;
    transactionApplier: ComposerPresentationTransactionApplier;
    /**
     * The enclosing scope's qualified-destination navigation, when one is
     * mounted. A Composer surface is a mounted plugin surface like any other,
     * so it reaches destinations through the same incumbent binding seam every
     * pane/page placement uses; absent, the controller installs no
     * `openSurface` and the method refuses as unsupported rather than
     * resolving after doing nothing.
     */
    openSurface?: PluginSurfaceOpenHandler;
    fallback?: React.ReactNode;
    statusStrip?: boolean;
    readOnly?: boolean;
}>;

/**
 * One physical Composer renderer mount. Scope adapters retain document and
 * submission authority; the catalog selects the renderer and PluginSurfaceHost
 * retains the mounted-runtime lifecycle. This component merely joins those
 * incumbent owners through the one existing Composer host arm.
 */
export function ComposerPluginSurface(props: ComposerPluginSurfaceProps): React.ReactElement | null {
    // Parents rebuild the small launch request on layout changes. The catalog
    // is an immutable acquisition-owned snapshot; unchanged inputs need no
    // further strict JSON walks of its renderer graph. Replacements and changed
    // request data still pass through the same admission reader.
    const requestKey = stableJsonStringify(props.request);
    const requestedMount = React.useMemo(() => readComposerPluginSurfaceMountBinding({
        request: props.request,
        projectionGeneration: props.projectionGeneration,
        catalogEntries: props.catalogEntries,
        // eslint-disable-next-line react-hooks/exhaustive-deps -- request data, rather than its caller's allocation, invalidates admission.
    }), [requestKey, props.projectionGeneration, props.catalogEntries]);
    // Scope renderers reconstruct request and catalog object graphs as part of
    // ordinary React renders. The bound host, however, uses this mount's
    // handler identity as its controller lifetime boundary. Retain the exact
    // prior binding only while every fact the host consumes is equivalent;
    // absent, changed, or mismatched candidates still fail closed immediately.
    // The catalog includes the renderer's Artifact/runtime graph. Parent
    // layout renders reconstruct the small request, while this decoded row
    // stays immutable until the daemon supplies a new catalog reference.
    const requestedCatalogEntry = requestedMount?.catalogEntry;
    const catalogKey = React.useMemo(() => {
        if (!requestedCatalogEntry) return null;
        const { projectionGeneration: _catalogProjectionGeneration, ...catalogEntry } = requestedCatalogEntry;
        return stableJsonStringify(catalogEntry);
    }, [requestedCatalogEntry]);
    const mountKey = stableJsonStringify(requestedMount === null ? null : (() => {
        const { projectionGeneration: _mountProjectionGeneration, ...mount } = requestedMount.mount;
        return mount;
    })());
    const mount = React.useMemo(
        () => requestedMount,
        // Aggregate projection generation admits the selected row but is not
        // the physical lifetime of an already-selected occurrence. Excluding
        // it keeps live subscriptions/controllers intact across an unrelated
        // daemon projection refresh while every consumed mount fact is equal.
        // Raw response/request object identities are intentionally not mount
        // currentness facts; including them would retire live observations on
        // every equivalent parent render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [catalogKey, mountKey],
    );
    const composer = mount?.mount.composer ?? null;
    const subscribeComposerAdmission = React.useCallback((notify: () => void) => composer && !props.readOnly
        ? subscribeComposerPresentationTarget(composer, notify, { includePersistentSession: false })
        : () => {}, [composer, props.readOnly]);
    const readComposerAdmission = React.useCallback(() => composer !== null
        && props.parentLifetime.isCurrent()
        && (props.readOnly || isScopedMountedComposerPresentationTargetReady(composer, props.scope)),
    [composer, props.parentLifetime, props.readOnly, props.scope]);
    const composerReady = React.useSyncExternalStore(subscribeComposerAdmission, readComposerAdmission, readComposerAdmission);
    const publisherRef = React.useRef<PluginSurfaceComposerSubscriptionPublisher | null>(null);
    const publishComposerSnapshot = React.useCallback((event: Readonly<{
        subscriptionId: string;
        snapshot: ComposerSnapshotV1;
    }>): void => {
        const publisher = publisherRef.current;
        if (!publisher || publisher(event) !== true) {
            throw new Error('composer_subscription_publisher_unavailable');
        }
    }, []);
    const publisherCapable = mount?.renderer.kind === 'reactNative' || mount?.renderer.kind === 'hostedWeb' || mount?.renderer.kind === 'hostedHtml';
    const composerMediaExecutionTarget = React.useMemo<SessionExecutionTargetV1 | undefined>(() => (
        props.serverId && props.machineId
            ? Object.freeze({ serverId: props.serverId, machineId: props.machineId })
            : undefined
    ), [props.machineId, props.serverId]);
    // A replacement controller must not reuse the bundle its predecessor retired.
    const createMountedHostApiHandlers = React.useCallback<BoundPluginSurfaceMountedHostApiHandlersFactory>(({ isCurrent }) => {
        if (!mount) return { handlers: {} };
        const handlers = createComposerPresentationHostHandlers({
            scope: props.scope,
            mountedComposer: mount.mount.composer,
            owner: {
                identity: mount.mount.contribution,
                occurrenceId: mount.mount.occurrenceId,
                surfaceInstanceKey: mount.mount.instanceKey,
            },
            transactionApplier: props.transactionApplier,
            ...(composerMediaExecutionTarget ? { executionTarget: composerMediaExecutionTarget } : {}),
            isCurrent,
            ...(publisherCapable ? { publishComposerSnapshot } : {}),
        });
        return { handlers, dispose: handlers.dispose };
    }, [
        composerMediaExecutionTarget,
        mount,
        props.scope,
        props.transactionApplier,
        publishComposerSnapshot,
        publisherCapable,
    ]);
    const openSurface = props.openSurface;
    const binding = React.useMemo(() => mount && !props.readOnly
        ? Object.freeze({
            mountedComposer: mount.mount.composer,
            createMountedHostApiHandlers,
            ...(openSurface === undefined ? {} : { openSurface }),
        })
        : undefined,
    [createMountedHostApiHandlers, mount, openSurface, props.readOnly]);
    const setComposerSubscriptionPublisher = React.useCallback((publisher: PluginSurfaceComposerSubscriptionPublisher | undefined): void => {
        publisherRef.current = publisher ?? null;
    }, []);
    React.useEffect(() => () => {
        publisherRef.current = null;
    }, []);

    // Some authors ask activeComposer only once. Do not start their renderer
    // before the opener can answer; the existing document push admits it later.
    if (!mount || !composerReady || !props.parentLifetime.isCurrent()) return null;
    // The retained physical binding can outlive an equivalent catalog delivery;
    // the dependency snapshot belongs to the currently acquired exact row.
    const actionInputSelectionFactsKey = requestedCatalogEntry
        ? props.actionInputSelectionFacts.get(requestedCatalogEntry) : undefined;
    if (!actionInputSelectionFactsKey) throw new Error('composer_action_input_selection_facts_missing');
    const sessionId = props.physicalTarget.kind === 'session'
        ? props.physicalTarget.sessionId
        : undefined;
    return (
        <PluginSurfaceHost
            composerMount={{
                mount,
                // This is the existing exact mount/catalog identity that
                // controls physical Composer replacement. It also clears a
                // renderer-local error boundary when that owner advances.
                boundaryResetKey: mountKey,
                physicalTarget: props.physicalTarget,
                parentLifetime: props.parentLifetime,
                pluginProjectionById: props.pluginProjectionById,
                pluginProjectionV2: props.pluginProjectionV2,
                pluginUiProjection: props.pluginUiProjection,
                actionInputSelectionFactsKey,
                fallback: props.fallback,
                statusStrip: props.statusStrip,
                ...(binding === undefined ? {} : { binding }),
                ...(publisherCapable && !props.readOnly ? { setComposerSubscriptionPublisher } : {}),
            }}
            machineId={props.machineId}
            serverId={props.serverId}
            sessionId={sessionId}
            // The desktop shell runs this same web bundle, so `Platform.OS` alone
            // cannot separate a browser tab from Tauri/Electron. The canonical
            // resolver is the one owner of that distinction; classifying the
            // desktop host as `web` here would route a hosted Composer surface
            // into the sandboxed iframe instead of the native Artifact path.
            platform={resolveLocalServicePreviewPlatform()}
            channel="internal"
            projectionInteractionEnabled={!props.readOnly}
        />
    );
}
