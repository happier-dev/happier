import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { decodeBase64 } from 'privacy-kit';
import {
  API_TOKEN_FULL_GRANT_V1,
  type ApiTokenGrantV1,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  MachineOperationProtocolCapabilitiesV1Schema,
  encodePlainMachineStoredContent,
  signAccountContentKeyBindingV1,
} from '@happier-dev/protocol';
import {
  MachineProvisionerContributionV1Schema,
  defineMachineProvisionerSchemas,
  MachineProvisionerCheckResultProtocolV1Schema,
  MachineProvisionerBootstrapCarrierV1Schema,
  MachineProvisionerObservationV1Schema,
  MachineProvisionerPowerResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import {
  defineProtocolObject,
  defineProtocolString,
} from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import {
  ExternalActionExecutionAuthorizationV1Schema,
  bindExternalActionExecutionAuthorizationHttpPathV1,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountServerActionDeps } from '../../../../../cli/src/api/accountServerActionDeps';
import { installAxiosFastifyAdapter } from '../../../../../cli/src/testkit/http/axiosAdapter';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { auth } from '@/app/auth/auth';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createMachineTerminalTokenForTests } from '@/testkit/machineTerminal.testkit';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { registerManagedMachineRoutes } from './managedRoutes';

/**
 * C115: owner Stop/Delete of a controllerless managed row through the real
 * Account root issuance, HTTP authentication, signed-request verifier and
 * managed admission. Only the remote daemon is replaced: the test signs the
 * exact POST with the installed daemon key, as the daemon does.
 */
