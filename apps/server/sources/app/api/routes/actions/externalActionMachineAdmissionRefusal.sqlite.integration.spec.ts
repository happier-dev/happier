import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { Server } from 'socket.io';
import { decodeBase64 } from 'privacy-kit';
import {
  encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import {
  bindExternalActionExecutionAuthorizationHttpPathV1,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  DATABASE_CAPTURE_CLEAR_ACTION_ID_V1,
  DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1,
  DATABASE_CAPTURE_STATUS_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { auth } from '@/app/auth/auth';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { db } from '@/storage/db';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { inTx } from '@/storage/inTx';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createMachineTerminalTokenForTests } from '@/testkit/machineTerminal.testkit';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

/**
 * Home relay refusals of Machine admission: the admission owner's typed cause
 * reaches a requester who holds a grant, while a requester without access still
 * cannot tell an existing Machine from a missing one.
 */
describe('Home relay Machine admission refusal cause', () => {
  let harness: LightSqliteHarness;
  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-machine-admission-refusal-',
      initAuth: true,
      env: {
        AUTH_REQUIRED_LOGIN_PROVIDERS: '',
        AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
      },
    });
  }, 120_000);
  afterEach(async () => {
    await db.machine.deleteMany();
    await db.account.deleteMany();
  });
  afterAll(async () => {
    await harness.close();
  });

  async function fixture() {
    const custodian = await db.account.create({
      data: { encryptionMode: 'plain' },
    });
    const requester = await db.account.create({
      data: { encryptionMode: 'plain' },
    });
    const machine = await db.machine.create({
      data: {
        id: crypto.randomUUID(),
        accountId: custodian.id,
        metadata: encodePlainMachineStoredContent({
          host: 'shared',
          platform: 'linux',
          happyCliVersion: 'test',
          homeDir: '/home/shared',
          happyHomeDir: '/home/shared/.happier',
        }),
        dataEncryptionKey: decodeBase64(
          MACHINE_PLAIN_DATA_KEY_MARKER,
          'base64',
        ),
        installationId: crypto.randomUUID(),
        installationMlDsa65PublicKey: new Uint8Array(
          installationKeyPairFixture().publicKey,
        ),
        active: true,
        lastActiveAt: new Date(),
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: {
          externalActionExecutionAuthorization: { protocolVersions: [1] },
        },
      },
    });
    const token = await auth.createToken(requester.id, undefined, { signIn: { none: "readiness" },
      kind: 'account',
      authority: 'present_user',
    });
    return { custodian, requester, machine, token };
  }

  async function withApp<T>(run: (app: AppFastify) => Promise<T>): Promise<T> {
    const io = new Server();
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed =
      app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    registerExternalActionRoutes(typed, {
      dispatch: createExternalActionDaemonDispatcher({ io }),
    });
    io.attach(typed.server);
    await typed.ready();
    try {
      return await run(typed);
    } finally {
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
      await typed.close();
    }
  }

  it('admits both Review Counts with Machine Use inside the requester’s own Session', async () => {
    const { custodian, requester, machine, token } = await fixture();
    const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
      actorAccountId: custodian.id, machineId: machine.id,
      principal: { kind: 'account', accountId: requester.id }, level: 'view',
    }));
    expect(grant.kind).toBe('saved');
    const homeId = await initializeServerIdentityCache();
    const createSession = async (accountId: string, installationId: string) => {
      const sessionId = crypto.randomUUID();
      await db.session.create({ data: {
        id: sessionId, tag: sessionId, accountId, encryptionMode: 'plain', metadata: '{}',
        runtimeMachineTarget: { homeId, accountId, sessionId, machineId: machine.id, installationId },
      } });
      await db.accessKey.create({ data: { accountId, sessionId, machineId: machine.id, data: 'opaque' } });
      return { kind: 'session' as const, sessionId };
    };
    const installationId = machine.installationId!;
    try {
      const own = await createSession(requester.id, installationId);
      const other = await createSession(custodian.id, installationId);
      const replaced = await createSession(requester.id, crypto.randomUUID());
      await withApp(async app => {
        const authorize = (pluginId: string, target: typeof own | { kind: 'machine'; machineId: string }) => app.inject({
          method: 'POST',
          url: bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1),
          headers: { authorization: `Bearer ${token}` },
          payload: { v: 1, machineId: machine.id, envelope: {
            v: 1, requestId: crypto.randomUUID(), target,
            input: { action: { pluginId, localId: 'count' }, requiredReadOnly: true, input: { cwd: '/home/shared/repo' } },
          } },
        });
        for (const pluginId of ['happier.review.deepsec', 'happier.review.clawpatch']) {
          const admitted = await authorize(pluginId, own);
          expect(admitted.statusCode, admitted.body).toBe(200);
          expect(ExternalActionExecutionAuthorizationV1Schema.parse(admitted.json()).binding).toMatchObject({
            target: own, accountId: requester.id, custodianAccountId: custodian.id, installationId,
            contributedActionId: `${pluginId}/actions/count`, admittedMachineRole: 'use',
          });
          const outside = await authorize(pluginId, { kind: 'machine', machineId: machine.id });
          expect(outside.statusCode).toBe(403);
          expect(outside.json()).toMatchObject({ failureCause: { errorCode: 'machine_manage_required' } });
          expect((await authorize(pluginId, other)).statusCode).toBe(409);
          expect((await authorize(pluginId, replaced)).statusCode).toBe(409);
        }
      });
    } finally {
      await db.accessKey.deleteMany({ where: { machineId: machine.id } });
      await db.session.deleteMany({ where: { accountId: { in: [custodian.id, requester.id] } } });
    }
  });

  function uninstall(app: AppFastify, token: string, machineId: string) {
    return app.inject({
      method: 'POST',
      url: '/v1/actions/machines.agents.uninstall',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        v: 1,
        requestId: 'refusal-request',
        target: { kind: 'machine', machineId },
        input: { machineId, agentId: 'codex' },
      },
    });
  }

  it("mints a readable detached Review authorization on the requester's own Machine", async () => {
    const { custodian, machine } = await fixture();
    const installation = await createXWingDraft11Recipient(crypto.getRandomValues(new Uint8Array(32)));
    await db.machine.update({ where: { id: machine.id }, data: { installationXWingPublicKey: Buffer.from(installation.publicKey) } });
    const token = await auth.createToken(custodian.id, undefined, { signIn: { none: 'readiness' },
      kind: 'account', authority: 'present_user' });
    const actionId = 'review.start';
    const target = { kind: 'machine', machineId: machine.id };
    const requestId = crypto.randomUUID();
    await withApp(async app => {
      const response = await app.inject({
        method: 'POST',
        url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
        headers: { authorization: `Bearer ${token}` },
        payload: { v: 1, machineId: machine.id, envelope: { v: 1, requestId, target,
          input: { target: { kind: 'detached' }, cwd: '/home/shared/repo', scope: 'repository',
            reviewers: [{ kind: 'engine', engineId: 'claude' }] },
        } },
      });
      expect(response.statusCode).toBe(200);
      const authorization = ExternalActionExecutionAuthorizationV1Schema.safeParse(response.json());
      expect(authorization.success ? [] : authorization.error.issues.map(({ code, path }) => ({ code, path }))).toEqual([]);
      if (authorization.success) {
        expect(authorization.data.binding).toMatchObject({
          actionId, requestId, target, accountId: custodian.id, custodianAccountId: custodian.id,
          installationId: machine.installationId,
        });
      }
    });
  });

  it('keeps an inaccessible Machine indistinguishable from a missing one', async () => {
    const { machine, token } = await fixture();
    await withApp(async (app) => {
      const existing = await uninstall(app, token, machine.id);
      const missingId = `missing-${crypto.randomUUID()}`;
      const missing = await uninstall(app, token, missingId);
      expect(existing.statusCode).toBe(200);
      expect(existing.json()).toMatchObject({
        execution: { ok: false, errorCode: 'target_not_local' },
      });
      expect(existing.json().execution).not.toHaveProperty('failureCause');
      // Byte-equal apart from the requested Machine id the requester supplied.
      expect(missing.statusCode).toBe(existing.statusCode);
      expect(missing.body.replaceAll(missingId, machine.id)).toBe(
        existing.body,
      );
    });
  });

  it('carries the admission owner cause to a Use grantee refused an Action that needs Manage', async () => {
    const { custodian, requester, machine, token } = await fixture();
    const granted = await inTx((tx) =>
      setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: custodian.id,
        machineId: machine.id,
        principal: { kind: 'account', accountId: requester.id },
        level: 'view',
      }),
    );
    expect(granted.kind).toBe('saved');
    await withApp(async (app) => {
      const refused = await uninstall(app, token, machine.id);
      expect(refused.statusCode).toBe(200);
      expect(refused.json()).toMatchObject({
        execution: {
          ok: false,
          errorCode: 'machine_manage_required',
          error: 'This Action needs Manage on this Machine.',
          failureCause: {
            phase: 'execution_authorization',
            errorCode: 'machine_manage_required',
          },
        },
      });
    });
  });

  it.each([
    ['machines.agents.signIn.start', { method: 'native' }],
    ['machines.agents.signIn.restart', { terminalId: 'native-login' }],
    ['machines.agents.signIn.cancel', { terminalId: 'native-login' }],
  ] as const)('admits shared native sign-in mutations with Manage (%s)', async (actionId, input) => {
    const { custodian, requester, machine, token } = await fixture();
    const grant = (level: 'view' | 'admin') => inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
      actorAccountId: custodian.id, machineId: machine.id,
      principal: { kind: 'account', accountId: requester.id }, level,
    }));
    await withApp(async app => {
      const authorize = () => app.inject({
        method: 'POST',
        url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
        headers: { authorization: `Bearer ${token}` },
        payload: { v: 1, machineId: machine.id, envelope: {
          v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id },
          input: { machineId: machine.id, agentId: 'happier.scm.forge.github/gh', ...input },
        } },
      });

      expect((await grant('view')).kind).toBe('saved');
      const use = await authorize();
      expect(use.statusCode, use.body).toBe(403);
      expect(use.json()).toMatchObject({ failureCause: { errorCode: 'machine_manage_required' } });

      expect((await grant('admin')).kind).toBe('saved');
      const manage = await authorize();
      expect(manage.statusCode, manage.body).toBe(200);
      expect(ExternalActionExecutionAuthorizationV1Schema.parse(manage.json()).binding).toMatchObject({
        actionId, accountId: requester.id, custodianAccountId: custodian.id,
        machineId: machine.id, installationId: machine.installationId, admittedMachineRole: 'manage',
      });
    });
  });

  it('keeps an unavailable granted Machine on its existing unavailability result', async () => {
    const { custodian, requester, machine, token } = await fixture();
    const granted = await inTx((tx) =>
      setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: custodian.id,
        machineId: machine.id,
        principal: { kind: 'account', accountId: requester.id },
        level: 'admin',
      }),
    );
    expect(granted.kind).toBe('saved');
    await db.machine.update({
      where: { id: machine.id },
      data: { installationId: null },
    });
    await withApp(async (app) => {
      const refused = await uninstall(app, token, machine.id);
      expect(refused.statusCode).toBe(200);
      expect(refused.json()).toMatchObject({
        execution: { ok: false, errorCode: 'target_unavailable',
          details: { reason: 'machine_installation_missing' } },
      });
      expect(refused.json().execution).not.toHaveProperty('failureCause');
    });
  });

  it('mints signed Capture Status, Configure and Clear for the Account granted Machine Use', async () => {
    const { custodian, requester, machine, token } = await fixture();
    const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
    const outsiderToken = await auth.createToken(outsider.id, undefined, {
      signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
    });
    const project = { serverId: 'home', machineId: machine.id, projectId: 'capture-project' };
    const source = { kind: 'worktree', ...project, workspaceId: 'capture-worktree' };
    await withApp(async (app) => {
      const authorize = (bearer: string, actionId: string, input: unknown) => app.inject({
        method: 'POST',
        url: bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1),
        headers: { authorization: `Bearer ${bearer}` },
        payload: { v: 1, machineId: machine.id, envelope: {
          v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id },
          input: { action: parseQualifiedPluginActionId(actionId), input },
        } },
      });
      const beforeGrant = await authorize(token, DATABASE_CAPTURE_STATUS_ACTION_ID_V1, { source });
      expect(beforeGrant.statusCode).toBe(409);
      expect(beforeGrant.json()).toMatchObject({ code: 'target_unavailable' });

      const granted = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: custodian.id, machineId: machine.id,
        principal: { kind: 'account', accountId: requester.id }, level: 'view',
      }));
      expect(granted.kind).toBe('saved');
      for (const [actionId, input] of [
        [DATABASE_CAPTURE_STATUS_ACTION_ID_V1, { source }],
        [DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true }],
        [DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, { source }],
      ] as const) {
        const refused = await authorize(outsiderToken, actionId, input);
        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toMatchObject({ code: 'target_unavailable' });
        const admitted = await authorize(token, actionId, input);
        expect(admitted.statusCode, admitted.body).toBe(200);
        expect(ExternalActionExecutionAuthorizationV1Schema.parse(admitted.json()).binding).toMatchObject({
          contributedActionId: actionId, accountId: requester.id, custodianAccountId: custodian.id, machineId: machine.id,
          installationId: machine.installationId, admittedMachineRole: 'use',
        });
      }
    });
  });

  it('mints Office Open and recovery for a Full Use guest and conceals the Machine from a third person', async () => {
    const { custodian, requester, machine, token } = await fixture();
    const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
    const outsiderToken = await auth.createToken(outsider.id, undefined, {
      signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
    });
    const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
      actorAccountId: custodian.id, machineId: machine.id,
      principal: { kind: 'account', accountId: requester.id }, level: 'view', accessClass: 'full',
    }));
    expect(grant.kind).toBe('saved');

    await withApp(async app => {
      const requestId = crypto.randomUUID();
      const authorize = (bearer: string, localId: string, machineId = machine.id) => app.inject({
        method: 'POST',
        url: bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1),
        headers: { authorization: `Bearer ${bearer}` },
        payload: { v: 1, machineId, envelope: {
          v: 1, requestId, target: { kind: 'machine', machineId },
          input: { action: { pluginId: 'happier.office-editor', localId }, input: {} },
        } },
      });
      for (const localId of ['open', 'recovery-read', 'recovery-discard']) {
        const admitted = await authorize(token, localId);
        expect(admitted.statusCode, admitted.body).toBe(200);
        expect(ExternalActionExecutionAuthorizationV1Schema.parse(admitted.json()).binding).toMatchObject({
          contributedActionId: `happier.office-editor/actions/${localId}`,
          accountId: requester.id, custodianAccountId: custodian.id, admittedMachineRole: 'use',
        });
        expect(admitted.json().binding).not.toHaveProperty('restrictedTarget');
        const refused = await authorize(outsiderToken, localId);
        const missing = await authorize(outsiderToken, localId, crypto.randomUUID());
        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toMatchObject({ code: 'target_unavailable' });
        expect(refused.json()).toEqual(missing.json());
      }
    });
  });

  it('mints Office previews for a Full Use guest and conceals the Machine from a third person', async () => {
    const { custodian, requester, machine, token } = await fixture();
    const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
    const outsiderToken = await auth.createToken(outsider.id, undefined, {
      signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
    });
    const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
      actorAccountId: custodian.id, machineId: machine.id,
      principal: { kind: 'account', accountId: requester.id }, level: 'view', accessClass: 'full',
    }));
    expect(grant.kind).toBe('saved');

    await withApp(async app => {
      const requestId = crypto.randomUUID();
      const authorize = (bearer: string, localId: string, machineId = machine.id) => app.inject({
        method: 'POST',
        url: bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1),
        headers: { authorization: `Bearer ${bearer}` },
        payload: { v: 1, machineId, envelope: {
          v: 1, requestId, target: { kind: 'machine', machineId },
          input: { action: { pluginId: 'happier.document-previews', localId }, input: {} },
        } },
      });
      const undeclared = await authorize(token, 'office/undeclared');
      expect(undeclared.statusCode).toBe(403);
      expect(undeclared.json()).toMatchObject({ failureCause: { errorCode: 'machine_manage_required' } });
      for (const localId of ['office/inspect', 'office/edit', 'office/settle']) {
        const admitted = await authorize(token, localId);
        expect(admitted.statusCode, admitted.body).toBe(200);
        expect(ExternalActionExecutionAuthorizationV1Schema.parse(admitted.json()).binding).toMatchObject({
          contributedActionId: `happier.document-previews/actions/${localId}`,
          accountId: requester.id, custodianAccountId: custodian.id, admittedMachineRole: 'use',
        });
        expect(admitted.json().binding).not.toHaveProperty('restrictedTarget');
        const refused = await authorize(outsiderToken, localId);
        const missing = await authorize(outsiderToken, localId, crypto.randomUUID());
        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toMatchObject({ code: 'target_unavailable' });
        expect(refused.json()).toEqual(missing.json());
      }
    });
  });

  // SECURITY-1202-B31: a control drawn inside another plugin's mount sends only the
  // contributor's qualified Action and its Machine. Home admits the requester's own
  // Machine access and signs the contributor; no mount, enclosing plugin or custodian
  // authority reaches the request.
  it('mints a foreign-mounted contributor Action only for its requester with Machine access, naming the contributor', async () => {
    const { custodian, requester, machine, token } = await fixture();
    const contributorActionId = 'happier.telemetry/actions/issues/resolve';
    const newAccount = async () => {
      const account = await db.account.create({ data: { encryptionMode: 'plain' } });
      const person = await auth.createToken(account.id, undefined, {
        signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
      });
      // Each agent is a daemon signed in on its person's own Machine, so the refusal below is
      // Machine admission rather than an empty Machine limit.
      const own = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
        metadata: encodePlainMachineStoredContent({ host: 'own', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/own', happyHomeDir: '/home/own/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), installationId: crypto.randomUUID(),
        installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey), active: true } });
      const agent = await createMachineTerminalTokenForTests({ accountId: account.id, machineId: own.id });
      return { account, person, agent };
    };
    const outsider = await newAccount();
    // A member of the custodian's Team with no Machine grant.
    const teamMember = await newAccount();
    const team = await db.team.create({ data: { name: 'Custodian Team' } });
    await db.teamMembership.createMany({ data: [
      { teamId: team.id, accountId: custodian.id, role: 'owner' },
      { teamId: team.id, accountId: teamMember.account.id, role: 'member' },
    ] });
    // A Guest of a Session that runs on this Machine.
    const guest = await newAccount();
    const session = await db.session.create({ data: { tag: 'guest-shared', accountId: custodian.id,
      encryptionMode: 'plain', metadata: JSON.stringify({ machineId: machine.id }) } });
    await db.sessionGrant.create({ data: { sessionId: session.id, principalKind: 'account',
      accountId: guest.account.id, createdByAccountId: custodian.id, accessLevel: 'edit' } });
    try { await withApp(async (app) => {
      const authorize = (bearer: string) => app.inject({
        method: 'POST',
        url: bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1),
        headers: { authorization: `Bearer ${bearer}` },
        payload: { v: 1, machineId: machine.id, envelope: {
          v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id },
          input: { action: parseQualifiedPluginActionId(contributorActionId), input: { issueId: 'issue-1' } },
        } },
      });
      for (const [who, bearer] of [
        ['owner without grant', token], ['another Account', outsider.person], ['agent of another Account', outsider.agent],
        ['Team member without Machine access', teamMember.person], ['agent of that Team member', teamMember.agent],
        ['Session Guest', guest.person], ['agent of that Guest', guest.agent],
      ] as const) {
        const refused = await authorize(bearer);
        expect(refused.statusCode, who).toBe(409);
        expect(refused.json(), who).toMatchObject({ code: 'target_unavailable' });
      }

      // Use does not become the contributor's required role because a control is drawn elsewhere.
      const used = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: custodian.id, machineId: machine.id,
        principal: { kind: 'account', accountId: teamMember.account.id }, level: 'view',
      }));
      expect(used.kind).toBe('saved');
      const useOnly = await authorize(teamMember.person);
      expect(useOnly.statusCode).toBe(403);
      expect(useOnly.json()).toMatchObject({ failureCause: { errorCode: 'machine_manage_required' } });

      const granted = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: custodian.id, machineId: machine.id,
        principal: { kind: 'account', accountId: requester.id }, level: 'admin',
      }));
      expect(granted.kind).toBe('saved');
      // Another Account's grant does not widen the refused requesters.
      expect((await authorize(outsider.person)).statusCode).toBe(409);
      const admitted = await authorize(token);
      expect(admitted.statusCode, admitted.body).toBe(200);
      expect(ExternalActionExecutionAuthorizationV1Schema.parse(admitted.json()).binding).toMatchObject({
        actionId: ACTION_INVOKE_ACTION_ID_V1, contributedActionId: contributorActionId,
        accountId: requester.id, custodianAccountId: custodian.id, machineId: machine.id,
        installationId: machine.installationId, admittedMachineRole: 'manage',
      });
    }); } finally {
      // The shared afterEach removes Machines and Accounts; these rows reference them.
      await db.sessionGrant.deleteMany();
      await db.session.deleteMany();
      await db.teamMembership.deleteMany();
      await db.team.deleteMany();
    }
  });
});
