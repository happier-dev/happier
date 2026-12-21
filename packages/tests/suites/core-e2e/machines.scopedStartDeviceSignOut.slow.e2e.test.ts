import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  decodeExternalActionHttpBodyV1,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
} from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import {
  selectOwnAgentKey,
  SYNTHETIC_CREDENTIAL_MARKER,
} from '../../src/testkit/ownAgentKey';
import { enrollAtAppSignIn } from '../../src/testkit/enrollAtAppSignIn';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';

const START_MINT =
  bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new');
const pathnameOf = (path: string) => new URL(path, 'http://home').pathname;

// Decision 2: signing out the device that started a Session on another person's Machine stops that Session's
// worker at its next Home request. A post-quantum person's start runs on the Home-signed scoped proof, not a bearer.
it('stops a scoped Session worker at its next request when the person signs out the device that started it', async () => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(
    `scoped-start-sign-out-${randomUUID()}`,
  );
  const workspace = await createTempDirHandle({
    prefix: 'scoped-start-sign-out-',
  });
  onTestFinished(() => workspace.cleanup());
  // PostgreSQL reads the sign-in in one joined statement; a supplied database exercises that path.
  const postgresUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
  const fixture = await startTeamSetupFFixture({
    testDir,
    ...(postgresUrl
      ? { dbProvider: 'postgres' as const, serverEnv: { DATABASE_URL: postgresUrl } }
      : { dbProvider: 'sqlite' as const }),
    // The worker reaches Home at its published address; publishing the observer records its birth request.
    advertiseRequestObservationEndpoint: true,
    captureRequestBody: (request) =>
      request.method === 'POST' && pathnameOf(request.path) === '/v1/sessions',
  });
  onTestFinished(() => fixture.stop());
  const vendor = await createIsolatedFakeClaudeControlShim({
    testDir,
    captureEnvironmentKeys: [],
    logFullStdin: false,
  });
  type Person = Awaited<ReturnType<typeof fixture.createAccount>>;
  const accept = async (
    pending: ReturnType<Person['executeAsPerson']>,
    label: string,
  ) => {
    const settled = await pending;
    if (!settled.ok)
      throw new Error(`${label} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  const accountIdOf = (person: Person) =>
    readAccountIdFromToken(person.credentials.token)!;

  const owner = await fixture.createAccount('owner');
  const member = await fixture.createAccount('member', {
    encryption: 'predecessor',
  });
  await enrollAtAppSignIn(fixture.server.baseUrl, member);
  onTestFinished(installPersonFirstUseAnswerBoundary());
  await fixture.claimHomeOwner(owner);
  const team = TeamSummaryV1Schema.parse(
    await accept(
      owner.executeAsPerson('teams.create', {
        v: 1,
        name: 'Scoped sign-out',
        initialOwnerAccountId: accountIdOf(owner),
        requestKey: randomUUID(),
      }),
      'Team creation',
    ),
  );
  await accept(
    owner.executeAsPerson('teams.members.add', {
      v: 1,
      teamId: team.id,
      accountId: accountIdOf(member),
      role: 'member',
      historyAccess: 'all_existing',
    }),
    'Team join',
  );
  const machine = await fixture.enrollDaemon(owner, {
    workspaceDir: workspace.path,
    env: { HAPPIER_CLAUDE_PATH: vendor.executablePath },
  });
  await accept(
    owner.executeAsPerson('machines.access.grant.set', {
      ...machine.target,
      principal: { kind: 'account', accountId: accountIdOf(member) },
      level: 'view',
      accessClass: 'full',
    }),
    'Full share',
  );
  await accept(
    owner.executeAsPerson('machines.access.prepareKeys', machine.target),
    'Machine key delivery',
  );

  const proxy = fixture.requestProxy!;
  const startedAfter = proxy.entries().at(-1)?.id ?? 0;
  const ownKey = await selectOwnAgentKey(
    member,
    `${SYNTHETIC_CREDENTIAL_MARKER}member`,
  );
  const updatedAtMs = Date.now();
  const started = SessionSpawnNewActionResultV1Schema.parse(
    await accept(
      joinSessionStart(
        member,
        machine.target.serverId,
        await member.executeAsPerson('session.spawn_new', {
          ...ownKey,
          executionTarget: machine.target,
          directory: { kind: 'path', path: machine.workspaceDir },
          agentTarget: {
            kind: 'agent',
            identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
          },
          permissionMode: 'read-only',
          approvalProfileId: null,
          configuration: {
            mode: { value: null, updatedAtMs },
            model: { value: null, updatedAtMs, selectionSource: 'explicit' },
            permissionIntent: { value: 'read-only', updatedAtMs },
            options: {},
          },
          connectedServices: { v: 2, bindingsByServiceId: {} },
          terminal: { mode: 'plain' },
        }),
      ),
      'Scoped Session start',
    ),
  );
  if (started.type !== 'success')
    throw new Error(`Scoped Session start failed: ${started.type}`);

  // The device that started the work is the bearer that asked Home to sign the start.
  const recorded = proxy.entries().filter((entry) => entry.id > startedAfter);
  const startingDevice = recorded.find(
    (entry) =>
      entry.method === 'POST' &&
      pathnameOf(entry.path) === START_MINT &&
      entry.statusCode === 200,
  )?.headers.authorization;
  if (typeof startingDevice !== 'string')
    throw new Error('The start was not signed for one recorded device');
  const otherDevices = [member.auth.token, member.credentials.token]
    .map((token) => `Bearer ${token}`)
    .filter((bearer) => bearer !== startingDevice);
  expect(otherDevices.length).toBeGreaterThan(0);
  // The worker's own birth request carries the owner's Machine credential and the scoped proof, never the person's bearer.
  // The proof travels as a header, or inside the JSON body when the request is framed.
  const carriesScopedProof = (entry: (typeof recorded)[number]) => {
    if (
      typeof entry.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] ===
      'string'
    )
      return true;
    if (!entry.body?.complete) return false;
    const frame = decodeExternalActionHttpBodyV1(JSON.parse(entry.body.text));
    return (
      typeof frame?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] ===
      'string'
    );
  };
  const birth = recorded
    .filter(
      (entry) =>
        entry.method === 'POST' &&
        pathnameOf(entry.path) === '/v1/sessions' &&
        entry.statusCode === 200 &&
        carriesScopedProof(entry),
    )
    .at(-1);
  if (!birth) {
    // Names only: which requests reached Home after the start, never their credentials.
    const seen = recorded.map((entry) => ({
      method: entry.method,
      path: pathnameOf(entry.path),
      status: entry.statusCode,
      proofHeaders: Object.keys(entry.headers).filter((name) =>
        name.startsWith('x-happier-action'),
      ),
      body: entry.body
        ? { complete: entry.body.complete, bytes: entry.body.byteLength }
        : null,
    }));
    throw new Error(
      `No scoped worker birth reached Home: ${JSON.stringify(seen)}`,
    );
  }
  expect(birth.body).toMatchObject({ complete: true, truncated: false });
  expect(birth.headers.authorization).not.toBe(startingDevice);
  const workerNextRequest = async () => {
    const headers = Object.fromEntries(
      Object.entries(birth.headers).filter(
        ([name, value]) =>
          typeof value === 'string' &&
          ![
            'host',
            'content-length',
            'connection',
            'transfer-encoding',
            'accept-encoding',
          ].includes(name),
      ),
    ) as Record<string, string>;
    const response = await fetch(new URL(birth.path, fixture.server.baseUrl), {
      method: 'POST',
      headers,
      body: birth.body!.text,
    });
    return {
      status: response.status,
      body: (await response.json()) as {
        error?: string;
        session?: { id?: string };
      },
    };
  };
  const status = async (bearer: string) =>
    (
      await fetch(new URL('/v1/account/profile', fixture.server.baseUrl), {
        headers: { authorization: bearer },
      })
    ).status;
  expect(await workerNextRequest()).toMatchObject({
    status: 200,
    body: { session: { id: started.sessionId } },
  });

  const signOut = await fetch(
    new URL(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, fixture.server.baseUrl),
    {
      method: 'POST',
      headers: {
        authorization: startingDevice,
        'content-type': 'application/json',
      },
      body: '{}',
    },
  );
  expect(signOut.status).toBe(200);
  expect(await signOut.json()).toMatchObject({ status: 'signed_out' });

  expect(await workerNextRequest()).toMatchObject({
    status: 403,
    body: { error: 'credential_scope_denied' },
  });
  expect(await status(startingDevice)).toBe(401);
  for (const bearer of otherDevices) expect(await status(bearer)).toBe(200);
  expect(await status(`Bearer ${owner.auth.token}`)).toBe(200);
  expect(await status(`Bearer ${owner.credentials.token}`)).toBe(200);
}, 0);