describe('controllerless managed row owner control through real signed issuance', () => {
  const homeId = `srv_${'c'.repeat(32)}`;
  let harness: LightSqliteHarness;
  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-managed-controllerless-',
      initAuth: true,
      initEncrypt: true,
      env: {
        HAPPIER_SERVER_IDENTITY_ID: homeId,
        AUTH_REQUIRED_LOGIN_PROVIDERS: '',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      },
    });
  }, 180_000);
  afterAll(async () => {
    if (harness) await harness.close();
  });

  const provisioner = MachineProvisionerContributionV1Schema.parse({
    id: 'cloud',
    title: 'Cloud',
    icon: 'machine',
    resourceKind: 'vm',
    schemaVersion: 1,
    launchSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    resourceSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    platforms: ['linux'],
    prerequisites: [],
    billing: { location: 'cloud', stoppedBilling: 'not-billed' },
    retention: { supportedIntents: ['start', 'stop', 'delete'] },
    actions: {
      check: 'check',
      acquire: 'acquire',
      bootstrap: 'bootstrap',
      inspect: 'inspect',
      power: 'power',
      destroy: 'destroy',
    },
  });
  const launch = {
    provider: { pluginId: 'fixture.controllerless', localId: 'cloud' },
    schemaVersion: 1,
    name: 'Cloud',
    choices: {},
  };
  const reviewedFacts = {
    launch,
    provisioner,
    optionStatus: 'current',
    billing: provisioner.billing,
    prerequisites: [],
    retentionCapabilities: provisioner.retention,
    retention: { kind: 'until-delete' },
    wakeOnAcceptedMessage: true,
  };
  const roles = defineMachineProvisionerSchemas({
    launch: defineProtocolObject({}, { policy: 'closed' }),
    resource: defineProtocolObject(
      { id: defineProtocolString() },
      { policy: 'closed' },
    ),
  });
  const declaration = createReleaseLessDeclarationV1(
    PluginManifestV2Schema.parse({
      schemaVersion: 2,
      id: launch.provider.pluginId,
      version: '1.0.0',
      displayName: 'Controllerless fixture',
      engines: { happier: '^1.0.0' },
      runtime: { apiVersion: 1 },
      contributes: {
        machineProvisioners: [provisioner],
        actions: [
          {
            id: 'check',
            inputSchema: roles.checkInput.jsonSchema,
            resultSchema:
              MachineProvisionerCheckResultProtocolV1Schema.jsonSchema,
          },
          {
            id: 'acquire',
            inputSchema: roles.acquireInput.jsonSchema,
            resultSchema: roles.acquireResult.jsonSchema,
          },
          {
            id: 'bootstrap',
            inputSchema: roles.bootstrapInput.jsonSchema,
            resultSchema: MachineProvisionerBootstrapCarrierV1Schema.jsonSchema,
          },
          {
            id: 'inspect',
            inputSchema: roles.resourceInput.jsonSchema,
            resultSchema: MachineProvisionerObservationV1Schema.jsonSchema,
          },
          {
            id: 'power',
            inputSchema: roles.powerInput.jsonSchema,
            resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema,
          },
          {
            id: 'destroy',
            inputSchema: roles.resourceInput.jsonSchema,
            resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema,
          },
        ].map((action) => ({
          ...action,
          title: action.id,
          execution: { target: 'daemon' },
          surfaces: ['plugin'],
          scopes: ['global'],
          dangerLevel: 'safe',
        })),
      },
    }),
  );
  const capabilities = MachineOperationProtocolCapabilitiesV1Schema.parse({
    externalActionExecutionAuthorization: { protocolVersions: [1] },
  });

  async function account(encryptionMode: 'plain' | 'e2ee' = 'plain') {
    const recoverySecret = encryptionMode === 'e2ee' ? tweetnacl.randomBytes(32) : null;
    const signing = recoverySecret ? tweetnacl.sign.keyPair.fromSeed(recoverySecret) : null;
    const content = signing ? tweetnacl.box.keyPair() : null;
    let created = await db.account.create({
      data: { encryptionMode, ...(signing && content ? {
        publicKey: Buffer.from(signing.publicKey).toString('hex'),
        contentPublicKey: new Uint8Array(content.publicKey),
        contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey,
          contentPublicKey: content.publicKey }),
      } : {}) },
    });
    if (recoverySecret) {
      await enrollE2eeFixtureAccount(created.id, recoverySecret);
      created = await db.account.update({ where: { id: created.id }, data: { accountScopedWriteV2At: null } });
    }
    await db.accountPluginIntent.create({
      data: {
        accountId: created.id,
        pluginId: launch.provider.pluginId,
        enabled: true,
        writableCollections: [],
        releaseLessDeclaration: declaration,
      },
    });
    return created;
  }
  /** An installed Account daemon: the executor the live CLI identity used. */
  async function daemon(accountId: string, mode: 'plain' | 'e2ee' = 'plain') {
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({
      data: {
        id: randomUUID(),
        accountId,
        installationId: randomUUID(),
        installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        ...(mode === 'e2ee' ? { installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey) } : {}),
        active: true,
        lastActiveAt: new Date(),
        pluginMaterializationRevision: BigInt(1),
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: capabilities,
        metadata: mode === 'e2ee' ? 'retained-machine-ciphertext' : encodePlainMachineStoredContent({
          host: 'daemon',
          platform: 'linux',
          happyCliVersion: 'test',
          homeDir: '/home/daemon',
          happyHomeDir: '/home/daemon/.happier',
        }),
        dataEncryptionKey: mode === 'e2ee' ? null : decodeBase64(
          MACHINE_PLAIN_DATA_KEY_MARKER,
          'base64',
        ),
      },
    });
    await db.pluginMachineMaterialization.create({
      data: {
        accountId,
        serverIdentityId: homeId,
        machineId: machine.id,
        materializationId: machine.installationId!,
        pluginId: launch.provider.pluginId,
        version: '1.0.0',
        sourceClass: 'bundledFirstParty',
        portableRelease: false,
        archiveDigestSha256: declaration.manifestDigestSha256,
        uiArtifacts: [],
        enabled: true,
        trustState: 'trusted',
        observedAt: new Date(),
      },
    });
    return { machine, keys };
  }
  type Daemon = Awaited<ReturnType<typeof daemon>>;
  const share = (
    ownerId: string,
    machineId: string,
    accountId: string,
    level: 'view' | 'admin',
  ) =>
    inTx((tx) =>
      setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: ownerId,
        machineId,
        principal: { kind: 'account', accountId },
        level,
      }),
    );
  /** A bound cloud row whose controller was cleared and whose guest never enrolled (C115). */
  const managedRow = (
    custodianAccountId: string,
    controller?: { id: string; installationId: string | null },
  ) =>
    db.managedMachine.create({
      data: {
        homeId,
        custodianAccountId,
        admittedActionRequestId: randomUUID(),
        admittedInput: { enrollmentAccountId: custodianAccountId },
        launch,
        reviewedFacts,
        allocation: 'bound',
        resource: {
          contributionRef: launch.provider,
          schemaVersion: 1,
          value: { id: 'paid' },
        },
        creationState: 'active',
        desired: 'start',
        desiredWhen: 'now',
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: true,
        ...(controller
          ? {
              controllerMachineId: controller.id,
              controllerInstallationId: controller.installationId,
            }
          : {}),
      },
    });
  const token = (accountId: string, kind: 'account' | 'terminal') =>
    auth.createToken(
      accountId,
      undefined,
      kind === 'terminal'
        ? { signIn: { none: "readiness" }, kind, authority: 'account_automation' }
        : { signIn: { none: "readiness" }, kind, authority: 'present_user' },
    );
  const stopInput = (managedId: string) => ({
    homeId,
    managedId,
    when: 'now' as const,
    intent: 'stop' as const,
    expectedRevision: 0,
  });
  const deleteInput = (managedId: string) => ({
    ...stopInput(managedId),
    intent: 'delete' as const,
    reviewedDependencies: true,
  });

  async function server() {
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app);
    registerManagedMachineRoutes(app);
    await app.ready();
    return app;
  }
  type App = Awaited<ReturnType<typeof server>>;

  /** The real Account root issuance for the invoking credential, as the CLI's Action receives it. */
  const issue = (
    app: App,
    bearer: string,
    actionId: string,
    executor: Daemon,
    input: unknown,
  ) =>
    app.inject({
      method: 'POST',
      url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
      headers: { authorization: `Bearer ${bearer}` },
      payload: {
        v: 1,
        machineId: executor.machine.id,
        envelope: {
          v: 1,
          requestId: randomUUID(),
          target: { kind: 'machine', machineId: executor.machine.id },
          input,
        },
      },
    });
  async function mint(
    app: App,
    bearer: string,
    actionId: string,
    executor: Daemon,
    input: unknown,
  ) {
    const minted = await issue(app, bearer, actionId, executor, input);
    expect(minted.statusCode, minted.body).toBe(200);
    return ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
  }
  type Root = Awaited<ReturnType<typeof mint>>;
  /** The daemon's exact signature over one managed POST for a minted root. */
  const signedHeaders = (
    root: Root,
    executor: Daemon,
    effectActionId: string,
    path: string,
    body: unknown,
  ) => ({
    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]:
      encodeExternalActionResolvedTargetV1(root.binding.target),
    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]:
      signExternalActionMachineRequestV1({
        authorizationToken: root.token,
        effectActionId,
        target: root.binding.target,
        installationId: executor.machine.installationId!,
        requestId: root.binding.requestId,
        method: 'POST',
        path,
        body,
        privateKey: executor.keys.secretKey,
      }),
  });
  const admitPath = '/v1/machines/managed/controller/admit-control';
  const admitControl = (
    app: App,
    root: Root,
    executor: Daemon,
    body: Readonly<{ action: string; input: unknown; requestId: string }>,
    effectActionId = body.action,
  ) =>
    app.inject({
      method: 'POST',
      url: admitPath,
      payload: body,
      headers: signedHeaders(root, executor, effectActionId, admitPath, body),
    });
  const readRow = (id: string) =>
    db.managedMachine.findUniqueOrThrow({ where: { id } });

  it.each(['plain', 'e2ee'] as const)('uses the owner Account bearer for controllerless Check on a %s Home', async (mode) => {
    const owner = await account(mode);
    const foreign = await account(mode);
    const host = await daemon(owner.id, mode);
    const row = await managedRow(owner.id);
    await db.managedMachine.update({ where: { id: row.id }, data: { allocation: 'confirmed-absent' } });
    const app = await server();
    const origin = 'http://controllerless-check.test';
    const restore = installAxiosFastifyAdapter({ app, origin });
    const input = { homeId, managedId: row.id };
    const executor = (bearer: string) => {
      const deps = createAccountServerActionDeps({ token: bearer, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: origin });
      return createActionExecutor({ managedMachineAction: deps.managedMachineAction });
    };
    const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: homeId } as const;
    try {
      const check = (bearer: string) => executor(bearer).execute('machines.managed.inspect', input, context);
      const ownerCheck = await check(await auth.createToken(owner.id, undefined, {
        signIn: 'new', kind: 'account', authority: 'present_user',
      }));
      expect(ownerCheck, JSON.stringify(ownerCheck)).toMatchObject({
        ok: true, result: { machine: { id: row.id, allocation: 'confirmed-absent' } },
      });
      const terminal = await createMachineTerminalTokenForTests({ accountId: owner.id, machineId: host.machine.id });
      expect(await executor(terminal).execute('machines.managed.get', input, context))
        .toMatchObject({ ok: true, result: { id: row.id } });
      expect(await check(terminal)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      const actionId = 'machines.managed.inspect';
      const target = { kind: 'machine', machineId: host.machine.id } as const;
      const issueCheck = () => mode === 'plain' ? issue(app, terminal, actionId, host, input)
        : app.inject({
          method: 'POST',
          url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
          headers: { authorization: `Bearer ${terminal}` },
          payload: { v: 1, machineId: target.machineId, envelope: sealExternalActionRequestV2({
            writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding: { serverIdentityId: homeId, accountId: owner.id,
              authentication: { kind: 'terminal', tokenEpoch: owner.tokenEpoch }, actionId, requestId: randomUUID(), target },
            input, material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(7) }, randomBytes: tweetnacl.randomBytes,
          }) },
        });
      const deps = createAccountServerActionDeps({ token: terminal, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: origin,
        externalActionMachineInstallationId: host.machine.installationId!,
        externalActionMachineRequestPrivateKey: host.keys.secretKey });
      const signedCheck = async () => {
        const issued = await issueCheck();
        expect(issued.statusCode, issued.body).toBe(200);
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
        return createActionExecutor({ managedMachineAction: deps.managedMachineAction }).execute(actionId, input, {
          ...context, externalActionContinuation: true, externalActionTarget: authorization.binding.target,
          externalActionExecutionAuthorization: authorization,
        });
      };
      const signed = await signedCheck();
      expect(signed, JSON.stringify(signed)).toMatchObject({ ok: true, result: { machine: { id: row.id } } });
      await share(owner.id, host.machine.id, foreign.id, 'admin');
      const shared = await signedCheck();
      expect(shared, JSON.stringify(shared)).toMatchObject({ ok: false, errorCode: 'controller_unavailable',
        error: expect.stringContaining('retry') });
      const foreignBearer = await auth.createToken(foreign.id, undefined, {
        signIn: 'new', kind: 'account', authority: 'present_user',
      });
      const foreignCheck = await check(foreignBearer);
      expect(foreignCheck).toMatchObject({ ok: false, errorCode: expect.stringMatching(/^(permission_denied|managed_not_found)$/) });
    } finally {
      restore();
      await app.close();
    }
  });

  // The live identity's daemon is shared with another Account, so only the
  // owner proof (not the unshared-daemon fallback) can admit it.
  it.each(['terminal', 'account'] as const)(
    'admits the owner’s %s credential: Stop is controller_unavailable, Delete reaches cleanup',
    async (kind) => {
      const owner = await account();
      const other = await account();
      const executor = await daemon(owner.id);
      await share(owner.id, executor.machine.id, other.id, 'admin');
      const app = await server();
      try {
        const bearer = kind === 'terminal'
          ? await createMachineTerminalTokenForTests({ accountId: owner.id, machineId: executor.machine.id })
          : await token(owner.id, kind);
        const stopRow = await managedRow(owner.id);
        const stopRoot = await mint(
          app,
          bearer,
          'machines.managed.power.set',
          executor,
          stopInput(stopRow.id),
        );
        const stopped = await admitControl(app, stopRoot, executor, {
          action: 'machines.managed.power.set',
          input: stopInput(stopRow.id),
          requestId: stopRoot.binding.requestId,
        });
        expect(stopped.statusCode, stopped.body).toBe(409);
        expect(stopped.json()).toEqual({ code: 'controller_unavailable' });
        expect(await readRow(stopRow.id)).toEqual(stopRow);

        const deleteRow = await managedRow(owner.id);
        const deleteRoot = await mint(
          app,
          bearer,
          'machines.managed.delete',
          executor,
          deleteInput(deleteRow.id),
        );
        const body = {
          action: 'machines.managed.delete',
          input: deleteInput(deleteRow.id),
          requestId: deleteRoot.binding.requestId,
        };
        const deleted = await admitControl(app, deleteRoot, executor, body);
        expect(deleted.statusCode, deleted.body).toBe(200);
        expect(deleted.json().machine).toMatchObject({
          id: deleteRow.id,
          allocation: 'bound',
          desired: 'delete',
          intentRevision: 1,
          cleanup: { disposition: 'pending' },
        });
        expect(deleted.json().machine.controller).toBeUndefined();
        // The exact signed request replays its admitted result; it never admits twice.
        const replayed = await admitControl(app, deleteRoot, executor, body);
        expect(replayed.statusCode, replayed.body).toBe(200);
        expect(replayed.json()).toMatchObject({
          replayed: true,
          machine: { intentRevision: 1 },
        });
        // Native cleanup continues on the same signed root.
        const correlation = {
          homeId,
          managedId: deleteRow.id,
          requestId: deleteRoot.binding.requestId,
          expectedIntentRevision: 1,
        };
        const submitPath = '/v1/machines/managed/controller/submit-intent';
        const submitted = await app.inject({
          method: 'POST',
          url: submitPath,
          payload: correlation,
          headers: signedHeaders(
            deleteRoot,
            executor,
            'machines.managed.delete',
            submitPath,
            correlation,
          ),
        });
        expect(submitted.statusCode, submitted.body).toBe(200);
        expect(submitted.json()).toMatchObject({
          submitted: true,
          machine: { desired: 'delete' },
        });
      } finally {
        await app.close();
      }
    },
  );

  // An Inbox Cancel of a failed creation runs on the owner's shared daemon too.
  it.each(['created', 'attached'] as const)('handles the owner’s signed Cancel for a %s controllerless resource', async origin => {
    const owner = await account();
    const other = await account();
    const executor = await daemon(owner.id);
    await share(owner.id, executor.machine.id, other.id, 'admin');
    const created = await managedRow(owner.id);
    const row = origin === 'created' ? created : await db.managedMachine.update({
      where: { id: created.id },
      data: { admittedInput: { enrollmentAccountId: owner.id, workspaceAttachment: { os: 'linux', arch: 'x64', home: '/home/dev' } },
        wakeOnAcceptedMessage: false },
    });
    const app = await server();
    try {
      const bearer = await createMachineTerminalTokenForTests({ accountId: owner.id, machineId: executor.machine.id });
      const action = 'machines.managed.cancel';
      const input = { homeId, managedId: row.id, expectedIntentRevision: 0 };
      const root = await mint(app, bearer, action, executor, input);
      const path = '/v1/machines/managed/actions/cancel';
      const canceled = await app.inject({ method: 'POST', url: path, payload: input,
        headers: signedHeaders(root, executor, action, path, input) });
      if (origin === 'attached') {
        expect(canceled.statusCode, canceled.body).toBe(409);
        expect(canceled.json()).toMatchObject({ code: 'native_intent_unsupported' });
        expect(await readRow(row.id)).toEqual(row);
      } else {
        expect(canceled.statusCode, canceled.body).toBe(200);
        expect(canceled.json().machine).toMatchObject({ id: row.id, creationState: 'canceled', desired: 'delete',
          cleanup: { disposition: 'pending' } });
      }
    } finally {
      await app.close();
    }
  });

  it('admits controllerless Delete only for the owner API token granted Delete on the executor', async () => {
    const owner = await account();
    const foreign = await account();
    const executor = await daemon(owner.id);
    await share(owner.id, executor.machine.id, foreign.id, 'admin');
    const row = await managedRow(owner.id);
    const action = 'machines.managed.delete';
    const input = deleteInput(row.id);
    const createApiToken = async (accountId: string, actionId: typeof action | 'machines.managed.power.set', targets: ApiTokenGrantV1['targets'] = null) =>
      (await auth.createApiToken({
        accountId,
        tokenId: randomUUID(),
        label: await preparePlainAccountApiTokenLabel(accountId, 'Controllerless control'),
        grant: {
          ...API_TOKEN_FULL_GRANT_V1,
          actions: { families: [], ids: [actionId] },
          targets,
        },
      })).token;
    const app = await server();
    try {
      const ungranted = await createApiToken(owner.id, 'machines.managed.power.set');
      const refused = await issue(app, ungranted, action, executor, input);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json()).toMatchObject({ error: 'credential_scope_denied' });

      // The computer that carries out the Delete is chosen; the managed computer isn't its own.
      const limited = await issue(app, await createApiToken(owner.id, action, { sessions: [], machines: [executor.machine.id] }), action, executor, input);
      expect(limited.statusCode, limited.body).toBe(403);
      expect(await readRow(row.id)).toEqual(row);

      const foreignToken = await createApiToken(foreign.id, action);
      const foreignRoot = await issue(app, foreignToken, action, executor, input);
      expect(foreignRoot.statusCode, foreignRoot.body).toBe(409);
      expect(foreignRoot.json()).toMatchObject({ code: 'target_unavailable' });
      expect(await readRow(row.id)).toEqual(row);

      const granted = await createApiToken(owner.id, action);
      const root = await mint(app, granted, action, executor, input);
      const deleted = await admitControl(app, root, executor, { action, input, requestId: root.binding.requestId });
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect(deleted.json().machine).toMatchObject({
        id: row.id,
        desired: 'delete',
        intentRevision: 1,
        cleanup: { disposition: 'pending' },
      });
    } finally {
      await app.close();
    }
  });

  it('refuses every non-owner and every mismatched or controller-bound owner request without changing the row', async () => {
    const owner = await account();
    const foreign = await account();
    const useGuest = await account();
    const executor = await daemon(owner.id);
    const foreignDaemon = await daemon(foreign.id);
    // Machine share levels are view (Use) and admin (Manage).
    await share(owner.id, executor.machine.id, foreign.id, 'admin');
    await share(owner.id, executor.machine.id, useGuest.id, 'view');
    const row = await managedRow(owner.id);
    const app = await server();
    const unchanged = async (id = row.id, expected = row) =>
      expect(await readRow(id)).toEqual(expected);
    try {
      // Another Account (Manage on the owner's daemon, or on its own daemon),
      // and the daemon's Use guest, with either credential kind.
      let executed = 0;
      for (const [principal, signer] of [
        [foreign, executor],
        [foreign, foreignDaemon],
        [useGuest, executor],
      ] as const) {
        for (const kind of ['account', 'terminal'] as const) {
          const bearer = await token(principal.id, kind);
          for (const [action, input] of [
            ['machines.managed.delete', deleteInput(row.id)],
            ['machines.managed.power.set', stopInput(row.id)],
          ] as const) {
            const minted = await issue(app, bearer, action, signer, input);
            if (minted.statusCode !== 200) {
              expect(minted.statusCode, minted.body).toBeGreaterThanOrEqual(
                400,
              );
              continue;
            }
            const root = ExternalActionExecutionAuthorizationV1Schema.parse(
              minted.json(),
            );
            const response = await admitControl(app, root, signer, {
              action,
              input,
              requestId: root.binding.requestId,
            });
            executed += 1;
            expect(
              response.statusCode,
              `${principal.id}/${kind}/${action}: ${response.body}`,
            ).toBe(403);
            expect(response.json()).toEqual({ code: 'permission_denied' });
            await unchanged();
          }
        }
      }
      // At least the Manage grantee's roots reach managed admission, so its refusal is the owner check.
      expect(executed).toBeGreaterThan(0);

      const bearer = await createMachineTerminalTokenForTests({ accountId: owner.id, machineId: executor.machine.id });
      const root = await mint(
        app,
        bearer,
        'machines.managed.delete',
        executor,
        deleteInput(row.id),
      );
      const body = {
        action: 'machines.managed.delete',
        input: deleteInput(row.id),
        requestId: root.binding.requestId,
      };
      // A signed Delete naming another request is not the admitted Delete.
      const otherRequest = await admitControl(app, root, executor, {
        ...body,
        requestId: randomUUID(),
      });
      // The signed-request verifier pins the root's exact action, input and request.
      expect(otherRequest.statusCode, otherRequest.body).toBe(401);
      expect(otherRequest.json()).toMatchObject({ authorizationRefusal: 'managed_control_purpose' });
      await unchanged();
      // A Delete root cannot carry a Stop effect, nor a Stop root a Delete.
      expect(
        (
          await admitControl(
            app,
            root,
            executor,
            body,
            'machines.managed.power.set',
          )
        ).statusCode,
      ).not.toBe(200);
      await unchanged();
      const stopRoot = await mint(
        app,
        bearer,
        'machines.managed.power.set',
        executor,
        stopInput(row.id),
      );
      expect(
        (
          await admitControl(
            app,
            stopRoot,
            executor,
            { ...body, requestId: stopRoot.binding.requestId },
            'machines.managed.delete',
          )
        ).statusCode,
      ).not.toBe(200);
      await unchanged();
      // Whoever replays the owner's signed proof with a changed body breaks the signature.
      const otherRow = await managedRow(owner.id);
      const tampered = await app.inject({
        method: 'POST',
        url: admitPath,
        payload: { ...body, input: deleteInput(otherRow.id) },
        headers: signedHeaders(
          root,
          executor,
          'machines.managed.delete',
          admitPath,
          body,
        ),
      });
      expect(tampered.statusCode, tampered.body).not.toBe(200);
      await unchanged(otherRow.id, otherRow);
      // A row that has a controller still requires that controller's proof.
      const controller = await daemon(owner.id);
      const bound = await managedRow(owner.id, controller.machine);
      const boundRoot = await mint(
        app,
        bearer,
        'machines.managed.delete',
        executor,
        deleteInput(bound.id),
      );
      const boundResponse = await admitControl(app, boundRoot, executor, {
        action: 'machines.managed.delete',
        input: deleteInput(bound.id),
        requestId: boundRoot.binding.requestId,
      });
      expect(boundResponse.statusCode, boundResponse.body).toBe(403);
      expect(boundResponse.json()).toMatchObject({ code: 'permission_denied', authorizationRefusal: 'resolved_target' });
      await unchanged(bound.id, bound);
    } finally {
      await app.close();
    }
  });
});
