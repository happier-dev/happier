import { describe, expect, it, vi } from 'vitest';

import { createConnectedReleaseRead, type ConnectedReleaseTransport } from './connectedReleaseRead';

const service = { pluginId: 'happier.posthog', localId: 'posthog-api' };
const mine = { service, accountId: 'mine' };
const wrongOrigin = { service, accountId: 'elsewhere' };
const other = { service, accountId: 'other' };
const project = { origin: 'https://us.posthog.com', projectId: '7', name: 'Production app',
    account: mine, chooserAccountId: 'chooser' };
const first = { id: '1', title: 'Checkout', provider: 'happier.posthog', url: 'https://us.posthog.com/project/7/feature_flags/1',
    state: 'enabled' as const, flagId: '1', flagVersion: '4', flagEnabled: true,
    audience: { kind: 'rules' as const, rules: [{ rolloutPercentage: 25, conditions: [] }] } };
const second = { ...first, id: '2', flagId: '2', flagVersion: '11',
    audience: { kind: 'rules' as const, rules: [{ rolloutPercentage: 50, conditions: [
        { type: 'person', key: 'name', value: 'sample' },
    ] }] } };
const denied = { class: 'permission' as const, code: 'posthog/forbidden' };
const lost = { class: 'transient' as const, code: 'posthog/transport' };

function setup(accountId = 'chooser', accounts = [mine], choice: typeof project | null = project) {
    const transport = {
        accounts: vi.fn<ConnectedReleaseTransport['accounts']>().mockResolvedValue(accounts),
        list: vi.fn<ConnectedReleaseTransport['list']>().mockResolvedValue({ kind: 'page', rows: [first], nextCursor: null }),
        set: vi.fn<ConnectedReleaseTransport['set']>(),
    };
    return { transport, read: createConnectedReleaseRead(transport, accountId, choice, 'flags') };
}

