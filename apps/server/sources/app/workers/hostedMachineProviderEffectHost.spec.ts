import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createManagedBootstrapSshKeyPair } from '@happier-dev/cli-common/machines/managed';
import { createManagedMachinePresetPreparationBindingV1 } from '@happier-dev/cli-common/machines/managed/presetPreparation';
import type { GuestCliIdentityV1 } from '@happier-dev/protocol/features/payload/capabilities/guestCliIdentityV1';
import type { AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import * as hostedEffects from './hostedMachineProviderEffectHost';
import { allocateHostedSandbox, createManagedMachineProviderEffectContext, openManagedMachineProviderEffectHost, runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';

import { hostedMachineProvisionerTargets, readHostedMachineNetworkPolicy } from './hostedMachineProvisionerTargets';

const signal = new AbortController().signal;
const policy = { pluginId: 'test.machine', localId: 'sandbox', signal,
    retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' } as const,
    allowedOrigins: ['https://api.e2b.app'], allowedHttpsHostSuffixes: ['e2b.app'],
    allowedMethods: ['GET', 'POST'], materialize: vi.fn(async () => ({ kind: 'httpHeaders' as const,
        headers: { 'x-api-key': 'secret' } })) };
const nativeRef = <T>(value: T) => ({
    contributionRef: { pluginId: policy.pluginId, localId: policy.localId }, schemaVersion: 1, value,
});
const reportResult = async () => {};

const guestFacts = (key: Uint8Array) => JSON.stringify({ installationId: 'guest-installation',
    installationMlDsa65Pk: encodeBase64(key, 'base64url'), installationXWingPk: encodeBase64(new Uint8Array(1216).fill(7), 'base64url') });
const guestAnswer = (stdout: string) => ({ stdoutBase64: encodeBase64(new TextEncoder().encode(stdout)), stderrBase64: '',
    stdoutTruncated: false, stderrTruncated: false,
    termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } } });

