import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DATABASE_ACCESS_READ_ACTION_ID_V1, DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_ROWS_EXPORT_ACTION_ID_V1,
  type DatabaseSelectedRowsExportInputV1,
} from '@happier-dev/database-protocol';
import {
  ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import { ACTION_INVOKE_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { HEALTH_CHECK_EVENT_REFS_V1, HEALTH_CHECK_SETUP_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import {
  WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema,
} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import {
  doesExternalActionConsumeRequesterAccountContentV1, projectExternalActionMachineRuntimeDemandV1,
} from '@happier-dev/protocol/actions/actionSpecs';
import {
  EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionResponseEnvelopeV2Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  openExternalActionResponseV2, sealExternalActionRequestV2,
} from '@happier-dev/protocol/actions/externalActionEncryption';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
  ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1,
  ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
  AccountApiTokenSelfV1Schema, AccountApiTokensCreateActionOutputV1Schema, AccountApiTokensListActionOutputV1Schema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ConnectedAccountAttemptResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import {
  DeploymentEnvironmentCreateIntentInputV1Schema, DeploymentEnvironmentCreateResultV1Schema,
  DeploymentEnvironmentGetResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createClientCredential } from '../../../sdk/src/clientCredential';
import { connect } from '../../../sdk/src/index';
import { createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';
import { startDatabaseWorkbenchInsightsFixture } from '../../src/testkit/databaseWorkbench';
import {
  assertDatabaseWorkbenchStopPolicy, readJson, requestJson, withEncryptedMint, withExternalPatMcpClient,
} from '../../src/testkit/databaseWorkbenchCallers';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startDeploymentProvidersHttp } from '../../src/testkit/deploymentProvidersHttp';
import { parseMcpActionExecuteResult } from '../../src/testkit/externalMcp';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const neonReadAction = { pluginId: 'happier.deploy.neon', localId: 'projects-list-read' };
const neonReadActionId = formatQualifiedPluginActionId(neonReadAction);

function neonReadGrant(machineId: string) {
  return {
    ...API_TOKEN_FULL_GRANT_V1,
    actions: { families: [], ids: [neonReadActionId] },
    targets: { machines: [machineId], sessions: [] },
    approve: false,
  };
}

type ProjectHome = Awaited<ReturnType<typeof startProjectDaemonFixture>>;

const providerPreload = new URL('../../src/testkit/deploymentProvidersHttpPreload.mjs', import.meta.url).href;

describe('encrypted Neon callers', () => {
  let testDir: string;
  let provider: Awaited<ReturnType<typeof startDeploymentProvidersHttp>>;
  let home: ProjectHome;

  beforeAll(async () => {
    const { prepareSourceCliPluginUiArtifacts } = await import('../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs');
    expect(await prepareSourceCliPluginUiArtifacts({
      repoRoot: repoRootDir(), workspaceNames: ['plugins-deployment-neon'],
    })).toMatchObject({ pluginFailures: [] });
    testDir = await mkdtemp(join(tmpdir(), 'happier-dbw-callers-'));
    provider = await startDeploymentProvidersHttp({ seedManagedProjects: true });
    home = await startProjectDaemonFixture({
      testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
      serverEnv: { ...provider.env, NODE_ENV: process.env.NODE_ENV, HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' }, serverPreloadModules: [providerPreload],
    });
  }, 0);

  afterAll(async () => {
    try { await home?.stop(); } finally {
      try { await provider?.stop(); } finally {
        if (testDir) await rm(testDir, { recursive: true, force: true });
      }
    }
  });

  describe('connected Neon Account', () => {
    let owner: Awaited<ReturnType<ProjectHome['createAccount']>>;
    let machine: Awaited<ReturnType<ProjectHome['enrollDaemon']>>;
    const readProviderEnv = () => ({ ...provider.env, NODE_OPTIONS: `${home.sourceOptions} --import ${providerPreload}` });

    beforeAll(async () => {
      owner = await home.createAccount('owner');
      machine = await home.enrollDaemon(owner, { env: readProviderEnv() });
    }, 0);

    it('offers the same connected Neon Account to signed CLI and full-grant SDK, sealed HTTP, and External MCP', async () => {
      const { actionServerApiUrl: endpoint, serverId, sourceOptions } = home;
      const accountId = readAccountIdFromToken(owner.auth.token);
      if (!accountId) throw new Error('Missing fixture Account ID');
      const cli = await owner.actionsFromEnrolledCli(machine);
      const machineId = machine.target.machineId;
      const target = { kind: 'machine', machineId } as const;
      const service = { pluginId: neonReadAction.pluginId, localId: 'neon' };
      async function executeSigned(actionId: ActionId, input: unknown) {
        const execution = await cli.execute(actionId, input, {
          presentUserConfirmation: { actionId },
        });
        if (!execution.ok) throw new Error(`Signed Action ${actionId} failed (${execution.errorCode})`);
        return execution.result;
      }

      const attempt = ConnectedAccountAttemptResponseSchema.parse(await executeSigned(
        'connectedServices.authentication.beginConnect', { service, modeId: 'token' },
      ));
      if (attempt.status !== 'configurationRequired') throw new Error(`Connect start returned ${attempt.status}`);
      const configuration = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.replace'].parse(
        await executeSigned('connectedServices.configuration.replace', {
          target: { kind: 'attempt', attemptId: attempt.attemptId }, expectedRevision: null,
          values: { organizationId: provider.neon.organizationId }, secretValues: {},
        }),
      );
      const begun = ConnectedAccountAttemptResponseSchema.parse(await executeSigned(
        'connectedServices.authentication.continueConnect',
        { attemptId: attempt.attemptId, expectedConfigurationRevision: configuration.revision },
      ));
      if (begun.status !== 'awaitingManual') throw new Error(`Connect continuation returned ${begun.status}`);
      const connected = ConnectedAccountAttemptResponseSchema.parse(await executeSigned(
        'connectedServices.authentication.submitManual',
        { attemptId: begun.attemptId, fields: { token: 'neon-callers-fixture-only' } },
      ));
      if (connected.status !== 'connected') throw new Error(`Connect submission returned ${connected.status}`);

      const projectSource = ProjectSourcesReadOutputV1Schema.parse(await executeSigned('projects.sources.create', {
        serverId, name: 'Neon caller fixture', requestKey: randomUUID(), defaultRef: 'main',
        repository: {
          provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
          repository: { nameWithOwner: 'journey/database', cloneUrl: 'https://github.com/journey/database.git' },
          protocol: 'https',
        },
      }));
      if (!projectSource.ok) throw new Error(`Fixture Project Source failed (${projectSource.error})`);
      const environmentAction = 'deployments.environments.create';
      const creation = await cli.executeReviewed(environmentAction, DeploymentEnvironmentCreateIntentInputV1Schema.parse({
        serverId, projectSourceId: projectSource.source.id, name: 'Neon caller fixture',
        requestKey: randomUUID(), definition: { from: 'repository', ref: 'main' }, retainPreviousDeployments: 1,
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
      }), { externalActionTarget: target, presentUserConfirmation: { actionId: environmentAction } });
      if (!creation.ok) throw new Error(`Fixture Environment Action failed (${creation.errorCode})`);
      const environment = DeploymentEnvironmentCreateResultV1Schema.parse(creation.result);
      if (!environment.ok) throw new Error(`Fixture Environment failed (${environment.error})`);
      const address = { serverId, environmentId: environment.environmentId };
      const detail = DeploymentEnvironmentGetResultV1Schema.parse(await executeSigned('deployments.environments.get', address));
      if (!detail.ok) throw new Error(`Fixture Environment read failed (${detail.error})`);

      const input = {
        action: neonReadAction, input: {
          v: 1, ...address, expectedRevision: detail.environment.revision,
          providerAccountId: provider.neon.organizationId, credentialRef: connected.account,
          providerEnvironment: { kind: 'native', selection: {} },
          credentialPrincipal: {
            kind: 'account', accountId, purpose: { consumer: neonReadAction, purpose: 'deploy-manage' },
            target: { kind: 'account', account: connected.account },
          },
        },
      };
      const expected = { projects: [{ providerProjectId: provider.neon.projectId }] };
      const signed = await runCliJson({
        testDir, cliHomeDir: machine.homeDir, serverUrl: endpoint, webappUrl: home.server.baseUrl,
        label: 'signed-neon-project-list', env: { ...process.env, ...readProviderEnv() },
        args: ['actions', 'invoke', neonReadActionId, '--machine-id', machineId, '--input-json', JSON.stringify(input.input), '--json'],
        acceptedExitCodes: [1], launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
      });
      expect.soft(signed, 'Signed CLI').toMatchObject({ ok: true, kind: 'actions_invoke', data: expected });
      expect.soft(provider.entries().map(({ method, path }) => ({ method, path })), 'Signed CLI provider request')
        .toContainEqual({ method: 'GET', path: `/api/v2/projects?org_id=${provider.neon.organizationId}` });

      await withEncryptedMint(home, owner, async ({ tokenId, label, access, formatCredential }) => {
        const issued = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
          endpoint, owner.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label, encryption: { access } },
        ));
        expect(issued.apiToken).toMatchObject({ hasEncryptionAccess: true, grant: API_TOKEN_FULL_GRANT_V1 });
        const token = formatCredential(issued.token);
        const sdk = connect({ endpoint, token });
        try {
          await expect.soft(sdk.actions.execute(ACTION_INVOKE_ACTION_ID_V1, input, { target }),
            'SDK full grant').resolves.toMatchObject(expected);
          const credential = createClientCredential(token);
          try {
            const encryption = credential.encryption;
            if (!encryption) throw new Error('Protected fixture token omitted encryption');
            const { bearer } = credential;
            const material = await encryption.getMaterial(
              () => readJson(endpoint, bearer, ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, {}),
            );
            const currentness = AccountEncryptionCurrentnessResponseSchema.parse(
              await readJson(endpoint, bearer, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1),
            );
            const actionId = ACTION_INVOKE_ACTION_ID_V1;
            const binding = {
              serverIdentityId: serverId, accountId, credentialId: tokenId, actionId, requestId: randomUUID(), target,
            };
            if (currentness.mode !== 'e2ee' || currentness.accountScopedWriteV2At == null) {
              throw new Error('Expected the fixture Home to enable current Account content frames');
            }
            const writePolicy = admitAccountWritePolicy({
              mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At,
            });
            const apiTokenContentAccess = doesExternalActionConsumeRequesterAccountContentV1({ actionId, input, target })
              ? encryption.apiTokenContentAccess(writePolicy.writeRule === 'current') : null;
            const envelope = sealExternalActionRequestV2({
              binding, input, material, writePolicy, randomBytes,
              projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
              ...(apiTokenContentAccess ? { apiTokenContentAccess } : {}),
            });
            const response = ExternalActionResponseEnvelopeV2Schema.parse(
              await readJson(endpoint, bearer, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 + actionId, envelope),
            );
            expect.soft(openExternalActionResponseV2({ binding, material, request: envelope, envelope: response }),
              'Raw HTTP full grant').toMatchObject({ ok: true, result: expected });
          } finally {
            credential.dispose();
          }
          const missingMachineId = randomUUID();
          await expect.soft(sdk.actions.execute(ACTION_INVOKE_ACTION_ID_V1, input, {
            target: { kind: 'machine', machineId: missingMachineId },
          })).rejects.toMatchObject({ code: 'target_not_local' });
          await checkExternalMcp({
            testDir, endpoint, sourceOptions, token, input: input.input, machineId, missingMachineId, expected,
          });
        } finally {
          await sdk.close();
        }
      });
    });
  });

  it('reopens an encrypted Resource only with proven API-token content custody', async () => {
    const owner = await home.createAccount('resource-owner');
    const endpoint = home.actionServerApiUrl;
    const machine = await home.enrollDaemon(owner);
    const cli = await owner.actionsFromEnrolledCli(machine);
    const body = `Published Resource ${randomUUID()}`;
    const actionId = 'artifact.create';
    const created = await cli.execute(actionId, { header: { title: 'Published Resource' }, body }, {
      presentUserConfirmation: { actionId },
    });
    if (!created.ok) throw new Error(`Resource creation failed (${created.errorCode})`);
    const { artifactId } = ArtifactActionOutputSchemasV1[actionId].parse(created.result);
    const target = { kind: 'machine', machineId: machine.target.machineId } as const;

    await withEncryptedMint(home, owner, async ({ tokenId, label, access, formatCredential }) => {
      const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
        endpoint, owner.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label, encryption: { access } },
      ));
      const bearerOnly = connect({ endpoint, token });
      const protectedSdk = connect({ endpoint, token: formatCredential(token) });
      try {
        await expect(bearerOnly.actions.execute('artifact.get', { artifactId }, { target }))
          .rejects.toMatchObject({ code: 'client_required' });
        await expect(protectedSdk.actions.execute('artifact.get', { artifactId }, { target }))
          .resolves.toMatchObject({ artifact: { artifactId, body } });
      } finally {
        await Promise.all([bearerOnly.close(), protectedSdk.close()]);
      }
    });
  });

  it('reopens and edits a saved encrypted Monitoring check with requester token custody', async () => {
    const { actionServerApiUrl: endpoint, serverId } = home;
    const owner = await home.createAccount('monitoring-owner');
    const machine = await home.enrollDaemon(owner, { env: { ...provider.env, NODE_OPTIONS: `${home.sourceOptions} --import ${providerPreload}`, HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
    const { machineId } = machine.target;
    const target = { kind: 'machine', machineId } as const;
    const cli = await owner.actionsFromEnrolledCli(machine);
    async function signed(actionId: ActionId, input: unknown) {
      const result = await cli.executeReviewed(actionId, input, {
        externalActionTarget: target, presentUserConfirmation: { actionId },
      });
      if (!result.ok) throw new Error(`Signed ${actionId} failed (${result.errorCode}, ${result.failureCause?.phase ?? "unknown phase"})`);
      return result.result;
    }
    const source = ProjectSourcesReadOutputV1Schema.parse(await signed('projects.sources.create', {
      serverId, name: 'Monitoring custody fixture', requestKey: randomUUID(), defaultRef: 'main',
      repository: {
        provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'journey/monitoring', cloneUrl: 'https://github.com/journey/monitoring.git' },
        protocol: 'https',
      },
    }));
    if (!source.ok) throw new Error(`Project creation failed (${source.error})`);
    const projectSourceId = source.source.id;
    const created = DeploymentEnvironmentCreateResultV1Schema.parse(await signed('deployments.environments.create', {
      serverId, projectSourceId, name: 'Monitoring custody fixture', requestKey: randomUUID(),
      definition: { from: 'repository', ref: 'main' }, retainPreviousDeployments: 1,
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
    }));
    if (!created.ok) throw new Error(`Environment creation failed (${created.error})`);
    const environmentId = created.environmentId;
    const eventRef = HEALTH_CHECK_EVENT_REFS_V1.status;
    const catalog = WorkflowEventsListOutputV1Schema.parse(await signed('workflow.events.list', machine.target));
    const observer = catalog.events.find(entry => entry.event.identity.pluginId === eventRef.pluginId
      && entry.event.identity.localId === eventRef.localId)?.observationBinding?.materializationRef;
    if (!observer || observer.machineId !== machineId) throw new Error('Monitoring watcher was not installed on the fixture Machine');
    const checkId = randomUUID();
    const check = { checkId, kind: { pluginId: eventRef.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
      config: { endpoint: 'http://127.0.0.1:9/health', expectStatus: 200 }, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 };
    const setup = async (checks: readonly (typeof check)[]) => {
      const { sourceInstanceId, sourceContractVersion, sourceConfig, displayLabel } = PluginEventAutomationSetupResultV1Schema.parse(
        await signed(ACTION_INVOKE_ACTION_ID_V1, { action: HEALTH_CHECK_SETUP_ACTION_REF_V1,
          input: { v: 1, subject: { kind: 'environment', environmentId }, checks,
            alerts: { channels: [], phases: ['open', 'recovered'] } } }),
      );
      return { kind: 'pluginEvent', eventRef, sourceInstanceId, sourceContractVersion, sourceConfig,
        displayLabel, filter: null, maximumObservationAgeMs: null,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: observer } } as const;
    };
    const trigger = await setup([check]);
    const saved = WorkflowTriggerWriteResultV1Schema.parse(await signed('workflow.trigger.add', {
      name: 'Owned Monitor', observationOnly: { kind: 'observationOnly', deploymentEnvironment: { serverId, projectSourceId, environmentId } },
      trigger: { ...trigger, enabled: true },
    }));
    const { triggerId } = saved;
    if (!triggerId) throw new Error('Monitoring creation did not return a trigger ID');
    const { automationId } = saved.set;
    const selection = { healthSource: { environmentId } };
    const original = WorkflowTriggerListResultV1Schema.parse(await signed('workflow.trigger.list', selection));
    const retained = original.healthSources?.find(row => row.automationId === automationId && row.triggerId === triggerId);
    if (retained?.templateVersion === undefined) throw new Error('Signed Monitoring selection omitted the saved trigger revision');
    expect(retained.source.checks).toEqual([expect.objectContaining({ checkId })]);
    const updatedCheckId = randomUUID();
    const mutation = { automationId, triggerId, expectedRevision: retained.templateVersion, patch: {
      trigger: await setup([check, { ...check, checkId: updatedCheckId }]),
    } };

    await withEncryptedMint(home, owner, async ({ tokenId, label, access, formatCredential }) => {
      const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
        endpoint, owner.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label, encryption: { access } },
      ));
      const bearerOnly = connect({ endpoint, token });
      const requester = connect({ endpoint, token: formatCredential(token) });
      try {
        await expect.soft(bearerOnly.actions.execute('workflow.trigger.list', selection, { target }))
          .rejects.toMatchObject({ code: 'client_required' });
        await expect.soft(requester.actions.execute('workflow.trigger.list', selection, { target }))
          .resolves.toMatchObject({ healthSources: [{ automationId, triggerId, source: { checks: [expect.objectContaining({ checkId })] } }] });
        const update = requester.actions.execute('workflow.trigger.update', mutation, { target });
        await expect(update).resolves.toMatchObject({ kind: 'approval_request_created', actionId: 'workflow.trigger.update' });
        const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(await update);
        const beforeDecision = WorkflowTriggerListResultV1Schema.parse(await signed('workflow.trigger.list', selection));
        expect(beforeDecision.healthSources).toMatchObject([{ automationId, triggerId, templateVersion: retained.templateVersion,
          source: { checks: [expect.objectContaining({ checkId })] } }]);
        const decided = await owner.executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' });
        expect(decided).toMatchObject({ ok: true, result: { status: 'executed',
          execution: { ok: true, result: { set: { automationId } } } } });
      } finally {
        await Promise.all([bearerOnly.close(), requester.close()]);
      }
    });
    const other = await home.createAccount('separate-monitoring-requester');
    await withEncryptedMint(home, other, async ({ tokenId, label, access, formatCredential }) => {
      const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
        endpoint, other.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label, encryption: { access } },
      ));
      const requester = connect({ endpoint, token: formatCredential(token) });
      try {
        await expect(requester.actions.execute('workflow.trigger.list', selection, { target }))
          .rejects.toMatchObject({ code: 'target_not_local' });
        await expect(requester.actions.execute('workflow.trigger.update', mutation, { target }))
          .rejects.toMatchObject({ code: 'target_not_local' });
      } finally { await requester.close(); }
    });
    const readback = WorkflowTriggerListResultV1Schema.parse(await signed('workflow.trigger.list', selection));
    expect(readback.healthSources).toMatchObject([{ automationId, triggerId, templateVersion: retained.templateVersion + 1,
      source: { checks: [expect.objectContaining({ checkId }), expect.objectContaining({ checkId: updatedCheckId })] } }]);
  });

  it('refuses restricted E2EE content access before issuing a Neon token', async () => {
    const owner = await home.createAccount('restricted-owner');
    const endpoint = home.actionServerApiUrl;
    await withEncryptedMint(home, owner, async ({ tokenId, label, access }) => {
      const denied = await requestJson(endpoint, owner.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, {
        tokenId, label, encryption: { access }, grant: neonReadGrant(randomUUID()),
      });
      expect(denied.status).toBe(403);
      expect(denied.data).toMatchObject({ error: 'credential_scope_denied' });
      const list = AccountApiTokensListActionOutputV1Schema.parse(await readJson(
        endpoint, owner.auth.token, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, {},
      ));
      expect(list.tokens.map(token => token.tokenId)).not.toContain(tokenId);
    });
  });
});

