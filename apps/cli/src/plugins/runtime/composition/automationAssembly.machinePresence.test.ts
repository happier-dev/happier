import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { Client } from '@/mcp/sdk/client';
import { buildSep3415EventSourceInstanceIdV1, McpSep3415AutomationEventSourceConfigV1Schema } from '@happier-dev/protocol/mcp/protocol2026V1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { declareMachineMcpEvents } from '@/mcp/events/declaredMachineMcpEvents';
import { buildMcpEventContributionLocalId } from '@/mcp/events/projectMcpEventsToAutomationCatalog';
import type { Sep3415CheckpointStore, Sep3415ClientTransport } from '@/mcp/events/sep3415EventObserver';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-machine-services';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import * as installation from '@/daemon/identity/currentMachineInstallation';
import { assembleAutomationRuntime } from './automationAssembly';

afterEach(() => vi.restoreAllMocks());

it.each(['status report', 'admission'] as const)('preserves native %s refusal after adoption and reconnect without replacing occurrence history', async consumer => {
    const admitted = ingestCanonicalPluginManifest(PLUGIN_MANIFEST, {
        manifestAuthority: 'bundled_first_party', sourceProvenance: 'registryCustodied',
    });
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    const pluginId = admitted.manifest.id;
    const caller = { pluginId, machineId: 'observer', materializationId: 'services' };
    const keys = tweetnacl.sign.keyPair();
    // The local installation adapter and Home HTTP are the only boundaries
    // replaced. Definition adoption, custody, signing and Action dispatch stay real.
    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({ machineId: caller.machineId,
        identity: { version: 1, installationId: 'installation', createdAt: 1,
            publicKey: encodeBase64(keys.publicKey, 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') } });
    let admissionAccountModeChanged = false;
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
        data: String(url).endsWith('/v1/account/profile') ? { id: 'presence-owner' }
            : createAccountEncryptionCurrentnessFixture({ mode: admissionAccountModeChanged ? 'e2ee' : 'plain' }) }));
    const binding = { v: 1 as const, automationId: 'presence', triggerId: AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111'),
        triggerRevision: 1, triggerKind: 'pluginEvent' as const, eventRef: { pluginId, localId: 'machine-offline' },
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05') };
    const definition = { automationId: binding.automationId, triggerId: binding.triggerId,
        triggerRevision: binding.triggerRevision, eventRef: binding.eventRef, sourceSelectorId: binding.sourceSelectorId,
        sourceContractVersion: 1, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
        payloadSchema: { type: 'object', additionalProperties: true },
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
            definition: { v: 1, sourceInstanceId: 'presence-source', sourceConfig: { v: 1, serverId: 'home', machineId: 'producer', afterRevision: 1 },
                displayLabel: 'Producer', filter: null, maximumObservationAgeMs: null } }) };
    let catalogReads = 0;
    let catalogRevision = 7;
    const reports: unknown[] = [];
    const admissions: unknown[] = [];
    let presenceRevision = 1;
    let loseInstallationAfterCatalog = false;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (String(url).endsWith('/source-status/report')) {
            reports.push(body);
            return { status: 200, data: {} };
        }
        if (String(url).endsWith('/events/admit')) {
            admissions.push(body);
            return { status: 200, data: { results: [{ kind: 'admitted', runId: 'presence-run', checkpointSafe: true }],
                continuation: { kind: 'ready', accountCurrentness: { mode: 'plain', version: 0, contentKeyFingerprint: null } } } };
        }
        catalogReads++;
        if (loseInstallationAfterCatalog) vi.mocked(installation.readCurrentMachineInstallation).mockResolvedValue(null);
        return { status: 200, data: { kind: 'page', revision: String(catalogRevision),
            eventDeclarationRelease: { release: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}` },
            definitions: [definition], nextCursor: null } };
    });
    const assemble = () => assembleAutomationRuntime({ credentials: { token: 'token', encryption: null },
        readNativePresence: async () => ({ kind: 'present', machineId: 'producer', transitions: null,
            occurrences: [{ v: 1, serverId: 'home', machineId: 'producer', transition: 'offline',
                revision: presenceRevision, occurredAt: 1, definitions: [{ automationId: binding.automationId,
                    triggerId: binding.triggerId, triggerRevision: binding.triggerRevision, sourceSelectorId: binding.sourceSelectorId }] }] }),
        activationTargets: [{ provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
            manifestPath: '/virtual/services/plugin.json', daemonEntryPath: '/virtual/services/daemon.js',
            sourceSpec: { kind: 'package', locator: '@happier-dev/plugins-machine-services', trustPolicy: 'local_trusted', installPolicy: 'copy' },
            activationEvents: [], manifest: admitted.manifest }],
        activatedPluginIds: new Set([pluginId]), resolveCurrentMaterialization: () => caller,
        readPluginOccurrenceId: () => 'occurrence',
        readPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'generation', installSource: 'archive' }),
        resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
        revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
    });
    const assembly = assemble();
    await assembly.refreshActivatedPlugin();
    const expected = { input: { kind: 'source', automationId: binding.automationId, triggerId: binding.triggerId,
        triggerRevision: binding.triggerRevision, eventRef: binding.eventRef, sourceSelectorId: binding.sourceSelectorId,
        state: 'observing', code: 'none', nextRetryAt: null, observedDelta: 0, admittedDelta: 0, skippedDelta: 0 } };
    expect(reports).toEqual([expect.objectContaining(expected)]);
    expect(reports[0]).not.toHaveProperty('input.lastObservedAt');
    expect(reports[0]).not.toHaveProperty('input.lastDispositionAt');
    const readsBeforeFact = catalogReads;
    await assembly.admitMachinePresenceOccurrences([]);
    expect(catalogReads).toBe(readsBeforeFact);
    // A changed catalog retains the same source status. E3 suppresses its acknowledged zero-delta report.
    catalogRevision += 1;
    assembly.invalidateSourceDefinitions();
    await assembly.refreshSourceDefinitions();
    expect(reports).toEqual([expect.objectContaining(expected)]);
    await assembly.replayMachinePresence();
    expect(admissions).toEqual([]);
    presenceRevision = 2;
    await assembly.replayMachinePresence();
    expect(admissions).toHaveLength(1);
    // A restarted owner adopts the existing definition after the producer's
    // offline transition. Recovery must not wait for another invalidation.
    await assemble().refreshActivatedPlugin();
    expect(admissions).toHaveLength(2);
    // Status publication needs the installation proof. Admission must retain
    // the Account mode that opened the adopted definition. Each genuine
    // boundary refusal passes through its real E3 consumer unchanged.
    const failureCode = consumer === 'status report' ? 'automation_event_publisher_proof_unavailable'
        : 'automation_event_host_evidence_unavailable';
    const expectedFailure = { ok: false, code: failureCode, errorCode: failureCode, error: failureCode };
    if (consumer === 'status report') {
        loseInstallationAfterCatalog = true;
        await expect(assemble().refreshActivatedPlugin()).rejects.toMatchObject(expectedFailure);
    } else {
        admissionAccountModeChanged = true;
        await expect(assembly.admitMachinePresenceOccurrences([{ v: 1, serverId: 'home', machineId: 'producer',
            transition: 'offline', revision: 3, occurredAt: 3, definitions: [{ automationId: binding.automationId,
                triggerId: binding.triggerId, triggerRevision: binding.triggerRevision,
                sourceSelectorId: binding.sourceSelectorId }] }])).rejects.toMatchObject(expectedFailure);
    }
    expect(admissions).toHaveLength(2);
});

it.each([true, false, 'any-machine'] as const)('uses Home-authenticated Account identity for native presence (%s)', async (hasOwner) => {
    const admitted = ingestCanonicalPluginManifest(PLUGIN_MANIFEST, {
        manifestAuthority: 'bundled_first_party', sourceProvenance: 'registryCustodied',
    });
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    const pluginId = admitted.manifest.id;
    const caller = { pluginId, machineId: 'observer', materializationId: 'services' };
    const keys = tweetnacl.sign.keyPair();
    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({ machineId: caller.machineId,
        identity: { version: 1, installationId: 'installation', createdAt: 1,
            publicKey: encodeBase64(keys.publicKey, 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') } });
    const jwt = `header.${Buffer.from(JSON.stringify({ sub: 'unverified-hint' })).toString('base64url')}.signature`;
    const getSpy = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (String(url).endsWith('/v1/account/profile')) return { status: 200, data: { id: 'presence-owner' } };
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    });
    const binding = { v: 1 as const, automationId: 'presence', triggerId: AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111'),
        triggerRevision: 1, triggerKind: 'pluginEvent' as const, eventRef: { pluginId, localId: 'machine-offline' },
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05') };
    const definition = { automationId: binding.automationId, triggerId: binding.triggerId,
        triggerRevision: binding.triggerRevision, eventRef: binding.eventRef, sourceSelectorId: binding.sourceSelectorId,
        sourceContractVersion: 1, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
        payloadSchema: { type: 'object', additionalProperties: true },
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
            definition: { v: 1, sourceInstanceId: 'presence-source', sourceConfig: hasOwner === 'any-machine' ? { v: 1 } : { v: 1, serverId: 'home', machineId: 'producer', afterRevision: 1 },
                displayLabel: 'Producer', filter: null, maximumObservationAgeMs: null } }) };
    const admissions: unknown[] = [];
    const reports: unknown[] = [];
    let admissionUnavailable = hasOwner === 'any-machine';
    let reportUnavailable = false;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (String(url).endsWith('/source-status/report')) {
            reports.push(body);
            if (reportUnavailable) throw new Error('Status report HTTP unavailable');
            return { status: 200, data: {} };
        }
        if (String(url).endsWith('/events/admit')) {
            admissions.push(body);
            if (admissionUnavailable) throw new Error('Admission HTTP unavailable');
            return { status: 200, data: { results: [{ kind: 'admitted', runId: 'presence-run', checkpointSafe: true }],
                continuation: { kind: 'ready', accountCurrentness: { mode: 'plain', version: 0, contentKeyFingerprint: null } } } };
        }
        return { status: 200, data: { kind: 'page', revision: '7',
            eventDeclarationRelease: { release: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}` },
            definitions: [definition], nextCursor: null } };
    });
    const assembly = assembleAutomationRuntime({
        credentials: { token: jwt, encryption: null },
        ...(hasOwner ? { resolveAccountId: async () => 'presence-owner' } : {}),
        readNativePresence: async () => ({ kind: 'present', machineId: 'producer', transitions: null,
            occurrences: [{ v: 1, serverId: 'home', machineId: 'producer', transition: 'offline',
                revision: 2, occurredAt: 1, definitions: [{ automationId: binding.automationId,
                    triggerId: binding.triggerId, triggerRevision: binding.triggerRevision, sourceSelectorId: binding.sourceSelectorId }] }] }),
        activationTargets: [{ provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
            manifestPath: '/virtual/services/plugin.json', daemonEntryPath: '/virtual/services/daemon.js',
            sourceSpec: { kind: 'package', locator: '@happier-dev/plugins-machine-services', trustPolicy: 'local_trusted', installPolicy: 'copy' },
            activationEvents: [], manifest: admitted.manifest }],
        activatedPluginIds: new Set([pluginId]), resolveCurrentMaterialization: () => caller,
        readPluginOccurrenceId: () => 'occurrence',
        readPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'generation', installSource: 'archive' }),
        resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
        revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
    });
    await assembly.refreshActivatedPlugin();
    if (hasOwner === 'any-machine') {
        expect(admissions).toHaveLength(0);
        const observe = (...revisions: number[]) => assembly.admitMachinePresenceOccurrences(revisions.map(revision => ({ v: 1, serverId: 'home',
            machineId: 'new-producer', transition: 'offline', revision, occurredAt: revision,
            definitions: [{ automationId: binding.automationId, triggerId: binding.triggerId, triggerRevision: binding.triggerRevision,
                sourceSelectorId: binding.sourceSelectorId }] })));
        await observe(2);
        expect(admissions).toHaveLength(1);
        expect(reports.at(-1)).toMatchObject({ input: { triggerId: binding.triggerId,
            state: 'attention', code: 'admissionUnavailable' } });
        admissionUnavailable = false;
        await observe(4);
        expect(admissions).toHaveLength(2);
        expect(reports.at(-1)).toMatchObject({ input: { triggerId: binding.triggerId,
            state: 'observing', code: 'none' } });
        expect(reports).toHaveLength(3);
        reportUnavailable = true;
        await observe(6, 8);
        expect(admissions).toHaveLength(4);
        expect(reports).toHaveLength(5);
        return;
    }
    expect(admissions).toHaveLength(1);
    // The Home offers this trigger for every Machine: only the private definition names the chosen one.
    const observe = (machineId: string, revision: number) => assembly.admitMachinePresenceOccurrences([{ v: 1, serverId: 'home', machineId,
        transition: 'offline', revision, occurredAt: revision, definitions: [{ automationId: binding.automationId, triggerId: binding.triggerId,
            triggerRevision: binding.triggerRevision, sourceSelectorId: binding.sourceSelectorId }] }]);
    await observe('another-machine', 3);
    await observe('producer', 1);
    expect(admissions).toHaveLength(1);
    await observe('producer', 3);
    expect(admissions).toHaveLength(2);
    const profileCalls = getSpy.mock.calls.filter(([url]) => String(url).endsWith('/v1/account/profile'));
    expect(profileCalls.length > 0).toBe(!hasOwner);
});

