import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { HealthCheckTransitionV1Schema, type HealthCheckSourceConfigV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { MachineServiceRowV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';
import { projectCommittedHealthTransition } from '../../../../packages/plugins/machine-services/src/healthSavedTransitions';
import { createConfiguredHealthCheckNotices } from './deploymentServiceHealthNotices';
import { createArtifactOwnerRecipientFixture, createPlainAccountArtifactHttpBoundary, readArtifactMutationKind, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { ArtifactCreateHttpResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { z } from 'zod/mini';
import { AutomationEventSourceDefinitionV1Schema, AutomationEventAdmitInputV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { PushNotificationClient } from '@/api/pushNotifications';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

afterEach(() => {
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
});

it('keeps Domain probe and certificate conditions independent and recovers only the matching condition', async () => {
    const f = createPlainAccountArtifactHttpBoundary();
    const environment = createDeploymentEnvironmentDetailV1();
    environment.environment.protection = 'production';
    const targetLinkId = environment.environment.runtimeTargetLinkId!;
    const subject = { kind: 'environment' as const, environmentId: environment.environment.id };
    const caller = { pluginId: 'happier.machine.services', machineId: environment.environment.controllerMachineId!, materializationId: 'installed' };
    const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject, checks: [
        { checkId: 'http', kind: { pluginId: caller.pluginId, localId: 'http' },
            binding: { kind: 'domain', domainId: 'domain', targetLinkId, condition: 'domain_probe_failed' },
            config: { domainId: 'domain' }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 },
        { checkId: 'certificate', kind: { pluginId: caller.pluginId, localId: 'certificate' },
            binding: { kind: 'domain', domainId: 'domain', targetLinkId, condition: 'certificate_renewal_failed' },
            config: { domainId: 'domain' }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 },
    ] };
    const definition = AutomationEventSourceDefinitionV1Schema.parse({ observationOnly: { kind: 'observationOnly' },
        automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'health', triggerRevision: 1,
        sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
        filter: null, maximumObservationAgeMs: null, eventRef: { pluginId: caller.pluginId, localId: 'health-status' },
        sourceConfig, sourceInstanceId: 'saved-domain', observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller } });
    const consume = async (checkId: string, status: 'down' | 'degraded' | 'up', time: number) => createConfiguredHealthCheckNotices({
        credentials: f.credentials, serverId: environment.environment.serverId, serverHttpBaseUrl: 'https://domain-notices.test',
        machineId: caller.machineId, readService: async () => null, readEnvironment: async () => environment,
    })({ caller, actionCaller: { kind: 'plugin', pluginId: caller.pluginId, materialization: caller },
        definition, admitted: true, signal: new AbortController().signal,
        observation: AutomationEventAdmitInputV1Schema.parse({ eventRef: definition.eventRef, occurrenceId: `${checkId}-${time}`,
            occurredAt: time, observationReceivedAt: time, definitions: [{ automationId: definition.automationId,
                triggerId: definition.triggerId, triggerRevision: definition.triggerRevision, sourceSelectorId: definition.sourceSelectorId }],
            payload: projectCommittedHealthTransition(definition.sourceInstanceId, subject, { checkId, ordinal: time,
                receivedAt: time, result: { status, observedAt: time, evidence: { v: 1, items: [
                    { source: { kind: 'alert', label: checkId }, author: { kind: 'process' }, text: status },
                ] } } }) }) });
    expect(await consume('http', 'down', 100)).toMatchObject({ kind: 'consumed', changed: true });
    expect(await consume('certificate', 'degraded', 200)).toMatchObject({ kind: 'consumed', changed: true });
    expect(await consume('http', 'up', 300)).toMatchObject({ kind: 'consumed', changed: true });
    expect(await consume('http', 'up', 400)).toMatchObject({ kind: 'consumed', changed: false });
    const headers = [...f.rows.values()].map(row => decodePlainArtifactStoredContent(String(row.header)));
    expect(headers).toHaveLength(2);
    expect(headers).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'update', healthPhase: 'recovered', source: expect.objectContaining({ subject: {
            kind: 'domain', environmentId: subject.environmentId, targetLinkId, domainId: 'domain', condition: 'domain_probe_failed' } }) }),
        expect.objectContaining({ type: 'blocked', healthPhase: 'open', title: expect.stringMatching(/degraded/i), source: expect.objectContaining({ subject: {
            kind: 'domain', environmentId: subject.environmentId, targetLinkId, domainId: 'domain', condition: 'certificate_renewal_failed' } }) }),
    ]));
});

