import type { PluginClientActionHandler } from '@happier-dev/plugin-sdk/actions';
import { createPluginClientTestkit, createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it, vi } from 'vitest';

import {
    ANALYTICS_VIEW_ACTION_IDS,
    ANALYTICS_VIEW_DETAIL_ID,
    ANALYTICS_VIEW_DETAIL_RESOURCE_ID,
    ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID,
    ANALYTICS_VIEW_DOCUMENT_ID,
    ANALYTICS_VIEW_OPEN_ACTION_ID,
    ANALYTICS_VIEWS_PLUGIN_ID,
} from './actionIds.js';
import { plugin } from './manifest.js';
import { activateAnalyticsViewDetail, analyticsViewContext, AnalyticsViewDetailSchema } from './viewDetail.js';

describe('saved Analytics View Side Chat', () => {
    it('uses the Program F host methods on the registered saved-view surface', () => {
        const ui = plugin.manifest.contributes?.ui;
        const view = ui?.views?.find(candidate => candidate.id === ANALYTICS_VIEW_DETAIL_ID);
        expect(view).toMatchObject({ container: 'appPage', target: { kind: 'app' } });
        expect(ui?.renderers?.find(renderer => renderer.id === view?.renderer)).toMatchObject({
            kind: 'reactNative',
            requiredHostMethods: expect.arrayContaining(['readResource', 'watchResource', 'openSideChat', 'publishCurrentUiContext']),
        });
    });

    it('opens the bound view and projects only its safe context from the admitted read', async () => {
        const client = await createPluginClientTestkit({
            manifest: plugin.manifest,
            target: { artifactId: ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID, exportName: 'activate', platform: 'web' },
            activate: activateAnalyticsViewDetail,
        });
        const daemon = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        try {
            const handler = client.registration('actions', ANALYTICS_VIEW_OPEN_ACTION_ID) as PluginClientActionHandler | undefined;
            const resource = daemon.registration('resources', ANALYTICS_VIEW_DETAIL_RESOURCE_ID);
            const widget = daemon.registration('resources', ANALYTICS_VIEW_DOCUMENT_ID);
            if (!handler || !widget || !resource) throw new Error('Expected the saved-view launch and Resource registrations');
            const signal = new AbortController().signal;
            const openSurface = vi.fn(async () => {});
            const unused = (): never => { throw new Error('Unexpected UI Host call'); };
            const launchInput = { artifactId: 'private-view', parameters: [{ type: 'text', value: 'private-filter' }] } as const;
            const readContext = createTestResourceInvocationContext({
                context: { kind: 'surface', mountInstanceKey: 'viewer-window', launchInput },
                readAction: async () => ({ ok: true, result: {
                    title: 'Private title',
                    source: { kind: 'product-analytics', query: { operation: 'trend',
                        input: { environmentId: 'published-site', since: 0, until: 60_000 },
                    } },
                    chart: { style: 'line', rows: [{ key: 'private-row', value: 42, partial: false }], hasMore: false },
                    measure: 'events',
                } }),
            });
            const affordance = JSON.parse(String(await widget.read(readContext))).root.children
                .find((node: { kind: string; action?: string }) => node.kind === 'action' && node.action === ANALYTICS_VIEW_OPEN_ACTION_ID);
            expect(affordance).toMatchObject({ input: launchInput });
            const invocation: Parameters<PluginClientActionHandler>[1] = {
                plugin: { id: ANALYTICS_VIEWS_PLUGIN_ID, version: plugin.manifest.version },
                contribution: { id: ANALYTICS_VIEW_OPEN_ACTION_ID, qualifiedId: `${ANALYTICS_VIEWS_PLUGIN_ID}:${ANALYTICS_VIEW_OPEN_ACTION_ID}` },
                invocationSurface: 'ui', signal, ephemeralSharedScope: null,
                ui: { openSurface, executeAction: unused, version: unused, context: unused, selectActionInput: unused,
                    openNewSession: unused, openAutomationEvent: unused, revealSessionInput: unused,
                    readSession: unused, readComposer: unused, applyComposer: unused },
            };
            await handler(affordance.input, invocation);
            // Filter values never enter the page address, and an address without them would show other numbers.
            expect(openSurface).toHaveBeenLastCalledWith(ANALYTICS_VIEW_DETAIL_ID, launchInput, { signal });
            const dated = { artifactId: 'private-view', range: { from: 1000, to: 2000 } };
            await handler(dated, invocation);
            expect(openSurface).toHaveBeenLastCalledWith(ANALYTICS_VIEW_DETAIL_ID, dated, { signal, subPath: 'private-view/1000/2000' });

            const payload = JSON.parse(String(await resource.read(readContext)));
            expect(payload.document.root.children).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: 'chart', data: { kind: 'value', value: {
                    rows: [{ key: 'private-row', value: 42, partial: false }],
                } } }),
            ]));
            const context = analyticsViewContext(launchInput, AnalyticsViewDetailSchema.parse(payload.detail));
            expect(context.detail).toEqual({
                viewId: 'private-view', sourceKind: 'product-analytics', dimensions: ['period'], period: { from: 0, to: 60_000 },
                environmentId: 'published-site', chartSelection: { style: 'line', measure: 'events' },
            });
            expect(context.commands?.[0]?.command).toMatchObject({
                kind: 'executeAction', action: ANALYTICS_VIEW_ACTION_IDS.read,
            });
        } finally {
            try { await daemon.dispose(); }
            finally { await client.dispose(); }
        }
    });
});
