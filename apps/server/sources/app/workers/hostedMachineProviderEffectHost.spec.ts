import { describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createManagedMachineProviderEffectContext, runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';

const signal = new AbortController().signal;
const policy = { pluginId: 'test.machine', localId: 'sandbox', signal,
    allowedOrigins: ['https://api.e2b.app'], allowedHttpsHostSuffixes: ['e2b.app'],
    allowedMethods: ['GET', 'POST'], materialize: vi.fn(async () => ({ kind: 'httpHeaders' as const,
        headers: { 'x-api-key': 'secret' } })) };

describe('managed provider effect host', () => {
    it('refuses undeclared origins, methods, and redirects before exposing a response', async () => {
        const fetch = vi.fn(async () => new Response('ok'));
        const context = createManagedMachineProviderEffectContext({ ...policy, fetch });
        await expect(context.services.http.request({ url: 'https://other.example/', method: 'GET', redirect: 'error' }))
            .rejects.toMatchObject({ code: 'provider_unavailable' });
        await expect(context.services.http.request({ url: 'https://api.e2b.app/', method: 'DELETE', redirect: 'error' }))
            .rejects.toMatchObject({ code: 'provider_unavailable' });
        expect(fetch).not.toHaveBeenCalled();
        const redirected = new Response('redirect', { status: 302 });
        Object.defineProperty(redirected, 'url', { value: 'https://other.example/' });
        fetch.mockResolvedValueOnce(redirected);
        await expect(context.services.http.request({ url: 'https://api.e2b.app/', method: 'GET', redirect: 'error' }))
            .rejects.toMatchObject({ code: 'provider_unavailable' });
    });

    it('materializes a credential and extracts only the sandbox public key', async () => {
        const key = new Uint8Array(32).fill(7);
        const plugin = { manifest: { id: policy.pluginId, contributes: { machineProvisioners: [
            { id: policy.localId, actions: { acquire: 'acquire' }, bootstrapTransport: { kind: 'native', exec: 'exec' } },
        ] } }, activateAccount(api: { actions: { register(id: string, handler: (input: unknown, context: unknown) => unknown): void } }) {
            api.actions.register('acquire', async (_input, context) => {
                const host = context as ReturnType<typeof createManagedMachineProviderEffectContext>;
                await host.services.connectedAccounts.materialize('e2b-account',
                    { kind: 'httpHeaders', origin: 'https://api.e2b.app', headerNames: ['x-api-key'] }, { signal });
                return { kind: 'bound', resource: { value: { sandboxId: 'sandbox-1' } } };
            });
            api.actions.register('exec', async () => ({ stdoutBase64: encodeBase64(new TextEncoder().encode(
                encodeBase64(key, 'base64url')), 'base64'), termination: { observed: { exitCode: 0 } } }));
        } };
        const result = await runManagedMachineProviderSandboxProvision({ ...policy,
            plugin: plugin as Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'],
            fetch: vi.fn(async () => new Response('ok')), choices: {}, managedId: 'managed-1' });
        expect(result).toMatchObject({ nativeResource: { sandboxId: 'sandbox-1' }, installationPublicKey: key });
        expect(policy.materialize).toHaveBeenCalledOnce();
    });

    it('uses the provisioner declared acquire and exec actions', async () => {
        const key = new Uint8Array(32).fill(9);
        const plugin = { manifest: { id: policy.pluginId, contributes: { machineProvisioners: [
            { id: policy.localId, actions: { acquire: 'sandbox-acquire' },
                bootstrapTransport: { kind: 'native', exec: 'sandbox-exec' } },
        ] } }, activateAccount(api: { actions: { register(id: string, handler: (input: unknown, context: unknown) => unknown): void } }) {
            api.actions.register('sandbox-acquire', async () => ({ kind: 'bound', resource: { value: { sandboxId: 'sandbox-2' } } }));
            api.actions.register('sandbox-exec', async () => ({ stdoutBase64: encodeBase64(new TextEncoder().encode(
                encodeBase64(key, 'base64url')), 'base64'), termination: { observed: { exitCode: 0 } } }));
        } };
        await expect(runManagedMachineProviderSandboxProvision({ ...policy,
            plugin: plugin as Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'],
            fetch: vi.fn(async () => new Response('ok')), choices: {}, managedId: 'managed-2' }))
            .resolves.toMatchObject({ nativeResource: { sandboxId: 'sandbox-2' }, installationPublicKey: key });
    });

    it('does not destroy a resource shared with another worker when bootstrap fails', async () => {
        const destroy = vi.fn(async () => ({ kind: 'confirmed' }));
        const key = new Uint8Array(32).fill(11);
        const run = async (bootstrapSucceeds: boolean) => runManagedMachineProviderSandboxProvision({ ...policy,
            plugin: { manifest: { id: policy.pluginId, contributes: { machineProvisioners: [
                { id: policy.localId, actions: { acquire: 'acquire', destroy: 'destroy' },
                    bootstrapTransport: { kind: 'native', exec: 'exec' } },
            ] } }, activateAccount(api) {
                api.actions.register('acquire', async () => ({ kind: 'bound', resource: { value: { sandboxId: 'one' } } }));
                api.actions.register('exec', async () => ({ stdoutBase64: encodeBase64(new TextEncoder().encode(
                    bootstrapSucceeds ? encodeBase64(key, 'base64url') : 'bad'), 'base64'),
                    termination: { observed: { exitCode: 0 } } }));
                api.actions.register('destroy', destroy);
            } } as Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'],
            fetch: vi.fn(async () => new Response('ok')), choices: {}, managedId: 'managed-1' });
        const [successful, failed] = await Promise.allSettled([run(true), run(false)]);
        expect(successful).toMatchObject({ status: 'fulfilled', value: { nativeResource: { sandboxId: 'one' } } });
        expect(failed).toMatchObject({ status: 'rejected', reason: { code: 'provider_unavailable' } });
        expect(destroy).not.toHaveBeenCalled();
    });
});
