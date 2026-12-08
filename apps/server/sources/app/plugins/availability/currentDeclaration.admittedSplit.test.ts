import { describe, expect, it, vi } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';

import { createReleaseLessDeclarationV1, resolveCurrentPluginDeclarationTx, type CurrentPluginDeclarationV1 } from './currentDeclaration';

describe('resolveCurrentPluginDeclarationTx with admittedDeclaration on schemaVersion 4 split releaseLessDeclaration', () => {
    const manifest = PluginManifestV2Schema.parse({
        schemaVersion: 2,
        id: 'happier.deploy.railway',
        version: '0.0.0',
        displayName: 'Railway',
        engines: { happier: '>=0.3.0' },
        contributes: {
            actions: [
                {
                    id: 'target-options-read',
                    title: 'Read Railway target options',
                    description: 'Read Railway target options',
                    readOnly: true,
                    dangerLevel: 'safe',
                    scopes: ['machine'],
                    surfaces: ['cli'],
                    execution: { target: 'daemon' },
                    inputSchema: { type: 'object', properties: {} },
                },
            ],
        },
    });
    const digest = createReleaseLessDeclarationV1(manifest).manifestDigestSha256;
    const admittedDeclaration: CurrentPluginDeclarationV1 = {
        manifest,
        declarationDigestSha256: digest,
    };

    const splitStub = {
        schemaVersion: 4,
        machines: [
            {
                machineId: 'machine-1',
                machineInstallationId: 'inst-1',
                declaration: {
                    manifestDigestSha256: digest,
                    manifest: {
                        schemaVersion: 2,
                        id: 'happier.deploy.railway',
                        version: '0.0.0',
                        displayName: 'Railway',
                        engines: { happier: '>=0.3.0' },
                        contributes: {},
                    },
                },
            },
        ],
    };

    const makeTx = (intent: Record<string, unknown> | null) => ({
        accountPluginIntent: {
            findMany: vi.fn(async () => (intent ? [intent] : [])),
        },
        accountPluginRelease: {
            findMany: vi.fn(async () => []),
        },
        accountPluginDeclarationBody: {
            findMany: vi.fn(async () => []),
        },
    });

    it('reuses admittedDeclaration when schemaVersion 4 split stub matches identity without re-reading body (Cut 83 #253)', async () => {
        const intent = {
            pluginId: 'happier.deploy.railway',
            enabled: true,
            desiredVersion: null,
            releaseLessDeclaration: splitStub,
        };
        const tx = makeTx(intent);
        const resolved = await resolveCurrentPluginDeclarationTx({
            tx: tx as never,
            accountId: 'acc-1',
            pluginId: 'happier.deploy.railway',
            version: '0.0.0',
            machineId: 'machine-1',
            machineInstallationId: 'inst-1',
            admittedDeclaration,
            prefetchedIntents: new Map([['happier.deploy.railway', intent as never]]),
        });
        expect(resolved).toBe(admittedDeclaration);
        expect(resolved?.manifest.contributes.actions).toHaveLength(1);
        expect(tx.accountPluginDeclarationBody.findMany).not.toHaveBeenCalled();
    });

    it('fails closed when digest mismatches, plugin is disabled, or machine mismatches', async () => {
        const disabledIntent = {
            pluginId: 'happier.deploy.railway',
            enabled: false,
            desiredVersion: null,
            releaseLessDeclaration: splitStub,
        };
        expect(await resolveCurrentPluginDeclarationTx({
            tx: makeTx(disabledIntent) as never,
            accountId: 'acc-1',
            pluginId: 'happier.deploy.railway',
            version: '0.0.0',
            machineId: 'machine-1',
            machineInstallationId: 'inst-1',
            admittedDeclaration,
            prefetchedIntents: new Map([['happier.deploy.railway', disabledIntent as never]]),
        })).toBeNull();

        const enabledIntent = {
            pluginId: 'happier.deploy.railway',
            enabled: true,
            desiredVersion: null,
            releaseLessDeclaration: splitStub,
        };
        expect(await resolveCurrentPluginDeclarationTx({
            tx: makeTx(enabledIntent) as never,
            accountId: 'acc-1',
            pluginId: 'happier.deploy.railway',
            version: '0.0.0',
            machineId: 'machine-1',
            machineInstallationId: 'inst-1',
            admittedDeclaration: {
                manifest,
                declarationDigestSha256: `sha256:${'0'.repeat(64)}`,
            },
            prefetchedIntents: new Map([['happier.deploy.railway', enabledIntent as never]]),
        })).toBeNull();

        expect(await resolveCurrentPluginDeclarationTx({
            tx: makeTx(enabledIntent) as never,
            accountId: 'acc-1',
            pluginId: 'happier.deploy.railway',
            version: '0.0.0',
            machineId: 'other-machine',
            machineInstallationId: 'other-inst',
            admittedDeclaration,
            prefetchedIntents: new Map([['happier.deploy.railway', enabledIntent as never]]),
        })).toBeNull();
    });
});
