import { useMemo } from 'react';
import type { FeatureState } from '@happier-dev/protocol/features/decision';

import { resolveFeatureAvailabilityArm, type FeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';

import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useFeatureLocalPolicySettings } from '@/hooks/server/useFeatureLocalPolicySettings';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import {
    resolveRuntimeFeatureDecisionFromSnapshot,
    useServerFeaturesRuntimeSnapshot,
    useServerFeaturesSnapshotForServerId,
} from '@/sync/domains/features/featureDecisionRuntime';

function normalizeServerId(value: string | null | undefined): string | null {
    const normalized = String(value ?? '').trim();
    return normalized.length > 0 ? normalized : null;
}

function featureScope(serverId: string | null) {
    return serverId ? { scopeKind: 'spawn' as const, serverId } : { scopeKind: 'runtime' as const };
}

export type LocalServiceCapabilityDisabledReasons = Readonly<{
    /** `capabilities.localServices.preview.disabledReasons` */
    preview: readonly string[];
    /** `capabilities.localServices.publicPreview.disabledReasons` */
    publicPreview: readonly string[];
    /**
     * Decisions and configured lifetime cap from the same Home snapshot as the reasons. `homeQuickTunnel`:
     * the Home has no public address, so it opens a quick tunnel for each share it carries.
     */
    sharing?: Readonly<{ home: boolean; temporary: boolean; homeQuickTunnel: boolean; maxTtlMs?: number }>;
}>;

const NO_DISABLED_REASONS: LocalServiceCapabilityDisabledReasons = {
    preview: [],
    publicPreview: [],
};

const LOADING_SNAPSHOT = Object.freeze({ status: 'loading' as const });

/**
 * The server's own account of which local-service preview prerequisite is unmet.
 *
 * `apps/server/sources/app/features/localServicesFeature.ts:52-110` computes one code per failed
 * prerequisite. Without a reader the client can only say "previews are disabled", and an operator
 * cannot tell which of eleven environment variables is wrong.
 *
 * One surface-level observation supplies both the canonical feature decision and its reasons.
 * Retained hidden Services panes keep their state, but do not own feature loads or retries. The
 * existing exact-Home cache supplies last-known facts immediately on reopen while the presented
 * observation revalidates them. Read that cache at render time: an observer can still hold its
 * previous Home's snapshot before the Home-change effect runs.
 *
 * Reasons are empty while server features are loading or unreachable, so callers keep whatever
 * generic copy they already show rather than naming a prerequisite the server has not reported.
 */
export function useLocalServicePresentationFeatures(
    serverId: string | null | undefined,
    options?: Readonly<{ enabled?: boolean }>,
): Readonly<{
    /**
     * Whether this Home offers Local services at all (the `localServices` decision, classified by the
     * canonical arm owner). Only `available` lets a surface scan or watch; every other arm is drawn as
     * the turned-off, unsupported or unknown state instead of an empty list.
     */
    localServicesArm: FeatureAvailabilityArm;
    publicPreviewStatusEnabled: boolean;
    /** The decided state, or null while this Home's features are not yet known. */
    publicPreviewFeatureState: FeatureState | null;
    publicPreviewCapabilityDisabledReasons: LocalServiceCapabilityDisabledReasons;
}> {
    const normalizedServerId = normalizeServerId(serverId);
    const presentation = useLayoutPresentationSignal();
    const enabled = options?.enabled ?? true;
    const settings = useFeatureLocalPolicySettings();
    useServerFeaturesSnapshotForServerId(normalizedServerId, {
        enabled: enabled && Boolean(normalizedServerId),
        active: presentation,
    });
    useServerFeaturesRuntimeSnapshot({ enabled: enabled && !normalizedServerId, active: presentation });
    const cachedSnapshot = getCachedServerFeaturesSnapshot(normalizedServerId
        ? { serverId: normalizedServerId }
        : undefined) ?? LOADING_SNAPSHOT;
    // A hidden pane releases its observation and keeps rendering the last-known feature facts from
    // the cache. An unchanged Home snapshot does not need a render when the pane is shown again.
    const localServicesArm = useMemo(() => resolveFeatureAvailabilityArm(resolveRuntimeFeatureDecisionFromSnapshot({
        featureId: 'localServices', settings, snapshot: cachedSnapshot, scope: featureScope(normalizedServerId),
    })), [cachedSnapshot, normalizedServerId, settings]);

    return useMemo(() => {
        if (!enabled) return {
            localServicesArm,
            publicPreviewStatusEnabled: false,
            publicPreviewFeatureState: null,
            publicPreviewCapabilityDisabledReasons: NO_DISABLED_REASONS,
        };
        const decision = resolveRuntimeFeatureDecisionFromSnapshot({
            featureId: 'localServices.publicPreview',
            settings,
            snapshot: cachedSnapshot,
            scope: featureScope(normalizedServerId),
        });
        const temporary = resolveRuntimeFeatureDecisionFromSnapshot({
            featureId: 'localServices.temporaryPreview',
            settings,
            snapshot: cachedSnapshot,
            scope: featureScope(normalizedServerId),
        })?.state === 'enabled';
        const homeQuickTunnel = resolveRuntimeFeatureDecisionFromSnapshot({
            featureId: 'localServices.temporaryPreview.quickTunnel',
            settings,
            snapshot: cachedSnapshot,
            scope: featureScope(normalizedServerId),
        })?.state === 'enabled';
        const home = decision?.state === 'enabled';
        const localServices = cachedSnapshot.status === 'ready' ? cachedSnapshot.features.capabilities.localServices : null;
        return {
            localServicesArm,
            publicPreviewStatusEnabled: home || temporary,
            publicPreviewFeatureState: decision?.state ?? null,
            publicPreviewCapabilityDisabledReasons: {
                preview: localServices?.preview.disabledReasons ?? NO_DISABLED_REASONS.preview,
                publicPreview: localServices?.publicPreview.disabledReasons ?? NO_DISABLED_REASONS.publicPreview,
                sharing: { home, temporary, homeQuickTunnel, maxTtlMs: localServices?.publicPreview.maxTtlMs },
            },
        };
    }, [cachedSnapshot, enabled, localServicesArm, normalizedServerId, settings]);
}
