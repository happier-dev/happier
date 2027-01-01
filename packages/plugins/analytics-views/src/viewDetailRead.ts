import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import {
    usePluginHostApi, usePluginHostReadiness, usePluginSurfaceActivity, type PluginUiResourceError,
} from '@happier-dev/plugin-ui/hostApi';
import { createPluginUiHostApiResourceClient, createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ResourceContent } from '@happier-dev/plugin-sdk/ui';

import { ANALYTICS_VIEW_DETAIL_RESOURCE_ID, ANALYTICS_VIEWS_PLUGIN_ID } from './actionIds.js';
import { AnalyticsViewDetailSchema, databaseViewQueryFailure } from './viewDetail.js';
import type { AnalyticsViewWidgetInputV1Schema } from './viewInput.js';
import { readAnalyticsViewPage } from './viewPage.js';

const detailResource = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_DETAIL_RESOURCE_ID } as const;
const detailProjection = {
    decode(content: ResourceContent) {
        const contentValue: unknown = JSON.parse(new TextDecoder().decode(content.bytes));
        if (typeof contentValue !== 'object' || contentValue === null
            || !('document' in contentValue) || !('detail' in contentValue)) {
            throw new TypeError('Invalid saved view Resource');
        }
        const { document } = contentValue;
        if (typeof document !== 'object' || document === null || !('root' in document)
            || !('version' in document) || document.version !== 1) {
            throw new TypeError('Invalid saved view document');
        }
        return {
            page: readAnalyticsViewPage('page' in contentValue ? contentValue.page : undefined, document.root),
            detail: AnalyticsViewDetailSchema.parse(contentValue.detail),
            watchable: 'watchable' in contentValue && contentValue.watchable === true,
            canEditChart: 'canEditChart' in contentValue && contentValue.canEditChart === true,
            queryFailed: 'failureCode' in contentValue && contentValue.failureCode === databaseViewQueryFailure.code,
        };
    },
};

/**
 * Reads the View this page names. The page's address outlives its one-shot launch input, so the read carries its own
 * input instead of borrowing the mount's.
 */
export function useAnalyticsViewDetail(input: ReturnType<typeof AnalyticsViewWidgetInputV1Schema.parse> | undefined) {
    const host = usePluginHostApi();
    const { active } = usePluginSurfaceActivity();
    const { pending, ready, cause, revision } = usePluginHostReadiness();
    const inputKey = input && JSON.stringify(input);
    const store = useMemo(() => {
        const selected = inputKey === undefined ? undefined : projectNativeJsonValueForTransport(JSON.parse(inputKey));
        return createPluginUiResourceStore({ client: {
            ...createPluginUiHostApiResourceClient(host),
            readResource: (resource, options) => host.readResource(resource, { ...options, input: selected }),
            watchResource: (resource, listener, options) => host.watchResource(resource, listener, { ...options, input: selected }),
        } });
    }, [host, inputKey]);
    useEffect(() => () => store.dispose(), [store]);
    const entry = store.getEntry(detailResource);
    const selection = useMemo(() => entry.select(detailProjection, snapshot => snapshot), [entry]);
    const enabled = inputKey !== undefined && active && !pending && ready !== false;
    const subscribe = useCallback((listener: () => void) => enabled ? selection.subscribe(listener, true) : () => {},
        [selection, enabled, revision]);
    const snapshot = useSyncExternalStore(subscribe, selection.getSnapshot, selection.getSnapshot);
    const refresh = useCallback(async () => { if (enabled) await entry.refresh({ fresh: true }); }, [entry, enabled]);
    const unavailable = useMemo<PluginUiResourceError | undefined>(() => !pending && ready === false ? {
        code: 'unavailable', message: 'Resource execution is unavailable', ...(cause === undefined ? {} : { readinessCause: cause }),
    } : undefined, [pending, ready, cause]);
    const readPage = useCallback(async (pageInput: JsonValue, signal: AbortSignal) =>
        detailProjection.decode(await host.readResource(detailResource, { input: pageInput, signal, fresh: true })).page.children, [host]);
    return {
        readPage: enabled ? readPage : undefined,
        value: unavailable ? undefined : snapshot.value,
        error: unavailable ?? snapshot.error,
        refresh,
    };
}
