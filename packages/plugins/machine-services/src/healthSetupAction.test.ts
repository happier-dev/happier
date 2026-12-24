import { expect, it } from 'vitest';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import type { HealthChecksService, HealthCheckSetupPreviewInputV1, HealthCheckSetupPreviewResultV1, HealthCheckSourceConfigV1 } from '@happier-dev/plugin-sdk';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/plugin-sdk';
import { HEALTH_SETUP_OPEN_ACTION_ID } from './healthSetup.js';
import { plugin } from './manifest.js';

it('publishes health/setup/open across all client-opening surfaces (ui, voice, agent, mcp, cli, plugin)', () => {
    const opener = plugin.manifest.contributes.actions?.find(row => row.id === HEALTH_SETUP_OPEN_ACTION_ID);
    expect(opener?.surfaces).toEqual(expect.arrayContaining(['ui', 'voice', 'agent', 'mcp', 'cli', 'plugin']));
    expect(opener?.surfaces).toHaveLength(6);
});

it('publishes the saved health check operand for the setup Action catalog', () => {
    const action = plugin.manifest.contributes.actions?.find(row => row.id === 'health/setup');
    expect(action?.approvalScope).toBe('healthCheck');
    for (const id of ['health-check-failed/setup', 'health-check-recovered/setup', 'backup-failed/setup', 'backup-succeeded/setup']) {
        const fields = plugin.manifest.contributes.actions?.find(row => row.id === id)?.inputHints?.fields;
        expect(fields).toEqual(expect.arrayContaining([
            expect.objectContaining({ path: 'serverId', widget: 'select', inputType: { hostType: 'homeId' } }),
        ]));
        if (id.startsWith('health-check')) {
            const setup = plugin.manifest.contributes.actions?.find(row => row.id === id);
            expect(setup?.title).toMatchObject({ fallback: 'Choose a health check' });
            expect(setup?.inputHints?.submitLabel).toMatchObject({ fallback: 'Use this source' });
            expect(fields).toEqual(expect.arrayContaining([
                expect.objectContaining({ path: 'nativeSourceInstanceId', widget: 'select', inputType: { hostType: 'savedHealthSourceId' } }),
            ]));
        }
    }
});

it('chooses saved health transitions without configuring another probe', async () => {
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    try {
        const selected = await kit.invokeAction('health-check-failed/setup', { v: 1, serverId: 'home' }, { surface: 'agent' });
        expect(selected).toMatchObject({ v: 1, sourceContractVersion: 1, sourceConfig: { v: 1, serverId: 'home' } });
        expect(selected).not.toHaveProperty('sourceConfig.checks');
        const nativeSourceInstanceId = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId: 'production' });
        const subject = await kit.invokeAction('health-check-failed/setup', { v: 1, serverId: 'home', nativeSourceInstanceId }, { surface: 'ui' });
        expect(subject).toMatchObject({ v: 1, sourceContractVersion: 1, sourceConfig: { v: 1, serverId: 'home', nativeSourceInstanceId } });
        expect(subject).not.toHaveProperty('sourceInstanceId', nativeSourceInstanceId);
    } finally { await kit.dispose(); }
});

// The SDK host transport prepares config; preview is exercised with the real CLI host separately.
type SaveSetup = Parameters<HealthChecksService['setup']>[0];
function prepareSetup(request: Readonly<{ sourceInstanceId: string; sourceConfig: HealthCheckSetupPreviewInputV1 }>): Promise<HealthCheckSetupPreviewResultV1>;
function prepareSetup(request: SaveSetup): Promise<HealthCheckSourceConfigV1>;
async function prepareSetup(request: SaveSetup | Readonly<{ sourceInstanceId: string; sourceConfig: HealthCheckSetupPreviewInputV1 }>): Promise<HealthCheckSourceConfigV1 | HealthCheckSetupPreviewResultV1> {
    if ('mode' in request.sourceConfig) throw new Error('Unexpected preview in save-only fixture');
    return request.sourceConfig;
}

it('saves Inbox by default through the agent setup Action and retains an explicit automatic choice', async () => {
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const draft = { v: 1, subject: { kind: 'machineService', machineId: 'watched', serviceId: 'web' },
        checks: [{ checkId: 'tcp', kind: { pluginId: plugin.manifest.id, localId: 'tcp' }, binding: { kind: 'healthCheck' },
            config: { host: 'db.internal', port: 5432 }, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 2 }] };
    try {
        // The daemon host service is the SDK boundary; the real registered Action parses and prepares its saved input.
        const unused = async (): Promise<never> => { throw new Error('Unexpected health service operation'); };
        const services = { healthChecks: { setup: prepareSetup,
            listKinds: unused, readSource: unused, manageHeartbeat: unused, read: unused,
        } } satisfies PluginTestServicesFixture;
        expect(await kit.invokeAction('health/setup', draft, { surface: 'agent', services }))
            .toMatchObject({ sourceConfig: { investigation: { mode: 'inbox' } } });
        await expect(kit.invokeAction('health/setup', {
            ...draft, investigation: { mode: 'auto_start', configuredActionId: 'investigate-production' },
        }, { surface: 'agent', services })).rejects.toThrow();
    } finally { await kit.dispose(); }
});

it.each([true, false])('saves Environment configuration through the same agent setup Action, including checks: %s', async hasChecks => {
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const subject = { kind: 'environment', environmentId: 'production' } as const;
    const domain = { domainId: 'public-domain', targetLinkId: 'serving-target' };
    const checks = hasChecks ? [
        { checkId: 'public-http', kind: { pluginId: plugin.manifest.id, localId: 'http' }, config: {},
            binding: { kind: 'domain', ...domain, condition: 'domain_probe_failed' }, periodMs: 300_000, consecutiveFailuresBeforeAlerting: 3 },
        { checkId: 'public-certificate', kind: { pluginId: plugin.manifest.id, localId: 'certificate' }, config: {},
            binding: { kind: 'domain', ...domain, condition: 'certificate_renewal_failed' }, periodMs: 300_000, consecutiveFailuresBeforeAlerting: 3 },
    ] : [];
    const alerts = { channels: [{ channelId: 'saved-slack', destination: { connectionId: 'production' } }], phases: ['open', 'recovered'] };
    try {
        // The SDK host service boundary receives the same full saved configuration as the person-authored form.
        const unused = async (): Promise<never> => { throw new Error('Unexpected health service operation'); };
        const services = { healthChecks: { setup: prepareSetup,
            listKinds: unused, readSource: unused, manageHeartbeat: unused, read: unused,
        } } satisfies PluginTestServicesFixture;
        expect(await kit.invokeAction('health/setup', { v: 1, subject, checks, alerts }, { surface: 'agent', services }))
            .toMatchObject({ sourceConfig: { v: 1, subject, checks, alerts, investigation: { mode: 'inbox' } } });
    } finally { await kit.dispose(); }
});
