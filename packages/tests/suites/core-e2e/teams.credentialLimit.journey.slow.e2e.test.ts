import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { isRecord } from '@happier-dev/protocol/common/records';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { QualifiedConnectedAccountCredentialMutationV4Schema, QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamMembershipAdmissionV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TeamCredentialResourceSummaryV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { computeTeamCredentialSourceMemberKeyV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { ProviderBrokerOpenResponseV1Schema, ProviderBrokerRequestAdmissionResponseV1Schema,
  PROVIDER_BROKER_OPEN_HTTP_PATH_V1, PROVIDER_BROKER_REQUEST_ADMISSION_HTTP_PATH_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readCurrentContributionRegistry } from '../../../../apps/cli/src/agent/catalog/snapshot';
import { projectAgentProviderBrokerApplications, resolveManagedProviderBrokerPurpose } from '../../../../apps/cli/src/providers/broker/applicationProjection';
import { readSessionTeamCredentialResourceCatalog } from '../../../../apps/cli/src/session/services/sessionTeamCredentialCatalog';
import { CLI_BINARY_TARGETS, execOrThrow, resolveCurrentBinaryTarget, resolvePnpmCommand,
  stageCliProxyApiManagedRuntime } from '@happier-dev/cli-common/componentArtifacts';
import { MUSE_MSP_PLAYBACK_SCRIPT, readMuseLoginRecording } from '../../../plugins/muse/src/agent/testkit/mspProcess';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { fetchJson } from '../../src/testkit/http';
import { ensureProductionIrohNodeAddon, stageProductionIrohNodeAddonForConsumer } from '../../src/testkit/iroh/productionIrohNodeAddon';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';

function artifactWrites<T extends { method: string; path: string }>(requests: readonly T[]): T[] {
  return requests.filter(({ method, path }) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
    && (path === '/v1/artifacts' || path.startsWith('/v1/artifacts/')) && path !== '/v1/artifacts/read');
}

async function exerciseTeamCredentialJourney(journey: 'broker-limit' | 'direct' | 'preset' | 'crew' | 'crew-row' | 'project-source') {
  const projectSource = journey === 'project-source';
  const crewRow = journey === 'crew-row';
  const useSavedPreset = journey === 'preset' || journey === 'crew' || projectSource;
  const dbProvider = journey === 'broker-limit' ? 'postgres' : 'sqlite';
  // The sharing Machine serves the Team account through the packaged runtime. A
  // source checkout has none until its one build owner puts it there.
  if (journey !== 'direct' && journey !== 'crew') {
    await stageCliProxyApiManagedRuntime({ repoRoot: repoRootDir(), payloadDir: join(repoRootDir(), 'apps', 'cli'),
      target: resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS }), pnpm: resolvePnpmCommand(), runCommand: execOrThrow });
  }
  const testDir = createRunDirs({ runLabel: 'team-credential-limit' }).testDir(randomUUID());
  const nativeDir = join(testDir, 'native');
  await mkdir(nativeDir, { recursive: true });
  // Only the third-party native catalog and Agent processes are deterministic.
  // All sharing, Session creation, broker signing/admission and withdrawal use
  // the real CLI executor, Home database and enrolled daemons.
  const musePath = join(nativeDir, 'muse');
  const recording = await readMuseLoginRecording();
  await writeFile(musePath, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('1.4.15'); process.exit(0); }
process.env.MUSE_TEST_RECORDING = ${JSON.stringify(JSON.stringify(recording))};
process.env.MUSE_TEST_SCHEMA = '{}';
${MUSE_MSP_PLAYBACK_SCRIPT}
`, { mode: 0o755 });
  // A brokered launch reaches the sharing computer over the native carrier, so both apps need the built addon.
  const { addonPath } = await ensureProductionIrohNodeAddon({ testDir });
  for (const app of ['cli', 'server']) {
    stageProductionIrohNodeAddonForConsumer({ sourceAddonPath: addonPath, consumerDir: join(repoRootDir(), 'apps', app) });
  }
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, invocationId: 'credential-limit',
    captureEnvironmentKeys: [], logFullStdin: true, captureStartupInstructions: crewRow });
  const fixtureDatabaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
  const postgres = dbProvider === 'postgres' && !fixtureDatabaseUrl ? await startDatabaseWorkbenchPostgres() : undefined;
  let fixture: Awaited<ReturnType<typeof startTeamSetupFFixture>> | undefined;
  try {
    fixture = await startTeamSetupFFixture({ testDir, dbProvider,
      observeActionRequests: useSavedPreset || crewRow, advertiseRequestObservationEndpoint: useSavedPreset || crewRow, serverEnv: {
      ...(dbProvider === 'postgres' ? { DATABASE_URL: fixtureDatabaseUrl ?? postgres?.homeDatabaseUrl } : {}),
      HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
    } });
    const owner = await fixture.createAccount('limit-owner');
    const member = await fixture.createAccount('limit-member');
    const nativeEnv = { HAPPIER_MUSE_PATH: musePath, MUSE_INSTALL_DIR: nativeDir,
      PATH: [nativeDir, process.env.PATH].filter(Boolean).join(delimiter),
      HAPPIER_CLAUDE_PATH: agent.executablePath, META_API_KEY: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '' };
    const hub = await fixture.enrollDaemon(owner, { env: nativeEnv });
    const worker = await fixture.enrollDaemon(member, { env: nativeEnv });
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    await fixture.assertKnownGoodMachineControl(member, worker);
    const controlStart = await member.executeAsPerson('session.spawn_new', { executionTarget: worker.target,
      agentTarget, directory: { kind: 'path', path: worker.workspaceDir }, terminal: { mode: 'plain' } });
    if (!controlStart.ok) throw new Error(`The member's control Session refused (${controlStart.errorCode}); cause=${JSON.stringify(controlStart.failureCause)}`);
    const control = SessionSpawnNewActionResultV1Schema.parse(controlStart.result);
    if (control.type !== 'success') throw new Error(`The member's control Session settled as ${control.type}`);
    const prompt = 'Confirm the credential-limit journey reaches its enrolled Agent.';
    const executeMember = await fixture.resolveSessionControlExecute(member, worker);
    const controlSend = await executeMember('session.message.send', { sessionId: control.sessionId, message: prompt, reply: 'none' });
    if (!controlSend.ok) throw new Error(`The member's control message refused (${controlSend.errorCode}); cause=${JSON.stringify(controlSend.failureCause)}`);
    expect(controlSend.result).toMatchObject({ status: 'accepted' });
    await waitForFakeClaudeUserText(agent.logPath, text => text.includes(prompt), { invocationId: 'credential-limit' });
    const act = async (account: typeof owner, actionId: ActionId, input: unknown) => {
      const result = await account.execute(actionId, input, { presentUserConfirmation: { actionId } });
      if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode}); cause=${JSON.stringify(result.failureCause)}`);
      return result.result;
    };
    expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
    const ownerId = await fetchAccountId(fixture.server.baseUrl, owner.credentials.token);
    const memberId = await fetchAccountId(fixture.server.baseUrl, member.credentials.token);
    const teamId = TeamCreationResultV1Schema.parse(await act(owner, 'teams.create', { v: 1,
      name: 'Credential limit journey', requestKey: randomUUID(), initialOwnerAccountId: ownerId })).id;
    const membership = TeamMembershipAdmissionV1Schema.parse(await act(owner, 'teams.members.add', { v: 1, teamId, accountId: memberId,
      role: 'member', historyAccess: 'all_existing' }));
    const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
    const ref = { service, accountId: randomUUID() };
    const metadata = { displayName: 'Synthetic journey Muse', providerIdentity: { accountId: ref.accountId } };
    const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'api-key',
      payload: { v: 1, values: { credentialMode: 'manual', inferenceKey: 'synthetic-limit-journey-key' } }, metadata, now: Date.now() });
    const currentness = await fetchJson<unknown>(new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, fixture.server.baseUrl).href, {
      headers: { Authorization: `Bearer ${owner.credentials.token}` },
    });
    expect(currentness.status).toBe(200);
    const { mode, accountScopedWriteV2At } = AccountEncryptionCurrentnessResponseSchema.parse(currentness.data);
    const material = resolveCliAccountScopedCryptoMaterial(owner.credentials);
    if (mode !== 'e2ee' || !material) throw new Error('The Team credential fixture requires the owner’s Account content material');
    const imported = await fetchJson<unknown>(`${fixture.server.baseUrl}/v4/connect/qualified/credential`, {
      method: 'POST', headers: { Authorization: `Bearer ${owner.credentials.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref, authenticationModeId: 'api-key',
        content: sealQualifiedConnectedAccountContentEnvelope({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: accountScopedWriteV2At ?? null }),
          kind: 'credential', accountMode: mode, material, payload, randomBytes }),
        metadata, expectedCredentialRevision: null })),
    });
    expect(imported.status, `Credential import ${isRecord(imported.data) ? imported.data.error : ''}`).toBe(200);
    QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(imported.data);
    const candidate = TeamCredentialSourceCandidateListOutputV1Schema.parse(await act(owner, 'teams.credentials.sources.list', { teamId }))
      .candidates.find(row => row.source.kind === 'connected_account' && row.source.target.account.accountId === ref.accountId);
    if (!candidate) throw new Error('Imported Muse source is absent from real custodian discovery');
    const resourceId = randomUUID();
    const displayName = await prepareCliPrivateLabel({ endpoint: fixture.actionServerApiUrl, token: owner.auth.token,
      accountId: ownerId, accountMode: mode, homeId: fixture.serverId,
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(owner.credentials),
      recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, owner: { kind: 'team', teamId },
      binding: teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), value: 'Journey credential' });
    const shared = await owner.executeAsPerson('teams.credentials.create', {
      teamId, resourceId, displayName, source: candidate.source, deliveryPolicy: { preferredAllowedModes: ['brokered'] },
      sessionUsePolicy: 'personal_allowed', brokerPlacement: { kind: 'machine', machineId: hub.target.machineId },
      requestPolicy: null, allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [],
      usageLimits: [{ subjectKind: 'each_member', subjectId: '', period: 'day', metric: 'inference_requests', maximum: '2', enabled: true }],
    });
    if (!shared.ok) throw new Error(`The account owner could not share the Team credential: ${shared.errorCode}`);
    const resource = TeamCredentialResourceSummaryV1Schema.parse(shared.result);
    const registry = readCurrentContributionRegistry();
    const applications = projectAgentProviderBrokerApplications({ registry, agentTargetKey: 'agent:happier.agent.claude/claude',
      acceptedProtocols: ['anthropic'] }).filter(application =>
      resolveManagedProviderBrokerPurpose({ registry, application, service })?.purpose === 'meta-upstream');
    expect(applications).not.toHaveLength(0);
    // The person's Machine hears of the new share shortly after sharing settles;
    // until then the catalog says what is missing instead of offering the model.
    const readModel = async () => {
      const resources = await readSessionTeamCredentialResourceCatalog({ applications, teamIds: [teamId], resourceId,
        executionMachineId: worker.target.machineId,
        homeDomainAction: request => act(member, request.actionId, request.input) });
      return { model: resources.flatMap(row => row.providerModels).find(row => row.availability === 'available'),
        readiness: resources.map(row => row.readiness) };
    };
    let catalog = await readModel();
    await expect.poll(async () => {
      if (!catalog.model) catalog = await readModel();
      return catalog.model ? 'available' : catalog.readiness;
    }, { timeout: 60_000, interval: 500 }).toBe('available');
    const model = catalog.model;
    if (!model) throw new Error('Real recipient catalog has no available Team model');
    if (journey === 'direct') return;
    const selectedApplication = model.application;
    if (!('implementationIdentity' in selectedApplication)) throw new Error('Expected the managed Team credential application');
    const application = selectedApplication;
    const { kind: _kind, ...teamModelRef } = model.selection;
    const spawnInput = {
      executionTarget: worker.target, directory: { kind: 'path' as const, path: worker.workspaceDir }, agentTarget,
      modelSelection: { v: 2 as const, updatedAt: Date.now(), ref: { source: 'team_resource' as const, ...teamModelRef } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
      capabilitySelection: { mcp: { managedServersEnabled: false, happierToolsEnabled: false,
        forceIncludeServerIds: [], forceExcludeServerIds: [] } },
    };
    let presetStart: { executionTarget: typeof worker.target; directory: typeof spawnInput.directory;
      terminal: typeof spawnInput.terminal; profileId: string } | undefined;
    let projectContext: { sourceRef: { serverId: string; sourceId: string } } | undefined;
    let savedPreset: unknown;
    const readPreset = 'launch_profiles.read' as const;
    if (useSavedPreset) {
      const declaration = resolveManagedProviderBrokerPurpose({ registry, application, service });
      if (!declaration) throw new Error('The loaded provider does not declare the selected connected account purpose');
      const presetId = randomUUID();
      const now = Date.now();
      const presetAuthor = projectSource ? owner : member;
      const teamOwner = { kind: 'team', teamId } as const;
      const result = await act(presetAuthor, 'launch_profiles.create', {
        ...(projectSource ? { owner: teamOwner } : {}),
        expectedRevision: 'absent',
        profile: {
          v: 3, id: presetId, name: 'Team review account', createdAt: now, updatedAt: now,
          preferredAgentTargetKey: application.agentTargetKey,
          preferredModelSelection: spawnInput.modelSelection,
          connectedAccounts: [{ purpose: { consumer: application.implementationIdentity, purpose: declaration.purpose },
            choice: { account: 'team', resourceId } }],
        },
      });
      expect(result).toMatchObject({ status: 'updated', id: presetId });
      savedPreset = await act(member, readPreset, { id: presetId });
      presetStart = { executionTarget: worker.target, directory: spawnInput.directory, terminal: spawnInput.terminal, profileId: presetId };
      if (projectSource) {
        const creator = await fixture.createAccount('credential-project-creator');
        const creatorId = await fetchAccountId(fixture.server.baseUrl, creator.credentials.token);
        await act(owner, 'teams.members.add', { v: 1, teamId, accountId: creatorId, role: 'admin', historyAccess: 'all_existing' });
        const created = ProjectSourcesReadOutputV1Schema.parse(await act(creator, 'projects.sources.create', {
          serverId: fixture.serverId, requestKey: randomUUID(), name: 'Team release checkout', owner: teamOwner,
        }));
        if (!created.ok) throw new Error(`Team Project Source creation refused: ${created.error}`);
        const sourceId = created.source.id;
        const updated = ProjectSourcesReadOutputV1Schema.parse(await act(creator, 'projects.sources.update', {
          serverId: fixture.serverId, sourceId, expectedRevision: created.source.revision,
          patch: { sessionDefaults: { expectedRevision: 'absent', defaults: { startAsPresetId: presetId } } },
        }));
        expect(updated).toMatchObject({ ok: true, sessionDefaults: { defaults: { startAsPresetId: presetId } } });
        expect(await act(owner, 'home.accounts.delete', { accountId: creatorId })).toMatchObject({ status: 'deleted' });
        projectContext = { sourceRef: { serverId: fixture.serverId, sourceId } };
        expect(await act(member, 'projects.sources.read', projectContext.sourceRef)).toMatchObject({
          ok: true, source: { id: sourceId, owner: teamOwner }, sessionDefaults: { defaults: { startAsPresetId: presetId } },
        });
      }
    }
    if (journey === 'crew') {
      if (!presetStart) throw new Error('The saved Team credential Preset was not opened');
      const setup = { kind: 'preset', presetId: presetStart.profileId, presetName: 'Team review account' };
      const lead = { rowId: 'lead', as: 'session', roleId: 'orchestrator', job: 'Coordinate the release' };
      const credentialBuilder = { rowId: 'team-build', as: 'session', roleId: 'builder', job: 'Prepare the release notes', setup };
      const builder = { rowId: 'build', as: 'session', roleId: 'builder', job: 'Prepare the release' };
      async function createCrew(crew: unknown) {
        const result = await act(member, 'crews.create', { crew });
        if (!isRecord(result) || typeof result.crewId !== 'string') throw new Error('The Crew has no identity');
        return result.crewId;
      }
      const leadNeedsCredential = await createCrew({ name: 'Team review lead', lead: { ...lead, setup }, members: [] });
      const memberNeedsCredential = await createCrew({ name: 'Team review member', lead, members: [credentialBuilder, builder] });
      await act(owner, 'teams.members.remove', { v: 1, teamId, membershipId: membership.id });
      const birthPlacement = { executionTarget: worker.target, directory: spawnInput.directory, terminal: spawnInput.terminal };
      const refusal = { ok: false, errorCode: 'session_team_credential_binding_rejected', details: { reason: 'access_removed' } };
      const readObservations = fixture.takeRequestObservations;
      const births = () => readObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions');
      births();
      expect(await member.executeAsPerson('session.spawn_new', { ...birthPlacement, crewId: leadNeedsCredential }))
        .toMatchObject(refusal);
      expect(births()).toEqual([]);

      const start = await member.executeAsPerson('session.spawn_new', { ...birthPlacement, crewId: memberNeedsCredential });
      if (!start.ok) throw new Error(`The lead without the missing credential refused: ${start.errorCode}`);
      const started = SessionSpawnNewActionResultV1Schema.parse(start.result);
      expect(started.type).toBe('success');
      if (started.type !== 'success') throw new Error('The lead without the missing credential did not start');
      expect(births()).toHaveLength(1);
      const source = { sessionId: started.sessionId, logPath: agent.logPath };
      expect(await fixture.executeSessionMcpAction(member, source, 'session.spawn_new', { crewRowId: credentialBuilder.rowId },
        { waitForTerminal: true })).toMatchObject(refusal);
      expect(births()).toEqual([]);
      expect(await fixture.executeSessionMcpAction(member, source, 'session.spawn_new', { crewRowId: builder.rowId },
        { waitForTerminal: true })).toMatchObject({ ok: true, result: { type: 'success' } });
      expect(births()).toHaveLength(1);
      expect(await act(member, readPreset, { id: presetStart.profileId })).toEqual(savedPreset);
      return;
    }
    const savedStart = projectContext ? {
      executionTarget: worker.target, directory: spawnInput.directory, terminal: spawnInput.terminal, projectContext,
    } : presetStart;
    const rowInstructions = 'Verify the signed provenance of the release evidence.';
    const activeFixture = fixture;
    async function startCrewRow() {
      const declaration = resolveManagedProviderBrokerPurpose({ registry, application, service });
      if (!declaration) throw new Error('The model application does not declare its Team account purpose');
      const builder = {
        rowId: 'release-evidence-builder', as: 'session', label: 'Release evidence', job: 'Read the release metadata',
        instructions: rowInstructions,
        setup: { kind: 'custom', setup: {
          preferredAgentTargetKey: application.agentTargetKey,
          preferredModelSelection: spawnInput.modelSelection,
          defaultPermissionModeByTargetKey: { [application.agentTargetKey]: 'read-only' },
          capabilitySelection: spawnInput.capabilitySelection,
          connectedAccounts: [{ purpose: { consumer: application.implementationIdentity, purpose: declaration.purpose },
            choice: { account: 'team', resourceId } }],
        } },
      };
      const check = { rowId: 'release-evidence-check', as: 'subagent', parentRowId: builder.rowId,
        label: 'Check the evidence', job: 'Compare the evidence with the signed result' };
      const lead = { rowId: 'release-evidence-lead', as: 'session', roleId: 'orchestrator', job: 'Coordinate the release' };
      const crew = { name: 'Release evidence Crew', lead, members: [builder, check] };
      const created = await act(member, 'crews.create', { crew });
      if (!isRecord(created) || typeof created.crewId !== 'string') throw new Error('Crew creation omitted its identity');
      expect(await act(member, 'crews.get', { crewId: created.crewId })).toMatchObject({ crew });
      const start = await member.executeAsPerson('session.spawn_new', {
        executionTarget: worker.target, directory: spawnInput.directory, terminal: spawnInput.terminal, crewId: created.crewId,
      });
      if (!start.ok) throw new Error(`The Crew lead refused (${start.errorCode}); cause=${JSON.stringify(start.failureCause)}`);
      const started = SessionSpawnNewActionResultV1Schema.parse(start.result);
      if (started.type !== 'success') throw new Error(`The Crew lead settled ${started.type}`);
      activeFixture.takeRequestObservations();
      return activeFixture.executeSessionMcpAction(member, { sessionId: started.sessionId, logPath: agent.logPath },
        'session.spawn_new', { crewRowId: builder.rowId });
    }
    if (projectContext) fixture.takeRequestObservations();
    const start = crewRow ? await startCrewRow() : await member.executeAsPerson('session.spawn_new', savedStart ?? spawnInput);
    if (!start.ok) {
      const refusal = SessionSpawnNewActionResultV1Schema.safeParse(start.details).data;
      const codes = refusal?.type === 'error'
        ? ['launchError' in refusal ? refusal.launchError?.code : undefined, 'providerError' in refusal ? refusal.providerError?.code : undefined] : [];
      const reason = isRecord(start.details) ? start.details.reason : undefined;
      throw new Error(`The member's Team credential start refused: ${[start.errorCode, reason, ...codes].filter(Boolean).join(', ')}`);
    }
    const spawned = SessionSpawnNewActionResultV1Schema.parse(start.result);
    expect(spawned.type).toBe('success');
    if (spawned.type !== 'success') throw new Error('The real Team-model Session failed to start');
    if (projectContext || crewRow) {
      const observed = fixture.takeRequestObservations();
      expect(observed.filter(({ method, path }) => method === 'POST' && path === '/v1/sessions')).toHaveLength(1);
      expect(artifactWrites(observed)).toEqual([]);
    }
    const post = async (token: string, path: string, body: unknown) => {
      const response = await fetchJson<unknown>(`${fixture!.server.baseUrl}${path}`, { method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      expect(response.status).toBe(200);
      return response.data;
    };
    const openRequest = { v: 1, resourceId, expectedResourceRevision: resource.revision, modelId: model.selection.modelId,
      sourceRevision: model.sourceRevision, initiatorMachineId: worker.target.machineId,
      consumer: { kind: 'session', sessionId: spawned.sessionId }, application };
    // The Home opens the route only for a Session that is present, as it is once it works on a message.
    const firstPrompt = 'Read the signed release notes using the saved setup.';
    const firstSend = await executeMember('session.message.send', { sessionId: spawned.sessionId, message: firstPrompt, reply: 'none' });
    expect(firstSend, `First message ${JSON.stringify(firstSend)}`).toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitForFakeClaudeUserText(agent.logPath, text => text.includes(firstPrompt), { invocationId: 'credential-limit' });
    const openBroker = async () => ProviderBrokerOpenResponseV1Schema.parse(
      await post(member.credentials.token, PROVIDER_BROKER_OPEN_HTTP_PATH_V1, openRequest));
    let opened = await openBroker();
    await expect.poll(async () => {
      if (!opened.ok) opened = await openBroker();
      return opened.ok ? 'open' : opened.reasonCode;
    }, { timeout: 60_000, interval: 500 }).toBe('open');
    if (!opened.ok) throw new Error(`Broker open refused: ${opened.reasonCode}`);
    const { authority } = opened;
    if (crewRow) {
      const metadata = await member.readSessionMetadata(spawned.sessionId);
      expect(readSessionCreationCorrespondence(metadata)?.recipe).toMatchObject({
        modelSelection: { ref: spawnInput.modelSelection.ref }, requestedPermissionMode: 'read-only',
        capabilitySelection: spawnInput.capabilitySelection,
      });
      expect((await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'startup_instructions'))
        .toContainEqual(expect.objectContaining({ text: expect.stringContaining(rowInstructions) }));
      return;
    }
    if (presetStart && savedStart) {
      if (projectContext) {
        const currentResource = TeamCredentialResourceSummaryV1Schema.parse(await act(owner, 'teams.credentials.get', { resourceId }));
        await act(owner, 'teams.credentials.update', { resourceId, expectedRevision: currentResource.revision,
          replacement: { allMembersAllowedRoutes: null } });
      } else {
        await act(owner, 'teams.members.remove', { v: 1, teamId, membershipId: membership.id });
      }
      fixture.takeRequestObservations();
      expect(await member.executeAsPerson('session.spawn_new', savedStart)).toMatchObject({
        ok: false, errorCode: 'session_team_credential_binding_rejected', details: { reason: 'access_removed' },
      });
      expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions'))
        .toEqual([]);
      const own = await member.executeAsPerson('session.spawn_new', { ...savedStart,
        modelSelectionInput: { modelId: 'default', updatedAt: Date.now() } });
      if (!own.ok) throw new Error(`The member's one-start override refused: ${own.errorCode}`);
      expect(SessionSpawnNewActionResultV1Schema.parse(own.result)).toMatchObject({ type: 'success' });
      const observed = fixture.takeRequestObservations();
      expect(observed.filter(({ method, path }) => method === 'POST' && path === '/v1/sessions')).toHaveLength(1);
      expect(artifactWrites(observed)).toEqual([]);
      expect(await act(member, readPreset, { id: presetStart.profileId })).toEqual(savedPreset);
      if (projectContext) {
        expect(await act(member, 'projects.sources.read', projectContext.sourceRef)).toMatchObject({
          ok: true, sessionDefaults: { defaults: { startAsPresetId: presetStart.profileId } },
        });
      }
      return;
    }
    const admit = async () => ProviderBrokerRequestAdmissionResponseV1Schema.parse(await post(owner.credentials.token,
      PROVIDER_BROKER_REQUEST_ADMISSION_HTTP_PATH_V1, { v: 1, authority,
        expectedResourceRevision: resource.revision, requestId: randomUUID(),
        sourceMemberKey: computeTeamCredentialSourceMemberKeyV1({ kind: 'connected_account', service, connectedAccountId: ref.accountId }),
        requestFacts: { generation: false, routeKind: 'anthropic_messages', modelId: model.selection.modelId, reasoningEffort: null } }));
    expect(await admit()).toMatchObject({ ok: true });
    await act(owner, 'teams.credentials.limits.upsert', { resourceId, expectedRevision: resource.revision,
      limit: { subjectKind: 'each_member', subjectId: '', period: 'day', metric: 'inference_requests', maximum: '1', enabled: true } });
    expect(ProviderBrokerOpenResponseV1Schema.parse(await post(member.credentials.token, PROVIDER_BROKER_OPEN_HTTP_PATH_V1,
      { ...openRequest, refreshAuthority: authority }))).toMatchObject({ ok: true });
    // Editing the same limit retains the request already recorded in its window.
    // The next request must expose usage refusal rather than stale authority.
    expect(await admit()).toMatchObject({ ok: false, reasonCode: 'team_credential_usage_limit' });

    await act(owner, 'teams.members.remove', { v: 1, teamId, membershipId: membership.id });
    expect(await admit()).toMatchObject({ ok: false, reasonCode: 'operation_not_current' });
  } finally {
    try { await fixture?.stop(); } finally { await postgres?.stop(); }
  }
}

it('TH.J3 keeps the admitted Team broker job across a limit edit, refuses its next request at the ceiling, and ends it on membership removal',
  () => exerciseTeamCredentialJourney('broker-limit'));

it('F16 discovers an available Team model after an ordinary native launch',
  () => exerciseTeamCredentialJourney('direct'));

it('refuses a withdrawn Preset credential before birth and leaves the saved choice intact after a one-start override (Presets and Crews F16, PC-SPINE U1/U5 and PC-TEAM U3)',
  () => exerciseTeamCredentialJourney('preset'));

it('refuses a Crew lead without the selected credential and leaves unrelated member starts available (Presets and Crews F16, PC-SPINE U1/U5, Presets and Crews U3, PC-TEAM U3)',
  () => exerciseTeamCredentialJourney('crew'));

it('reopens a Team Project after its creator retires and withdraws only the saved credential grant (Team F3, PC-TEAM U2/U3 and PC-SPINE U1/U5)',
  () => exerciseTeamCredentialJourney('project-source'));

it('reopens a role-less Crew row and launches its saved model, permission and Team credential (Presets and Crews F5, U3 and PC-TEAM U3)',
  () => exerciseTeamCredentialJourney('crew-row'));
