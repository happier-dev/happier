// @vitest-environment jsdom
import { act } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TriageDetailSurfaceInputV1Schema, TriageGetResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { expect, it } from 'vitest';
import { activate as activateAccount } from '../accountRuntime.js';
import { JIRA_ACTIONS, JIRA_PLUGIN_ID } from '../contracts.js';
import { JIRA_PLUGIN } from '../manifest.js';
import { host, instance, issue, ref } from '../source/jiraHttp.test-support.js';
import { renderSurface } from './renderSurface.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('opens and refreshes Overview from the exact read, including after saving Notes', async () => {
    const secondRef = { ...ref, entryId: '10005' };
    const adf = (text: string) => ({
        type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
    let description: unknown = issue.fields.description;
    let updated = issue.fields.updated;
    const provider = host((url, body) => {
        if (url.pathname.endsWith('/myself')) return { body: { accountId: 'person-1' } };
        if (url.pathname.endsWith('/editmeta')) return { body: { fields: { description: { operations: ['set'] } } } };
        if (url.pathname.endsWith('/transitions')) return { body: { transitions: [] } };
        if (body !== undefined) {
            description = (body as { fields: { description: unknown } }).fields.description;
            updated = '2026-10-19T12:00:00.000+0000';
            return { status: 204, body: null };
        }
        const second = url.pathname.endsWith(secondRef.entryId);
        return { body: { ...issue, ...(second ? { id: secondRef.entryId, key: 'ABC-125' } : {}),
            fields: { ...issue.fields, updated, description: second ? adf('Notes for the second issue') : description } } };
    });
    const backend = await createPluginTestkit({ manifest: JIRA_PLUGIN.manifest,
        module: { activate: JIRA_PLUGIN.activate, activateAccount }, services: provider.context.services });
    const exact = async (localRef = ref) => {
        const result = TriageGetResultV1Schema.parse(await backend.invokeAction(JIRA_ACTIONS.get, { v: 1, instance, localRef }));
        if (result.kind !== 'present') throw new Error(JSON.stringify(result));
        return result;
    };
    const exactInput = (entry: Awaited<ReturnType<typeof exact>>, panel = 'overview', includeDetail = true) => {
        const { localRef, locator, snapshot, viewer, detailData } = entry;
        return TriageDetailSurfaceInputV1Schema.parse({ v: 1, instance, panel, linkedSessions: [],
            observation: { entryRef: { source: instance.instance.source, ...localRef },
                observedAtMs: 1000, locator, snapshot, viewer },
            ...(includeDetail && detailData !== undefined ? { detailData } : {}),
        }) as unknown as JsonValue;
    };
    let page: Awaited<ReturnType<typeof createPluginUiTestkit>> | undefined;
    const select = async (input: JsonValue) => {
        await act(async () => { await page!.updateLaunchInput(input); });
    };
    const reads = () => provider.request.mock.calls.filter(([request]) => request.method === 'GET')
        .map(([request]) => new URL(request.url).pathname);
    const exactPaths = (id: string) => ['/rest/api/3/myself', `/rest/api/3/issue/${id}`,
        `/rest/api/3/issue/${id}/editmeta`, `/rest/api/3/issue/${id}/transitions`].sort();
    const held = Promise.withResolvers<void>();
    try {
        const first = await exact();
        await act(async () => {
            page = await createPluginUiTestkit({ identity: { instanceId: 'jira-overview', mountNonce: 'jira-overview-mount' },
                authorPlugin: { id: JIRA_PLUGIN_ID, version: '0.0.0' }, surface: renderSurface,
                surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                launchInput: exactInput(first), handlers: { executeAction: async ({ action, input }) =>
                    backend.invokeAction(action.localId, input) as Promise<JsonValue> } });
        });
        expect(await page!.getByText('Keep queued work.')).toBeDefined();
        expect(await page!.getByText('October sprint')).toBeDefined();
        expect.soft(reads().sort()).toEqual(exactPaths(ref.entryId));

        provider.request.mockClear();
        description = adf('Refreshed Notes from Jira.');
        const refreshed = await exact();
        await select(exactInput(refreshed));
        expect.soft(reads().sort()).toEqual(exactPaths(ref.entryId));
        expect.soft(await page!.queryByText('Refreshed Notes from Jira.')).toBeDefined();

        provider.request.mockClear();
        await select(exactInput(refreshed, 'activity', false));
        expect(reads()).toEqual([]);
        expect(await page!.queryByText('Keep queued work.')).toBeUndefined();
        expect(await page!.queryByText('Refreshed Notes from Jira.')).toBeUndefined();

        // Without exact data, hold the old issue at the HTTP boundary while selecting a new one.
        const request = provider.request.getMockImplementation()!;
        provider.request.mockImplementationOnce(async (input, options) => {
            await held.promise;
            return request(input, { ...options, signal: new AbortController().signal });
        });
        await select(exactInput(refreshed, 'overview', false));
        expect(reads().sort()).toEqual(['/rest/api/3/issue/10001', '/rest/api/3/myself']);
        const second = await exact(secondRef);
        await select(exactInput(second));
        await act(async () => { held.resolve(); });
        expect(await page!.getByText('Notes for the second issue')).toBeDefined();
        expect(await page!.queryByText('Keep queued work.')).toBeUndefined();
        expect(await page!.queryByText('Refreshed Notes from Jira.')).toBeUndefined();

        const result = await backend.invokeAction(JIRA_ACTIONS.edit, {
            v: 1, instance, localRef: ref, fields: { body: 'Notes saved from Triage.' }, expectedVersion: refreshed.snapshot.version,
        });
        expect(result).toMatchObject({ kind: 'applied' });
        const saved = await exact();
        await select(exactInput(saved));
        expect(await page!.getByText('Notes saved from Triage.')).toBeDefined();
        expect(await page!.queryByText('Keep queued work.')).toBeUndefined();
        expect(await page!.queryByText('Refreshed Notes from Jira.')).toBeUndefined();
    } finally {
        held.resolve();
        await page?.dispose();
        await backend.dispose();
    }
});