describe('connected Environment releases', () => {
    it('does no provider work without a choice for the selected Environment or without visible demand', async () => {
        const production = setup();
        const test = setup('chooser', [mine], null);
        const stopTest = test.read.present();
        expect(test.read.getSnapshot()).toMatchObject({ status: 'none', rows: [] });
        await production.read.refresh();
        expect(production.transport.accounts).not.toHaveBeenCalled();
        expect(test.transport.accounts).not.toHaveBeenCalled();
        expect(test.transport.list).not.toHaveBeenCalled();
        expect(production.transport.list).not.toHaveBeenCalled();
        stopTest();
    });

    it('opens one page, uses the explicit cursor, and retains confirmed and refused rows on reopening', async () => {
        const { read, transport } = setup('chooser', [other, mine]);
        transport.list.mockResolvedValueOnce({ kind: 'page', rows: [first], nextCursor: '17' })
            .mockResolvedValueOnce({ kind: 'page', rows: [second], nextCursor: null });
        const close = read.present();
        await vi.waitFor(() => expect(read.getSnapshot().status).toBe('ready'));
        expect(transport.list).toHaveBeenCalledTimes(1);
        expect(transport.list.mock.calls[0]?.[0]).toMatchObject({ binding: { account: mine }, scope: { projectId: '7', origin: project.origin } });
        expect(read.getSnapshot().rows[0]).toMatchObject({ sharePercent: 25, onlyFor: false, canSwitch: true, enabled: true });
        await read.more();
        expect(transport.list.mock.calls[1]?.[0]).toMatchObject({ cursor: '17' });
        expect(read.getSnapshot().rows[1]).toMatchObject({ sharePercent: null, onlyFor: true });
        transport.set.mockResolvedValueOnce({ kind: 'confirmed', flagId: '1', enabled: false, flagVersion: '5' })
            .mockResolvedValueOnce({ kind: 'refused', failure: denied });
        await expect(read.setEnabled(read.getSnapshot().rows[0]!, false)).resolves.toMatchObject({ kind: 'confirmed' });
        await expect(read.setEnabled(read.getSnapshot().rows[1]!, false)).resolves.toEqual({ kind: 'refused', failure: denied });
        expect(transport.set.mock.calls.map(([args]) => [args.flagId, args.flagVersion])).toEqual([['1', '4'], ['2', '11']]);
        close();
        await read.more();
        const reopen = read.present();
        expect(read.getSnapshot().rows.map(row => row.enabled)).toEqual([false, true]);
        expect(transport.list).toHaveBeenCalledTimes(2);
        reopen();
    });

    it('uses a collaborator’s own account and distinguishes missing connection from project access', async () => {
        const noAccount = setup('collaborator', []);
        const close = noAccount.read.present();
        await vi.waitFor(() => expect(noAccount.read.getSnapshot().status).toBe('notConnected'));
        expect(noAccount.transport.list).not.toHaveBeenCalled();
        close();

        const { read, transport } = setup('collaborator', [wrongOrigin, other]);
        transport.list.mockResolvedValueOnce({ kind: 'unavailable', failure: {
            class: 'unsupportedContract', code: 'posthog/connected-release-origin-mismatch',
        } }).mockResolvedValueOnce({ kind: 'unavailable', failure: denied });
        const stop = read.present();
        await vi.waitFor(() => expect(read.getSnapshot()).toMatchObject({ status: 'noAccess', projectName: project.name, rows: [] }));
        expect(transport.list.mock.calls.map(([args]) => args.binding.account)).toEqual([wrongOrigin, other]);
        await read.refresh();
        expect(read.getSnapshot().status).toBe('ready');
        expect(transport.list.mock.calls.map(([args]) => args.binding.account)).not.toContainEqual(mine);
        stop();
    });

    it('goes on with the next own account when one has expired, and says so only when none answers', async () => {
        const expired = { kind: 'unavailable' as const, failure: { class: 'authentication' as const, code: 'posthog/account-unauthorized' } };
        const { read, transport } = setup('collaborator', [wrongOrigin, other]);
        transport.list.mockResolvedValueOnce(expired);
        const stop = read.present();
        await vi.waitFor(() => expect(read.getSnapshot().status).toBe('ready'));
        transport.list.mockResolvedValueOnce(expired).mockResolvedValueOnce({ kind: 'unavailable', failure: denied });
        await read.refresh();
        expect(read.getSnapshot()).toMatchObject({ status: 'unavailable', failure: expired.failure });
        stop();

        const reconnected = setup('chooser', [other]);
        const close = reconnected.read.present();
        await vi.waitFor(() => expect(reconnected.read.getSnapshot().status).toBe('ready'));
        expect(reconnected.transport.list.mock.calls[0]?.[0].binding.account).toEqual(other);
        close();
    });

    it('opens experiments at the provider without switching a shared flag', async () => {
        const { transport } = setup();
        const read = createConnectedReleaseRead(transport, 'chooser', project, 'experiments');
        transport.list.mockResolvedValueOnce({ kind: 'page', nextCursor: null,
            rows: [{ ...first, state: 'running', url: 'https://us.posthog.com/project/7/experiments/1' }] });
        const stop = read.present();
        await vi.waitFor(() => expect(read.getSnapshot().status).toBe('ready'));
        const row = read.getSnapshot().rows[0]!;
        expect(row).toMatchObject({ kind: 'experiments', state: 'running', canSwitch: false,
            url: 'https://us.posthog.com/project/7/experiments/1' });
        await expect(read.setEnabled(row, false)).resolves.toMatchObject({ kind: 'refused' });
        expect(transport.set).not.toHaveBeenCalled();
        stop();
    });

    it('rereads once after an uncertain switch and reports the provider failure', async () => {
        const { read, transport } = setup();
        const stop = read.present();
        await vi.waitFor(() => expect(read.getSnapshot().status).toBe('ready'));
        transport.set.mockResolvedValueOnce({ kind: 'notKnown', failure: lost });
        transport.list.mockResolvedValueOnce({ kind: 'page', nextCursor: null,
            rows: [{ ...first, flagEnabled: false, state: 'disabled', flagVersion: '5' }] });
        await expect(read.setEnabled(read.getSnapshot().rows[0]!, false)).resolves.toEqual({ kind: 'notKnown', failure: lost });
        expect(transport.set).toHaveBeenCalledTimes(1);
        expect(transport.list).toHaveBeenCalledTimes(2);
        expect(read.getSnapshot().rows[0]?.enabled).toBe(false);
        stop();
    });
});
