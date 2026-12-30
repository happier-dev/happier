import * as React from 'react';
import { Platform } from 'react-native';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { RootLayoutRedirectGate, WebServerOverrideGate } from '@/components/navigation/root/RootLayoutRedirectGate';
import { LocalServicePreviewLanding } from '@/components/sessions/localServices/LocalServicePreviewLanding';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** The link a people share of one running Service hands out (`/preview-link/:exposureId`). */
export function WorkspaceRouteBody() {
    const { exposureId, server } = useLocalSearchParams<{ exposureId?: string; server?: string }>();
    if (typeof exposureId !== 'string' || !exposureId) {
        return <SurfaceStateCard replacesContent kind="unavailable" title={t('localServices.publicPreview.landing.title')}
            reason={t('localServices.publicPreview.landing.ended')} />;
    }
    const screen = <LocalServicePreviewLanding key={exposureId} exposureId={exposureId} />;
    return Platform.OS !== 'web' && typeof server === 'string' && server
        ? <WebServerOverrideGate key={`${exposureId}:${server}`} serverUrlOverride={server}>
            <RootLayoutRedirectGate>{screen}</RootLayoutRedirectGate>
        </WebServerOverrideGate>
        : screen;
}

export default function LocalServicePreviewLinkRoute() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