describe('Happier on a computer the Home makes', () => {
    const launch = { provider: { pluginId: policy.pluginId, localId: policy.localId }, schemaVersion: 1, name: 'Cloud', choices: { templateId: 'plain' } };
    const releases: GuestCliIdentityV1 = { source: 'home-payload', line: '0.3', channel: 'publicdev',
        payloads: [{ target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), url: '/v1/cli.tar.gz' }] };
    const preparedCli = '/opt/happier/cli-dev/current/happier';
    const prepared = (cliIdentity: string) => ({ preparation: { enabled: true }, prepared: { status: 'ready' as const,
        binding: createManagedMachinePresetPreparationBindingV1({ content: { launch }, machineId: 'device', cliIdentity, credentialConfigurations: [] }),
        artifact: nativeRef({ launch: { templateId: 'built' } }), cliBinaryPath: preparedCli } });

    async function make(preset: object, options: Readonly<{ retainedResult?: AcquireResultV1; archiveStatus?: number; guestCli?: GuestCliIdentityV1 }> = {}) {
        const templates: unknown[] = [];
        const reports: unknown[] = [];
        const installed = new Set<string>();
        const commands: string[] = [];
        const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('archive', { status: options.archiveStatus ?? 200 }));
        const string: PluginJsonSchemaV2 = { type: 'object', properties: { templateId: { type: 'string' } }, required: ['templateId'], additionalProperties: false };
        const result = runManagedMachineProviderSandboxProvision({ ...policy,
            bindMaterializer: () => policy.materialize, choices: launch.choices, managedId: 'managed-1', retainedResult: options.retainedResult,
            fetch,
            guest: { preset: { v: 1, name: 'Cloud', launch, ...preset }, guestCli: options.guestCli ?? releases, readHomeUrl: async () => 'https://home.example' },
            reportResult: async (native, execution) => { reports.push([native.kind, execution]); },
            plugin: { manifest: { id: policy.pluginId, contributes: { actions: [{ id: 'options', inputSchema: string }], machineProvisioners: [{
                id: policy.localId, schemaVersion: 1, launchSchema: string,
                actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy', bootstrap: 'bootstrap', options: 'options' },
                bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file' },
                preparation: { inputSchema: string, nativeOperationSchema: string, artifactLaunchPath: 'launch',
                    artifactSchema: { type: 'object', properties: { launch: string }, required: ['launch'], additionalProperties: false },
                    actions: { build: 'build', inspect: 'inspect', destroy: 'destroy' } },
            }] } }, activateAccount(api) {
                api.actions.register('acquire', async ({ launch: choices }: { launch: Readonly<{ templateId: string }> }) => {
                    templates.push(choices.templateId);
                    if (choices.templateId === 'built') installed.add(preparedCli);
                    return { kind: 'bound', resource: nativeRef({ sandboxId: 'one' }) };
                });
                api.actions.register('options', async () => ({ base: { launch: launch.choices }, dimensions: { size: [], location: [], network: [], duration: [],
                    image: [{ id: 'plain', title: 'Plain', assignments: [{ path: 'templateId', value: 'plain' }],
                        nativeFacts: { preparationGuest: { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: '/opt/happier' } } }] } }));
                api.actions.register('bootstrap', async () => ({ kind: 'native', daemonStartup: 'native-process',
                    transport: { contributionRef: { pluginId: policy.pluginId, localId: policy.localId }, schemaVersion: 1 } }));
                api.actions.register('put-file', async () => ({ kind: 'confirmed' }));
                // The computer's own shell is the boundary here; the always-on journey runs the same commands for real.
                api.actions.register('exec', async ({ argv: [, , command = ''] }: { argv: string[] }) => {
                    commands.push(command);
                    if (command.startsWith('uname')) return guestAnswer('Linux\nx86_64\n/home/user\n');
                    const stage = command.match(/(\/home\/user\/[^'\s]+)\/bootstrap-upload\.XXXXXXXX/u);
                    if (stage && !command.includes('sha256')) return guestAnswer(stage[1] + '/bootstrap-upload.one\nversions_absent\n');
                    if (!command.includes('installation-public-key')) {
                        const promoted = command.match(/\/home\/user\/[^'\s]+\/cli(?:-\w+)?\/current(?=['/])/u);
                        if (promoted) installed.add(promoted[0] + '/happier');
                        return guestAnswer('');
                    }
                    const present = [...installed].some(path => command.includes(path));
                    return present ? guestAnswer(guestFacts(installationKeyPairFixture(new Uint8Array(32).fill(5)).publicKey))
                        : { ...guestAnswer(''), termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 127 } } };
                });
            } } });
        return { settled: await Promise.allSettled([result]), templates, reports, installed, fetch, commands };
    }

    it('starts from the prepared image and keeps that choice with the computer', async () => {
        const run = await make(prepared(`home-payload:${'a'.repeat(64)}`));
        expect(run.settled).toMatchObject([{ status: 'fulfilled', value: { nativeResource: { sandboxId: 'one' } } }]);
        expect(run.templates).toEqual(['built']);
        expect(run.reports).toEqual([['bound', { binaryPath: preparedCli, launch: { ...launch, choices: { templateId: 'built' } } }]]);
        expect([...run.installed]).toEqual([preparedCli]);
    });
    it('brings an older image to the version this Home offers', async () => {
        const run = await make(prepared('home-payload:older'));
        expect(run.settled).toMatchObject([{ status: 'fulfilled' }]);
        expect(run.templates).toEqual(['built']);
        expect(run.reports).toMatchObject([['bound', { updateCli: true }]]);
        expect(run.installed).toContain('/home/user/.happier/cli-dev/current/happier');
    });
    it('refuses an older prepared CLI when the alpha Home has no matching guest payload', async () => {
        const run = await make(prepared('home-payload:older'), {
            guestCli: { source: 'home-payload', line: '0.3', channel: 'alpha' },
        });
        expect(run.settled).toMatchObject([{ status: 'rejected', reason: { code: 'guest_payload_missing' } }]);
        expect(run.commands.find(command => command.includes('installation-public-key'))).toBeUndefined();
    });

    it('installs Happier when nothing was prepared', async () => {
        const run = await make({});
        expect(run.settled).toMatchObject([{ status: 'fulfilled' }]);
        expect(run.templates).toEqual(['plain']);
        expect(run.reports).toEqual([['bound', undefined]]);
        expect([...run.installed]).toEqual(['/home/user/.happier/cli-dev/current/happier']);
    });
    it.each([
        { channel: 'stable', binary: '/home/user/.happier/cli/current/happier' },
        { channel: 'preview', binary: '/home/user/.happier/cli-preview/current/happier' },
        { channel: 'publicdev', binary: '/home/user/.happier/cli-dev/current/happier' },
        { channel: 'alpha', binary: '/home/user/.happier-alpha/cli-alpha/current/happier' },
    ] as const)('downloads the Home payload and calls the installed $channel CLI in the guest', async ({ channel, binary }) => {
        const run = await make({}, { guestCli: { ...releases, channel } });
        expect(run.settled).toMatchObject([{ status: 'fulfilled' }]);
        expect(run.fetch.mock.calls.map(([url]) => String(url))).toContain('https://home.example/v1/cli.tar.gz');
        expect([...run.installed]).toEqual([binary]);
        const factsCommand = run.commands.find(command => command.includes('installation-public-key'));
        expect(factsCommand).toContain(binary);
        if (channel === 'alpha') expect(factsCommand).toContain("HAPPIER_HOME_DIR='/home/user/.happier-alpha'");
    });

    it('finishes a computer made from the original choices without switching to a newer image', async () => {
        const run = await make(prepared(`home-payload:${'a'.repeat(64)}`), { retainedResult: { kind: 'bound', resource: nativeRef({ sandboxId: 'one' }) } });
        expect(run.settled).toMatchObject([{ status: 'fulfilled' }]);
        expect(run.templates).toEqual([]);
        expect([...run.installed]).toEqual(['/home/user/.happier/cli-dev/current/happier']);
    });
    it('names a missing package as the reason', async () => {
        const run = await make({}, { archiveStatus: 404 });
        expect(run.settled).toMatchObject([{ status: 'rejected', reason: { name: 'ManagedMachineControllerError', code: 'guest_payload_missing' } }]);
    });
});

