// @vitest-environment jsdom
import { act } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TriageSourceAdministrationActionInputV1Schema, TriageSourceInstanceDraftV1Schema,
    TriageListScopeUnitsInputV1Schema, TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';
import { afterEach, expect, it } from 'vitest';
import { JIRA_ACTIONS, JIRA_PLUGIN_ID } from '../contracts.js';
import { jiraConfiguredScopeUnits, parseJiraConfiguration } from '../source/configurationContract.js';
import { renderSurface } from './renderSettingsSurface.js';
import { listJiraIssueTypes } from '../source/configuration.js';
import { host, instance } from '../source/jiraHttp.test-support.js';
import { listJiraScopeUnits } from '../source/operations.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let mounted: PluginUiTestkit | undefined;
afterEach(async () => { await mounted?.dispose(); mounted = undefined; });

// Only the host Action transport is substituted. The real SDK mount, shared editor,
// Jira native fields and canonical configuration codec all participate in the save.
it('saves a multi-project selection without losing historical native creation defaults', async () => {
    const sourceInstanceId = '11111111-1111-4111-8111-111111111111';
    const draft = TriageSourceInstanceDraftV1Schema.parse({
        v: 1, binding: { purpose: 'jira-account', account: {
            service: { pluginId: JIRA_PLUGIN_ID, localId: 'jira-account' }, accountId: 'account-1',
        } }, localInstanceKey: 'https://work.atlassian.net#10000', keyStability: 'locatorDerived',
        locator: { v: 1, displayLabel: 'Work Jira', displayPath: 'https://work.atlassian.net' },
        configuration: { v: 1, token: JSON.stringify({ v: 1, projectId: '10000', issueTypeId: '10002', involvement: 'mine' }) },
    });
    const units = [{ id: '10000', label: 'Platform', secondaryText: 'ABC' }, { id: '10001', label: 'Mobile', secondaryText: 'MOB' }];
    let saved = draft;
    let administrations = 0;
    await act(async () => {
        mounted = await createPluginUiTestkit({
            identity: { instanceId: 'jira-settings', mountNonce: 'jira-settings-mount' },
            authorPlugin: { id: JIRA_PLUGIN_ID, version: '0.0.0' }, surface: renderSurface,
            surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
            handlers: { executeAction: async ({ action, input }): Promise<JsonValue> => {
                if (action.localId === JIRA_ACTIONS.listInstances) return { kind: 'complete', candidates: [draft], failures: [] };
                if (action.localId === JIRA_ACTIONS.listScopeUnits) {
                    const request = TriageListScopeUnitsInputV1Schema.parse(input);
                    const configuration = parseJiraConfiguration(request.draft.configuration.token)!;
                    return { kind: 'page', status: 'complete', selection: configuration.scope,
                        units: request.mode === 'configured' ? jiraConfiguredScopeUnits(configuration) : units };
                }
                if (action.localId === JIRA_ACTIONS.issueTypes) return { kind: 'complete', issueTypes: [{ id: '10002', name: 'Task' }] };
                if (action.localId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.localId) return {
                    kind: 'read', status: 'complete', instances: [{ v: 1, lifecycle: 'active', configured: {
                        v: 1, binding: saved.binding, localInstanceKey: saved.localInstanceKey,
                        configuration: saved.configuration, locator: saved.locator!,
                        instance: { source: { pluginId: JIRA_PLUGIN_ID, localId: 'jira-issues' }, sourceInstanceId },
                    } }],
                };
                const administration = TriageSourceAdministrationActionInputV1Schema.parse(input);
                if (administration.kind !== 'reconfigure') throw new Error('Expected exact reconfiguration');
                saved = administration.draft; administrations += 1;
                return { kind: 'reconfigured', sourceInstanceId };
            } },
        });
    });
    const page = mounted!;
    const press = async (name: string, role: 'button' | 'radio' | 'checkbox' = 'button') => {
        await act(async () => {
            const target = await page.queryByRole(role, { name });
            expect(target, `${role}: ${name}`).toBeDefined();
            await page.press(target!);
        });
    };
    await press('Update Work Jira from the provider');
    await expect(page.getByText('Issue type for new issues')).resolves.toBeDefined();
    await press('Selected…', 'radio');
    await press('Mobile: MOB', 'checkbox');
    await press('Save selection');
    expect(administrations).toBe(1);
    expect(saved.binding).toEqual(draft.binding);
    expect(saved.localInstanceKey).toBe(draft.localInstanceKey);
    expect(parseJiraConfiguration(saved.configuration.token)).toEqual({
        v: 2, scope: { kind: 'selected', unitIds: ['10000', '10001'] }, scopeUnits: units,
        involvement: 'mine', projectId: '10000', issueTypeId: '10002',
    });
});

