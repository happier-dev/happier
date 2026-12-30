import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    installOrUpdateRelayRuntimeLocal,
    resolveRelayRuntimeDefaults,
    writePersonalHomeServerArtifactCapability,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { parseEnvText } from '@happier-dev/cli-common/firstPartyRuntime/selfHostServerEnv';
import { afterEach, expect, it, vi } from 'vitest';

import { buildStartupHomeEnv } from '@/app/home/settings/startupHomeEnv';
import { SERVER_CONFIG_REGISTRY } from '@/config/serverConfigRegistry';
import { readHomeIrohEndpointConfigFromEnv } from './homeIrohEndpointConfig';

const releaseRelay = 'https://release-relay.example.test';
const operatorRelay = 'https://operator-relay.example.test';

afterEach(() => vi.unstubAllGlobals());

it.each([
    { kept: {} as Record<string, string>, relayPolicy: 'automatic', relayUrls: [releaseRelay] },
    { kept: { HAPPIER_IROH_RELAY_POLICY: 'automatic' } as Record<string, string>, relayPolicy: 'automatic', relayUrls: [releaseRelay] },
    { kept: { HAPPIER_IROH_RELAY_URLS: '' } as Record<string, string>, relayPolicy: 'automatic', relayUrls: [] },
    { kept: { HAPPIER_IROH_RELAY_POLICY: 'disabled' } as Record<string, string>, relayPolicy: 'disabled', relayUrls: [] },
    { kept: { HAPPIER_IROH_RELAY_URLS: operatorRelay } as Record<string, string>, relayPolicy: 'automatic', relayUrls: [operatorRelay] },
])('applies the release relay after updating an installed Home with $kept', async ({ kept, relayPolicy, relayUrls }) => {
    const homeDir = await mkdtemp(join(tmpdir(), 'home-iroh-release-update-'));
    try {
        const canonicalServerUrl = 'http://127.0.0.1:43123';
        const options = {
            channel: 'preview', mode: 'user', platform: 'linux', arch: 'x64', homeDir,
            purpose: { kind: 'personal-home', canonicalServerUrl },
            assertPersonalHomeStopped: async () => undefined,
            runServiceCommands: false,
            skipHealthCheck: true,
        } as const;
        const defaults = resolveRelayRuntimeDefaults(options);
        const install = async (version: string, env: Record<string, string> = {}) => {
            const payload = join(homeDir, version);
            const migration = join(payload, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
            await mkdir(migration, { recursive: true });
            await writeFile(join(migration, 'migration.sql'), '-- fixture\n');
            const serverBinaryPath = join(payload, 'happier-server');
            await writeFile(serverBinaryPath, `#!/bin/sh\necho ${version}\n`);
            await writePersonalHomeServerArtifactCapability(payload);
            return installOrUpdateRelayRuntimeLocal({
                ...options, version, serverBinaryPath,
                env: { ...env, PORT: '43123' },
            });
        };
        const readInstalledEnv = async () => parseEnvText(await readFile(join(defaults.configDir, 'server.env'), 'utf8'));

        await install('0.3.8', kept);
        expect(readHomeIrohEndpointConfigFromEnv(await readInstalledEnv()).relayUrls)
            .toEqual(kept.HAPPIER_IROH_RELAY_URLS ? [operatorRelay] : []);
        const retainedState = join(defaults.dataDir, 'pglite', 'fixture');
        await writeFile(retainedState, 'existing state');

        vi.stubGlobal('__HAPPIER_PERSONAL_HOME_RELEASE_RELAY_ORIGIN__', releaseRelay);
        await expect(install('0.3.9')).resolves.toMatchObject({ version: '0.3.9', baseUrl: canonicalServerUrl });

        const installedEnv = await readInstalledEnv();
        expect(readHomeIrohEndpointConfigFromEnv(installedEnv)).toMatchObject({ relayPolicy, relayUrls });
        expect(installedEnv.HAPPIER_IROH_RELAY_URLS).toBe(kept.HAPPIER_IROH_RELAY_URLS);
        expect(await readFile(retainedState, 'utf8')).toBe('existing state');
    } finally {
        await rm(homeDir, { recursive: true, force: true });
    }
});

it('respects stored relay choices and does not give ordinary server deployments a build relay', () => {
    vi.stubGlobal('__HAPPIER_PERSONAL_HOME_RELEASE_RELAY_ORIGIN__', releaseRelay);
    const personalEnv = { HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home' };
    const readWithStored = (values: Readonly<Record<string, unknown>>) => readHomeIrohEndpointConfigFromEnv(buildStartupHomeEnv({
        env: personalEnv, stored: { values, secrets: {} }, registry: SERVER_CONFIG_REGISTRY, now: new Date(),
    }).env);
    expect(readWithStored({ HAPPIER_IROH_RELAY_POLICY: 'disabled' })).toMatchObject({
        relayPolicy: 'disabled', relayUrls: [],
    });
    expect(readWithStored({ HAPPIER_IROH_RELAY_POLICY: 'automatic' })).toMatchObject({
        relayPolicy: 'automatic', relayUrls: [releaseRelay],
    });
    expect(readWithStored({ HAPPIER_IROH_RELAY_URLS: [operatorRelay] }).relayUrls).toEqual([operatorRelay]);
    expect(readWithStored({ HAPPIER_IROH_RELAY_URLS: [] }).relayUrls).toEqual([]);
    expect(readHomeIrohEndpointConfigFromEnv({}).relayUrls).toEqual([]);
});

it('leaves a source Home relay-free even when runtime env names a build relay', () => {
    expect(readHomeIrohEndpointConfigFromEnv({
        HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home',
        __HAPPIER_PERSONAL_HOME_RELEASE_RELAY_ORIGIN__: releaseRelay,
    }).relayUrls).toEqual([]);
});