it('commits one configured-check condition, keeps equal failures silent, and recovers it once after reload', async () => {
    const f = createPlainAccountArtifactHttpBoundary();
    const caller = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
    const subject = { kind: 'machineService' as const, machineId: 'subject-machine', serviceId: 'nginx' };
    const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject, checks: [{ checkId: 'public-http',
        kind: { pluginId: caller.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
        config: { endpoint: 'https://secret-path.test/private', expectStatus: 200 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 2 }] };
    const definition = AutomationEventSourceDefinitionV1Schema.parse({ observationOnly: { kind: 'observationOnly' },
        automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'health', triggerRevision: 1,
        sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
        filter: null, maximumObservationAgeMs: null, eventRef: { pluginId: caller.pluginId, localId: 'health-status' },
        sourceConfig, sourceInstanceId: 'saved-health', observationTransport: {
            kind: 'checkpointedPull', watcherMaterializationRef: caller } });
    const service = MachineServiceRowV1Schema.parse({ serviceId: subject.serviceId, name: 'Web server', authority: 'machine',
        lifecyclePurpose: 'infrastructure', generation: null, state: 'running',
        watchId: 'watch', watchRevision: '1', capabilities: { start: false, stop: false, restart: false, logs: true, accounting: false } });
    let available = true;
    const host = { credentials: f.credentials, serverId: 'home', serverHttpBaseUrl: 'https://health-notices.test', machineId: caller.machineId,
        // These ports are exact remote Action transports; C1 encoding, dedupe,
        // retention and Account Artifact HTTP beneath the consumer stay real.
        readService: async () => available ? service : null,
        readEnvironment: async () => { throw new Error('Watched checks must not read deployment content'); } };
    const observation = (transition: 'failed' | 'recovered', observedAt: number) => AutomationEventAdmitInputV1Schema.parse({
        eventRef: definition.eventRef, occurrenceId: `${transition}-${observedAt}`, occurredAt: observedAt, observationReceivedAt: observedAt,
        definitions: [{ automationId: definition.automationId, triggerId: definition.triggerId, triggerRevision: definition.triggerRevision,
            sourceSelectorId: definition.sourceSelectorId }], payload: HealthCheckTransitionV1Schema.parse({ sourceInstanceId: definition.sourceInstanceId,
            subject, checkId: 'public-http', transition, observedAt }) });
    const consume = (transition: 'failed' | 'recovered', time: number) => createConfiguredHealthCheckNotices(host)({
        caller, actionCaller: { kind: 'plugin', pluginId: caller.pluginId, materialization: caller },
        definition, admitted: true, observation: observation(transition, time), signal: new AbortController().signal });
    expect(await consume('failed', 100)).toMatchObject({ kind: 'consumed', changed: true });
    expect(f.rows.size).toBe(1);
    expect(decodePlainArtifactStoredContent(String([...f.rows.values()][0]!.header)))
        .toMatchObject({ healthPhase: 'open', body: 'The check failed.' });
    expect(f.writes).toHaveBeenCalledTimes(1);
    expect(await consume('failed', 200)).toMatchObject({ kind: 'consumed', changed: false });
    expect(f.writes).toHaveBeenCalledTimes(1);
    available = false;
    await expect(consume('recovered', 300)).rejects.toMatchObject({ code: 'health_check_subject_unavailable' });
    expect(f.writes).toHaveBeenCalledTimes(1);
    available = true;
    expect(await consume('recovered', 400)).toMatchObject({ kind: 'consumed', changed: true });
    expect(await consume('recovered', 500)).toMatchObject({ kind: 'consumed', changed: false });
    expect(f.rows.size).toBe(1);
    expect(f.writes).toHaveBeenCalledTimes(2);
    const storedHeader = [...f.rows.values()][0]!.header;
    if (typeof storedHeader !== 'string') throw new Error('Artifact header must use its encoded HTTP carrier');
    const header = decodePlainArtifactStoredContent(storedHeader);
    expect(header).toMatchObject({ healthPhase: 'recovered', body: 'The check recovered.', source: { kind: 'host', topic: 'service_health',
        subject: { kind: 'healthCheck', subject, checkId: 'public-http' } }, page: { page: 'machine_service',
        machine: { serverId: 'home', machineId: subject.machineId }, service: { kind: 'adopted', watchId: 'watch' } } });
    expect(JSON.stringify(header)).not.toContain('secret-path');
});

it.each([
    { name: 'Checkout API', title: 'Web server: Checkout API needs attention' },
    { name: undefined, title: 'Web server: check needs attention' },
])('names a check in the inbox by its own name, never by its id ($title)', async ({ name, title }) => {
    const f = createPlainAccountArtifactHttpBoundary();
    const subject = { kind: 'machineService' as const, machineId: 'machine-1', serviceId: 'web' };
    const caller = { machineId: 'observer-1', pluginId: 'happier.machine.services', materializationId: 'm1' };
    const sourceConfig = { v: 1, subject, checks: [{ checkId: 'http', ...(name ? { name } : {}),
        kind: { pluginId: caller.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
        config: { endpoint: 'https://shop.example/health', expectStatus: 200 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }] };
    const definition = AutomationEventSourceDefinitionV1Schema.parse({ observationOnly: { kind: 'observationOnly' },
        automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'health', triggerRevision: 1,
        sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
        filter: null, maximumObservationAgeMs: null, eventRef: { pluginId: caller.pluginId, localId: 'health-status' },
        sourceConfig, sourceInstanceId: 'saved-health', observationTransport: {
            kind: 'checkpointedPull', watcherMaterializationRef: caller } });
    const service = MachineServiceRowV1Schema.parse({ serviceId: subject.serviceId, name: 'Web server', authority: 'machine',
        lifecyclePurpose: 'infrastructure', generation: null, state: 'running',
        watchId: 'watch', watchRevision: '1', capabilities: { start: false, stop: false, restart: false, logs: true, accounting: false } });
    const host = { credentials: f.credentials, serverId: 'home', serverHttpBaseUrl: 'https://health-notices.test', machineId: caller.machineId,
        readService: async () => service,
        readEnvironment: async () => { throw new Error('Watched checks must not read deployment content'); } };
    const observation = AutomationEventAdmitInputV1Schema.parse({
        eventRef: definition.eventRef, occurrenceId: 'failed-100', occurredAt: 100, observationReceivedAt: 100,
        definitions: [{ automationId: definition.automationId, triggerId: definition.triggerId, triggerRevision: definition.triggerRevision,
            sourceSelectorId: definition.sourceSelectorId }], payload: HealthCheckTransitionV1Schema.parse({ sourceInstanceId: definition.sourceInstanceId,
            subject, checkId: 'http', transition: 'failed', observedAt: 100 }) });
    await createConfiguredHealthCheckNotices(host)({
        caller, actionCaller: { kind: 'plugin', pluginId: caller.pluginId, materialization: caller },
        definition, admitted: true, observation, signal: new AbortController().signal });
    const storedHeader = [...f.rows.values()][0]!.header;
    if (typeof storedHeader !== 'string') throw new Error('Expected encoded header');
    expect(decodePlainArtifactStoredContent(storedHeader)).toMatchObject({ title });
});

it.each([
    { vantage: 'outside', disclosure: /checked from outside/i },
    { vantage: 'sameMachine', disclosure: /checked from the server itself, not from outside\./i },
] as const)('delivers the committed $vantage from the saved observer after replay', async ({ vantage, disclosure }) => {
    const f = createPlainAccountArtifactHttpBoundary();
    const environment = createDeploymentEnvironmentDetailV1();
    environment.environment.protection = 'production';
    environment.environment.controllerMachineId = 'environment-controller';
    const caller = { pluginId: 'happier.machine.services', machineId: 'saved-observer', materializationId: 'installed' };
    const subject = { kind: 'machineService' as const, machineId: vantage === 'sameMachine' ? caller.machineId : 'service-machine',
        serviceId: 'instance/web' };
    const serviceIdentity = { kind: 'deployment' as const, machineId: subject.machineId, serviceId: subject.serviceId,
        environmentId: environment.environment.id, environmentInstanceId: 'instance', composeService: 'web' };
    const service = MachineServiceRowV1Schema.parse({ serviceId: subject.serviceId, name: 'Web server', authority: 'project',
        lifecyclePurpose: 'deployment', generation: 'running-generation', state: 'running', environmentId: serviceIdentity.environmentId,
        deployment: { deploymentId: 'deployment', installationId: 'service-installation', service: serviceIdentity },
        capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false } });
    const channelId = 'configured-health-push';
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({
        attentionDeliveryPolicyV1: { v: 1, events: { service_health: { previewBehavior: 'include_preview' } } },
    }), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(f.credentials),
        notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: [
            NotificationChannelRecordV1Schema.parse({ v: 1, id: channelId, kind: 'expo_push', topics: { machines: true },
                requestIncludeMessageText: true }),
        ] } });
    const push = vi.spyOn(PushNotificationClient.prototype, 'sendToAllDevicesAsync').mockResolvedValue(true);
    const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject,
        checks: [{ checkId: 'http', kind: { pluginId: caller.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
            config: { endpoint: 'https://service.test/health', expectStatus: 200 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }],
        alerts: { channels: [{ channelId }], phases: ['open', 'recovered'] } };
    const definition = AutomationEventSourceDefinitionV1Schema.parse({ observationOnly: { kind: 'observationOnly' },
        automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'health', triggerRevision: 1,
        sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
        filter: null, maximumObservationAgeMs: null, eventRef: { pluginId: caller.pluginId, localId: 'health-status' },
        sourceConfig, sourceInstanceId: 'saved-deployed-service',
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller } });
    const consume = createConfiguredHealthCheckNotices({ credentials: f.credentials, serverId: environment.environment.serverId,
        serverHttpBaseUrl: 'https://deployed-service-notices.test', machineId: caller.machineId,
        readService: async () => service, readEnvironment: async () => environment,
    });
    async function consumeAndReplay(transition: 'failed' | 'recovered', observedAt: number) {
        const observation = AutomationEventAdmitInputV1Schema.parse({ eventRef: definition.eventRef,
            occurrenceId: `${transition}-${observedAt}`, occurredAt: observedAt, observationReceivedAt: observedAt,
            definitions: [{ automationId: definition.automationId, triggerId: definition.triggerId,
                triggerRevision: definition.triggerRevision, sourceSelectorId: definition.sourceSelectorId }],
            payload: { sourceInstanceId: definition.sourceInstanceId, subject, checkId: 'http', transition, observedAt, vantage } });
        const committed = { caller, actionCaller: { kind: 'plugin' as const, pluginId: caller.pluginId, materialization: caller },
            definition, admitted: true, observation, signal: new AbortController().signal };
        expect(await consume(committed)).toMatchObject({ kind: 'consumed', changed: true });
        expect(await consume(committed)).toMatchObject({ kind: 'consumed', changed: false });
        expect(f.rows.size).toBe(1);
        const header = [...f.rows.values()][0]!.header;
        if (typeof header !== 'string') throw new Error('Expected encoded header');
        return decodePlainArtifactStoredContent(header);
    }
    const failure = await consumeAndReplay('failed', 100);
    expect(failure).toMatchObject({ type: 'blocked', healthPhase: 'open', body: expect.stringMatching(disclosure),
        page: { page: 'machine_service', machine: { machineId: subject.machineId }, service: serviceIdentity } });
    const recovery = await consumeAndReplay('recovered', 200);
    expect(recovery).toMatchObject({ type: 'update', healthPhase: 'recovered', body: expect.stringMatching(disclosure) });
    expect(push.mock.calls.map(([, body]) => body)).toEqual([failure, recovery].map(notice => Reflect.get(notice as object, 'body')));
    const remoteMachineReads = vi.mocked(axios.get).mock.calls.map(([url]) => new URL(url).pathname)
        .filter(path => path.startsWith('/v1/machines/'));
    expect(remoteMachineReads).toEqual([]);
});