async function mountDirectorySettings(pageCount: number, startInAll = false) {
    const defaultProject = { id: '10000', key: 'ABC', name: 'Platform' };
    const issueType = { id: '10002', name: 'Task' };
    const draft = TriageSourceInstanceDraftV1Schema.parse({
        v: 1, binding: instance.binding, localInstanceKey: instance.localInstanceKey, keyStability: 'locatorDerived',
        locator: { v: 1, displayLabel: 'Work Jira', displayPath: 'https://work.atlassian.net' },
        configuration: { v: 1, token: JSON.stringify(startInAll ? {
            v: 2, scope: { kind: 'all' }, involvement: 'mine', projectId: defaultProject.id, issueTypeId: issueType.id,
        } : pageCount === 20 ? {
            v: 2, scope: { kind: 'selected', unitIds: [defaultProject.id] },
            scopeUnits: [{ id: defaultProject.id, label: 'Saved Platform' }],
            involvement: 'mine', projectId: defaultProject.id, issueTypeId: issueType.id,
        } : { v: 1, involvement: 'mine', projectId: defaultProject.id, issueTypeId: issueType.id }) },
    });
    let saved = draft;
    const provider = host((url) => {
        if (url.pathname.endsWith('/issuetypes')) return { body: { issueTypes: [issueType], startAt: 0, maxResults: 1, total: 1 } };
        if (!url.pathname.endsWith('/project/search')) throw new Error(`Unexpected Jira request: ${url.pathname}`);
        const startAt = Number(url.searchParams.get('startAt'));
        const project = startAt === 1 ? defaultProject : { id: String(20000 + startAt), key: `P${startAt}`, name: `Project ${startAt}` };
        return { body: { startAt, maxResults: 1, isLast: startAt + 1 === pageCount, values: [project] } };
    });
    await act(async () => {
        mounted = await createPluginUiTestkit({
            identity: { instanceId: 'jira-directory', mountNonce: 'jira-directory-mount' },
            authorPlugin: { id: JIRA_PLUGIN_ID, version: '0.0.0' }, surface: renderSurface,
            surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
            handlers: { executeAction: async ({ action, input }) => {
                if (action.localId === JIRA_ACTIONS.listInstances) return { kind: 'complete', candidates: [draft], failures: [] };
                if (action.localId === JIRA_ACTIONS.listScopeUnits) return listJiraScopeUnits(input, provider.context) as Promise<JsonValue>;
                if (action.localId === JIRA_ACTIONS.issueTypes) return listJiraIssueTypes(input, provider.context) as Promise<JsonValue>;
                if (action.localId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.localId) return {
                    kind: 'read', status: 'complete', instances: [{ v: 1, lifecycle: 'active', configured: {
                        v: 1, binding: saved.binding, localInstanceKey: saved.localInstanceKey,
                        configuration: saved.configuration, locator: saved.locator!, instance: instance.instance,
                    } }],
                };
                const administration = TriageSourceAdministrationActionInputV1Schema.parse(input);
                if (administration.kind !== 'reconfigure') throw new Error('Expected reconfiguration');
                saved = administration.draft;
                return { kind: 'reconfigured', sourceInstanceId: instance.instance.sourceInstanceId };
            } },
        });
    });
    const page = mounted!;
    const press = async (name: string, role: 'button' | 'radio' | 'menuitemradio' = 'button') => {
        await act(async () => { await page.press(await page.getByRole(role, { name })); });
    };
    const offsets = () => provider.request.mock.calls.flatMap(([input]) => {
        const url = new URL(input.url);
        return url.pathname.endsWith('/project/search') ? [Number(url.searchParams.get('startAt'))] : [];
    });
    return { page, press, offsets, provider, configuration: () => parseJiraConfiguration(saved.configuration.token) };
}

