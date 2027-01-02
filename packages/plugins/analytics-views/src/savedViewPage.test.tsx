// @vitest-environment jsdom
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture, createTestResourceInvocationContext, type PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { formatHappierAsOfTime } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ANALYTICS_VIEW_DETAIL_ID, ANALYTICS_VIEW_DETAIL_RESOURCE_ID, ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEWS_PLUGIN_ID } from './actionIds.js';
import databaseEnglish from '../../database-workbench/src/i18n/en.json' with { type: 'json' };
import portuguese from './i18n/pt.json' with { type: 'json' };
import { plugin } from './manifest.js';
import { renderSurface } from './SavedViewSurface.js';

const observedAtMs = Date.UTC(2026, 11, 28, 12, 0);
const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const number = (value: string) => ({ type: 'integer', value });
const date = (value: string) => ({ type: 'temporal', nativeType: 'DATE', value });
const text = (value: string) => ({ type: 'text', value });

function ordersPerDay(rows: readonly (readonly [ReturnType<typeof date> | ReturnType<typeof text>, ReturnType<typeof number>])[]) {
    return {
        title: 'Orders per day', observedAtMs, trustStatus: 'verified', tableRevision: { headerVersion: 1, bodyVersion: 1 },
        result: { ok: true, operation: 'statement.run', provenance: { savedQuery: { ownerAccountId: 'viewer', rowId: 'orders', revision: 3 }, status: 'verified' }, results: [{
            columns: [{ name: 'order_day', nativeType: 'DATE', semanticType: 'temporal' }, { name: 'orders', nativeType: 'INTEGER', semanticType: 'integer' }],
            rows: rows.map(cells => ({ cells })), completeness: { complete: true },
        }] },
    };
}
const databaseResourceTranslations = Object.fromEntries(Object.entries(databaseEnglish)
    .filter(([key]) => key.startsWith('plugins.database.failure.'))
    .map(([key, message]) => [key.replace('plugins.database.failure.', 'happier.plugin-ui.resource.failure.'), message]));

const threeDays = ordersPerDay([[date('2026-12-28'), number('7')], [date('2026-12-27'), number('12')], [date('2026-12-26'), number('9')]]);

/** What the computer's registered Resource answers for this saved View. */
async function readFromComputer(resourceId: string, view: unknown, launchInput: JsonValue = { artifactId: 'orders-view' }) {
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    try {
        const resource = kit.registration('resources', resourceId);
        if (!resource) throw new Error('The saved View Resource is not registered');
        return String(await resource.read(createTestResourceInvocationContext({
            context: { kind: 'surface', mountInstanceKey: 'page', launchInput },
            readAction: async () => ({ ok: true, result: view as never }),
        })));
    } finally { await kit.dispose(); }
}

async function openPage(content: string, options: { locale?: string; translations?: Record<string, string>; readNext?: (input: JsonValue) => Promise<string>; beforeRead?: () => void; openResource?: PluginUiTestkitHostHandlers['openResource']; openSideChat?: PluginUiTestkitHostHandlers['openSideChat']; presentActionFailure?: PluginUiTestkitHostHandlers['presentActionFailure']; waitForRows?: boolean } = {}) {
    const bytes = new TextEncoder().encode(content);
    const digest = `sha256:${'1'.repeat(64)}`;
    const page = await createPluginUiTestkit({
        identity: { instanceId: 'page', mountNonce: 'page' },
        authorPlugin: { id: ANALYTICS_VIEWS_PLUGIN_ID, version: '0.0.0' },
        surface: renderSurface,
        surfaceContext: createSurfaceContextFixture({
            mount: { kind: 'destination', destination: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_DETAIL_ID }, container: 'appPage' },
            target: { kind: 'app' },
            locale: options.locale ?? 'en',
            translations: { ...databaseResourceTranslations, ...options.translations },
        }),
        launchInput: { artifactId: 'orders-view' },
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
        handlers: {
            readResource: async ({ input }) => {
                options.beforeRead?.();
                return { digest, contentType: 'application/json',
                    bytes: options.readNext && typeof input === 'object' && input !== null && 'page' in input
                        ? new TextEncoder().encode(await options.readNext(input)) : bytes };
            },
            watchResource: async () => ({ digest }),
            publishCurrentUiContext: () => {},
            ...(options.openResource ? { openResource: options.openResource } : {}),
            ...(options.openSideChat ? { openSideChat: options.openSideChat } : {}),
            ...(options.presentActionFailure ? { presentActionFailure: options.presentActionFailure } : {}),
        },
    });
    cleanups.push(() => page.dispose());
    if (options.waitForRows !== false) await vi.waitFor(() => expect(document.body.textContent).toContain('Orders per day'));
    return page;
}
const cells = () => [...document.querySelectorAll('[role="cell"]')].map(cell => cell.textContent);
const chart = () => document.querySelector('[data-testid="plugin-declarative-chart"]');

