import * as React from 'react';
import { Platform } from 'react-native';
import { useWidgetPresentation, type PluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { renderSurface } from '@happier-dev/plugins-triage/happier-plugin-ui/triage-latest-widget-native';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';

import { BundledPluginSurfaceMount, createBundledPluginFixtureHostApi } from '@/components/dev/pluginUi/bundledPluginSurfaceFixture';
import { getPluginUiEphemeralSharedScope } from '@/components/plugins/surfaces/pluginUiEphemeralSharedScope';
import { createPluginSurfaceContext, usePluginSurfaceEnvironment } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { createHomeTriageWidgetFixture } from '@/dev/testkit/fixtures/homeTriageWidgetFixture';

const latestWidget = { renderSurface: (context: Parameters<typeof renderSurface>[0]) => {
    const element = renderSurface(context);
    return React.isValidElement(element) ? element : null;
} };

/** A synthetic account and fixture transport for the authored Home widget. */
export function HomeTriageWidgetSpecimen({ empty, now }: Readonly<{ empty: boolean; now: number }>) {
    const environment = usePluginSurfaceEnvironment(Platform.OS);
    const widgetPresentation = useWidgetPresentation();
    const mountId = React.useId();
    const fixture = React.useMemo(() => createHomeTriageWidgetFixture(now, empty), [empty, now]);
    const [scope, setScope] = React.useState<PluginUiEphemeralSharedScope | null>(null);
    React.useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const isCurrent = () => !signal.aborted;
        const accountLifetime = {
            scope: { serverId: 'home-specimen', accountId: mountId },
            isCurrent,
            onRetire(listener: () => void) {
                signal.addEventListener('abort', listener, { once: true });
                return { dispose: () => signal.removeEventListener('abort', listener) };
            },
        };
        setScope(getPluginUiEphemeralSharedScope({ accountLifetime, pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
            occurrenceId: 'home-specimen', pluginGenerationId: 'home-specimen', isCurrent }));
        return () => controller.abort();
    }, [mountId]);
    const context = React.useMemo(() => createPluginSurfaceContext({
        mount: { kind: 'embedded', role: 'latest', presentation: 'content' },
        target: { kind: 'app' },
        accountEncryptionMode: 'plain',
        environment,
        translations: {},
        targetedContributions: fixture.targetedContributions,
        machineExecutionReady: true,
        requesterExecutionReady: true,
    }), [environment, fixture]);
    const hostApi = React.useMemo((): PluginUiHostApi => {
        const base = createBundledPluginFixtureHostApi(context, fixture, 'Home Triage');
        return { ...base, readSession: fixture.readSession,
            version: () => ({ ...base.version(), methods: [...base.version().methods, 'readSession'] }) };
    }, [context, fixture]);
    return scope ? <BundledPluginSurfaceMount module={latestWidget} pluginId={TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1}
        displayName="PRs & Issues" context={context} hostApi={hostApi} ephemeralSharedScope={scope} widgetPresentation={widgetPresentation} /> : null;
}