describe('managed provider effect host', () => {
    it.each([
        { preparationGuest: { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: '/opt/happier' }, binary: '/opt/happier/bin/happier' },
        { preparationGuest: undefined, binary: 'happier' },
    ] as const)('uses $binary for installation facts and native commands', async ({ preparationGuest, binary }) => {
        const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const seed = new Uint8Array(32).fill(17);
        const recipient = await createXWingDraft11Recipient(seed);
        recipient.secretKey.fill(0);
        const identity = { installationId: 'guest-installation',
            installationMlDsa65Pk: encodeBase64(installationKeyPairFixture(seed).publicKey, 'base64url'),
            installationXWingPk: encodeBase64(recipient.publicKey, 'base64url') };
        // Native process execution is the boundary; a prepared guest has no CLI on PATH.
        const exec = vi.fn(async (input: { argv: string[] }) => {
            const found = input.argv[0] === binary;
            const output = input.argv.includes('installation-public-key') ? JSON.stringify(identity) : 'native-ok';
            return { stdoutBase64: found ? encodeBase64(new TextEncoder().encode(output)) : '',
                stderrBase64: found ? '' : encodeBase64(new TextEncoder().encode("failed to run command 'happier'")),
                stdoutTruncated: false, stderrTruncated: false,
                termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: found ? 0 : 127 } } };
        });
        const plugin: Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'] = { manifest: { id: policy.pluginId, contributes: { actions: [{ id: 'options', inputSchema: { type: 'object', properties: { templateId: { type: 'string' } }, additionalProperties: false } }], machineProvisioners: [{
            id: policy.localId, actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy', options: 'options' },
            launchSchema: { type: 'object', properties: { templateId: { type: 'string' } }, required: ['templateId'], additionalProperties: false },
            bootstrapTransport: { kind: 'native', exec: 'exec' },
        }] } }, activateAccount(api) {
            api.actions.register('acquire', async () => ({ kind: 'bound', resource: nativeRef({ sandboxId: 'prepared' }) }));
            api.actions.register('exec', exec);
            api.actions.register('options', async () => ({ base: { launch: { templateId: 'prepared' } },
                dimensions: { size: [], location: [], network: [], duration: [], image: [{ id: 'prepared', title: 'Prepared image',
                    assignments: [{ path: 'templateId', value: 'prepared' }], ...(preparationGuest ? { nativeFacts: { preparationGuest } } : {}) }] } }));
        } };
        const provision = runManagedMachineProviderSandboxProvision({ ...policy, plugin, reportResult,
            bindMaterializer: () => policy.materialize, fetch: vi.fn<typeof globalThis.fetch>(),
            choices: { templateId: 'prepared' }, managedId: 'managed-prepared' });
        await expect(provision).resolves.toMatchObject({ installation: identity });
        const result = await provision;
        await expect(result.nativeExecutor.runHappierText(['--version'])).resolves.toMatchObject({ status: 0, stdout: 'native-ok' });
        expect(exec.mock.calls.map(([input]) => input.argv)).toEqual([
            [binary, 'machine', 'installation-public-key', '--format=installation'], [binary, '--version'],
        ]);
    });

    it.each(['retained-credential', undefined] as const)('uses the existing bootstrap action for one retained SSH resource (host key: %s)', async hostKeySource => {
        const { publicKey: guestHostPublicKey } = createManagedBootstrapSshKeyPair({ randomBytes: size => new Uint8Array(size).fill(17) });
        const credentialRef = { kind: 'shared_resource', resourceId: 'managed-bootstrap-secret', resourceRevision: 1 } as const;
        const resource = nativeRef({ serverId: 37 });
        const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ address: '203.0.113.37' }));
        const plugin: Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'] = {
            manifest: { id: policy.pluginId, contributes: { machineProvisioners: [{ id: policy.localId,
                actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy', bootstrap: 'bootstrap' } }] } },
            activateAccount(api) {
                api.actions.register('acquire', async () => { throw new Error('Already acquired'); });
                api.actions.register('bootstrap', async (value, { services }) => {
                    expect(value).toEqual({ resource: resource.value, credentialRef, guestHostPublicKey });
                    const response = await services.http.request({ url: 'https://api.e2b.app/servers/37', method: 'GET', redirect: 'error' });
                    const { address } = JSON.parse(new TextDecoder().decode(response.body));
                    return { kind: 'ssh', address, user: 'root', port: 22, credentialRef,
                        ...(hostKeySource === undefined ? {} : { hostKeySource }) };
                });
            },
        };
        const prepare = hostedEffects.resolveHostedManagedSshBootstrap({ ...policy, plugin, fetch,
            bindMaterializer: () => policy.materialize, resource, credentialRef, guestHostPublicKey });
        if (hostKeySource === undefined) {
            await expect(prepare).rejects.toMatchObject({ code: 'credential_unavailable' });
            return;
        }
        await expect(prepare).resolves.toMatchObject({ carrier: { address: '203.0.113.37', credentialRef },
            trustedHostKey: `203.0.113.37 ${guestHostPublicKey}` });
        expect(fetch).toHaveBeenCalledOnce();
    });

    it('invokes a provisioner whose Account activation also declares model and usage parsers', async () => {
        const plugin: Parameters<typeof hostedEffects.openManagedMachineProviderEffectHost>[0]['plugin'] = {
            manifest: { id: policy.pluginId, contributes: { machineProvisioners: [{ id: policy.localId,
                actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy' } }] } },
            activateAccount(api) {
                api.providers.registerCatalogParser('models', 'catalog-v1', () => ({ models: [{ id: 'example/model' }] }));
                api.providers.registerUsageParser('models', 'usage-v1', () => ({ meters: [] }));
                api.actions.register('acquire', async () => ({ kind: 'bound', resource: nativeRef({ sandboxId: 'mixed-plugin' }) }));
            },
        };
        const host = hostedEffects.openManagedMachineProviderEffectHost({ ...policy, plugin,
            bindMaterializer: () => policy.materialize, fetch: vi.fn<typeof globalThis.fetch>() });
        await expect(host.invoke('acquire', {})).resolves.toEqual({ kind: 'bound', resource: nativeRef({ sandboxId: 'mixed-plugin' }) });
    });

    it('reconciles an unreported submitted create without acquiring again', async () => {
        const key = installationKeyPairFixture(new Uint8Array(32).fill(13)).publicKey;
        const acquire = vi.fn(async () => ({ kind: 'bound', resource: nativeRef({ sandboxId: 'duplicate' }) }));
        const reconcile = vi.fn(async () => ({ kind: 'bound', resource: nativeRef({ sandboxId: 'recovered' }) }));
        const reports = vi.fn(reportResult);
        const result = await runManagedMachineProviderSandboxProvision({ ...policy, reportResult: reports,
            bindMaterializer: () => policy.materialize, plugin: {
                manifest: { id: policy.pluginId, contributes: { machineProvisioners: [{ id: policy.localId,
                    actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy' }, reconciliation: { action: 'reconcile' },
                    bootstrapTransport: { kind: 'native', exec: 'exec' } }] } },
                activateAccount(api) {
                    api.actions.register('acquire', acquire);
                    api.actions.register('reconcile', reconcile);
                    api.actions.register('exec', async () => guestAnswer(guestFacts(key)));
                },
            }, fetch: vi.fn<typeof globalThis.fetch>(), choices: {}, managedId: 'managed-1',
            recoverUnreportedSubmission: true, requestId: 'original-request' });
        expect(result.nativeResource).toEqual({ sandboxId: 'recovered' });
        expect(acquire).not.toHaveBeenCalled();
        expect(reconcile).toHaveBeenCalledWith({ correlation: { managedId: 'managed-1', requestId: 'original-request', launch: {}, finiteRun: true } },
            expect.anything());
        expect(reports).toHaveBeenCalledOnce();
    });
    it('recovers the original sandbox after repeated unknown observations without acquiring again', async () => {
        const acquire = vi.fn(async () => ({ kind: 'bound', resource: nativeRef({ sandboxId: 'duplicate' }) }));
        const unknown = { kind: 'unknown', recovery: { reference: 'managed-1', reason: 'native_result_unknown' } } as const;
        const bound = { kind: 'bound', resource: nativeRef({ sandboxId: 'retained' }) } as const;
        let observations = 0;
        const reconcile = vi.fn(async () => ++observations <= 3 ? unknown : bound);
        const reports = vi.fn(reportResult);
        const plugin: Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'] = {
            manifest: { id: policy.pluginId, contributes: { machineProvisioners: [{ id: policy.localId,
                actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy' }, reconciliation: { action: 'reconcile' },
                bootstrapTransport: { kind: 'native', exec: 'exec' } }] } },
            activateAccount(api) {
                api.actions.register('acquire', acquire);
                api.actions.register('reconcile', reconcile);
                api.actions.register('exec', async () => guestAnswer(guestFacts(
                    installationKeyPairFixture(new Uint8Array(32).fill(13)).publicKey)));
            },
        };
        vi.useFakeTimers();
        try {
            const settled = Promise.allSettled([runManagedMachineProviderSandboxProvision({
                ...policy, plugin, reportResult: reports,
                bindMaterializer: () => policy.materialize, fetch: vi.fn<typeof globalThis.fetch>(), choices: {},
                managedId: 'managed-1', requestId: 'original-request', recoverUnreportedSubmission: true,
            })]);
            await vi.runAllTimersAsync();
            expect(await settled).toMatchObject([{ status: 'fulfilled', value: { nativeResource: { sandboxId: 'retained' } } }]);
            expect(acquire).not.toHaveBeenCalled();
            expect(reconcile).toHaveBeenCalledTimes(4);
            expect(reports.mock.calls).toEqual([[unknown], [bound]]);
        } finally { vi.useRealTimers(); }
    });
    it('spends a purpose capture only on its exact origin and method and refuses redirects', async () => {
        const materialize = vi.fn(async () => ({ kind: 'httpHeaders' as const, headers: { authorization: 'Bearer fixture-token' } }));
        const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('ok'));
        const context = createManagedMachineProviderEffectContext({ ...policy, fetch, materialize,
            allowedOrigins: ['https://api.e2b.app', 'https://other.example'] });
        const request: Parameters<typeof context.services.http.request>[0] = {
            url: 'https://api.e2b.app/example', method: 'GET', redirect: 'follow',
            credentialBinding: { kind: 'connectedAccountPurpose', purpose: 'cloud-api',
                origin: 'https://api.e2b.app', method: 'GET', headerNames: ['authorization'] },
        };
        await context.services.http.request(request);
        await context.services.http.request({ ...request, url: 'https://api.e2b.app/another' });
        expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer fixture-token');
        expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer fixture-token');
        expect(materialize).toHaveBeenCalledOnce();
        await expect(context.services.http.request({ ...request, url: 'https://other.example/example' }))
            .rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
        await expect(context.services.http.request({ ...request, method: 'POST' }))
            .rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
        expect(fetch).toHaveBeenCalledTimes(2);
        fetch.mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: 'https://other.example/' } }));
        await expect(context.services.http.request(request)).rejects.toMatchObject({ code: 'provider_unavailable' });
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(fetch.mock.calls[2]?.[1]?.redirect).toBe('error');
        await context.services.http.request({ url: 'https://other.example/example', method: 'GET', redirect: 'error' });
        expect(new Headers(fetch.mock.calls[3]?.[1]?.headers).has('authorization')).toBe(false);
        expect(materialize).toHaveBeenCalledOnce();
    });

    it.each(['bound', 'bound after a rejected read', 'gone', 'cancelled'] as const)('lets the native operation settle as %s at the former cutoff', async outcome => {
        vi.useFakeTimers();
        try {
            const controller = new AbortController();
            const key = installationKeyPairFixture(new Uint8Array(32).fill(19)).publicKey;
            const pending = { kind: 'pending', nativeOperationRef: nativeRef('operation') };
            const bound = { kind: 'bound', resource: nativeRef({ sandboxId: 'late' }) };
            const reports = vi.fn(reportResult);
            let observations = 0;
            const acquire = vi.fn(async () => pending);
            const provision = runManagedMachineProviderSandboxProvision({ ...policy, signal: controller.signal,
                bindMaterializer: () => policy.materialize, choices: {}, managedId: 'managed-late', reportResult: reports,
                fetch: vi.fn<typeof globalThis.fetch>(), plugin: {
                    manifest: { id: policy.pluginId, contributes: { machineProvisioners: [{
                        id: policy.localId, actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy' }, reconciliation: { action: 'reconcile' },
                        bootstrapTransport: { kind: 'native', exec: 'exec' },
                    }] } },
                    activateAccount(api) {
                        api.actions.register('acquire', acquire);
                        api.actions.register('reconcile', async () => {
                            observations++;
                            if (observations === 20 && outcome === 'cancelled') controller.abort();
                            if (observations === 1 && outcome === 'bound after a rejected read') {
                                return { kind: 'rejected', code: 'provider_unavailable' };
                            }
                            if (observations === 2 && outcome === 'gone') return { kind: 'rejected', code: 'managed_not_found' };
                            return observations === 21 ? bound : pending;
                        });
                        api.actions.register('exec', async () => guestAnswer(guestFacts(key)));
                    },
                },
            });
            const settled = Promise.allSettled([provision]);
            await vi.runAllTimersAsync();
            expect(acquire).toHaveBeenCalledOnce();
            if (outcome === 'gone') {
                expect(await settled).toMatchObject([{ status: 'rejected', reason: { code: 'managed_not_found' } }]);
                expect(observations).toBe(2);
            } else if (outcome === 'cancelled') {
                expect(await settled).toMatchObject([{ status: 'rejected', reason: { code: 'cancelled' } }]);
                expect(observations).toBe(20);
                expect(reports.mock.calls).toEqual([[pending]]);
            } else {
                expect(await settled).toMatchObject([{ status: 'fulfilled', value: { nativeResource: { sandboxId: 'late' } } }]);
                expect(reports.mock.calls).toEqual([[pending], [bound]]);
            }
        } finally { vi.useRealTimers(); }
    });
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
        const key = installationKeyPairFixture(new Uint8Array(32).fill(7)).publicKey;
        const plugin = { manifest: { id: policy.pluginId, contributes: { machineProvisioners: [
            { id: policy.localId, actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy' }, bootstrapTransport: { kind: 'native', exec: 'exec' } },
        ] } }, activateAccount(api: { actions: { register(id: string, handler: (input: unknown, context: unknown) => unknown): void } }) {
            api.actions.register('acquire', async (_input, context) => {
                const host = context as ReturnType<typeof createManagedMachineProviderEffectContext>;
                await host.services.connectedAccounts.materialize('e2b-account',
                    { kind: 'httpHeaders', origin: 'https://api.e2b.app', headerNames: ['x-api-key'] }, { signal });
                return { kind: 'bound', resource: nativeRef({ sandboxId: 'sandbox-1' }) };
            });
            api.actions.register('exec', async () => guestAnswer(guestFacts(key)));
        } };
        const result = await runManagedMachineProviderSandboxProvision({ ...policy, reportResult, bindMaterializer: () => policy.materialize,
            plugin: plugin as Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'],
            fetch: vi.fn(async () => new Response('ok')), choices: {}, managedId: 'managed-1' });
        expect(result).toMatchObject({ nativeResource: { sandboxId: 'sandbox-1' }, installationMlDsa65PublicKey: key });
        expect(policy.materialize).toHaveBeenCalledOnce();
    });

    it('uses the provisioner declared acquire and exec actions', async () => {
        const key = installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey;
        const plugin = { manifest: { id: policy.pluginId, contributes: { machineProvisioners: [
            { id: policy.localId, actions: { acquire: 'sandbox-acquire', inspect: 'inspect', destroy: 'destroy' },
                bootstrapTransport: { kind: 'native', exec: 'sandbox-exec' } },
        ] } }, activateAccount(api: { actions: { register(id: string, handler: (input: unknown, context: unknown) => unknown): void } }) {
            api.actions.register('sandbox-acquire', async () => ({ kind: 'bound', resource: nativeRef({ sandboxId: 'sandbox-2' }) }));
            api.actions.register('sandbox-exec', async () => guestAnswer(guestFacts(key)));
        } };
        await expect(runManagedMachineProviderSandboxProvision({ ...policy, reportResult, bindMaterializer: () => policy.materialize,
            plugin: plugin as Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'],
            fetch: vi.fn(async () => new Response('ok')), choices: {}, managedId: 'managed-2' }))
            .resolves.toMatchObject({ nativeResource: { sandboxId: 'sandbox-2' }, installationMlDsa65PublicKey: key });
    });

    it('reports the bound identity before shutdown can interrupt bootstrap', async () => {
        const controller = new AbortController();
        const result = { kind: 'bound', resource: nativeRef({ sandboxId: 'bound-before-stop' }) };
        const report = vi.fn(async () => { controller.abort(); });
        const exec = vi.fn();
        await expect(runManagedMachineProviderSandboxProvision({ ...policy, signal: controller.signal,
            reportResult: report, bindMaterializer: () => policy.materialize, plugin: {
                manifest: { id: policy.pluginId, contributes: { machineProvisioners: [{ id: policy.localId,
                    actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy' }, bootstrapTransport: { kind: 'native', exec: 'exec' } }] } },
                activateAccount(api) {
                    api.actions.register('acquire', async () => result);
                    api.actions.register('exec', exec);
                },
            }, fetch: vi.fn<typeof globalThis.fetch>(), choices: {}, managedId: 'managed-1' }))
            .rejects.toMatchObject({ code: 'cancelled' });
        expect(report).toHaveBeenCalledWith(result);
        expect(exec).not.toHaveBeenCalled();
    });

    it.each([
        { response: 'complete', accepted: true },
        { response: 'signing-key-only', accepted: false },
        { response: 'aborted', accepted: false },
        { response: 'truncated', accepted: false },
    ] as const)('checks the pinned guest receiving keys ($response)', async ({ response, accepted }) => {
        const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const seed = new Uint8Array(32).fill(17);
        const recipient = await createXWingDraft11Recipient(seed);
        recipient.secretKey.fill(0);
        const installationMlDsa65Pk = encodeBase64(installationKeyPairFixture(seed).publicKey, 'base64url');
        const installationXWingPk = encodeBase64(recipient.publicKey, 'base64url');
        const identity = { installationId: 'guest-installation', installationMlDsa65Pk, installationXWingPk };
        const pinnedResource = { sandboxId: 'admitted-instance' };
        const exec = vi.fn(async (input: { argv: string[]; resource: typeof pinnedResource }) => {
            const output = input.argv.includes('--format=installation') && response !== 'signing-key-only'
                ? JSON.stringify(identity) : installationMlDsa65Pk;
            return {
                stdoutBase64: encodeBase64(new TextEncoder().encode(output), 'base64'),
                stderrBase64: '',
                stdoutTruncated: response === 'truncated',
                stderrTruncated: false,
                termination: { requestedBy: { kind: response === 'aborted' ? 'abort' : 'none' },
                    observed: { kind: 'exit', exitCode: 0 } },
            };
        });
        const provision = runManagedMachineProviderSandboxProvision({
            ...policy, reportResult, bindMaterializer: () => policy.materialize,
            fetch: vi.fn<typeof globalThis.fetch>(), choices: {}, managedId: 'managed-1',
            plugin: { manifest: { id: policy.pluginId, contributes: { machineProvisioners: [{
                id: policy.localId, actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy' },
                bootstrapTransport: { kind: 'native', exec: 'exec' },
            }] } }, activateAccount(api) {
                api.actions.register('acquire', async () => ({ kind: 'bound', resource: nativeRef(pinnedResource) }));
                api.actions.register('exec', exec);
            } },
        });
        if (accepted) {
            await expect(provision).resolves.toMatchObject({ nativeResource: pinnedResource, installation: identity });
        } else {
            await expect(provision).rejects.toMatchObject({ code: 'provider_unavailable' });
        }
        expect(exec).toHaveBeenCalledWith(
            { resource: pinnedResource, argv: ['happier', 'machine', 'installation-public-key', '--format=installation'], allowWake: false },
            expect.anything(),
        );
    });

    it('does not destroy a resource shared with another worker when bootstrap fails', async () => {
        const destroy = vi.fn(async () => ({ kind: 'confirmed' }));
        const key = installationKeyPairFixture(new Uint8Array(32).fill(11)).publicKey;
        const run = async (bootstrapSucceeds: boolean) => runManagedMachineProviderSandboxProvision({ ...policy, reportResult, bindMaterializer: () => policy.materialize,
            plugin: { manifest: { id: policy.pluginId, contributes: { machineProvisioners: [
                { id: policy.localId, actions: { acquire: 'acquire', inspect: 'inspect', destroy: 'destroy' },
                    bootstrapTransport: { kind: 'native', exec: 'exec' } },
            ] } }, activateAccount(api) {
                api.actions.register('acquire', async () => ({ kind: 'bound', resource: nativeRef({ sandboxId: 'one' }) }));
                api.actions.register('exec', async () => guestAnswer(bootstrapSucceeds ? guestFacts(key) : 'bad'));
                api.actions.register('destroy', destroy);
            } } as Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'],
            fetch: vi.fn(async () => new Response('ok')), choices: {}, managedId: 'managed-1' });
        const [successful, failed] = await Promise.allSettled([run(true), run(false)]);
        expect(successful).toMatchObject({ status: 'fulfilled', value: { nativeResource: { sandboxId: 'one' } } });
        expect(failed).toMatchObject({ status: 'rejected', reason: { code: 'provider_unavailable' } });
        expect(destroy).not.toHaveBeenCalled();
    });
});

describe('E2B retention through the hosted provisioner', () => {
    const now = 1_800_000_000_000;
    it.each([
        { retention: { kind: 'until-delete' } },
        { retention: { kind: 'unused', afterMs: 120_000, effect: 'stop' } },
        { retention: { kind: 'deadline', at: now + 22_500, effect: 'delete' } },
    ] as const)('preserves the provider pause policy for $retention.kind', async ({ retention }) => {
        const target = hostedMachineProvisionerTargets['happier.machine.e2b/e2b'];
        const { PLUGIN: plugin } = await target.load();
        const managedId = 'retained-e2b';
        const renewalDeadline = now + 35_500;
        const native = { sandboxID: 'sandbox-1', metadata: { 'happier-managed-id': managedId } };
        const creates: unknown[] = [];
        const renewals: unknown[] = [];
        const connections: unknown[] = [];
        let power = 'running';
        const fetchProvider: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v2/sandboxes' && init?.method === 'POST') {
                creates.push(await new Response(init.body).json());
                return Response.json(native);
            }
            if (url.pathname === '/v2/sandboxes') return Response.json([native]);
            if (url.pathname === '/sandboxes/sandbox-1/timeout') {
                renewals.push(await new Response(init?.body).json());
                return new Response(null, { status: 204 });
            }
            if (url.pathname === '/v2/sandboxes/sandbox-1/connect') {
                connections.push(await new Response(init?.body).json());
                power = 'running';
                return Response.json(native);
            }
            if (url.pathname === '/sandboxes/sandbox-1') return Response.json({
                ...native, state: power, endAt: new Date(renewalDeadline + 500).toISOString(),
            });
            throw new Error('Unexpected simulated provider request: ' + url.pathname);
        };
        const input = {
            ...target, ...readHostedMachineNetworkPolicy(target, plugin), plugin, signal, fetch: fetchProvider, managedId, retention,
            choices: { templateId: 'custom-template' }, requestId: 'hosted-e2b-test', reportResult,
            bindMaterializer: () => async () => ({ kind: 'httpHeaders' as const, headers: { 'x-api-key': 'key' } }),
        };
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            const acquired = await allocateHostedSandbox(input);
            expect(creates).toEqual([expect.objectContaining({ timeout: 3600, autoPause: true, autoPauseMemory: true })]);
            const recovered = await allocateHostedSandbox({ ...input, recoverUnreportedSubmission: true });
            expect(recovered).toEqual(acquired);
            expect(recovered.resource.value).not.toHaveProperty('timeoutSeconds');

            if (retention.kind === 'deadline') {
                power = 'paused';
                const { invoke, provisioner } = openManagedMachineProviderEffectHost(input);
                expect(await invoke(provisioner.actions.renew!, { resource: recovered.resource.value, deadlineAt: renewalDeadline }))
                    .toMatchObject({ kind: 'renewed', nativeExpiry: renewalDeadline + 500 });
                expect(connections).toEqual([{ timeout: 3600 }]);
                expect(renewals).toEqual([{ timeout: 36 }]);
            }
        } finally { clock.mockRestore(); }
    });
});