describe('the page of a saved Data View', () => {
    it('shows each host refusal when asking an agent and clears it on a successful retry', async () => {
        const content = await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays);
        const first = 'This Machine does not have your sign-in.';
        const second = 'Connect the original Machine.';
        const openSideChat = vi.fn()
            .mockRejectedValueOnce(new PluginError({ code: 'denied', message: first }))
            .mockRejectedValueOnce(new PluginError({ code: 'route_claim_unavailable', message: second }))
            .mockResolvedValueOnce(undefined);
        const presentActionFailure: NonNullable<PluginUiTestkitHostHandlers['presentActionFailure']> =
            ({ failure }) => ({ reason: failure.message ?? '', nextStep: null, technicalDetails: [] });
        const page = await openPage(content, { openSideChat, presentActionFailure });
        const ask = async () => page.press(await page.getByRole('button', { name: 'Ask agent' }));
        await ask();
        await vi.waitFor(() => expect(document.body.textContent).toContain(first));
        await ask();
        await vi.waitFor(() => expect(document.body.textContent).toContain(second));
        expect(document.body.textContent).not.toContain(first);
        await ask();
        await vi.waitFor(() => expect(document.body.textContent).not.toContain(second));
        expect(openSideChat).toHaveBeenCalledTimes(3);
    });

    it.each([
        ['database_connection_refused', databaseEnglish['plugins.database.failure.database_connection_refused']],
        ['deployment_unavailable', databaseEnglish['plugins.database.failure.collection_unavailable']],
    ] as const)('explains %s while retaining rows and on reopening', async (code, message) => {
        const content = await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays);
        let refused = false;
        const options = {
            translations: { [`happier.plugin-ui.resource.failure.${code}`]: message },
            beforeRead: () => {
                if (refused) throw new PluginError({ code, message: 'private-login private-host private-sql' });
            },
        };
        const page = await openPage(content, options);
        refused = true;
        await page.press(await page.getByRole('button', { name: 'Refresh' }));
        await vi.waitFor(() => expect(document.body.textContent).toContain(message));
        expect(cells()).toContain('7');
        expect(document.body.textContent).not.toContain('private-login private-host private-sql');
        await page.press(await page.getByRole('button', { name: 'Retry' }));
        await vi.waitFor(() => expect(document.body.textContent).toContain(message));
        expect(cells()).toContain('7');
        refused = false;
        await page.press(await page.getByRole('button', { name: 'Retry' }));
        await vi.waitFor(() => expect(document.body.textContent).not.toContain(message));
        expect(cells()).toContain('7');
        await page.dispose();

        refused = true;
        await openPage(content, { ...options, waitForRows: false });
        await vi.waitFor(() => expect(document.body.textContent).toContain(message));
        expect(document.body.textContent).not.toContain('private-login private-host private-sql');
    });

    it('shows the database open failure on a fresh page and retries the same View', async () => {
        const content = await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays);
        const message = 'Happier couldn’t reach the database from this Machine. Check that the database is running and reachable, then try again.';
        let unreachable = true;
        const page = await openPage(content, { waitForRows: false, beforeRead: () => {
            if (unreachable) throw new PluginError({ code: 'database_target_unavailable', message,
                failureCause: { phase: 'database.connection.open', errorClass: 'Error', errorCode: 'database_target_unavailable', httpStatus: null } });
        } });
        await vi.waitFor(() => expect(document.body.textContent).toContain('This database isn’t available. Check its connection and its Machine'));
        unreachable = false;
        await page.press(await page.getByRole('button', { name: 'Retry' }));
        await vi.waitFor(() => expect(cells()).toContain('Dec 28'));
    });

    it('says why another person’s computer refused the View', async () => {
        const content = await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays);
        const message = 'This computer doesn’t have your sign-in.';
        const code = 'requester_account_material_unavailable';
        const nativeErrorReason = 'session_runs_without_requester_sign_in';
        await openPage(content, { waitForRows: false, translations: { [`happier.plugin-ui.resource.failure.${nativeErrorReason}`]: message },
            beforeRead: () => {
                throw new PluginError({ code, failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: code,
                    httpStatus: null, nativeErrorReason } });
            } });
        await vi.waitFor(() => expect(document.body.textContent).toContain(message));
    });

    it('asks the person to choose the original computer for a saved connection', async () => {
        const content = await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays);
        await openPage(content, { waitForRows: false, beforeRead: () => {
            throw new PluginError({ code: 'database_connection_wrong_machine' });
        } });
        await vi.waitFor(() => expect(document.body.textContent).toContain('Choose the computer you used to save it'));
    });

    it('explains how to reopen a saved connection after switching CLI installations', async () => {
        const content = await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays);
        let wrongInstallation = false;
        const page = await openPage(content, { beforeRead: () => {
            if (wrongInstallation) throw new PluginError({ code: 'database_target_unavailable',
                failureCause: { phase: 'database.connection.open', errorClass: 'Error',
                    errorCode: 'database_connection_wrong_installation', httpStatus: null } });
        } });
        wrongInstallation = true;
        await page.press(await page.getByRole('button', { name: 'Refresh' }));
        await vi.waitFor(() => expect(document.body.textContent).toContain('Use the original installation or save the connection again'));
        expect(document.body.textContent).toContain('CLI installation on this computer');
        expect(cells()).toContain('7');
    });

    it('shows the saved query refusal when refreshing a View with previously loaded rows', async () => {
        let selectAllowed = true;
        const page = await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays), {
            beforeRead: () => {
                if (!selectAllowed) throw new PluginError({ code: 'database_engine_error' });
            },
        });
        expect(cells()).toContain('7');
        selectAllowed = false;
        await page.press(await page.getByRole('button', { name: 'Refresh' }));
        await vi.waitFor(() => expect(document.body.textContent).toContain('The database refused the query.'));

        selectAllowed = true;
        await page.press(await page.getByRole('button', { name: 'Retry' }));
        await vi.waitFor(() => expect(cells()).toContain('7'));
    });

    it('is titled by the View, says in one line how far to trust it and when it was read, and draws days as a line above their table', async () => {
        const page = await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays));
        expect(await page.queryByRole('heading', { name: 'Orders per day' })).toBeTruthy();
        expect(document.body.textContent?.split('Orders per day')).toHaveLength(2);
        expect(await page.queryByText('Verified query')).toBeTruthy();
        expect(await page.queryByText(`as of ${formatHappierAsOfTime(observedAtMs, undefined, 'en')}`)).toBeTruthy();
        expect(await page.queryByText('Saved query revision 3')).toBeTruthy();
        for (const retired of ['Query trust', 'Data as of', 'UTC', 'Source:']) expect(document.body.textContent).not.toContain(retired);

        expect(chart()?.getAttribute('aria-label')).toMatch(/^orders, Dec 26 – Dec 28/u);
        const table = document.querySelector('[role="table"]')!;
        expect(chart()!.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect([...table.querySelectorAll('[role="columnheader"]')].map(cell => cell.textContent)).toEqual(['order_day', 'orders']);
        expect(cells()).toEqual(['Dec 28', '7', 'Dec 27', '12', 'Dec 26', '9']);
        for (const name of ['Refresh', 'Ask agent', 'Schedule']) expect(await page.queryByRole('button', { name })).toBeTruthy();
    });

    it.each([
        ['one day', ordersPerDay([[date('2026-12-28'), number('7')]]), ['Dec 28', '7']],
        ['a day twice', ordersPerDay([[date('2026-12-28'), number('7')], [date('2026-12-28'), number('2')]]), ['Dec 28', '7', 'Dec 28', '2']],
        ['names', ordersPerDay([[text('Books'), number('7')], [text('2026-12-28'), number('2')]]), ['Books', '7', '2026-12-28', '2']],
    ])('keeps only the table for %s', async (_case, view, expected) => {
        await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, view));
        expect(chart()).toBeNull();
        expect(cells()).toEqual(expected);
    });

    it('keeps returned rows and omits the inferred line when the source response was cut', async () => {
        const view = structuredClone(threeDays);
        Object.assign(view.result.results[0]!.completeness, { complete: false, reason: 'response_envelope' });
        await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, view));
        expect(cells()).toEqual(['Dec 28', '7', 'Dec 27', '12', 'Dec 26', '9']);
        expect(chart()).toBeNull();
        expect(document.body.textContent?.split('Only part of the results is shown.'), 'said once').toHaveLength(2);
        expect(document.body.textContent).not.toContain('Some results are unavailable.');
    });

    it.each([
        ['was cut, to who can edit the chart', true, { complete: false, reason: 'response_envelope' }, 'Only part of the results is shown. Narrow the query to see the rest.'],
        ['was cut, to a viewer', false, { complete: false, reason: 'response_envelope' }, 'Only part of the results is shown.'],
        ['has further pages', true, { complete: false, reason: 'page' }, 'More results are available from the source.'],
        ['could not be read whole', true, { complete: false, reason: 'transport_unproven' }, 'Some results are unavailable.'],
    ])('says what is missing from a chart whose result %s', async (_case, canEditChart, completeness, sentence) => {
        const { title, trustStatus } = threeDays;
        const view = { title, trustStatus, observedAtMs, ...(canEditChart ? { canEditChart } : {}), sourceRevision: 3, statementCompleteness: completeness,
            chartSeries: { periodColumn: 'order_day', measureColumn: 'orders', granularity: 'day' },
            chart: { style: 'line', rows: [{ key: '2026-12-27T00:00:00.000Z', value: 12, partial: false }], hasMore: true } };
        const page = await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, view));
        expect(chart()).not.toBeNull();
        expect(Boolean(await page.queryByRole('button', { name: 'Edit chart' }))).toBe(canEditChart);
        expect(await page.queryByText(sentence)).toBeTruthy();
        const others = ['Only part of the results is shown.', 'More results are available from the source.', 'Some results are unavailable.']
            .filter(text => !sentence.startsWith(text));
        for (const text of others) expect(document.body.textContent).not.toContain(text);
        // A Board doesn't know who reads it, so it gives no advice.
        const board = await readFromComputer(ANALYTICS_VIEW_DOCUMENT_ID, view);
        expect(board).toContain(sentence.replace(' Narrow the query to see the rest.', ''));
        expect(board).not.toContain('Narrow the query');
    });

    it('says that rows are missing when the last page loaded into a table was cut', async () => {
        const first = ordersPerDay([[date('2026-01-02'), number('7')]]);
        Object.assign(first.result.results[0]!.completeness, { complete: false, reason: 'page',
            continuation: { kind: 'rerun', snapshot: false, input: 'original', demand: { rows: 1, window: { kind: 'rows', offset: 1 } } } });
        const rest = ordersPerDay([[date('2026-01-01'), number('12')]]);
        Object.assign(rest.result.results[0]!.completeness, { complete: false, reason: 'response_envelope' });
        const page = await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, first), {
            readNext: input => readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, rest, input),
        });
        expect(document.body.textContent).not.toContain('Only part of the results is shown.');
        await page.press(await page.getByRole('button', { name: 'Load more' }));
        await vi.waitFor(() => expect(cells()).toHaveLength(4));
        expect(cells().slice(2)).toEqual(['Jan 1, 2026', '12']);
        expect(document.body.textContent?.split('Only part of the results is shown.'), 'said once').toHaveLength(2);
        expect(document.body.textContent).not.toContain('Some results are unavailable.');
    });

    it('has no line for a table that is read page by page, and names the year on every page', async () => {
        const first = ordersPerDay([[date('2026-01-02'), number('7')], [date('2026-01-01'), number('12')]]);
        const cursor = { kind: 'rerun', snapshot: false, input: 'original', demand: { rows: 3, window: { kind: 'rows', offset: 2 } } };
        Object.assign(first.result.results[0]!.completeness, { complete: false, reason: 'page', continuation: cursor });
        const rest = ordersPerDay([[date('2025-12-31'), number('9')], [date('2025-12-30'), number('4')]]);
        const page = await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, first), {
            readNext: input => readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, rest, input),
        });
        expect(chart()).toBeNull();
        expect(cells()).toEqual(['Jan 2, 2026', '7', 'Jan 1, 2026', '12']);
        expect(document.body.textContent).not.toContain('Only part of the results is shown.');
        expect(document.body.textContent).not.toContain('Some results are unavailable.');
        await page.press(await page.getByRole('button', { name: 'Load more' }));
        await vi.waitFor(() => expect(cells()).toHaveLength(8));
        expect(cells().slice(4)).toEqual(['Dec 31, 2025', '9', 'Dec 30, 2025', '4']);
        expect(await page.queryByRole('button', { name: 'Load more' })).toBeFalsy();
        expect(chart()).toBeNull();
    });

    it('keeps the first page and explains a refused continuation using the read failure copy', async () => {
        const first = ordersPerDay([[date('2026-01-02'), number('7')]]);
        Object.assign(first.result.results[0]!.completeness, { complete: false, reason: 'page',
            continuation: { kind: 'rerun', snapshot: false, input: 'original', demand: { rows: 1, window: { kind: 'rows', offset: 1 } } } });
        const page = await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, first), {
            readNext: async () => { throw new PluginError({ code: 'database_connection_wrong_machine' }); },
        });
        const firstPageRows = cells();
        expect(firstPageRows).toContain('7');
        await page.press(await page.getByRole('button', { name: 'Load more' }));
        await vi.waitFor(() => expect(document.body.textContent).toContain('Choose the computer you used to save it'));
        expect(cells()).toEqual(firstPageRows);
        expect(await page.queryByRole('button', { name: 'Load more' })).toBeTruthy();
    });

    it('preserves date-shaped SQLite text when one value is not a real day', async () => {
        const view = ordersPerDay([[text('2026-02-31'), number('7')], [text('2026-02-28'), number('12')]]);
        Object.assign(view.result.results[0]!.columns[0]!, { nativeType: 'TEXT', semanticType: 'text' });
        await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, view));
        expect(chart()).toBeNull();
        expect(cells()).toEqual(['2026-02-31', '7', '2026-02-28', '12']);
    });

    it('leaves the Board tile and the mail as they were: the table alone, with its source', async () => {
        const { root } = JSON.parse(await readFromComputer(ANALYTICS_VIEW_DOCUMENT_ID, threeDays));
        expect(root.children.map((child: { kind: string }) => child.kind)).toEqual(['text', 'table', 'text', 'status', 'status', 'action']);
    });

    it('speaks the reader’s language', async () => {
        await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays), { locale: 'pt-BR', translations: portuguese });
        expect(document.body.textContent).toContain('Consulta verificada');
        expect(document.body.textContent).toContain(`dados de ${formatHappierAsOfTime(observedAtMs, undefined, 'pt-BR')}`);
        expect(cells()[0]).toBe('28 de dez.');
    });

    it('takes the name from a computer that sends only the document', async () => {
        const { page: _page, ...older } = JSON.parse(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays));
        const page = await openPage(JSON.stringify(older));
        expect(await page.queryByRole('heading', { name: 'Orders per day' })).toBeTruthy();
        expect(document.body.textContent?.split('Orders per day')).toHaveLength(2);
        expect(await page.queryByText('Query trust')).toBeTruthy();
        expect(await page.queryByText('Verified query')).toBeFalsy();
    });

    it('opens New schedule for this View, and says where it is when the App can’t', async () => {
        const openResource = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openResource']>>();
        const page = await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, threeDays), { openResource });
        await page.press(await page.getByRole('button', { name: 'Schedule' }));
        await vi.waitFor(() => expect(openResource).toHaveBeenCalledTimes(1));
        expect(openResource.mock.calls[0]![0].resource).toEqual({ kind: 'artifact', artifactId: 'orders-view', presentation: 'schedule', name: 'Orders per day' });
        expect(document.body.textContent).not.toContain('choose New schedule');
        openResource.mockRejectedValueOnce(new PluginError({ code: 'invalid_payload' }));
        await page.press(await page.getByRole('button', { name: 'Schedule' }));
        await vi.waitFor(() => expect(document.body.textContent).toContain('In Workflows, choose New schedule.'));
    });

    it('opens the check of this View from its bell, and says why an older App can’t', async () => {
        const openResource = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openResource']>>();
        const page = await openPage(await readFromComputer(ANALYTICS_VIEW_DETAIL_RESOURCE_ID, { ...threeDays, watchable: true }), { openResource });
        await page.press(await page.getByRole('button', { name: 'Tell me when…' }));
        await vi.waitFor(() => expect(openResource).toHaveBeenCalledTimes(1));
        expect(openResource.mock.calls[0]![0].resource).toEqual({ kind: 'artifact', artifactId: 'orders-view', presentation: 'check', name: 'Orders per day' });
        openResource.mockRejectedValueOnce(new PluginError({ code: 'invalid_payload' }));
        await page.press(await page.getByRole('button', { name: 'Tell me when…' }));
        await vi.waitFor(() => expect(document.body.textContent).toContain('This App can’t open checks yet'));
    });
});
