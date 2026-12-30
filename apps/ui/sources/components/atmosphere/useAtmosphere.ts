import * as React from 'react';
import { useAtmospherePictureCatalog } from './useAtmospherePictureCatalog';
import { buildSessionListRowLeafSubscriptionPaths, useProjectAtmosphere, useSetting, useStoragePathsSelector } from '@/sync/store/hooks';
import { useGlassReduceTransparency } from '@/components/ui/glass/glassRuntimeEnvironment';
import { useReduceTransparency } from '@/hooks/ui/useReduceTransparency';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { pictureStore } from './pictureStore';
import { builtinThumbnailLocalId } from './ensureBuiltinPicture';
import { useStoredPictureRecord } from './useStoredPictureRecord';
import { atmospherePictureLocalId, atmospherePlace, atmosphereSurfaceKey, isAtmosphereShown, resolveAtmosphere, selectAtmosphereSettings, type AtmosphereTarget, type ResolvedAtmosphere } from './resolveAtmosphere';
import { useAtmosphereDisplaySample } from './atmosphereStage';
import { usePublicProfileAtmospherePreviewValue } from '@/sync/store/settingsPreview';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useStorage } from '@/sync/domains/state/storageStore';
import { readProjectAtmosphere } from '@/sync/store/domains/projectAccountRows';
import { shallow } from 'zustand/shallow';
import { readAtmosphereProject } from './atmosphereContext';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';

const EMPTY_ATMOSPHERE_PATHS: readonly (readonly PropertyKey[])[] = Object.freeze([]);

export { resolveAtmosphere } from './resolveAtmosphere';
export type { AtmosphereSurface, AtmosphereTarget, ResolvedAtmosphere } from './resolveAtmosphere';

/** Device availability never delays content or writes the user's synced selection. */
export function useAtmosphere(surface: AtmosphereTarget, enabled = true) {
    const pictures = useAtmospherePictureCatalog();
    const home = useSetting('homeAtmosphere');
    const profileGeneration = useServerProfilesGeneration();
    const resolveScopeId = React.useMemo(() => captureServerProfileScopeResolver(), [profileGeneration]);
    const sessionServerId = typeof surface === 'object' && 'session' in surface ? surface.session.serverId : null;
    const sessionId = typeof surface === 'object' && 'session' in surface ? surface.session.sessionId : null;
    const projectPaths = React.useMemo<readonly (readonly PropertyKey[])[]>(() => {
        if (!sessionServerId || !sessionId) return EMPTY_ATMOSPHERE_PATHS;
        return [
            ...buildSessionListRowLeafSubscriptionPaths(
                [{ serverId: sessionServerId, sessionId }],
                resolveScopeId,
                false,
            ),
            ['state', 'projectAccountRows'],
            ['state', 'profileScope'],
        ];
    }, [resolveScopeId, sessionId, sessionServerId]);
    const project = useStoragePathsSelector(projectPaths, (state) => readAtmosphereProject(state, surface), shallow);
    const projectOverride = useProjectAtmosphere(project ?? undefined);
    // A cold Session has no accepted Home inheritance until its membership and override are known.
    const resolvedContext = enabled && project !== undefined;
    const environmentReduceTransparency = useGlassReduceTransparency();
    const reduceTransparency = useReduceTransparency();
    const reducedMotion = useReducedMotionPreference();
    const surfaceKey = typeof surface === 'object' && 'publicProfile' in surface ? 'profile' : atmosphereSurfaceKey(surface);
    const profileDraft = usePublicProfileAtmospherePreviewValue(typeof surface === 'object' && 'publicProfile' in surface ? surface.draftServerId : undefined);
    const profile = typeof surface === 'object' && 'publicProfile' in surface ? profileDraft ?? surface.publicProfile : undefined;
    // The resolver uses the target kind and presentation; project identity belongs to its settings hook.
    const place = atmospherePlace(surface);
    const target = React.useMemo<AtmosphereTarget>(() => profile ? { publicProfile: profile }
        : project ? { place, project } : surface,
        // Identity is the qualified route/context key, not an object allocated by its caller.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [surfaceKey, profile, place, project?.serverId, project?.projectKey]);
    // A gesture changes the effective presentation, not the authored Home arrival's lifetime.
    const inheritsHome = useStorage(state => {
        if (typeof surface === 'object' && 'publicProfile' in surface) return false;
        const authored = project ? readProjectAtmosphere(state, project) : undefined;
        return authored === undefined || authored === 'home';
    });
    const scope = useStorage(state => state.settingsScope);
    const sample = useAtmosphereDisplaySample(home, scope, resolvedContext && inheritsHome && isAtmosphereShown(target, projectOverride && projectOverride !== 'home'
        ? { ...projectOverride, moments: home.moments } : home));
    const rotationElapsedMs = sample ? sample.nowMs - sample.anchor.epochMs : 0;
    const settings = React.useMemo(() => selectAtmosphereSettings(target, home, projectOverride, rotationElapsedMs),
        [target, home, projectOverride, rotationElapsedMs]);
    const demanded = resolvedContext && isAtmosphereShown(target, settings);
    const localId = demanded ? atmospherePictureLocalId(settings) : null;
    const pictureRef = settings.picture.ref;
    const builtin = demanded && settings.source === 'picture' && pictureRef.kind === 'builtin'
        ? pictures.find(picture => picture.id === pictureRef.id) : undefined;
    const stored = useStoredPictureRecord(localId, builtin ? builtinThumbnailLocalId(builtin.id) : undefined, builtin?.src);
    const [failedAcquisition, setFailedAcquisition] = React.useState<typeof builtin>(undefined);
    const presented = useLayoutPresentationActive();

    const shown = React.useRef<ResolvedAtmosphere<(typeof pictures)[number]> | null>(null);
    const resolved = React.useMemo(() => resolveAtmosphere({ surface: target, home: resolvedContext ? home : { ...home, source: 'none' },
        projectOverride: resolvedContext ? projectOverride : undefined, pictures, rotationElapsedMs,
        pictureRecord: stored.status === 'present' ? stored.record : undefined,
        shownPicture: shown.current, readingPicture: stored.status === 'loading',
        pictureAcquisitionFailed: builtin !== undefined && failedAcquisition === builtin,
        glassEnvironment: { reduceTransparency: environmentReduceTransparency },
        reduceTransparency, reducedMotion }), [target, home, projectOverride, pictures, stored, localId, rotationElapsedMs, resolvedContext, builtin, failedAcquisition,
        environmentReduceTransparency, reduceTransparency, reducedMotion]);
    // The display read already established cache availability. Acquire only a missing/mismatched
    // picture after that read settles; a cache hit needs no second IndexedDB read or preparation.
    const needsAcquisition = stored.status !== 'loading' && (resolved.fallbackReason === 'picture-unavailable'
        || stored.status === 'present' && stored.record.localId !== localId);
    // Acquisition is demanded while the page is presented and the app is viewed; a hide renders no stage.
    useHostActivelyViewedEffect((viewed) => {
        if (!builtin || !viewed || !presented || !needsAcquisition) return;
        let disposed = false;
        setFailedAcquisition(undefined);
        void pictureStore.ensureBuiltin(builtin).catch(() => {
            if (!disposed) setFailedAcquisition(builtin);
        });
        return () => { disposed = true; };
    }, [builtin, presented, needsAcquisition]);
    shown.current = resolved;
    return resolved;
}
