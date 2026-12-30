import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import type { PostedGifResolution } from '@happier-dev/plugin-ui/data';
import {
    PluginMediaSourceAcquireInputV1Schema,
    PluginMediaSourceAcquireResultV1Schema,
    PluginMediaSourceSearchInputV1Schema,
    PluginMediaSourceSearchResultV1Schema,
    PLUGIN_MEDIA_SOURCE_ACTION_ROLES_V1,
    type PluginMediaKindV1,
    type PluginMediaSourceAcquireResultV1,
    type PluginMediaSourceSearchInputV1,
    type PluginMediaSourceSearchResultV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';
import type { AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { createPluginContributionIdentity, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveHomeMediaAvailability } from '@happier-dev/cli-common/plugins/registration';
import type { LinkedGifExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';
import type { PluginUiResolvedSemanticCommandV1 } from '@happier-dev/protocol/plugins/ui';

import {
    dispatchPluginResolvedSemanticCommand,
    type DispatchPluginResolvedSemanticCommandInput,
} from '@/components/plugins/surfaces/dispatchPluginResolvedSemanticCommand';
import {
    createPluginSurfaceActionFailure,
    type PluginSurfaceActionDispatchOutcome,
} from '@/components/plugins/surfaces/actionFailure';
import {
    createPluginUiProjectedActionResolver,
    isPluginProjectedActionExecutable,
    type PluginUiActionProjection,
    type PluginUiMediaSourceProjection,
    type PluginUiProjectionModel,
} from '@/sync/domains/plugins/ui/projection';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

export const KLIPY_PLUGIN_ID = 'happier.klipy';

type PluginMediaSourceAvailability =
    | Readonly<{ status: 'ready' }>
    | Readonly<{ status: 'unavailable'; reason: 'plugin_media_source_disabled' | 'plugin_media_source_not_configured' }>;

export function readHomeBuiltInMediaServicesEnabled(serverId: string | null | undefined): boolean {
    const snapshot = serverId ? getCachedServerFeaturesSnapshot({ serverId }) : null;
    return resolveHomeMediaAvailability(snapshot?.status === 'ready' ? snapshot.features : undefined).enabled;
}

export function readHomeKlipyConfigured(serverId: string | null | undefined): boolean {
    const snapshot = serverId ? getCachedServerFeaturesSnapshot({ serverId }) : null;
    return resolveHomeMediaAvailability(snapshot?.status === 'ready' ? snapshot.features : undefined).klipyConfigured;
}

type Failure = Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>;
type MediaSourceOutcome<TResult> = Readonly<{ ok: true; result: TResult }> | Failure;
export type PluginMediaSource = Readonly<{
    id: string;
    pluginId: string;
    title: PluginUiActionProjection['title'];
    /** The contributing plugin's display name, for the picker's one attribution line. */
    providerName: string;
    search(input: Omit<PluginMediaSourceSearchInputV1, 'kind'>, signal?: AbortSignal): Promise<MediaSourceOutcome<PluginMediaSourceSearchResultV1>>;
    acquire(itemRef: string, signal?: AbortSignal): Promise<MediaSourceOutcome<PluginMediaSourceAcquireResultV1>>;
}>;

/** The mounted host's dispatch context; a picker or a message reader passes it unchanged. */
export type PluginMediaSourceHostContext = Omit<MediaSourceHostInput, 'kind' | 'providerId'>;

type MediaSourceHostInput = Pick<DispatchPluginResolvedSemanticCommandInput,
    'actionInputAnchor' | 'scopedLaunchFacts' | 'scopeIsCurrent' | 'accountLifetime' | 'sessionId' | 'execute' | 'readCurrentUiContext'> & Readonly<{
    kind: PluginMediaKindV1;
    providerId?: string;
    readProjection: () => PluginUiProjectionModel | null | undefined;
    readKlipyConfigured?: () => boolean;
}>;

/** Shared kind-filtered discovery and dispatch for Design Insert and Composer pickers. */
export function resolvePluginMediaSources({ kind, providerId, readProjection, readKlipyConfigured, ...context }: MediaSourceHostInput): readonly PluginMediaSource[] {
    const projection = readProjection();
    if (!projection) return [];
    const resolve = createPluginUiProjectedActionResolver(projection.actionsById);
    const readAvailability = (current: PluginUiProjectionModel, source: PluginUiMediaSourceProjection): PluginMediaSourceAvailability => {
        const accountOrigin = readPluginUiAccountExecutableOrigin(source);
        const isBundled = accountOrigin ? accountOrigin.sourceCustody.kind === 'bundled_first_party'
            : current.installedPackagesById[source.pluginId]?.source.kind === 'bundled';
        const serverId = accountOrigin?.serverId ?? context.accountLifetime?.scope.serverId ?? context.scopedLaunchFacts?.serverId;
        if (isBundled && !readHomeBuiltInMediaServicesEnabled(serverId)) {
            return { status: 'unavailable', reason: 'plugin_media_source_disabled' };
        }
        if (source.pluginId !== KLIPY_PLUGIN_ID) return { status: 'ready' };
        if (!(isBundled && readHomeKlipyConfigured(serverId)) && readKlipyConfigured?.() !== true) {
            return { status: 'unavailable', reason: 'plugin_media_source_not_configured' };
        }
        return { status: 'ready' };
    };
    const selected = providerId !== undefined && Object.hasOwn(projection.mediaSourcesById, providerId)
        ? projection.mediaSourcesById[providerId] : undefined;
    const candidates = providerId === undefined ? Object.values(projection.mediaSourcesById) : selected ? [selected] : [];

    return candidates.flatMap(source => {
        if (!source.mediaSource.kinds.includes(kind) || readAvailability(projection, source).status !== 'ready') return [];
        const searchRef = createPluginContributionIdentity({ pluginId: source.pluginId, localId: source.mediaSource.search });
        const acquireRef = createPluginContributionIdentity({ pluginId: source.pluginId, localId: source.mediaSource.acquire });
        const searchAction = resolve(searchRef);
        const acquireAction = resolve(acquireRef);
        if (!isPluginProjectedActionExecutable(searchAction) || !isPluginProjectedActionExecutable(acquireAction)) return [];

        const dispatch = async <TValue>(
            role: (typeof PLUGIN_MEDIA_SOURCE_ACTION_ROLES_V1)[number],
            action: PluginContributionIdentityV1,
            expectedAction: PluginUiActionProjection,
            input: Extract<PluginUiResolvedSemanticCommandV1, { kind: 'executeAction' }>['input'],
            resultSchema: { safeParse(value: unknown): { success: true; data: TValue } | { success: false } },
            signal?: AbortSignal,
        ): Promise<MediaSourceOutcome<TValue>> => {
            const current = readProjection();
            const currentSource = current?.mediaSourcesById[source.id];
            if (!current || currentSource?.mediaSource[role] !== action.localId || !currentSource.mediaSource.kinds.includes(kind)) {
                return createPluginSurfaceActionFailure('stale_surface', 'plugin_ui_generation_retired');
            }
            const availability = readAvailability(current, currentSource);
            if (availability.status === 'unavailable') {
                return createPluginSurfaceActionFailure('unavailable', availability.reason);
            }
            const outcome = await dispatchPluginResolvedSemanticCommand({
                ...context, projection: current, callerPluginId: source.pluginId, expectedAction,
                command: { kind: 'executeAction', action, input },
                ...(signal ? { signal } : {}),
            });
            if (!outcome.ok) return outcome;
            const result = resultSchema.safeParse('result' in outcome ? outcome.result : undefined);
            return result.success
                ? { ok: true, result: result.data }
                : createPluginSurfaceActionFailure('invalid_result', 'plugin_media_source_result_invalid');
        };

        return [{
            id: source.id,
            pluginId: source.pluginId,
            title: searchAction.title,
            providerName: resolveInstalledPluginText(source.pluginId, 'displayName', projection.installedPackagesById[source.pluginId]?.displayName) ?? source.pluginId,
            async search(request, signal) {
                const parsed = PluginMediaSourceSearchInputV1Schema.safeParse({ ...request, kind });
                return parsed.success
                    ? dispatch('search', searchRef, searchAction, parsed.data, PluginMediaSourceSearchResultV1Schema, signal)
                    : createPluginSurfaceActionFailure('invalid_input', 'plugin_media_source_search_invalid');
            },
            async acquire(itemRef, signal) {
                const parsed = PluginMediaSourceAcquireInputV1Schema.safeParse({ itemRef });
                return parsed.success
                    ? dispatch('acquire', acquireRef, acquireAction, parsed.data, PluginMediaSourceAcquireResultV1Schema, signal)
                    : createPluginSurfaceActionFailure('invalid_input', 'plugin_media_source_acquire_invalid');
            },
        } satisfies PluginMediaSource];
    });
}

/** A pending preference and an explicit Ask both require the mounted person's consent. */
export function requiresExternalGifConsent(
    preference: AccountSettings['askBeforeLoadingExternalGifs'] | undefined,
): boolean {
    return preference !== false;
}

export async function resolveLinkedGif(
    context: PluginMediaSourceHostContext,
    expression: LinkedGifExpressionRefV1,
    { askBeforeLoadingExternalGifs, consent }: Readonly<{ askBeforeLoadingExternalGifs: boolean; consent: boolean }>,
    signal?: AbortSignal,
): Promise<PostedGifResolution> {
    const { providerId, vendorId, label, attribution } = expression;
    const [source] = resolvePluginMediaSources({ ...context, kind: 'gif', providerId });
    if (!source) return { kind: 'unavailable', label };
    if (askBeforeLoadingExternalGifs && !consent) return { kind: 'consent_required', label };

    const outcome = await source.acquire(vendorId, signal);
    return outcome.ok && outcome.result.kind === 'link'
        ? { kind: 'linked', label, attribution, url: outcome.result.url }
        : { kind: 'unavailable', label };
}