it('writes configured health-check notices for a PQ E2EE Account using host.serverId without relying on activeServerId', async () => {
    const homeId = 'srv_588f8050e840';
    const accountId = 'owner';
    const accountSecret = new Uint8Array(32).fill(11);
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const recipient = await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret });
    const rows = new Map<string, Record<string, unknown>>();
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const pathname = new URL(url).pathname;
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (pathname === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
            return { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: 'aemk1_signing',
                contentKeyFingerprint: 'aemk1_content', signedXWingRecipient: recipient.signedXWingRecipient,
                recipientEd25519Pk: recipient.recipientEd25519Pk } };
        }
        if (pathname === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
        const row = rows.get(pathname.split('/')[3]!);
        return { status: row ? 200 : 404, data: row ?? {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, value) => {
        const mutation = readCarrierMutation(value);
        const id = typeof mutation.id === 'string' ? mutation.id : new URL(url).pathname.split('/').at(-1)!;
        const previous = rows.get(id);
        const version = Number(previous?.bodyVersion ?? 0) + 1;
        const kind = readArtifactMutationKind(value, mutation);
        rows.set(id, { ...previous, ...mutation, id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
            kind: kind.kind ?? previous?.kind ?? null, kindHint: kind.kind === null ? previous?.kindHint ?? null : kind.kindHint,
            encryptionMode: 'e2ee', headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version });
        const artifact = z.object(ArtifactCreateHttpResponseV1Schema.shape).parse({ ...rows.get(id), created: true });
        return { status: 200, data: { ...artifact, success: true } };
    });
    const caller = { pluginId: 'happier.machine.services', machineId: 'observer-nl3', materializationId: 'installed' };
    const subject = { kind: 'machineService' as const, machineId: 'subject-nl1', serviceId: 'nginx' };
    const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject, checks: [{ checkId: 'http',
        kind: { pluginId: caller.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
        config: { endpoint: 'http://127.0.0.1:80' }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }] };
    const definition = AutomationEventSourceDefinitionV1Schema.parse({ observationOnly: { kind: 'observationOnly' },
        automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'health', triggerRevision: 1,
        sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
        filter: null, maximumObservationAgeMs: null, eventRef: { pluginId: caller.pluginId, localId: 'health-status' },
        sourceConfig, sourceInstanceId: 'saved-health-pq',
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller } });
    const service = MachineServiceRowV1Schema.parse({ serviceId: subject.serviceId, name: 'nginx', authority: 'machine',
        lifecyclePurpose: 'infrastructure', generation: null, state: 'stopped', watchId: 'watch-nginx', watchRevision: '1',
        capabilities: { start: false, stop: false, restart: false, logs: true, accounting: false } });
    const result = await createConfiguredHealthCheckNotices({
        credentials: { token, encryption: { type: 'legacy', secret: accountSecret } },
        serverId: homeId, serverHttpBaseUrl: 'https://health-notices.test', machineId: caller.machineId,
        readService: async () => service,
        readEnvironment: async () => { throw new Error('Watched checks must not read deployment content'); },
    })({
        caller, actionCaller: { kind: 'plugin', pluginId: caller.pluginId, materialization: caller },
        definition, admitted: true, signal: new AbortController().signal,
        observation: AutomationEventAdmitInputV1Schema.parse({
            eventRef: definition.eventRef, occurrenceId: 'failed-100', occurredAt: 100, observationReceivedAt: 100,
            definitions: [{ automationId: definition.automationId, triggerId: definition.triggerId,
                triggerRevision: definition.triggerRevision, sourceSelectorId: definition.sourceSelectorId }],
            payload: HealthCheckTransitionV1Schema.parse({ sourceInstanceId: definition.sourceInstanceId,
                subject, checkId: 'http', transition: 'failed', observedAt: 100, vantage: 'outside' }),
        }),
    });
    expect(result).toMatchObject({ kind: 'consumed', changed: true });
    expect(rows.size).toBe(1);
});