it('issues a Plain token with only the requested Neon Action and Machine', async () => {
  const testDir = await mkdtemp(join(tmpdir(), 'happier-dbw-callers-plain-'));
  let home: Awaited<ReturnType<typeof startServerLight>> | undefined;
  try {
    home = await startServerLight({ testDir, dbProvider: 'sqlite', extraEnv: {
      NODE_OPTIONS: withWorkspaceSourceRuntime(process.env).NODE_OPTIONS,
      HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
      HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
    } });
    const endpoint = home.baseUrl;
    const signed = await createTestAccountRecoveryAuth(endpoint, await createTestAuth(endpoint, { allowPlain: true }));
    const accountId = readAccountIdFromToken(signed.token);
    if (!accountId) throw new Error('Missing fixture Account ID');
    const tokenId = randomUUID();
    const grant = neonReadGrant(randomUUID());
    const label = await prepareCliPrivateLabel({
      endpoint, token: signed.token, accountId, accountMode: 'plain',
      recipientCensusPath: PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
      binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: 'Plain Neon caller fixture',
    });
    const issued = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
      endpoint, signed.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label, grant },
    ));
    expect(issued.apiToken.hasEncryptionAccess).toBe(false);
    const self = AccountApiTokenSelfV1Schema.parse(await readJson(endpoint, issued.token, ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1));
    expect(self).toMatchObject({ accountId, accountEncryptionMode: 'plain', credentialId: tokenId });
    expect(self.grant).toEqual(grant);
  } finally {
    try { await home?.stop(); } finally { await rm(testDir, { recursive: true, force: true }); }
  }
});

