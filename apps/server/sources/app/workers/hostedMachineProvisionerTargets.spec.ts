import { describe, expect, it } from 'vitest';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets,
    readHostedMachineNetworkPolicy, readHostedMachineProvisionerTargetKey } from './hostedMachineProvisionerTargets';

describe('hosted machine provisioner discovery', () => {
    it('discovers bundled HTTP sandbox providers and never admits local or external plugins', async () => {
        for (const [pluginId, localId] of [
            ['happier.machine.e2b', 'e2b'],
            ['happier.machine.vercel', 'vercel'],
            ['happier.machine.fly', 'fly'],
            ['happier.machine.daytona', 'daytona'],
            ['happier.machine.freestyle', 'freestyle'],
            ['happier.machine.upstash-box', 'upstash-box'],
            ['happier.machine.agent37', 'agent37'],
            ['happier.machine.superserve', 'superserve'],
            ['happier.machine.railway', 'railway'],
            ['happier.machine.maritime', 'maritime-sandbox'],
        ]) {
            const key = readHostedMachineProvisionerTargetKey(pluginId, localId);
            expect(key).not.toBeNull();
            const target = hostedMachineProvisionerTargets[key!];
            const plugin = await target.load();
            expect(plugin.manifest.id).toBe(pluginId);
            const provisioner = plugin.manifest.contributes.machineProvisioners?.find(item => item.id === localId);
            expect(provisioner?.bootstrapTransport?.kind).toBe('native');
            expect(provisioner?.actions?.acquire).toBeTruthy();
            expect(provisioner?.reconciliation?.action).toBeTruthy();
            expect(provisioner?.bootstrapTransport?.exec).toBeTruthy();
            const policy = readHostedMachineNetworkPolicy(target, plugin);
            expect(policy.allowedOrigins.length).toBeGreaterThan(0);
            const secret = target.credential.kind === 'json'
                ? JSON.stringify({ token: 'test-token', teamId: 'team', projectId: 'project', organizationSlug: 'org' })
                : 'test-token';
            const materialize = createHostedMachineMaterializer(target, secret);
            for (const header of target.credential.headers) {
                expect(policy.allowedOrigins.includes(header.origin)
                    || policy.allowedHttpsHostSuffixes.some(suffix =>
                        new URL(header.origin).hostname.endsWith(`.${suffix}`))).toBe(true);
                const result = await materialize(target.purpose, { kind: 'httpHeaders', origin: header.origin,
                    headerNames: [header.name] });
                expect(result.kind).toBe('httpHeaders');
            }
        }
        expect(readHostedMachineProvisionerTargetKey('happier.machine.e2b', 'sandbox')).not.toBeNull();
        expect(readHostedMachineProvisionerTargetKey('happier.machine.vercel', 'sandbox')).not.toBeNull();
        expect(readHostedMachineProvisionerTargetKey('happier.machine.lima', 'lima')).toBeNull();
        expect(readHostedMachineProvisionerTargetKey('happier.machine.ssh', 'ssh')).toBeNull();
        expect(readHostedMachineProvisionerTargetKey('happier.machine.docker-sandboxes', 'docker-sandboxes')).toBeNull();
        expect(readHostedMachineProvisionerTargetKey('example.external', 'sandbox')).toBeNull();
    });

    it('materializes a Fly organization and exact API header from one Saved Secret', async () => {
        const key = readHostedMachineProvisionerTargetKey('happier.machine.fly', 'fly');
        expect(key).not.toBeNull();
        const materialize = createHostedMachineMaterializer(hostedMachineProvisionerTargets[key!],
            JSON.stringify({ token: 'FlyV1 test', organizationSlug: 'my-org' }));
        await expect(materialize('cloud-api', { kind: 'environment', keys: ['FLY_ORGANIZATION'] }))
            .resolves.toEqual({ kind: 'environment', env: { FLY_ORGANIZATION: 'my-org' } });
        await expect(materialize('cloud-api', { kind: 'httpHeaders', origin: 'https://api.machines.dev',
            headerNames: ['authorization'] }))
            .resolves.toEqual({ kind: 'httpHeaders', headers: { authorization: 'FlyV1 test' } });
        await expect(materialize('cloud-api', { kind: 'httpHeaders', origin: 'https://unrelated.example',
            headerNames: ['authorization'] })).rejects.toMatchObject({ code: 'provider_unavailable' });
    });
});
