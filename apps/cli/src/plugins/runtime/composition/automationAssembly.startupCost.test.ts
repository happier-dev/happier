import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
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

it('skips redundant native presence source-status/report when refreshSourceDefinitions observes an unchanged catalog', async () => {
    const servicesTarget = createEventPluginTarget('happier.machine.services');
    const pluginId = servicesTarget.pluginId;
    const caller = { pluginId, machineId: 'observer', materializationId: `mat-${pluginId}` };
    const keys = tweetnacl.sign.keyPair();
    const release = {
        release: { pluginId, version: '1.0.0' },
        archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
    };
    const definitionAt = (triggerRevision: number) => {
        const binding = {
            v: 1 as const,
            automationId: 'presence',
            triggerId: AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111'),
            triggerRevision,
            triggerKind: 'pluginEvent' as const,
            eventRef: { pluginId, localId: 'machine-offline' },
            sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05'),
        };
        return {
            automationId: binding.automationId,
            triggerId: binding.triggerId,
            triggerRevision: binding.triggerRevision,
            eventRef: binding.eventRef,
            sourceSelectorId: binding.sourceSelectorId,
            sourceContractVersion: 1,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
            payloadSchema: { type: 'object', additionalProperties: true },
            storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain',
                binding,
                definition: {
                    v: 1,
                    sourceInstanceId: 'presence-source',
                    sourceConfig: { v: 1, serverId: 'home', machineId: 'producer', afterRevision: 1 },
                    displayLabel: 'Producer',
                    filter: null,
                    maximumObservationAgeMs: null,
                },
            }),
        };
    };

    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({
        machineId: caller.machineId,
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

    let revision = '7';
    let statusReportCount = 0;
    let storedDefinitionReadCount = 0;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (String(url).endsWith('/source-status/report')) {
            statusReportCount += 1;
            return { status: 200, data: {} };
        }
        if (String(url).endsWith('/stored-definitions/read')) {
            storedDefinitionReadCount += 1;
            const knownRevision = (body as { input?: { knownRevision?: string } })?.input?.knownRevision;
            if (knownRevision === revision) {
                return {
                    status: 200,
                    data: {
                        kind: 'unchanged',
                        revision,
                        eventDeclarationRelease: release,
                    },
                };
            }
            return {
                status: 200,
                data: {
                    kind: 'page',
                    revision,
                    eventDeclarationRelease: release,
                    definitions: [definitionAt(revision === '7' ? 1 : 2)],
                    nextCursor: null,
                },
            };
        }
        return { status: 200, data: {} };
    });

    const assembly = assembleAutomationRuntime({
        credentials: { token: 'token', encryption: null },
        activationTargets: [servicesTarget],
        activatedPluginIds: new Set([pluginId]),
        resolveCurrentMaterialization: () => caller,
        readPluginOccurrenceId: () => 'occ-1',
        readPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'archive' }),
        resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
    });

    // Initial adoption reports observing status once.
    await assembly.refreshActivatedPlugin();
    expect(storedDefinitionReadCount).toBe(1);
    expect(statusReportCount).toBe(1);

    // Unchanged catalog refresh does not re-post identical zero-delta observing status.
    assembly.invalidateSourceDefinitions();
    await assembly.refreshSourceDefinitions();
    expect(storedDefinitionReadCount).toBe(2);
    expect(statusReportCount).toBe(1);

    // A changed trigger is adopted and reported. An unchanged one would not be: its last report still holds.
    revision = '8';
    assembly.invalidateSourceDefinitions();
    await assembly.refreshSourceDefinitions();
    expect(storedDefinitionReadCount).toBe(3);
    expect(statusReportCount).toBe(2);
});

