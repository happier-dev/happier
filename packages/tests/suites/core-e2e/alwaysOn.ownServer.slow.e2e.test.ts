// @happier-test-required-tools docker
import { chromium, expect as browserExpect } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';

import { MACHINE_PROVISIONER_CLOUD_SSH_USER } from '@happier-dev/plugin-sdk/machine-provisioners';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectAutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openSessionDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { ManagedGetOutputV1Schema, managedMachineActionEndpointPathV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_PRESET_RECIPIENT_CENSUS_PATH_V1, ManagedMachinePresetRecipientCensusResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { requireOwnAccountSealRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { homeDomainActionTransportV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { hostedServerProviders } from '../../../../apps/server/sources/app/workers/hostedServerProviderWeb.testkit';
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';
import { startDockerServers } from '../../src/testkit/dockerServers';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { startHttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { startUiWeb } from '../../src/testkit/process/uiWeb';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { gotoDomContentLoadedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { fetchMessagesPage, fetchSessionsV2, fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';
import { createEphemeralTlsServerFixture } from '../../src/testkit/tls/ephemeralTlsServerFixture.mjs';

type Run = Readonly<{ id: string; state: string; triggerId?: string | null; dueAt?: number; startedAt?: number | null; finishedAt?: number | null; producedSessionId?: string | null; claimedByMachineId?: string | null; errorCode?: string | null }>;

let scratch: Awaited<ReturnType<typeof createTempDirHandle>>;
let servers: Awaited<ReturnType<typeof startDockerServers>>;
let server: Awaited<ReturnType<typeof startServerLight>>;
let ingress: Awaited<ReturnType<typeof startHttpRequestRecordingProxy>>;
const token = 'hetzner_stand_in';
const cleanups: Array<() => unknown> = [];
async function startHome(defaultMode: 'plain' | 'e2ee') {
  scratch = await createTempDirHandle({ prefix: 'own-server-' });
  cleanups.push(() => scratch.cleanup());
  servers = await startDockerServers(join(scratch.path, 'servers'), token);
  cleanups.push(() => servers.dispose());
  const tls = await createEphemeralTlsServerFixture({ additionalIpAddresses: [servers.homeHost] });
  cleanups.push(() => tls.cleanup());
  const port = await reserveAvailablePort();
  ingress = await startHttpRequestRecordingProxy({ targetBaseUrl: `http://127.0.0.1:${port}`, listenHost: servers.homeHost,
    tls: { key: await readFile(tls.privateKeyPath), cert: await readFile(tls.leafCertificatePath) },
    captureResponseBody: entry => defaultMode === 'e2ee' && (entry.statusCode ?? 0) >= 400 });
  cleanups.push(() => ingress.stop());
  server = await startServerLight({ testDir: scratch.path, dbProvider: 'sqlite', port, extraEnv: {
    HAPPIER_CANONICAL_SERVER_URL: ingress.baseUrl, HAPPIER_PUBLIC_SERVER_URL: ingress.baseUrl,
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: defaultMode,
    HAPPIER_SERVER_STORAGE_KEYRING: JSON.stringify({ active: { id: 'journey', secret: randomBytes(32).toString('base64url') }, previous: [] }),
    ...await servers.env(tls.caCertificatePath, ingress.baseUrl),
  } });
  cleanups.push(() => server.stop());
}
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 120_000);

function homeCalls(personToken: string) {
  return async <T>(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}): Promise<T> => {
    const response = await fetch(server.baseUrl + path, { method, headers: { authorization: `Bearer ${personToken}`, ...headers,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data: unknown = await response.json();
    const refusal = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : '';
    expect(response.status, `${method} ${path} ${refusal}`).toBe(200);
    return data as T;
  };
}

it('makes a plain Account\'s own server on schedule, and uses it again after it was off, with no device of theirs on', async () => {
  await startHome('plain');
  const person = await createTestAuth(server.baseUrl, { allowPlain: true });
  const accountId = readAccountIdFromToken(person.token)!;
  const call = homeCalls(person.token);
  const { homeConnectionDescriptor } = await call<{ homeConnectionDescriptor: { homeServerIdentityId: string } }>('/v1/features/authenticated');
  const homeId = homeConnectionDescriptor.homeServerIdentityId;
  const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
  const resourceId = randomUUID();
  const secret = await call<{ revision: number }>(homeDomainActionTransportV1('secrets.shared.create').path, 'POST', {
    resourceId, displayName: 'My servers', kind: 'token', encryptionMode: 'plain', termsAcceptance,
    storedContent: { t: 'plain', v: { v: 1, name: 'My servers', kind: 'token', value: token,
      hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } },
  });
  const presetId = randomUUID();
  expect(await call('/v1/machines/presets/create', 'POST', {
    homeId, id: presetId, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain',
    retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' }, recipients: [],
    content: { t: 'plain', v: { v: 1, name: 'My server', hostedProviderSecretRef: { resourceId, resourceRevision: secret.revision },
      launch: { name: 'My server', schemaVersion: 1, ...hostedServerProviders.hetzner } } },
  })).toMatchObject({ kind: 'saved' });
  const automationId = randomUUID();
  await call('/v3/automations', 'POST', {
    automationId, name: 'Morning check', enabled: true, termsAcceptance,
    triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 5_000 } } }],
    executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, presetTarget: { homeId, presetId },
      workflow: { t: 'plain', v: { workspace: { directory: '/tmp' }, executionTarget: { kind: 'session' }, inlineDefinition: {
        version: 1, inputs: [],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [{ kind: 'step', id: 'check', document: { text: 'What needs my attention today?', references: [], attachments: [] },
          input: [], result: { kind: 'text' } }],
      } } } },
  });

  const diagnose = async () => [
    await servers.diagnose(),
    ...await Promise.all((await readdir(scratch.path)).filter(name => /^server\..*\.log$/.test(name))
      .map(async name => `${name}\n${(await readFile(join(scratch.path, name), 'utf8')).slice(-12_000)}`)),
  ].join('\n');
  const answered = async (known: readonly string[]) => {
    let run: Run | undefined;
    await waitFor(async () => {
      run = (await call<{ runs: Run[] }>(`/v3/automations/${automationId}/runs`)).runs.find(candidate => !known.includes(candidate.id));
      return run !== undefined && isTerminalAutomationRunStateV3(run.state);
    }, { timeoutMs: 420_000, intervalMs: 1_000, failFast: true }).catch(async error => {
      throw new Error(`${String(error)}\n${JSON.stringify(run)}\n${await diagnose()}`);
    });
    if (run!.state !== 'succeeded') throw new Error(`${JSON.stringify(run)}\n${await diagnose()}`);
    const { messages } = await call<{ messages: unknown[] }>(`/v1/sessions/${run!.producedSessionId}/messages`);
    expect(JSON.stringify(messages)).toContain('FAKE_CLAUDE_OK_');
    return run!;
  };

  const first = await answered([]);
  const [rented] = [...servers.web.servers.values()];
  // Happier runs as its own user, not as root or as the login the Home used.
  expect(await servers.inside('ps -eo user:32,args | grep "[s]rc/index.ts daemon start-sync" | cut -d" " -f1 | sort -u')).toBe('happier');

  // Wait for Home to record the completed stop before requesting another Run.
  await waitFor(async () => {
    const read = await call<unknown>(managedMachineActionEndpointPathV1('machines.managed.get'), 'POST',
      { homeId, managedId: rented!.managedId });
    const machine = unwrapManagedMachineReadV1(ManagedGetOutputV1Schema.parse(read));
    return machine.desired === 'stop' && machine.observation?.power === 'stopped';
  }, { timeoutMs: 240_000, intervalMs: 1_000, failFast: true });
  expect(rented!.power).toBe('off');
  await call(`/v3/automations/${automationId}/run-now`, 'POST', undefined, { 'idempotency-key': randomUUID() });
  const second = await answered([first.id]);
  expect(second.claimedByMachineId).toBe(first.claimedByMachineId);
  expect(servers.web.creates()).toBe(1);
}, 2_700_000);

it('starts an encrypted Account’s scheduled Runs on fresh SSH servers and opens their replies on a returning device', async () => {
  await startHome('e2ee');
  const initial = await createTestAuth(server.baseUrl);
  const { homeConnectionDescriptor } = await homeCalls(initial.token)<{ homeConnectionDescriptor: { homeServerIdentityId: string } }>('/v1/features/authenticated');
  const homeId = homeConnectionDescriptor.homeServerIdentityId;
  const { auth } = await createPqEnrolledTestAccount(server.baseUrl, homeId, initial);
  const person = await createTestAccountRecoveryAuth(server.baseUrl, auth, 'ml-dsa-65');
  const accountId = readAccountIdFromToken(person.token)!;
  const call = homeCalls(person.token);
  const currentness = AccountEncryptionCurrentnessResponseSchema.parse(await call('/v1/account/encryption/currentness?recipient=seal'));
  if (currentness.mode !== 'e2ee' || currentness.accountScopedWriteV2At === undefined || !currentness.signedXWingRecipient) {
    throw new Error('Expected the encrypted Account’s current sealing policy');
  }
  await call(ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1, 'PUT', { cloudMachineDefaultAccess: 'restricted' });
  const contentRoot = deriveAccountContentRootV2(person.accountSigningSeed);
  const receiver = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
  const owner = await requireOwnAccountSealRecipientV1({ homeId, signedXWingRecipient: currentness.signedXWingRecipient,
    own: { accountId, xWingPublicKey: receiver.publicKey } });
  const material = { type: 'legacy' as const, secret: person.accountSigningSeed, contentRoot };
  const writePolicy = admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At });
  const seal = (kind: 'connected_service_credential' | 'automation_template_payload', payload: unknown) =>
    ({ t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ kind, payload, material, writePolicy, randomBytes }) });

  const ref = { service: { pluginId: 'happier.machine.hetzner', localId: 'hetzner-account' }, accountId: 'journey-servers' };
  const { credentialRevision } = await call<{ credentialRevision: string }>('/v4/connect/qualified/credential', 'POST', {
    ref, expectedCredentialRevision: null, authenticationModeId: 'token', metadata: { scopes: [] },
    content: seal('connected_service_credential', { token }),
  });
  const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
  const resourceId = randomUUID();
  const secret = await call<{ revision: number }>(homeDomainActionTransportV1('secrets.shared.create').path, 'POST', {
    resourceId, displayName: 'My servers', kind: 'token', encryptionMode: 'plain', termsAcceptance,
    storedContent: { t: 'plain', v: { v: 3, name: 'My servers', kind: 'token',
      source: { kind: 'qualified-connected-account', ref },
      hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } },
  });
  const presetId = randomUUID();
  const presetContent = { v: 1 as const, name: 'Encrypted Account’s own server',
    hostedProviderSecretRef: { resourceId, resourceRevision: secret.revision },
    launch: { name: 'My encrypted server', schemaVersion: 1, ...hostedServerProviders.hetzner },
  };
  const presetOwner = { kind: 'account', accountId } as const;
  const census = ManagedMachinePresetRecipientCensusResultV1Schema.parse(await call(MACHINE_PRESET_RECIPIENT_CENSUS_PATH_V1,
    'POST', { homeId, owner: presetOwner }));
  if (census.kind !== 'ready' || census.contentEncryptionMode !== 'e2ee') throw new Error('Expected the encrypted preset audience');
  const preset = await sealManagedMachinePresetContentV1({ homeId, presetId, mode: 'e2ee', content: presetContent,
    recipientCensus: census.recipients, actor: { accountId, readXWingPublicKey: async () => receiver.publicKey }, randomBytes });
  const saved = await call<{ kind: string; preset?: { revision: number; setupRevision: number } }>('/v1/machines/presets/create', 'POST', {
    homeId, id: presetId, owner: presetOwner, contentEncryptionMode: 'e2ee',
    retention: { kind: 'until-delete' }, content: preset.content, recipients: preset.recipients,
  });
  expect(saved.kind).toBe('saved');

  // The fake Agent uses the person's expressly allowed Cloud Session sign-in.
  const agentRef = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'journey-agent' };
  const agentCredential = { token: 'sk-ant-synthetic-fixture-only' };
  const agentMetadata = { kind: 'token' as const, scopes: [], displayName: 'Journey Agent' };
  const agentPayload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref: agentRef, authenticationModeId: 'api-key',
    payload: { v: 1, values: agentCredential }, metadata: agentMetadata, now: Date.now() });
  const { credentialRevision: agentRevision } = await call<{ credentialRevision: string }>('/v4/connect/qualified/credential', 'POST', {
    ref: agentRef, expectedCredentialRevision: null, authenticationModeId: 'api-key', metadata: agentMetadata,
    content: sealQualifiedConnectedAccountContentEnvelope({ accountMode: 'e2ee', kind: 'credential',
      payload: agentPayload, material, writePolicy, randomBytes }),
  });
  await call(homeDomainActionTransportV1('secrets.shared.create').path, 'POST', {
    resourceId: randomUUID(), displayName: 'Journey Agent', kind: 'token', encryptionMode: 'plain', termsAcceptance,
    storedContent: { t: 'plain', v: { v: 3, name: 'Journey Agent', kind: 'token',
      source: { kind: 'qualified-connected-account', ref: agentRef },
      hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
      cloudSessionCredential: { credentialRevision: agentRevision, values: agentCredential } } },
  });
  const automationId = randomUUID();
  const resources = [
    { kind: 'savedSecret' as const, resourceId, resourceRevision: secret.revision, ownerAccountId: accountId },
    { kind: 'connectedService' as const, ref, credentialRevision, ownerAccountId: accountId },
    { kind: 'connectedService' as const, ref: agentRef, ownerAccountId: accountId },
  ];
  const definition = AutomationStoredWorkflowDefinitionV2ReadSchema.parse({ workspace: { directory: '/tmp' },
    executionTarget: { kind: 'session' }, inlineDefinition: {
      version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'check', document: { text: 'A private scheduled check', references: [], attachments: [] },
        input: [], execution: { connectedServices: { v: 2, bindingsByServiceId: {
          [buildQualifiedPluginContributionKey(agentRef.service)]: { source: 'connected', selection: 'profile', profileId: agentRef.accountId },
        } } }, result: { kind: 'text' } }],
    },
  });
  const ownerAccountCurrentness = projectAutomationAccountCurrentnessWitnessV1(currentness);
  if (ownerAccountCurrentness?.mode !== 'e2ee') throw new Error('Could not read the encrypted Account currentness');
  const accountMlDsa65Pk = currentness.signedXWingRecipient.binding.mlDsa65Pk;
  async function arm(templateVersion: number, currentnessWitness: typeof ownerAccountCurrentness) {
    const scope = { homeId, accountId, automationId, templateVersion, armingGrantId: randomUUID() };
    const delegateSigningSeed = randomBytes(32);
    const armingDelegation = await signRestrictedArmingDelegationV1({
      scope: { v: 1, ...scope, presetId, resources, capability: 'restrictedEnrollmentAndFirstRun',
        delegate: { kind: 'home', keyId: scope.armingGrantId, mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(delegateSigningSeed), 'base64url') } },
      accountMlDsa65Pk, recoverySecret: person.accountSigningSeed, randomBytes,
    });
    if (!armingDelegation) throw new Error('Could not arm the encrypted Workflow');
    return { v: 1, homeId, automationId, templateVersion, armingGrantId: scope.armingGrantId, issuerMode: 'hosted_escrow',
      armingDelegation, resources, delegateSigningSeed: encodeBase64(delegateSigningSeed, 'base64url'),
      hostedMaterial: { v: 1, scope: { ...scope, presetId }, definition,
        launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
        runKeySeed: encodeBase64(randomBytes(32)),
        runKeyCensus: { ownerAccountId: accountId, ownerAccountCurrentness: currentnessWitness,
          ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(owner.recipient.publicKey), bindingFingerprint: owner.recipient.bindingFingerprint } },
        scopedPreset: { homeId, id: presetId, revision: saved.preset?.revision ?? 0, setupRevision: saved.preset?.setupRevision ?? 0,
          copyDataKey: encodeBase64(randomBytes(32)), content: presetContent },
        hostedWakeCredential: { ref, credentialRevision, token },
      },
    };
  }
  const nextOccurrence = () => ({
    triggerId: randomUUID(),
    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 5_000 } },
  });
  const automationPath = `/v3/automations/${automationId}`;
  const name = 'Private scheduled check';
  await call('/v3/automations/settings/hosted-escrow', 'PUT', { enabled: true });
  const firstGrant = await arm(1, ownerAccountCurrentness);
  const firstOccurrence = nextOccurrence();
  await call('/v3/automations', 'POST', {
    automationId, name, enabled: true, termsAcceptance,
    triggers: [firstOccurrence],
    executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, presetTarget: { homeId, presetId },
      workflow: seal('automation_template_payload', definition) },
    restrictedArmingGrant: firstGrant,
  });

  // No operator daemon or running client owns execution. These calls only observe the scheduler and result.
  let run: Run | undefined;
  let loginRetired = false;
  const authorizedKeys = `/home/${MACHINE_PROVISIONER_CLOUD_SSH_USER}/.ssh/authorized_keys`;
  async function diagnoseRun() {
    // Limit failure evidence to state, error codes, and transport milestones.
    const diagnostic = await servers.diagnose();
    const indications = diagnostic.match(/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|MODULE_NOT_FOUND|EACCES|EAI_AGAIN|ERR_[A-Z_]+|Permission denied|Host key verification failed|certificate verify failed|command not found|No such file or directory|fixture-[a-z-]+|Restricted first Run did not initialize|The Run's start failed on this computer|The Run's start broke off on this computer|The Home kept the Run|operation: '[a-z.-]+'|code: '[A-Za-z0-9_]+'|status: [0-9]+/g);
    const routeWords = new Set(['machines', 'sessions', 'automations', 'runs', 'worker', 'run-lifecycle', 'execution-dispatch',
      'claim', 'start', 'succeed', 'fail', 'heartbeat', 'settle', 'metadata', 'stats', 'activity', 'messages', 'features',
      'socket.io', 'credentials', 'register', 'control', 'presence', 'list', 'state', 'target', 'queue', 'post',
      'workflow', 'workflows', 'projects', 'account', 'settings', 'actions', 'execute', 'discovery', 'sync', 'updates', 'snapshot',
      'machine-installations', 'enrollments', 'reviews', 'connect', 'qualified', 'relay', 'events', 'auth', 'login']);
    const requests = ingress.entries().flatMap(entry => {
      if (!entry.upgraded && !entry.statusCode) return [];
      const path = entry.path.split('?', 1)[0].split('/').filter(Boolean)
        .map(segment => /^v[1-4]$/.test(segment) || routeWords.has(segment) ? segment : '*').join('/');
      let code = '';
      if ((entry.statusCode ?? 0) >= 400 && entry.responseBody) {
        try {
          const refusal = JSON.parse(entry.responseBody.text);
          const value = refusal.error ?? refusal.code;
          if (typeof value === 'string' && /^[a-z][a-z0-9_]{2,64}$/.test(value)) code = `-${value}`;
        } catch { /* The typed refusal is optional. */ }
      }
      return [`${entry.method} /${path}-${entry.upgraded ? 'upgrade' : entry.statusCode}${code}`];
    });
    return `Scheduled Run ${run?.state ?? 'missing'} (${run?.errorCode ?? 'no error code'}), provider created ${servers.web.creates()}; login retired: ${loginRetired}; guest diagnostics: ${[...new Set(indications)].join(', ') || 'none'}; Home ingress: ${[...new Set(requests)].join(', ') || 'none'}`;
  }
  async function inspectGuest(id: number, observedMessages: number) {
    // Read the guest before teardown, and correlate the exact produced Session with the owner's reader.
    const evidence = await servers.inspectRunningGuest(id);
    console.log('ssh guest process snapshot', evidence.processes);
    for (const signature of evidence.signatures) console.log('ssh guest event', signature);
    const db = new DatabaseSync(join(scratch.path, 'server-light-data', 'happier-server-light.sqlite'), { readOnly: true });
    try {
      const accountSessions = db.prepare('SELECT s.id, COUNT(m.id) AS messages FROM Session s LEFT JOIN SessionMessage m ON m.sessionId = s.id WHERE s.accountId = ? GROUP BY s.id').all(accountId);
      const candidates = (await fetchSessionsV2(server.baseUrl, person.token)).sessions;
      console.log('ssh guest session counts', JSON.stringify({
        state: run?.state,
        producedSessionMatches: accountSessions.some(row => row.id === run?.producedSessionId),
        sessions: candidates.filter(row => row.id === run?.producedSessionId || (row.origin?.kind === 'run_step' && row.origin.runId === run?.id))
          .map(row => ({ origin: row.origin?.kind, stored: accountSessions.find(dbRow => dbRow.id === row.id)?.messages })),
        ownerRead: observedMessages,
      }));
    } finally { db.close(); }
  }

  async function answered(occurrence: ReturnType<typeof nextOccurrence>, priorProviderId?: number) {
    run = undefined;
    loginRetired = false;
    let providerId: number | undefined;
    let observedMessages = 0;
    const newProvider = () => [...servers.web.servers.keys()].find(id => id !== priorProviderId);
    try {
      await waitFor(async () => {
        run = (await call<{ runs: Run[] }>(`/v3/automations/${automationId}/runs`)).runs
          .find(candidate => candidate.triggerId === occurrence.triggerId);
        if (!run) return false;
        if (isTerminalAutomationRunStateV3(run.state) && run.state !== 'succeeded') throw new Error('The scheduled Run failed');
        if (run.claimedByMachineId) {
          providerId ??= newProvider();
          if (!loginRetired && providerId !== undefined) {
            loginRetired = await servers.inside(`test -f "${authorizedKeys}" && test ! -s "${authorizedKeys}" && echo retired`, providerId) === 'retired';
          }
        }
        return run.state === 'succeeded';
      }, { timeoutMs: 480_000, intervalMs: 1_000, failFast: true });
      const finished = run!;
      expect(finished).toMatchObject({ triggerId: occurrence.triggerId, finishedAt: expect.any(Number), claimedByMachineId: expect.any(String) });
      expect(finished.startedAt).toBeGreaterThanOrEqual(finished.dueAt!);
      expect(finished.dueAt).toBe(occurrence.trigger.schedule.scheduledAt);
      expect(loginRetired).toBe(true);
      expect(providerId).toBeDefined();

      // The Run settled offline. A new client session recovers the Account and opens the stored reply.
      const returning = await createTestAccountRecoveryAuth(server.baseUrl, auth, 'ml-dsa-65');
      const returningRoot = deriveAccountContentRootV2(returning.accountSigningSeed);
      const returningRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(returningRoot));
      const sessionId = finished.producedSessionId ?? (await fetchSessionsV2(server.baseUrl, returning.token)).sessions
        .find(session => session.origin?.kind === 'run_step' && session.origin.runId === finished.id)?.id;
      if (!sessionId) throw new Error('The completed Run has no Session for its Account owner');
      const session = await fetchSessionV2(server.baseUrl, returning.token, sessionId);
      if (typeof session.dataEncryptionKey !== 'string') throw new Error('The encrypted Session has no owner key envelope');
      const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(session.dataEncryptionKey),
        purpose: 'session', recipient: returningRecipient, kem: await loadXWingDraft11() });
      if (!dataKey) throw new Error('The Account could not open the Session key');
      try {
        await waitFor(async () => {
          const { messages } = await fetchMessagesPage({ baseUrl: server.baseUrl, token: returning.token, sessionId, afterSeq: 0 });
          observedMessages = messages.length;
          const decoded = await Promise.all(messages.map(({ content }) => openSessionDataKeyBundle(decodeBase64(content.c), dataKey)));
          expect(decoded.every(reply => reply.status === 'authenticated')).toBe(true);
          return decoded.some(reply => reply.status === 'authenticated' && JSON.stringify(reply.value).includes('FAKE_CLAUDE_OK_'));
        }, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'The returning device can read the stored answer' });
      } finally {
        dataKey.fill(0);
      }
      await inspectGuest(providerId!, observedMessages).catch(() => {});
      console.log('ssh scheduled answer', JSON.stringify({ state: finished.state, providerId, loginRetired, ownerRead: observedMessages }));
      return { finished, providerId: providerId!, returning, sessionId };
    } catch (error) {
      providerId ??= newProvider();
      if (providerId !== undefined) await inspectGuest(providerId, observedMessages).catch(() => {});
      throw new Error(`${await diagnoseRun()}; observed encrypted messages: ${observedMessages}`, { cause: error });
    }
  }

  const first = await answered(firstOccurrence);
  expect(servers.web.creates()).toBe(1);
  const [repeat] = await Promise.allSettled([(async () => {
    // Use the normal editor save to schedule the same Workflow again with no App open.
    const returningCall = homeCalls(first.returning.token);
    const current = await returningCall<{ templateVersion: number; triggers: Array<{ id: string; revision: number }> }>(automationPath);
    const previous = current.triggers.find(trigger => trigger.id === firstOccurrence.triggerId);
    if (!previous) throw new Error('The saved Workflow lost its first trigger');
    const secondGrant = await arm(current.templateVersion + 1, ownerAccountCurrentness);
    const secondOccurrence = nextOccurrence();
    await returningCall(automationPath, 'PUT', {
      expectedTemplateVersion: current.templateVersion, name, description: null, enabled: true,
      termsAcceptance, assignments: [], triggers: [{ kind: 'new', ...secondOccurrence }],
      executionRecipe: { v: 2, templateVersion: current.templateVersion + 1, triggerEvidence: null, presetTarget: { homeId, presetId },
        workflow: seal('automation_template_payload', definition) },
      removedTriggers: [{ triggerId: previous.id, expectedRevision: previous.revision }],
      restrictedArmingGrant: secondGrant,
    });
    const second = await answered(secondOccurrence, first.providerId);
    expect(second.finished.claimedByMachineId).not.toBe(first.finished.claimedByMachineId);
    expect(second.providerId).not.toBe(first.providerId);
    expect(servers.web.creates()).toBe(2);
    expect(servers.web.servers.has(first.providerId)).toBe(true);
    expect(servers.web.servers.has(second.providerId)).toBe(true);
    expect(servers.web.calls).not.toContain(`DELETE /servers/${first.providerId}`);
    expect(servers.web.calls).not.toContain(`DELETE /servers/${second.providerId}`);
    console.log('ssh provider retention', JSON.stringify({ creates: servers.web.creates(), retained: 2 }));
  })()]);

  // Open the finished Session in a fresh App that was absent for the whole Run.
  const storageScope = `own-server-${randomUUID()}`;
  const ui = await startUiWeb({ testDir: join(scratch.path, 'web'), env: { ...process.env,
    EXPO_PUBLIC_HAPPY_SERVER_URL: ingress.baseUrl, EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
    HAPPIER_E2E_UI_WEB_MODE: 'metro', HAPPIER_E2E_UI_WEB_NO_DEV: '0' } });
  const stopUi = () => ui.stop();
  cleanups.push(stopUi);
  const browser = await chromium.launch();
  const closeBrowser = () => browser.close();
  cleanups.push(closeBrowser);
  // The disposable Home serves TLS with the fixture's ephemeral CA.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
  const browserDiagnostics = collectBrowserDiagnostics({ page, metadataOnly: true });
  try {
    await gotoDomContentLoadedWithRetries(page, `${ui.baseUrl}/restore/manual?happier_hmr=0`, 180_000);
    const recovery = page.getByTestId('restore-manual-secret-input');
    await browserExpect(recovery).toBeVisible({ timeout: 120_000 });
    try {
      await recovery.fill(formatRecoveryKey(person.accountSigningSeed));
      await page.getByTestId('restore-manual-submit').click();
    } catch {
      throw new Error('The App could not submit the disposable Account recovery key');
    }
    await browserExpect(page.getByTestId('home-hub').or(page.getByTestId('session-list-content'))
      .filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
    console.log('ssh App signed in to the returning Account');
    const visible = (id: string) => page.getByTestId(id).filter({ visible: true });
    await visible('app-sidebar-nav:workflows').or(visible('app-rail:workflows')).first().click({ timeout: 120_000 });
    await visible('workflows-column:view:runs').or(page.getByRole('tab', { name: 'Runs', exact: true })
      .filter({ visible: true })).first().click({ timeout: 120_000 });
    const row = visible(`workflow-runs:row:${first.finished.id}`).or(visible(`workflows-column:runs:row:${first.finished.id}`)).first();
    await row.click({ timeout: 120_000 });
    console.log('ssh App opened the first completed Run from History');
    const reply = page.getByText(/^FAKE_CLAUDE_OK_/).filter({ visible: true }).first();
    const openSession = visible('automation-run-detail-produced-session')
      .or(visible('workflow-run-selected-open-execution')).first();
    await browserExpect(reply.or(openSession).first()).toBeVisible({ timeout: 120_000 });
    if (!(await reply.isVisible())) {
      await openSession.click();
      await browserExpect(page).toHaveURL(url => url.pathname === `/session/${first.sessionId}`);
    }
    await browserExpect(reply).toBeVisible({ timeout: 120_000 });
  } catch (error) {
    const screen = await page.evaluate(() => ({
      route: location.pathname.split('/').slice(0, 2).join('/'),
      instrumentationIds: document.querySelectorAll('[data-testid]').length,
      states: Array.from(document.querySelectorAll('[data-testid]'), element => element.getAttribute('data-testid'))
        .filter(testId => testId && /^(?:session-home-chooser|session-invalid-link|workspace-destination-body-loading|welcome-decision-panel|home-hub|transcript-chat-list|session-content-unavailable|workflows-column:runs|workflow-run-screen|automation-run-detail-produced-session)$/.test(testId)),
    })).catch(() => null);
    console.log('ssh App route state', JSON.stringify(screen));
    const appError = appendBrowserDiagnostics(error, browserDiagnostics());
    if (repeat.status === 'rejected') throw new AggregateError([appError, repeat.reason], 'The App and second occurrence both failed');
    throw appError;
  }
  console.log('ssh App rendered the encrypted answer for the completed Run');
  await closeBrowser();
  cleanups.pop();
  await stopUi();
  cleanups.pop();
  if (repeat.status === 'rejected') throw repeat.reason;
}, 2_700_000);