it.each([2, 20])('opens Selected with one page and keeps a historical default across edits (%i pages)', async pageCount => {
    const { page, press, offsets, configuration, provider } = await mountDirectorySettings(pageCount);
    await press('Update Work Jira from the provider');
    expect.soft(offsets()).toEqual([0]);
    expect.soft(provider.request).toHaveBeenCalledTimes(2);
    const retainedProject = pageCount === 20 ? 'Saved Platform' : '10000';
    expect(await page.getByRole('checkbox', { name: retainedProject })).toBeDefined();
    expect.soft(await page.queryByRole('button', { name: `Create issues in: ${retainedProject}` })).toBeDefined();
    provider.request.mockClear();
    await press('Issues: My issues');
    await press('All issues', 'menuitemradio');
    expect.soft(offsets()).toEqual([]);
    expect.soft(provider.request).not.toHaveBeenCalled();
    await press('Save selection');
    expect(configuration()).toMatchObject({
        projectId: '10000', issueTypeId: '10002', involvement: 'all',
        scope: { kind: 'selected', unitIds: ['10000'] },
    });
    provider.request.mockClear();
    await press('Update Work Jira from the provider');
    expect.soft(offsets()).toEqual([0]);
    expect(await page.getByRole('button', { name: 'Issue type for new issues: Task' })).toBeDefined();
    expect.soft(await page.queryByRole('button', { name: `Create issues in: ${retainedProject}` })).toBeDefined();
    provider.request.mockClear();
    await press('Load more');
    expect.soft(offsets()).toEqual([1]);
    expect(await page.getByRole('checkbox', { name: 'Platform: ABC' })).toBeDefined();
    expect(await page.getByRole('button', { name: 'Create issues in: Platform' })).toBeDefined();
});

it('keeps the All directory complete and drops an outstanding All read when changing mode', async () => {
    const { page, press, offsets, provider } = await mountDirectorySettings(3, true);
    await press('Update Work Jira from the provider');
    expect(offsets()).toEqual([0, 1, 2]);
    await press('Create issues in: Platform');
    expect(await page.getByRole('menuitemradio', { name: 'Project 2' })).toBeDefined();
    await press('Platform', 'menuitemradio');
    await press('Selected…', 'radio');

    const held = Promise.withResolvers<void>();
    provider.request.mockClear();
    provider.request.mockImplementationOnce(async (input) => {
        await held.promise;
        return { status: 200, finalUrl: input.url, headers: {},
            body: new TextEncoder().encode(JSON.stringify({
                startAt: 0, maxResults: 1, isLast: false,
                values: [{ id: '10000', key: 'ABC', name: 'Old Platform label' }],
            })) };
    });
    try {
        await press('All', 'radio');
        expect.soft(offsets()).toEqual([0]);
        await press('Selected…', 'radio');
        expect.soft(await page.queryByText('Reading Jira projects')).toBeUndefined();
        await act(async () => { held.resolve(); });
        expect.soft(offsets()).toEqual([0, 0]);
        expect.soft(await page.queryByText('Jira projects unavailable')).toBeUndefined();
        await press('Create issues in: 10000');
        expect(await page.queryByRole('menuitemradio', { name: 'Project 2' })).toBeUndefined();
    } finally {
        held.resolve();
    }
});
