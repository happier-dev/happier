import * as React from 'react';
import type { WidgetBindingResolutionInputV1 } from '@happier-dev/protocol/widgets';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useCorePageWidgetAreaBinding } from '@/components/widgets/area/useCorePageWidgetAreaBinding';
import { createUsageSessionWidgetPresets, createUsageWidgetPresets, USAGE_SESSION_WIDGET_AREA, USAGE_WIDGET_PRESET_IDS, type UsageWidgetPresetId } from './usageWidgetPresets';
import { t } from '@/text';
import { usageWidgetSurfaceContext, type UsageWidgetQueryOverrides } from './usageWidgetPageContext';

const EMPTY_QUERY_OVERRIDES: UsageWidgetQueryOverrides = {};

/** Thin host composition; named views, revisions, Reset/Undo and Artifact custody remain platform-owned. */
export function useUsageWidgetAreaBinding(input: Readonly<{
    serverId: string;
    authority?: ServerAccountScopeLifetime | null;
    providedContext: WidgetBindingResolutionInputV1['context'];
    queryOverrides?: UsageWidgetQueryOverrides;
    /** Only the admitted Session route declares a Session editor slot. */
    sessionId?: string;
    names: Readonly<Record<UsageWidgetPresetId, string>>;
    initialLayoutId?: string | null;
    onLayoutChange?: (layoutId: string) => void;
}>) {
    // One Session has its own area and single view: the Account's named views say nothing about it.
    const session = input.sessionId !== undefined;
    const sessionPresetName = session ? t('usage.sessionUsage') : '';
    const namesRef = React.useRef(input.names);
    namesRef.current = input.names;
    const namesSignature = session
        ? ''
        : USAGE_WIDGET_PRESET_IDS.map((id) => input.names[id]).join('\u0000');
    const presets = React.useMemo(
        () => (session
            ? createUsageSessionWidgetPresets(sessionPresetName)
            : createUsageWidgetPresets(namesRef.current)),
        [session, sessionPresetName, namesSignature],
    );
    const queryOverrides = input.queryOverrides ?? EMPTY_QUERY_OVERRIDES;
    const context = React.useMemo(() => ({
        ...usageWidgetSurfaceContext(input.providedContext, input.sessionId), queryOverrides,
    }), [input.providedContext, input.sessionId, queryOverrides]);
    const binding = useCorePageWidgetAreaBinding({ serverId: input.serverId, authority: input.authority,
        pageId: 'usage', area: session ? USAGE_SESSION_WIDGET_AREA : 'main', presets, context,
        initialLayoutId: session ? null : input.initialLayoutId, onSelectLayout: session ? undefined : input.onLayoutChange });
    return React.useMemo(() => ({ ...binding, presets }), [binding, presets]);
}
