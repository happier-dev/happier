import * as React from 'react';
import { buildActivityOverviewFromSource } from '@/activity/source/buildActivityOverviewFromSource';
import { useActivityAttentionSummarySource } from '@/activity/source/useActivityAttentionSource';
import { resolveActivitySurfaceDeliveryAdmission } from '@/activity/delivery/resolveActivitySurfaceDeliveryAdmission';
import { useExactHomeAccountSettings } from '@/activity/delivery/useExactHomeAccountSettings';
import { buildSharedActivityProjection } from '@/activity/delivery/sharedActivityProjection';
import { resolveActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { useFocusedSessionAddress } from '@/sync/domains/session/sessionSurfaceVisibility';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useDesktopHostRoleAvailability } from '@/utils/platform/desktopHost';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { buildPetCompanionActivityModel } from './buildPetCompanionActivityModel';
import type { PetCompanionActivityModel } from './petCompanionActivityTypes';

export function usePetCompanionActivityModel(input?: Readonly<{
    dismissedTrayItemKeys?: ReadonlySet<string>;
    /** The pet lives inside the app window, not in the desktop overlay: its bubble may name the Session. */
    insideApp?: boolean;
}>): PetCompanionActivityModel {
    const insideApp = input?.insideApp === true;
    const viewedSession = useFocusedSessionAddress();
    const viewedSessionKey = insideApp && viewedSession ? sessionAddressKey(viewedSession) : null;
    const source = useActivityAttentionSummarySource();
    const isSessionVisible = useSessionRecordingVisibility();
    const resolveAccountSettings = useExactHomeAccountSettings(source.audienceScopes);
    const activitySurfacesEnabled = useLocalSetting('activitySurfacesEnabled');
    const activitySurfacePrivacyMode = useLocalSetting('activitySurfacePrivacyMode');
    const attentionDeviceOverridesV1 = useLocalSetting('attentionDeviceOverridesV1');
    const desktopOverlayEnabled = useLocalSetting('desktopOverlayEnabled');
    const availability = useDesktopHostRoleAvailability('activity');
    const settings = React.useMemo(() => ({ activitySurfacesEnabled, activitySurfacePrivacyMode,
        attentionDeviceOverridesV1 }), [activitySurfacesEnabled, activitySurfacePrivacyMode, attentionDeviceOverridesV1]);
    const projection = React.useMemo(() => {
        const now = new Date(Date.now());
        const overview = buildActivityOverviewFromSource({ source, nowMs: now.getTime(), includeWarmSourceWhenNotReady: true });
        const admission = resolveActivitySurfaceDeliveryAdmission({ candidates: overview.candidates.filter(candidate => isSessionVisible(candidate.address ?? candidate)),
            surface: 'desktop_overlay', resolveAccountSettings, localSettings: settings, now,
            audienceScopes: source.audienceScopes, accountDeliveryMutesByServerId: source.accountDeliveryMutesByServerId });
        return buildSharedActivityProjection({ admission, policy: resolveActivitySurfacePolicy(settings), insideApp });
    }, [source, resolveAccountSettings, settings, isSessionVisible, insideApp]);
    // The character remains independent; one supported island owns the attention tray.
    const suppressTray = desktopOverlayEnabled && availability?.kind === 'available';
    const previousModelRef = React.useRef<PetCompanionActivityModel | undefined>(undefined);
    const model = React.useMemo(() => {
        const next = buildPetCompanionActivityModel({
            projection: suppressTray ? { ...projection, tray: [] } : projection,
            dismissedTrayItemKeys: input?.dismissedTrayItemKeys,
            viewedSessionKey,
        });
        const retained = retainDeep(previousModelRef.current, next);
        previousModelRef.current = retained;
        return retained;
    }, [projection, suppressTray, input?.dismissedTrayItemKeys, viewedSessionKey]);
    // The bubble names its Sessions, so it asks for their names like a visible list row; nothing else on a page need show them.
    const namedSessions = React.useMemo(() => model.trayItems.map(item => item.address), [model.trayItems]);
    useSessionContentDemand(namedSessions, { tag: 'pets.hydrateActivityBubble', hydrate: 'unsettled',
        contentDemand: 'list-display', active: insideApp });
    return model;
}
