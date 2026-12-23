import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import fastify from 'fastify';
import { expect, it, onTestFinished } from 'vitest';
import { accountSettingsParse, decodePlainArtifactStoredContent, FeaturesResponseSchema, normalizeActionsSettingsV1 } from '@happier-dev/protocol';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { isApprovalArtifactKindV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { reloadConfiguration } from '@/configuration';
import { updateSettings, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import '@/daemon/connectedServices/purposeBindings/createRequesterConnectedAccountPurposeBindingRuntime';
import { createRetainedAccountExecutionRuntime } from '@/plugins/runtime/accountExecutionRuntime';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { DESIGN_ACTION_IDS } from '../../../../packages/plugins/design/src/actions/designActionIds';
import { PLUGIN_MANIFEST } from '../../../../packages/plugins/design/src/manifest';
import { configuration } from '@/configuration';
import { createHappierMcpServer } from './createHappierMcpServer';

const tokenFor = (subject: string) => `e30.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.signature`;

// The in-Session Agent's Design save reaches the Artifact upload through an
// unsigned plugin parent: it has no signed ingress authorization of its own.
it.each([true, false])('answers an Agent Session Design save through Artifact approval (daemon holds the waiter: %s)', async daemonHolds => {
  const projectRoot = join(import.meta.dirname, '../../../../packages/plugins/design');
  const happyHomeDir = await mkdtemp(join(projectRoot, '.design-upload-session-'));
  const home = fastify();
  const homeId = 'srv_design_upload_home';
  const requester = 'upload-requester';
  const sessionId = 'design-upload-session';
  const credentials: StoredCredentials = { token: tokenFor(requester), credentialProvenance: 'stored_session', encryption: null };
  const actionId = formatQualifiedPluginActionId({ pluginId: PLUGIN_MANIFEST.id, localId: DESIGN_ACTION_IDS.create });
  // Only the Design Action itself is waived; the Artifact write keeps its default Ask.
  const settings = { actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }) };
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID']);
  env.patch({ HAPPIER_HOME_DIR: happyHomeDir, HAPPIER_ACTIVE_SERVER_ID: homeId });
  reloadConfiguration();
  onTestFinished(async () => {
    env.restore();
    reloadConfiguration();
    resetActiveAccountSettingsSnapshotForTests();
    await home.close();
    await rm(happyHomeDir, { recursive: true, force: true });
  });

  const features = registerAccountHomeHttp(home, { accountId: requester, serverId: homeId, settings });
  home.get('/v1/features', async () => features);
  home.get('/v1/features/authenticated', async () => features);
  home.get('/v1/kv/:key', async (_request, reply) => reply.code(404).send({ error: 'not_found' }));
  const release = await registerAuthoredAccountActionRelease(home, requester, { primary: {
    manifest: PLUGIN_MANIFEST, projectRoot, entryPath: join(projectRoot, 'src/manifest.ts'),
    artifactId: 'account-runtime', activateExport: 'activateAccount', manifestExport: null,
  } });
  home.get(`/v1/account/plugin-storage/${encodeURIComponent(release.pluginId)}`, async () => ({ status: 'absent' }));
  const approvalOpened = Promise.withResolvers<void>();
  const created: string[] = [];
  home.addHook('preHandler', async request => {
    if (request.method !== 'POST' || request.url.split('?')[0] !== '/v1/artifacts') return;
    const header = (request.body as { header?: string } | undefined)?.header;
    const content = header === undefined ? null : decodePlainArtifactStoredContent(header) as { kind?: string } | null;
    created.push(content?.kind ?? 'unclassified');
    if (content?.kind !== undefined && isApprovalArtifactKindV1(content.kind)) approvalOpened.resolve();
  });
  const homeUrl = await home.listen({ host: '127.0.0.1', port: 0 });
  await updateSettings(value => ({ ...value, activeServerId: homeId, servers: { [homeId]: { id: homeId,
    name: 'Session fixture Home', serverUrl: homeUrl, webappUrl: homeUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
    homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId,
      canonicalServerUrl: homeUrl, revision: 1, endpoints: [{ kind: 'https', url: homeUrl }] },
  } } }));
  await writeStoredCredentialsForServerId(homeId, credentials);

  const abort = new AbortController();
  await runWithServerHttpBaseUrl(homeUrl, () => bootstrapAccountSettingsContext({
    credentials, refresh: 'force', allowCacheFallback: false, honorAccountSettingsModeEnv: false, signal: abort.signal,
  }));
  const retained = createRetainedAccountExecutionRuntime(() => ({ happyHomeDir, accountExecution: {
    credentials, serverUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, isCurrent: () => !abort.signal.aborted,
  } }));
  onTestFinished(async () => { abort.abort(); await retained.dispose(); });
  const accountRuntime = await runWithServerHttpBaseUrl(homeUrl, () => retained.read());
  const attribution = ActionRequestAttributionV1Schema.parse({ requestRef: 'design-upload-input',
    requester: { serverId: homeId, accountId: requester }, persona: { serverId: homeId, sessionId }, origin: null });
  const client = Object.assign(createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata(), overrides: {
    getServerBinding: () => ({ serverId: homeId, serverUrl: homeUrl }),
    getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse(features) }),
  } }), { getActiveTurnAdmissionWitness: () => ({ turnId: 'design-upload-turn', inputId: 'design-upload-input', userMessageSeq: 1,
    userMessageSeqs: [1], signal: abort.signal, actionRequestAttributionV1: attribution, agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
  }) });
  const runtime = createHappierMcpServer(client, { credentials, accountSettings: accountSettingsParse(settings),
    toolExecutionSignal: abort.signal, pluginRuntimeRegistryLease: { registry: accountRuntime.registry, source: 'ephemeral',
      durableRevision: -1, release: async () => {}, accountRuntime: retained },
  });
  onTestFinished(() => runtime.mcp.close());

  // Set after the runtime is built, as only the Design call asks which process this is. The daemon is the one process that can receive the Approve; a Session running plugins in its own process cannot.
  const processRole = configuration as { isDaemonProcess: boolean };
  const previousRole = processRole.isDaemonProcess;
  processRole.isDaemonProcess = daemonHolds;
  onTestFinished(() => { processRole.isDaemonProcess = previousRole; });
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>').toString('base64');
  const outcome = runWithServerHttpBaseUrl(homeUrl, () => runtime.executeTool({ toolName: 'action_execute', args: {
    actionId, input: { title: 'Agent upload', images: [{ label: 'Logo', mime: 'image/svg+xml', svgMode: 'keep-original', data: svg }] },
  } })).then(result => ({ result }));
  if (!daemonHolds) {
    // Nothing can end a wait here, so the Agent hears the typed refusal at once.
    expect(await outcome).toMatchObject({ result: { ok: false, errorCode: 'design_artifact_approval_required' } });
    return;
  }
  const first = await Promise.race([approvalOpened.promise.then(() => 'approval' as const), outcome]);
  expect(first, JSON.stringify({ created, first })).toBe('approval');
  // The Ask holds the Agent's call. A deferred Ask would end it at once as design_artifact_approval_required.
  const held = await Promise.race([outcome, new Promise<'pending'>(resolve => setTimeout(() => resolve('pending'), 2_000))]);
  expect(held).toBe('pending');
  abort.abort();
}, 120_000);
