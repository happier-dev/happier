import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const revision = { headerVersion: 1, bodyVersion: 1 };
const webSubagents = {
    name: 'Web subagents',
    members: [
        { rowId: 'impl', as: 'subagent' as const, label: 'Implementer', job: 'UI work' },
        { rowId: 'review', as: 'subagent' as const, label: 'Reviewer', job: 'Review' },
    ],
};

type GetResult = { ok: true; result: unknown } | { ok: false; error: string; errorCode: string };
let getResult: () => Promise<GetResult> = async () => ({ ok: true, result: { crewId: 'web', revision, crew: webSubagents, access: 'owner' } });
const routerPush = vi.fn();
// The Action transport is the boundary for Crew reads and writes and the Account setting write.
// The Account itself is real: the setting writer admits a write only for the signed-in Account's live scope.
const execute = vi.fn(async (id: string, _input: unknown) => {
    if (id === 'crews.get') return getResult();
    if (id === 'crews.create') return { ok: true, result: { crewId: 'web-copy', revision } };
    if (id === 'crews.list') return { ok: true, result: { items: [] } };
    if (id === 'settings.set') return { ok: true, result: {} };
    return { ok: false, error: 'unexpected', errorCode: 'unexpected' };
});

vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({ execute, ready: true, isCurrent: () => true, approval: {},
        resolution: { kind: 'bound' }, getSignal: () => new AbortController().signal }),
}));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: routerPush } }).module;
    },
});

// After the router boundary: this graph reaches the shell's router.
const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
const { settingsParse } = await import('@/sync/domains/settings/settings');

let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | null = null;

async function renderSection() {
    const { DefaultSubagentsSection } = await import('./DefaultSubagentsSection');
    return renderSettingsView(React.createElement(DefaultSubagentsSection));
}

describe('Default subagents section states', () => {
    afterEach(async () => {
        standardCleanup();
        await account?.dispose();
        account = null;
    });

    beforeEach(async () => {
        account = await createSecretSettingsTestHarness({ settings: settingsParse({ defaultSubagentsCrewId: 'web' }) });
        execute.mockClear();
        routerPush.mockClear();
        getResult = async () => ({ ok: true, result: { crewId: 'web', revision, crew: webSubagents, access: 'owner' } });
    });

    it('edits an owned list in place with one Choose a list on the title line and Open in Crews', async () => {
        const view = await renderSection();
        expect(view.findByTestId('settings.subAgent.defaults.readOnly')).toBeFalsy();
        expect(view.findByTestId('settings.subAgent.defaults.failure')).toBeFalsy();
        expect(view.findAllByTestId('settings.subAgent.defaults.choose').length).toBeGreaterThan(0);
        await view.pressByTestIdAsync('settings.subAgent.defaults.open');
        expect(routerPush).toHaveBeenCalledOnce();
    });

    it('reserves the rows while the list opens', async () => {
        getResult = () => new Promise(() => {});
        const view = await renderSection();
        expect(view.findByTestId('settings.subAgent.defaults.loading')).toBeTruthy();
        expect(view.findByTestId('settings.subAgent.defaults.open')).toBeFalsy();
    });

    it('reads a shared list with Duplicate, which makes an own copy and points the default at it', async () => {
        getResult = async () => ({ ok: true, result: { crewId: 'web', revision, crew: webSubagents, access: 'view' } });
        const view = await renderSection();
        expect(view.findByTestId('settings.subAgent.defaults.readOnly')).toBeTruthy();
        await view.pressByTestIdAsync('settings.subAgent.defaults.duplicate');
        expect(execute).toHaveBeenCalledWith('crews.create', { crew: webSubagents }, undefined);
        await vi.waitFor(() => expect(execute.mock.calls.some(([id, input]) => id === 'settings.set'
            && JSON.stringify(input).includes('web-copy'))).toBe(true), { timeout: 5_000 });
    });

    it('says a list that is no longer shared blocks new starts and offers Choose a list', async () => {
        getResult = async () => ({ ok: false, error: 'not found', errorCode: 'crew_not_found' });
        const view = await renderSection();
        expect(view.findByTestId('settings.subAgent.defaults.failure')).toBeTruthy();
        expect(view.getTextContent()).toContain('subAgentGuidance.settings.defaults.notShared');
        expect(view.getTextContent()).not.toContain('common.retry');
        // The row's Choose a list opens the title line's picker: one verb, one picker.
        const trigger = () => view.findAllByTestId('settings.subAgent.defaults.choose')[0];
        expect(trigger()?.props.expanded).toBe(false);
        await view.pressByTestIdAsync('settings.subAgent.defaults.failure.choose');
        expect(trigger()?.props.expanded).toBe(true);
        expect(execute).toHaveBeenCalledWith('crews.list', expect.anything(), undefined);
    });

    it('shows a failed read as the shared failed row with Retry', async () => {
        getResult = async () => ({ ok: false, error: 'boom', errorCode: 'internal_error' });
        const view = await renderSection();
        expect(view.findByTestId('settings.subAgent.defaults.failure')).toBeTruthy();
        expect(view.findByTestId('settings.subAgent.defaults.failure-retry')).toBeTruthy();
    });
});
