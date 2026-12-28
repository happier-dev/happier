import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { FIRST_PARTY_INSTALL_HOME_ENV_KEY } from '../../firstPartyRuntime/installLayout.js';
import { installVersionedPayload } from '../../firstPartyRuntime/installVersionedPayload.js';
import { discoverHappierInstallations } from '../installations/discoverHappierInstallations.js';
import type { HappierInstallationInventory, HappierService } from '../types.js';
import { buildHappierRuntimeWarnings } from '../warnings/buildHappierRuntimeWarnings.js';
import { buildCliUninstallPlan } from './cliUninstall.js';
import { buildPathInstallationCleanupPlan } from './pathInstallationCleanup.js';

describe('buildPathInstallationCleanupPlan', () => {
    it.skipIf(process.platform === 'win32')('finds a competing npm happier when the default dev installation also exposes hdev', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-dev-path-cleanup-'));
        const prefix = join(home, 'npm prefix');
        const npmBin = join(prefix, 'bin');
        const npmRoot = join(prefix, 'lib', 'node_modules');
        const packageDir = join(npmRoot, '@happier-dev', 'cli');
        const entry = join(packageDir, 'happier.mjs');
        const processEnv = {
            [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: home,
            PATH: [join(home, 'bin'), npmBin].join(delimiter),
        };
        try {
            const stagedPayloadPath = join(home, 'stage');
            await mkdir(stagedPayloadPath);
            await writeFile(join(stagedPayloadPath, 'happier'), '#!/bin/sh\n', { mode: 0o755 });
            await installVersionedPayload({
                componentId: 'happier-cli', processEnv, channel: 'publicdev',
                versionId: '2.0.0-dev.1', payloadRoot: stagedPayloadPath,
            });
            await mkdir(npmBin, { recursive: true });
            await mkdir(packageDir, { recursive: true });
            await writeFile(join(packageDir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
            await writeFile(entry, '#!/usr/bin/env node\n', { mode: 0o755 });
            await writeFile(join(npmBin, 'npm'), '#!/bin/sh\n', { mode: 0o755 });
            await symlink(entry, join(npmBin, 'happier'));

            const inventory = await discoverHappierInstallations({
                processEnv,
                commands: { run: ({ args }) => args[0] === 'prefix' ? prefix : npmRoot },
                invokerName: 'happier',
            });
            const dev = inventory.installations.filter((installation) => installation.source === 'firstPartyManaged');
            expect(dev).toHaveLength(1);
            expect(buildHappierRuntimeWarnings({ installations: inventory, services: { services: [] } }))
                .toEqual([expect.objectContaining({ code: 'MULTIPLE_HAPPIER_INSTALLATIONS_ON_PATH' })]);
            expect(inventory.activeInvocation?.installationId).toBe(dev[0]?.id);
            expect(buildPathInstallationCleanupPlan({ inventory, services: [], keepService: false })).toEqual({
                preservedInstallations: [expect.objectContaining({
                    shimName: 'happier',
                    installation: expect.objectContaining({ id: dev[0]?.id, ring: 'dev' }),
                })],
                actions: [expect.objectContaining({
                    kind: 'uninstall-installation',
                    shimName: 'happier',
                    uninstallPlan: expect.objectContaining({
                        command: expect.objectContaining({ args: ['uninstall', '-g', '--prefix', prefix, '@happier-dev/cli'] }),
                    }),
                })],
            });
        } finally {
            await rm(home, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform === 'win32')('targets the duplicate npm prefix and leaves an unknown prefix for manual cleanup', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-path-cleanup-'));
        try {
            const kept = join(home, 'first');
            const duplicate = join(home, 'second prefix');
            const unbound = join(home, 'unbound');
            const prefixes = [kept, duplicate, unbound];
            const roots = prefixes.map((prefix) => join(prefix, ...(prefix === unbound ? [] : ['lib']), 'node_modules'));
            for (const [index, prefix] of prefixes.entries()) {
                const bin = join(prefix, 'bin');
                const packageDir = join(roots[index]!, '@happier-dev', 'cli');
                const entry = join(packageDir, 'happier.mjs');
                await mkdir(bin, { recursive: true });
                await mkdir(packageDir, { recursive: true });
                await writeFile(join(packageDir, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', version: '1.0.0' }));
                await writeFile(entry, '#!/usr/bin/env node\n', { mode: 0o755 });
                await symlink(entry, join(bin, 'happier'));
            }
            await writeFile(join(kept, 'bin', 'npm'), '#!/bin/sh\n', { mode: 0o755 });
            const inventory = await discoverHappierInstallations({
                processEnv: { PATH: prefixes.map((prefix) => join(prefix, 'bin')).join(delimiter), [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: home },
                invokedPath: join(duplicate, 'bin', 'happier'),
                invokerName: 'happier',
                commands: { run: ({ args }) => args[0] === 'prefix' ? kept : roots[0]! },
            });
            const plan = buildPathInstallationCleanupPlan({ inventory, services: [], keepService: false });
            expect(plan.preservedInstallations[0]?.installation.path).toBe(join(roots[0]!, '@happier-dev', 'cli'));
            expect(plan.actions).toEqual([
                expect.objectContaining({
                    kind: 'uninstall-installation',
                    uninstallPlan: expect.objectContaining({
                        command: expect.objectContaining({ args: ['uninstall', '-g', '--prefix', duplicate, '@happier-dev/cli'] }),
                    }),
                    previewCommand: expect.stringContaining(`--prefix '${duplicate}'`),
                }),
                expect.objectContaining({
                    kind: 'manual-installation-cleanup',
                    previewCommand: expect.stringContaining(join(unbound, 'bin', 'happier')),
                }),
            ]);
            const selectedInstallation = inventory.installations.find((entry) => entry.id === inventory.activeInvocation?.installationId) ?? null;
            expect(buildCliUninstallPlan({ selectedInstallation, services: [], keepService: true }))
                .toMatchObject({ kind: 'npm-global-installation', command: { args: ['uninstall', '-g', '--prefix', duplicate, '@happier-dev/cli'] } });
        } finally {
            await rm(home, { recursive: true, force: true });
        }
    });

    it('keeps the first on-path happier installation and plans direct uninstall for removable duplicates', () => {
        const inventory: HappierInstallationInventory = {
            get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
            activeInvocation: null,
            installations: [
                {
                    id: 'npmGlobal:/opt/homebrew/bin/happier',
                    source: 'npmGlobal',
                    components: ['happier-cli', 'happier-daemon'],
                    ring: 'stable',
                    version: '1.0.0',
                    path: '/opt/homebrew/bin/happier',
                    realPath: '/opt/homebrew/lib/node_modules/@happier-dev/cli/bin/happier.mjs',
                    shimName: 'happier',
                    onPath: true,
                    pathOrder: 0,
                    managedRoot: '/opt/homebrew',
                    packageManager: null,
                },
                {
                    id: 'npmGlobal:/opt/homebrew/lib/node_modules/@happier-dev/cli',
                    source: 'npmGlobal',
                    components: ['happier-cli', 'happier-daemon'],
                    ring: 'stable',
                    version: '1.0.0',
                    path: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
                    realPath: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
                    shimName: null,
                    onPath: false,
                    pathOrder: null,
                    managedRoot: '/opt/homebrew',
                    packageManager: {
                        kind: 'npmGlobal',
                        executablePath: '/opt/homebrew/bin/npm',
                        packageName: '@happier-dev/cli',
                    },
                },
                {
                    id: 'managed:stable:/Users/tester/.happier/cli/current',
                    source: 'firstPartyManaged',
                    components: ['happier-cli', 'happier-daemon'],
                    ring: 'stable',
                    version: '2.0.0',
                    path: '/Users/tester/.happier/cli/current',
                    realPath: '/Users/tester/.happier/cli/current',
                    shimName: 'happier',
                    onPath: true,
                    pathOrder: 1,
                    managedRoot: '/Users/tester/.happier/cli',
                    packageManager: null,
                },
            ],
        };

        const plan = buildPathInstallationCleanupPlan({
            inventory,
            services: [],
            keepService: false,
        });

        expect(plan.preservedInstallations).toEqual([
            expect.objectContaining({
                shimName: 'happier',
                installation: expect.objectContaining({
                    id: 'npmGlobal:/opt/homebrew/lib/node_modules/@happier-dev/cli',
                }),
            }),
        ]);
        expect(plan.actions).toEqual([
            expect.objectContaining({
                kind: 'uninstall-installation',
                shimName: 'happier',
                installation: expect.objectContaining({
                    id: 'managed:stable:/Users/tester/.happier/cli/current',
                }),
                previewCommand: 'uninstall Happier CLI at /Users/tester/.happier/cli/current',
            }),
        ]);
    });

    it('leaves different shim names alone and emits manual cleanup for unsupported duplicate sources', () => {
        const inventory: HappierInstallationInventory = {
            get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
            activeInvocation: null,
            installations: [
                {
                    id: 'pathBinary:/usr/local/bin/happier',
                    source: 'pathBinary',
                    components: ['happier-cli', 'happier-daemon'],
                    ring: 'stable',
                    version: '1.0.0',
                    path: '/usr/local/bin/happier',
                    realPath: '/usr/local/bin/happier',
                    shimName: 'happier',
                    onPath: true,
                    pathOrder: 0,
                    managedRoot: null,
                    packageManager: null,
                },
                {
                    id: 'fromSource:/Users/tester/repo/apps/cli/bin/happier.mjs',
                    source: 'fromSource',
                    components: ['happier-cli', 'happier-daemon'],
                    ring: 'stable',
                    version: '2.0.0-dev.1',
                    path: '/Users/tester/repo/apps/cli/bin/happier.mjs',
                    realPath: '/Users/tester/repo/apps/cli/bin/happier.mjs',
                    shimName: 'happier',
                    onPath: true,
                    pathOrder: 1,
                    managedRoot: null,
                    packageManager: null,
                },
                {
                    id: 'managed:publicdev:/Users/tester/.happier/cli-dev/current',
                    source: 'firstPartyManaged',
                    components: ['happier-cli', 'happier-daemon'],
                    ring: 'dev',
                    version: '3.0.0-dev.1',
                    path: '/Users/tester/.happier/cli-dev/current',
                    realPath: '/Users/tester/.happier/cli-dev/current',
                    shimName: 'hdev',
                    onPath: true,
                    pathOrder: 0,
                    managedRoot: '/Users/tester/.happier/cli-dev',
                    packageManager: null,
                },
            ],
        };
        const services: HappierService[] = [];

        const plan = buildPathInstallationCleanupPlan({
            inventory,
            services,
            keepService: false,
        });

        expect(plan.preservedInstallations).toEqual([
            expect.objectContaining({
                shimName: 'happier',
                installation: expect.objectContaining({ id: 'pathBinary:/usr/local/bin/happier' }),
            }),
        ]);
        expect(plan.actions).toEqual([
            expect.objectContaining({
                kind: 'manual-installation-cleanup',
                shimName: 'happier',
                installation: expect.objectContaining({
                    id: 'fromSource:/Users/tester/repo/apps/cli/bin/happier.mjs',
                }),
            }),
        ]);
    });
});
