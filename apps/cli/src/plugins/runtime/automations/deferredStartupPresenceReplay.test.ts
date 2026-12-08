import { afterEach, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { setTimeout as pause } from 'node:timers/promises';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-machine-services';
import { configuration, reloadConfiguration } from '@/configuration';
import * as persistence from '@/persistence';
import type { StoredCredentials } from '@/persistence';
import * as installation from '@/daemon/identity/currentMachineInstallation';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    reloadConfiguration();
});

async function waitFor(check: () => boolean, label: string, timeoutMs = 30_000) {
    const deadline = performance.now() + timeoutMs;
    while (!check()) {
        if (performance.now() >= deadline) throw new Error(`Timed out waiting for: ${label}`);
        await pause(10);
    }
}

it('replays machine presence after deferred eager startup automation refresh in claimReleaseLessDeclarations', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'w12l-item4-presence-'));
    const pluginId = PLUGIN_MANIFEST.id;
    const credentials = { token: 'deferred-presence-account', encryption: null } satisfies StoredCredentials;
    const machineId = 'observer-machine';
    const keys = tweetnacl.sign.keyPair();

    const binding = {
        v: 1 as const,
        automationId: 'presence-auto-1',
        triggerId: AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111'),
        triggerRevision: 1,
        triggerKind: 'pluginEvent' as const,
        eventRef: { pluginId, localId: 'machine-offline' },
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05'),
    };

    let storedDefinitionReads = 0;
    const admittedEvents: unknown[] = [];
    const seenRequests: string[] = [];
    let serverId = 'default';

    const server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            const rawBody = Buffer.concat(chunks).toString('utf8');
            const body = rawBody ? JSON.parse(rawBody) : undefined;
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            seenRequests.push(`${req.method} ${url.pathname}`);
            res.setHeader('Content-Type', 'application/json');

            if (url.pathname === '/v1/account/profile') {
                res.end(JSON.stringify({ id: 'presence-owner' }));
                return;
            }
            if (url.pathname === '/v2/account/settings') {
                res.end(JSON.stringify({ content: { t: 'plain', v: {} }, version: 1 }));
                return;
            }
            if (url.pathname === '/v1/account/encryption/currentness') {
                res.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({ mode: 'plain' })));
                return;
            }
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
                res.end(JSON.stringify(FeaturesResponseSchema.parse({
                    features: { automations: { enabled: true }, workflows: { enabled: true } },
                    capabilities: {},
                })));
                return;
            }
            if (url.pathname === '/v1/machines/producer/presence') {
                res.end(JSON.stringify({
                    kind: 'present',
                    machineId: 'producer',
                    transitions: null,
                    occurrences: [{
                        v: 1,
                        serverId,
                        machineId: 'producer',
                        transition: 'offline',
                        revision: 2,
                        occurredAt: 1,
                        definitions: [{
                            automationId: binding.automationId,
                            triggerId: binding.triggerId,
                            triggerRevision: binding.triggerRevision,
                            sourceSelectorId: binding.sourceSelectorId,
                        }],
                    }],
                }));
                return;
            }
            if (url.pathname.endsWith('/stored-definitions/read')) {
                storedDefinitionReads += 1;
                const materializationId = body?.caller?.materialization?.materializationId ?? body?.caller?.materializationId ?? 'mat';
                const definition = {
                    automationId: binding.automationId,
                    triggerId: binding.triggerId,
                    triggerRevision: binding.triggerRevision,
                    eventRef: binding.eventRef,
                    sourceSelectorId: binding.sourceSelectorId,
                    sourceContractVersion: 1,
                    observationTransport: {
                        kind: 'checkpointedPull',
                        watcherMaterializationRef: {
                            pluginId,
                            machineId,
                            materializationId,
                        },
                    },
                    payloadSchema: { type: 'object', additionalProperties: true },
                    storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: 'plain',
                        binding,
                        definition: {
                            v: 1,
                            sourceInstanceId: 'presence-source',
                            sourceConfig: { v: 1, serverId, machineId: 'producer', afterRevision: 1 },
                            displayLabel: 'Producer',
                            filter: null,
                            maximumObservationAgeMs: null,
                        },
                    }),
                };
                res.end(JSON.stringify({
                    kind: 'page',
                    revision: '7',
                    eventDeclarationRelease: {
                        release: { pluginId, version: PLUGIN_MANIFEST.version },
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    },
                    definitions: [definition],
                    nextCursor: null,
                }));
                return;
            }
            if (url.pathname.endsWith('/source-status/report')) {
                res.end(JSON.stringify({}));
                return;
            }
            if (url.pathname.endsWith('/events/admit')) {
                admittedEvents.push(body);
                res.end(JSON.stringify({
                    results: [{ kind: 'admitted', runId: 'presence-run-1', checkpointSafe: true }],
                    continuation: { kind: 'ready', accountCurrentness: { mode: 'plain', version: 0, contentKeyFingerprint: null } },
                }));
                return;
            }
            const avail = absentAccountPluginAvailabilityHttpResponse(url.toString(), body);
            if (avail) {
                res.statusCode = avail.status;
                res.end(JSON.stringify(avail.data));
                return;
            }
            res.end(JSON.stringify({}));
        });
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const home = `http://127.0.0.1:${port}`;
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_SERVER_URL', home);
    vi.stubEnv('HAPPIER_WEBAPP_URL', home);
    reloadConfiguration();
    serverId = configuration.activeServerId;

    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({
        machineId,
        identity: {
            version: 1,
            installationId: 'installation-1',
            createdAt: 1,
            publicKey: encodeBase64(keys.publicKey, 'base64url'),
            privateKey: encodeBase64(keys.secretKey, 'base64url'),
        },
    });

    const fixture = await createAdmittedPluginRuntimeFixture({
        runtimeOptions: {
            pluginIds: [pluginId],
            credentials,
            declarationPublication: {},
            resolveCurrentMachineId: () => machineId,
            resolveAuthenticatedAccountId: async () => 'presence-owner',
            accountStorageDependencies: {
                readCredentials: async () => credentials,
                isCurrentAccount: () => true,
                resolveAccountScopeKey: () => 'deferred-presence-account-scope',
                resolveBaseUrl: () => home,
                http: {
                    get: async () => ({ status: 200, data: {} }),
                    post: async () => ({ status: 200, data: {} }),
                },
            },
        },
    });

    try {
        // Cold boot: machine-services plugin was activated before claimReleaseLessDeclarations(),
        // so isEagerStartupReadReady() returned false and set deferredEagerStartupAutomationRefresh = true.
        expect(storedDefinitionReads).toBe(0);
        expect(admittedEvents).toHaveLength(0);

        // Now claimReleaseLessDeclarations() runs the deferred refresh AND must replay machine presence.
        await fixture.registry.claimReleaseLessDeclarations();
        await waitFor(() => storedDefinitionReads >= 1, `deferred refreshSourceDefinitions (seen=${JSON.stringify(seenRequests)})`);
        await waitFor(() => admittedEvents.length >= 1, `replayed machine presence admission (seen=${JSON.stringify(seenRequests)})`);
        expect(admittedEvents).toHaveLength(1);
    } finally {
        await fixture.dispose();
        server.close();
        await rm(directory, { recursive: true, force: true });
    }
}, 45_000);
