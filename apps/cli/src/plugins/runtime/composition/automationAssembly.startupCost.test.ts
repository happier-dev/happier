import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PLUGIN_MANIFEST as MACHINE_SERVICES_MANIFEST } from '@happier-dev/plugins-machine-services';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import * as installation from '@/daemon/identity/currentMachineInstallation';
import { assembleAutomationRuntime } from './automationAssembly';

afterEach(() => vi.restoreAllMocks());

function createEventPluginTarget(pluginId: string) {
    const manifest = JSON.parse(
        JSON.stringify(MACHINE_SERVICES_MANIFEST).replaceAll('happier.machine.services', pluginId),
    ) as Record<string, unknown>;
    const admitted = ingestCanonicalPluginManifest(manifest, {
        manifestAuthority: 'bundled_first_party',
        sourceProvenance: 'registryCustodied',
    });
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    return {
        provenance: 'first_party' as const,
        source: { kind: 'bundled' as const },
        pluginId,
        manifestPath: `/virtual/${pluginId}/plugin.json`,
        daemonEntryPath: `/virtual/${pluginId}/daemon.js`,
        sourceSpec: { kind: 'package' as const, locator: pluginId, trustPolicy: 'local_trusted' as const, installPolicy: 'copy' as const },
        activationEvents: [],
        manifest: admitted.manifest,
    };
}

it('defers non-presence plugin stored-definition reads until demand while keeping owners registered and targeted refresh working', async () => {
    const servicesTarget = createEventPluginTarget('happier.machine.services');
    const telemetryTarget = createEventPluginTarget('happier.telemetry');
    const triageTarget = createEventPluginTarget('happier.triage');
    const targets = [servicesTarget, telemetryTarget, triageTarget];
    const keys = tweetnacl.sign.keyPair();

    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({
        machineId: 'observer',
        identity: {
            version: 1,
            installationId: 'installation',
            createdAt: 1,
            publicKey: encodeBase64(keys.publicKey, 'base64url'),
            privateKey: encodeBase64(keys.secretKey, 'base64url'),
        },
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => ({
        status: 200,
        data: String(url).endsWith('/v1/account/profile')
            ? { id: 'startup-owner' }
            : createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
    }));

    const readPluginIds: string[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (String(url).endsWith('/stored-definitions/read')) {
            const pluginId = (body as { caller?: { pluginId?: string } })?.caller?.pluginId ?? 'unknown';
            readPluginIds.push(pluginId);
            return {
                status: 200,
                data: {
                    kind: 'page',
                    revision: '1',
                    eventDeclarationRelease: {
                        release: { pluginId, version: '1.0.0' },
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    },
                    definitions: [],
                    nextCursor: null,
                },
            };
        }
        return { status: 200, data: {} };
    });

    const callerFor = (pluginId: string) => ({ pluginId, machineId: 'observer', materializationId: `mat-${pluginId}` });
    const assembly = assembleAutomationRuntime({
        credentials: { token: 'token', encryption: null },
        activationTargets: targets,
        activatedPluginIds: new Set(targets.map(t => t.pluginId)),
        resolveCurrentMaterialization: callerFor,
        readPluginOccurrenceId: pluginId => `occ-${pluginId}`,
        readPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'archive' }),
        resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
    });

    await assembly.refreshActivatedPlugin();

    // Every activated event plugin has its adopted owner registered immediately.
    for (const target of targets) {
        expect(assembly.resolveAdoptedDefinitionSet(callerFor(target.pluginId), `occ-${target.pluginId}`, { kind: 'checkpointedPull' })).not.toBeNull();
    }
    // Only native presence (happier.machine.services) eagerly reads stored definitions at startup.
    expect(readPluginIds).toEqual(['happier.machine.services']);

    // Broadcast invalidation does not wake dormant plugins that have never been demanded.
    readPluginIds.length = 0;
    assembly.invalidateSourceDefinitions();
    await assembly.refreshSourceDefinitions();
    expect(readPluginIds).toEqual(['happier.machine.services']);

    // Targeted invalidation refreshes the named plugin on demand.
    readPluginIds.length = 0;
    assembly.invalidateSourceDefinitions(['happier.telemetry']);
    await assembly.refreshSourceDefinitions(['happier.telemetry']);
    expect(readPluginIds).toEqual(['happier.telemetry']);
});
