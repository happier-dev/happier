import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import {
    PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowReadRequestV1Schema,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ProjectSessionDefaultsV1Schema, type ProjectSessionDefaultsV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import { ProjectSourcesUpdateInputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { t } from '@/text';

import { ProjectSessionDefaultsBody } from './ProjectSessionDefaultsBody';

afterEach(standardCleanup);

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const summaries = 'happier.agent.codex/settings/account/agent-settings/fields/codexReasoningSummaries';
const away = 'example.reviewer/settings/account/work/fields/depth';
const quiet = { coordinationHelperQuietReport: { afterMinutes: 20 } };
const editor = 'project-session-defaults.editor';
const accountId = 'account-project-declared';
const source = { id: 'source-web', name: 'Storefront', owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId } as const;

/** A signed-in person with one Project, whose Home is the boundary; what a page saves comes back with the next read. */
async function openProject(stored: Readonly<{ mine?: ProjectSessionDefaultsV1; shared?: ProjectSessionDefaultsV1; codex?: Readonly<Record<string, unknown>> }>,
    refusal?: string) {
    let revision = 3;
    let mine = stored.mine ?? {};
    let shared = stored.shared ?? {};
    const sourceResponse = () => Response.json({ ok: true, source: { ...source, revision }, canManage: true, canManageSessionDefaults: true,
        sessionDefaults: { revision, defaults: shared } });
    const account = await createSecretSettingsTestHarness({ accountId, rawSettings: {}, handleRequest: async (path, init) => {
        if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
            const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
            return Response.json(key.kind === 'project-session-defaults' && key.projectKey === 'web'
                ? { status: 'present', row: { key, revision, content: { t: 'plain', v: { key, value: mine } } } } : { status: 'absent' });
        }
        if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`) {
            const [mutation] = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(String(init?.body))).mutations;
            if (mutation?.key.kind !== 'project-session-defaults' || mutation.content?.t !== 'plain') throw new Error('Expected the personal Project defaults mutation');
            mine = ProjectSessionDefaultsV1Schema.parse(mutation.content.v.value);
            revision += 1;
            return Response.json({ status: 'updated', rows: [{ key: mutation.key, revision, content: mutation.content }], cursor: revision });
        }
        if (path === '/v1/projects/sources/source-web' && init?.method === 'PATCH') {
            if (refusal) return Response.json({ ok: false, error: refusal }, { status: 400 });
            shared = ProjectSessionDefaultsV1Schema.parse(ProjectSourcesUpdateInputV1Schema.parse(JSON.parse(String(init.body))).patch.sessionDefaults?.defaults);
            revision += 1;
            return sourceResponse();
        }
        if (path.startsWith('/v1/projects/sources/source-web?')) return sourceResponse();
        if (path === '/v1/home/governance/get') return Response.json({ homeDefaults: null });
        if (path === '/v1/account/plugin-settings/happier.agent.codex') return Response.json(stored.codex
            ? { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: stored.codex } } } : { status: 'absent' });
        if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) return Response.json({
            availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] });
        if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) return Response.json({
            availabilityCursor: 1, pluginIds: [], failedPluginIds: [], intentReads: [] });
        return null;
    } });
    onTestFinished(() => account.dispose());
    const screen = await renderScreen(<ProjectSessionDefaultsBody workspaceRef={{ id: 'checkout', projectKey: 'web',
        serverId: account.scope.serverId, machineId: 'computer', rootPath: '/work/web', createdAtMs: 1, source: { sourceId: source.id, revision: 3 } }} />);
    const textOf = (testID: string) => {
        const found = screen.findByTestId(testID);
        return found ? screen.getTextContent(found) : '';
    };
    const choose = async (option: string) => {
        await screen.pressByTestIdAsync(`${editor}-${summaries}`);
        await vi.waitFor(() => expect(screen.findByTestId(`${editor}-${summaries}:${option}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${editor}-${summaries}:${option}`);
    };
    return { screen, textOf, choose, mine: () => mine, shared: () => shared, showShared: () => screen.pressByTestIdAsync('project-session-defaults.scope:project') };
}

describe('settings of Agents and plugins on a Project', () => {
    it('lists what an Agent declares under its name, says whose value counts, and saves and takes back your own', async () => {
        const page = await openProject({ codex: { codexReasoningSummaries: 'disabled' } });
        const group = `${editor}-agent:happier.agent.codex/codex`;
        await vi.waitFor(() => expect(page.textOf(group)).toContain(t('leveledSettings.source.yours')));
        expect(page.textOf(group)).toContain(t('leveledSettings.owner.agent', { name: 'Codex' }));
        expect(page.textOf(group)).toContain('Reasoning summaries');
        expect(page.textOf(`${editor}-${summaries}`)).toContain('Off');

        await page.choose('"enabled"');
        await vi.waitFor(() => expect(page.mine()).toEqual({ settings: { [summaries]: 'enabled' } }));
        await vi.waitFor(() => expect(page.textOf(group)).toContain(t('leveledSettings.source.yoursOnlyIn', { project: 'web' })));
        await page.choose('back');
        await vi.waitFor(() => expect(page.mine()).toEqual({ settings: {} }));

        await page.showShared();
        await vi.waitFor(() => expect(page.textOf(`${editor}-${summaries}`)).toContain(t('leveledSettings.notSet')));
        await page.choose('"disabled"');
        await vi.waitFor(() => expect(page.shared()).toEqual({ settings: { [summaries]: 'disabled' } }));
        expect(page.mine()).toEqual({ settings: {} });
    });

    it('keeps a value whose plugin isn’t there in sight, and Reset takes only that one', async () => {
        const page = await openProject({ shared: { settings: { ...quiet, [away]: 'deep', inventedLater: true } } });
        await vi.waitFor(() => expect(page.textOf(`${editor}-helperQuiet`)).not.toBe(''));
        await page.showShared();
        const box = `${editor}-leftover:${away}`;
        await vi.waitFor(() => expect(page.textOf(box)).toContain(t('leveledSettings.more.away')));
        expect(page.textOf(box)).toContain(t('leveledSettings.more.here'));
        expect(page.textOf(`${editor}-leftover:inventedLater`)).toContain(t('leveledSettings.more.tooOld'));
        expect(page.screen.findByTestId(`${editor}-leftover:inventedLater.reset`)).toBeNull();
        for (const raw of ['example.reviewer', 'depth', 'inventedLater']) expect(page.screen.getTextContent()).not.toContain(raw);

        await page.screen.pressByTestIdAsync(`${box}.reset`);
        await vi.waitFor(() => expect(page.shared()).toEqual({ settings: { ...quiet, inventedLater: true } }));
        await vi.waitFor(() => expect(page.screen.findByTestId(box)).toBeNull());
    });

    it.each([['setting_declaration_unavailable', 'notOffered'], ['setting_target_mismatch', 'notHere']] as const)(
        'says in plain words why the Home refused a value (%s)', async (refusal, words) => {
            const page = await openProject({}, refusal);
            await vi.waitFor(() => expect(page.textOf(`${editor}-helperQuiet`)).not.toBe(''));
            await page.showShared();
            await vi.waitFor(() => expect(page.textOf(`${editor}-${summaries}`)).toContain(t('leveledSettings.notSet')));
            await page.choose('"disabled"');
            await vi.waitFor(() => expect(page.textOf(`${editor}-${summaries}.failure`)).toContain(t(`leveledSettings.refused.${words}`)));
        });
});