// Home migrations, daemon enrollment, and plugin registration took up to ten minutes on a large worker.
const databaseWorkbenchJourneyTimeout = 12 * 60_000;

describe('database Access PAT callers', () => {
  let testDir: string;
  let home: Awaited<ReturnType<typeof startDatabaseWorkbenchInsightsFixture>>;

  // Keep cold Home and plugin startup on the fixture lifecycle, as for the Neon callers.
  beforeAll(async () => {
    testDir = await mkdtemp(join(tmpdir(), 'happier-dbw-callers-access-'));
    home = await startDatabaseWorkbenchInsightsFixture({
      testDir,
      accountEncryptionMode: 'plain',
      daemonAuthentication: 'existing-terminal',
      serverEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
      },
    });
  }, 0);

  afterAll(async () => {
    try { await home?.stop(); } finally {
      if (testDir) await rm(testDir, { recursive: true, force: true });
    }
  });

  it('refuses Database Access Set through a read-only PAT and preserves the grant', async () => {
    const { owner, machine, targets, actionServerApiUrl: endpoint } = home;
    const { machineId } = machine.target;
    const target = targets.selected;
    const route = { target: { kind: 'machine', machineId } } as const;
    const grant = {
      ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: [DATABASE_ROWS_EXPORT_ACTION_ID_V1] },
      targets: { machines: [machineId], sessions: [] },
      approve: false,
    };
    const accountId = readAccountIdFromToken(owner.auth.token);
    if (!accountId) throw new Error('Missing fixture Account ID');
    const tokenId = randomUUID();
    const label = await prepareCliPrivateLabel({
      endpoint, token: owner.auth.token, accountId, accountMode: 'plain',
      recipientCensusPath: PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
      binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: 'Database access caller fixture',
    });
    const issued = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
      endpoint, owner.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label, grant },
    ));
    const sdk = connect({ endpoint, token: issued.token });
    try {
      const selection: DatabaseSelectedRowsExportInputV1 = {
        format: 'csv',
        result: {
          columns: [{ name: 'id', nativeType: 'bigint', semanticType: 'integer' }],
          rows: [{ cells: [{ type: 'integer', value: '7' }] }],
          completeness: { complete: true },
        },
      };
      await expect(sdk.actions.invoke(DATABASE_ROWS_EXPORT_ACTION_ID_V1, selection, route))
        .resolves.toMatchObject({ format: 'csv', rowCount: 1, content: 'id\r\n7' });

      const before = await home.executeDatabaseAsPerson(DATABASE_ACCESS_READ_ACTION_ID_V1, { target });
      expect(before).toMatchObject({ ok: true, result: { setBy: 'machine', agentAccess: 'readWriteAsk' } });
      if (!before.ok) throw new Error(`Fixture owner Access Read refused (${before.errorCode})`);
      await expect(sdk.actions.invoke(DATABASE_ACCESS_SET_ACTION_ID_V1, { target, agentAccess: 'none' }, route))
        .rejects.toMatchObject({ code: 'credential_scope_denied' });
      const after = await home.executeDatabaseAsPerson(DATABASE_ACCESS_READ_ACTION_ID_V1, { target });
      expect(after).toMatchObject({ ok: true, result: before.result });
    } finally {
      await sdk.close();
    }
  }, databaseWorkbenchJourneyTimeout);
});

