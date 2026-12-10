import { describe, expect, it } from 'vitest';
import { createScopedPluginSettingsAdapter } from './scopedPluginSettingsAdapter';
import { createScopedPluginSettingsActionAdapter } from './scopedPluginSettingsActionAdapter';

type Execute = NonNullable<Parameters<typeof createScopedPluginSettingsActionAdapter>[0]['execute']>;

function createHarness(execute: Execute, isCurrent = () => true) {
    const unexpected = async (): Promise<never> => { throw new Error('Wrong Settings scope'); };
    const adapter = createScopedPluginSettingsAdapter({
        accountRead: unexpected, accountWrite: unexpected, daemonGet: unexpected, daemonSet: unexpected,
    });
    const target = { kind: 'account' as const, serverIdentityId: 'srv_a' };
    const actionAdapter = createScopedPluginSettingsActionAdapter({
        adapter,
        accountLifetime: { scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent, onRetire: () => ({ dispose() {} }) },
        execute,
    });
    const write = () => actionAdapter.write({
        pluginId: 'acme.settings', scope: { kind: 'account' }, target, fields: [{ key: 'endpoint', redacted: false }],
        fieldId: 'endpoint', mutation: { kind: 'set', value: 'after' }, expectedRevision: { kind: 'account', value: 7 },
    });
    return { write };
}

describe('scoped plugin Settings Action adapter failures', () => {
    it.each([
        ['returned by the Action front door', 'plugin_settings_target_not_current', (code: string) => ({ ok: false, errorCode: code, error: code })],
        ['returned in the Settings receipt', 'plugin_settings_invalid_value', (code: string) => ({
            ok: true, result: { kind: 'plugins.settings.set', ok: false, errorCode: code, error: code } })],
    ] as const)('keeps a typed refusal %s typed instead of reading it as transport', async (_label, code, response) => {
        const { write } = createHarness((async () => response(code)) as Execute);
        expect(await write()).toEqual({ status: 'refused', errorCode: code });
    });

    it('keeps a genuinely unusable settlement as transport', async () => {
        const malformed = createHarness((async () => ({ ok: true, result: { not: 'a receipt' } })) as Execute);
        expect(await malformed.write()).toEqual({ status: 'unavailable', reason: 'transport' });
        const retired = createHarness((async () => { throw new Error('must not dispatch'); }) as Execute, () => false);
        expect(await retired.write()).toEqual({ status: 'unavailable', reason: 'transport' });
    });

    it('keeps the declined, conflict and outcome-unknown settlements distinct from a refusal', async () => {
        for (const [code, status] of [['approval_rejected', 'declined'], ['plugin_settings_revision_conflict', 'conflict'],
            ['plugin_settings_outcome_unknown', 'outcomeUnknown']] as const) {
            const { write } = createHarness((async () => ({ ok: false, errorCode: code, error: code })) as Execute);
            expect(await write()).toMatchObject({ status });
        }
    });

    it('keeps a typed daemon secret refusal typed', async () => {
        const unexpected = async (): Promise<never> => { throw new Error('Wrong Settings scope'); };
        const adapter = createScopedPluginSettingsAdapter({
            accountRead: unexpected, accountWrite: unexpected, daemonGet: unexpected, daemonSet: unexpected,
            daemonSecretStatus: unexpected, daemonSecretSet: unexpected, daemonSecretDelete: unexpected,
        });
        const actionAdapter = createScopedPluginSettingsActionAdapter({
            adapter,
            accountLifetime: { scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            execute: (async () => ({ ok: false, errorCode: 'plugin_secret_custody_unavailable', error: 'plugin_secret_custody_unavailable' })) as Execute,
        });
        expect(await actionAdapter.daemonSecret!.write({
            pluginId: 'acme.settings', target: { kind: 'daemon', machineId: 'machine-1', serverIdentityId: 'srv_a', serverId: 'home-a' },
            secretId: 'token', expectedRevision: 'secret-r1', mutation: { kind: 'delete' },
        })).toEqual({ status: 'refused', errorCode: 'plugin_secret_custody_unavailable' });
    });
});