it.each([
    ['poll', 'ready'], ['push', 'ready'], ['poll', 'peer'], ['poll', 'position'], ['push', 'position'],
    ['push', 'assignment'], ['push', 'controller'], ['push', 'capacity'],
] as const)('preserves the MCP %s startup outcome (%s) and replays an event the Workflow could not accept', async (delivery, startup) => {
    const sourceConfig = McpSep3415AutomationEventSourceConfigV1Schema.parse({ serverId: 'mcp-srv', eventName: 'issue.created' });
    const declared = declareMachineMcpEvents({
        sources: [{ id: sourceConfig.serverId, title: 'MCP Issues', descriptors: [{ name: sourceConfig.eventName, delivery: [delivery] }] }],
        cliRoot: '/virtual/mcp-events', version: '1.0.0', readHistoryGapTransport: () => null,
        acknowledgeHistoryGap: async () => { throw new Error('No history gap expected'); },
    });
    if (!declared) throw new Error('MCP Event declaration refused');
    const pluginId = declared.module.manifest.id;
    const caller = { pluginId, machineId: 'observer', materializationId: 'services' };
    const keys = tweetnacl.sign.keyPair();
    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({ machineId: caller.machineId,
        identity: { version: 1, installationId: 'installation', createdAt: 1,
            publicKey: encodeBase64(keys.publicKey, 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') } });
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
        data: String(url).endsWith('/v1/account/profile') ? { id: 'presence-owner' }
            : createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) }));
    const triggerId = AutomationTriggerIdSchema.parse('22222222-2222-4222-8222-222222222222');
    const binding = { v: 1 as const, automationId: 'mcp-auto', triggerId,
        triggerRevision: 1, triggerKind: 'pluginEvent' as const, eventRef: { pluginId, localId: buildMcpEventContributionLocalId(sourceConfig.serverId, sourceConfig.eventName) },
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05') };
    const declaration = declared.module.manifest.contributes.events?.find(event => event.id === binding.eventRef.localId);
    if (!declaration || declaration.kind !== 'event' || !declaration.payloadSchema) throw new Error('Missing canonical MCP Event payload schema');
    const definition = { automationId: binding.automationId, triggerId: binding.triggerId,
        triggerRevision: binding.triggerRevision, eventRef: binding.eventRef, sourceSelectorId: binding.sourceSelectorId,
        sourceContractVersion: 1, observationTransport: { kind: delivery === 'poll' ? 'checkpointedPull' : 'socket', watcherMaterializationRef: caller },
        payloadSchema: declaration.payloadSchema,
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
            definition: { v: 1, sourceInstanceId: buildSep3415EventSourceInstanceIdV1(sourceConfig), sourceConfig: StrictJsonValueSchema.parse(sourceConfig),
                displayLabel: 'MCP Issue', filter: null, maximumObservationAgeMs: null } }) };
    let admitCalls = 0;
    const checkpointsAtAdmission: Array<Array<string | null>> = [];
    let transientUnavailable = true;
    const reports: Array<{ input: { state: string; code: string } }> = [];
    let connections = 0;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (String(url).endsWith('/source-status/report')) { reports.push(body as (typeof reports)[number]); return { status: 200, data: {} }; }
        if (String(url).endsWith('/events/admit')) {
            admitCalls += 1;
            checkpointsAtAdmission.push([...cursors.values()]);
            if (delivery === 'poll') transientUnavailable = admitCalls === 1;
            return {
                status: 200,
                data: {
                    results: transientUnavailable
                        ? [{ kind: 'blocked', reason: startup === 'assignment' ? 'noEnabledAssignment'
                            : startup === 'controller' ? 'controller_unavailable'
                                : startup === 'capacity' ? 'capacity' : 'temporarilyUnavailable', checkpointSafe: false }]
                        : [{ kind: 'admitted', runId: 'mcp-run-1', checkpointSafe: true }],
                    continuation: { kind: 'ready', accountCurrentness: { mode: 'plain', version: 0, contentKeyFingerprint: null } },
                },
            };
        }
        return { status: 200, data: { kind: 'page', revision: '9',
            eventDeclarationRelease: { release: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}` },
            definitions: [definition], nextCursor: null } };
    });
    const cursors = new Map<string, string | null>();
    let pollCalls = 0;
    const pollCursors: Array<string | null | undefined> = [];
    const streamCursors: Array<string | null | undefined> = [];
    const transport = {
        openEventStream: async (params, handlers) => {
            streamCursors.push(params.cursor);
            if (streamCursors.length === 1) await handlers.onActive?.({ cursor: 'cur-0' });
            else transientUnavailable = false;
            // The peer replays from the cursor it is asked for and keeps this stream open.
            void handlers.onEvent({ eventId: 'evt-transient-1', name: 'issue.created', timestamp: '2026-12-09T21:00:00.000Z',
                data: { id: 1 }, cursor: 'cur-1' });
            return { close() {} };
        },
        listEvents: async () => ({ events: [] }),
        pollEvents: async ({ cursor }) => {
            pollCursors.push(cursor);
            pollCalls += 1;
            if (pollCalls === 1) {
                return {
                    events: [{
                        eventId: 'evt-transient-1',
                        name: 'issue.created',
                        timestamp: '2026-12-09T21:00:00.000Z',
                        data: { id: 1 },
                        cursor: 'cur-1',
                    }],
                    cursor: 'cur-1',
                    hasMore: false,
                    nextPollMs: 10,
                };
            }
            if (pollCalls === 2 && cursor !== 'cur-1') {
                return {
                    events: [{
                        eventId: 'evt-transient-1',
                        name: 'issue.created',
                        timestamp: '2026-12-09T21:00:00.000Z',
                        data: { id: 1 },
                        cursor: 'cur-1',
                    }],
                    cursor: 'cur-1',
                    hasMore: false,
                    nextPollMs: 60_000,
                };
            }
            return { events: [], cursor: 'cur-1', hasMore: false, nextPollMs: 60_000 };
        },
    } satisfies Sep3415ClientTransport;
    const transports = new Map<string, Sep3415ClientTransport>();
    let positionAvailable = startup !== 'position';
    const initialCursor = startup === 'position' ? 'cur-saved' : null;
    const checkpointStore = {
        loadCursor: async (subId) => {
            if (!positionAvailable) throw new Error('checkpoint_store_read_failed');
            return cursors.get(subId) ?? initialCursor;
        },
        saveCursor: async (subId, cursor) => { cursors.set(subId, cursor); },
    } satisfies Sep3415CheckpointStore;
    const assembly = assembleAutomationRuntime({
        credentials: { token: 'token', encryption: null },
        activationTargets: declared.contributes.activationTargets ?? [],
        activatedPluginIds: new Set([pluginId]), resolveCurrentMaterialization: () => caller,
        readPluginOccurrenceId: () => 'occurrence',
        readPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'generation', installSource: 'archive' }),
        resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
        revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
        // Only the MCP network transport and checkpoint persistence are replaced.
        // Declaration, adopted definitions, demand, admission and cursor decisions stay real.
        mcpEventDemand: {
            connectServer: async () => {
                connections += 1;
                if (startup === 'peer' && connections === 1) throw new Error('connection refused');
                return { client: new Client({ name: 'event14-mcp-boundary', version: '1.0.0' }), transport, close: async () => {} };
            },
            registerTransport: (serverId, connected) => {
                transports.set(serverId, connected);
                return () => { transports.delete(serverId); };
            },
            bindCheckpointStore: () => checkpointStore,
        },
        mcpEvents: {
            resolveTransport: serverId => transports.get(serverId) ?? null,
            checkpointStore,
        },
    });
    try {
        await assembly.refreshActivatedPlugin();
        if (startup === 'position') {
            await vi.waitFor(() => expect(reports[0]?.input).toMatchObject({
                state: 'backingOff', code: 'admissionUnavailable',
            }));
            expect(connections).toBe(0);
            positionAvailable = true;
        }
        if (startup === 'peer') {
            // The trigger says that nothing watches yet, until the next attempt connects.
            await vi.waitFor(() => expect(reports.map(({ input }) => [input.state, input.code]))
                .toEqual([['attention', 'mcp_event_source_unavailable']]));
            await vi.waitFor(() => expect(reports.some(({ input }) => input.state === 'observing' && input.code === 'none')).toBe(true),
                { timeout: 5_000 });
            expect(connections).toBe(2);
        }

        // Home sees the event twice and neither admission starts with its cursor saved.
        await vi.waitFor(() => {
            expect(admitCalls).toBe(2);
            expect([...cursors.values()]).toEqual(['cur-1']);
        }, { timeout: 5_000 });
        if (delivery === 'push') {
            expect(checkpointsAtAdmission).toEqual([['cur-0'], ['cur-0']]);
            expect(streamCursors).toEqual([initialCursor, 'cur-0']);
        } else {
            expect(checkpointsAtAdmission).toEqual([[], []]);
            // A saved cursor lets the peer replay. Without one, retry the retained page
            // before polling the peer again from the newly saved cursor.
            await vi.waitFor(() => expect(pollCursors).toEqual([initialCursor, initialCursor ?? 'cur-1']));
        }
    } finally {
        await assembly.disposeMcpEventObserver();
    }
});