it('reports native presence after a 2-pass reconcileCatalog returning unchanged and recovers after a failed startup report', async () => {
    const servicesTarget = createEventPluginTarget('happier.machine.services');
    const pluginId = servicesTarget.pluginId;
    const caller = { pluginId, machineId: 'observer', materializationId: `mat-${pluginId}` };
    const keys = tweetnacl.sign.keyPair();
    const release = {
        release: { pluginId, version: '1.0.0' },
        archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
    };
    const definitionAt = (triggerRevision: number) => {
        const binding = {
            v: 1 as const,
            automationId: 'presence',
            triggerId: AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111'),
            triggerRevision,
            triggerKind: 'pluginEvent' as const,
            eventRef: { pluginId, localId: 'machine-offline' },
            sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05'),
        };
        return {
            automationId: binding.automationId,
            triggerId: binding.triggerId,
            triggerRevision: binding.triggerRevision,
            eventRef: binding.eventRef,
            sourceSelectorId: binding.sourceSelectorId,
            sourceContractVersion: 1,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
            payloadSchema: { type: 'object', additionalProperties: true },
            storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain',
                binding,
                definition: {
                    v: 1,
                    sourceInstanceId: 'presence-source',
                    sourceConfig: { v: 1, serverId: 'home', machineId: 'producer', afterRevision: 1 },
                    displayLabel: 'Producer',
                    filter: null,
                    maximumObservationAgeMs: null,
                },
            }),
        };
    };

    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({
        machineId: caller.machineId,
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

    let revision = '7';
    let failFirstStatusReport = true;
    let statusReportAttempts = 0;
    let statusReportSuccesses = 0;
    let triggerMidRefreshInvalidation = false;
    let assembly!: ReturnType<typeof assembleAutomationRuntime>;

    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (String(url).endsWith('/source-status/report')) {
            statusReportAttempts += 1;
            if (failFirstStatusReport) {
                failFirstStatusReport = false;
                throw new Error('transient_status_report_failure');
            }
            statusReportSuccesses += 1;
            return { status: 200, data: {} };
        }
        if (String(url).endsWith('/stored-definitions/read')) {
            const knownRevision = (body as { input?: { knownRevision?: string } })?.input?.knownRevision;
            if (triggerMidRefreshInvalidation) {
                triggerMidRefreshInvalidation = false;
                // Deliver a push while pass 1 is in flight so reconcileCatalog runs pass 2
                // and returns { kind: 'unchanged', revision: '8' } after adopting '8' on pass 1.
                assembly.invalidateSourceDefinitions();
            }
            if (knownRevision === revision) {
                return {
                    status: 200,
                    data: { kind: 'unchanged', revision, eventDeclarationRelease: release },
                };
            }
            return {
                status: 200,
                data: { kind: 'page', revision, eventDeclarationRelease: release, definitions: [definitionAt(revision === '7' ? 1 : 2)], nextCursor: null },
            };
        }
        return { status: 200, data: {} };
    });

    assembly = assembleAutomationRuntime({
        credentials: { token: 'token', encryption: null },
        activationTargets: [servicesTarget],
        activatedPluginIds: new Set([pluginId]),
        resolveCurrentMaterialization: () => caller,
        readPluginOccurrenceId: () => 'occ-1',
        readPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'archive' }),
        resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
    });

    // Case 1: Startup adopts rev '7' but its initial source-status/report fails.
    await expect(assembly.refreshActivatedPlugin()).rejects.toThrow('transient_status_report_failure');
    expect(statusReportAttempts).toBe(1);
    expect(statusReportSuccesses).toBe(0);

    // Next refresh observes 'unchanged' at rev '7' and MUST recover the unreported revision.
    assembly.invalidateSourceDefinitions();
    await assembly.refreshSourceDefinitions();
    expect(statusReportSuccesses).toBe(1);

    // Subsequent 'unchanged' refresh at already-reported rev '7' emits 0 extra POSTs.
    assembly.invalidateSourceDefinitions();
    await assembly.refreshSourceDefinitions();
    expect(statusReportSuccesses).toBe(1);

    // Case 2: In-flight push forces 2-pass reconcileCatalog (pass 1 adopts rev '8', pass 2 returns 'unchanged').
    // Must report observing status for rev '8' once, then skip subsequent 'unchanged' refreshes at '8'.
    revision = '8';
    triggerMidRefreshInvalidation = true;
    assembly.invalidateSourceDefinitions();
    await assembly.refreshSourceDefinitions();
    expect(statusReportSuccesses).toBe(2);

    assembly.invalidateSourceDefinitions();
    await assembly.refreshSourceDefinitions();
    expect(statusReportSuccesses).toBe(2);
});

it('defers eager startup stored-definitions read until declaration transport is ready and awaits beforeReadStoredDefinitions before reading', async () => {
    const servicesTarget = createEventPluginTarget('happier.machine.services');
    const pluginId = servicesTarget.pluginId;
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

    let transportReady = false;
    let declarationClaimed = false;
    const events: string[] = [];
    let readCount = 0;

    vi.spyOn(axios, 'post').mockImplementation(async (url) => {
        if (String(url).endsWith('/stored-definitions/read')) {
            readCount += 1;
            events.push(`read:${declarationClaimed ? 'claimed' : 'unclaimed'}`);
            if (!declarationClaimed) {
                throw Object.assign(new Error('409'), {
                    isAxiosError: true,
                    response: { status: 409, data: { error: 'caller_materialization_not_current' } },
                });
            }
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

    const caller = { pluginId, machineId: 'observer', materializationId: `mat-${pluginId}` };
    const assembly = assembleAutomationRuntime({
        credentials: { token: 'token', encryption: null },
        activationTargets: [servicesTarget],
        activatedPluginIds: new Set([pluginId]),
        resolveCurrentMaterialization: () => caller,
        readPluginOccurrenceId: () => 'occ-1',
        readPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'archive' }),
        resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
        isEagerStartupReadReady: () => transportReady,
        beforeReadStoredDefinitions: async (targetPluginId) => {
            events.push(`claim:${targetPluginId}`);
            declarationClaimed = true;
        },
    });

    // Cold boot before machine availability / declaration transport is ready:
    // registers the owner immediately with 0 premature stored-definitions/read calls.
    await assembly.refreshActivatedPlugin();
    expect(assembly.resolveAdoptedDefinitionSet(caller, 'occ-1', { kind: 'checkpointedPull' })).not.toBeNull();
    expect(readCount).toBe(0);

    // Once declaration transport is ready, refreshSourceDefinitions awaits beforeReadStoredDefinitions
    // BEFORE issuing stored-definitions/read, yielding 0 409s and 1 clean 200.
    transportReady = true;
    await assembly.refreshSourceDefinitions();
    expect(readCount).toBe(1);
    expect(events).toEqual([`claim:${pluginId}`, 'read:claimed']);
});