it('honors standalone MCP Stop policy while the public API can stop and recover', async () => {
  const testDir = await mkdtemp(join(tmpdir(), 'happier-dbw-callers-stop-'));
  let fixture: Awaited<ReturnType<typeof startDatabaseWorkbenchInsightsFixture>> | undefined;
  try {
    fixture = await startDatabaseWorkbenchInsightsFixture({ testDir });
    const { owner, machine, postgres, sourceOptions } = fixture;
    const cli = await owner.actionsFromEnrolledCli(machine);
    const policy = { actionId: ACTION_OPERATION_CANCEL_ACTION_ID_V1, audience: 'mcp' } as const;
    await assertDatabaseWorkbenchStopPolicy({
      testDir, sourceOptions, home: fixture, owner, address: machine.target, target: fixture.targets.selected,
      recovery: { sql: "SELECT 'after_stop' AS result", value: 'after_stop' },
      executeAsPerson: (id, input) => owner.execute(id, input),
      sql: query => postgres.sql('dbw_selected', query),
      async setPolicy(mode) {
        expect(await cli.executeReviewed('actions.policy.set', { ...policy, mode }))
          .toMatchObject({ ok: true, result: { ...policy, mode } });
        expect(await cli.execute('actions.policy.get', policy))
          .toMatchObject({ ok: true, result: { ...policy, mode } });
      },
    });
  } finally {
    try { await fixture?.stop(); } finally { await rm(testDir, { recursive: true, force: true }); }
  }
}, databaseWorkbenchJourneyTimeout);

async function checkExternalMcp(params: Readonly<{
  testDir: string; endpoint: string; sourceOptions: string; token: string; input: unknown;
  machineId: string; missingMachineId: string; expected: unknown;
}>) {
  await withExternalPatMcpClient(params, async client => {
    const execute = async (machineId: string) => parseMcpActionExecuteResult(
      await client.callTool({ name: ACTION_EXECUTE_TOOL_NAME, arguments: {
        actionId: neonReadActionId, input: params.input, machineId,
      } }),
    );
    expect.soft(await execute(params.machineId), 'External MCP selected Machine')
      .toMatchObject({ ok: true, result: params.expected });
    expect.soft(await execute(params.missingMachineId), 'External MCP typed placement refusal')
      .toMatchObject({ ok: false, errorCode: 'target_not_local' });
  });
}
