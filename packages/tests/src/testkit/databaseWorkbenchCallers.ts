import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import nacl from 'tweetnacl';

import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseOperationResultV1Schema, DatabaseReadStatementInputV1Schema, type DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema, ActionOperationAcceptedResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1, ACTION_OPERATION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import {
  ActionOperationGetV1ResponseSchema, ActionOperationListV1ResponseSchema, readActionOperationTerminalResultV1,
} from '@happier-dev/protocol/actions/operations/v1';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import {
  ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, AccountApiTokensCreateActionOutputV1Schema, AccountApiTokensServerErrorV1Schema,
  type AccountApiTokenEncryptionAccess,
} from '@happier-dev/protocol/auth/accountApiTokens';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrantSchemaV1';
import { AccountPqEnrollmentMutationResponseV1Schema } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import {
  createApiTokenEmbedSessionRecipientV1, deriveApiTokenProofKeyPairV1, wrapApiTokenEncryptionAccessV2,
} from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { deriveApiTokenPermissionPublicKeyV1, signEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { readOwnMachineRecipientV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';

import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { connect } from '../../../sdk/src/index';
import type { startProjectDaemonFixture } from './daemon/projectDaemon';
import { connectStdioMcp, parseMcpActionExecuteResult, type ExternalMcpClient } from './externalMcp';
import { fetchJson } from './http';
import { resolveCliTestLaunchSpec, resolveCliTestLaunchSpecOrOverride, type CliTestLaunchSpec } from './process/cliLaunchSpec';
import { waitFor } from './timing';

export function requestJson(endpoint: string, bearer: string, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST',
  accept?: string) {
  return fetchJson<unknown>(new URL(path, endpoint).href, {
    method, headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json', ...(accept ? { Accept: accept } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export async function readJson(...args: Parameters<typeof requestJson>) {
  const response = await requestJson(...args);
  if (response.status < 200 || response.status >= 300) {
    const refusal = AccountApiTokensServerErrorV1Schema.safeParse(response.data);
    throw new Error(`${args[2]} returned HTTP ${response.status}${refusal.success ? ` (${refusal.data.error})` : ''}`);
  }
  return response.data;
}

type ProjectHome = Awaited<ReturnType<typeof startProjectDaemonFixture>>;
type ProjectOwner = Awaited<ReturnType<ProjectHome['createAccount']>>;

export async function withEncryptedMint(
  home: Pick<ProjectHome, 'actionServerApiUrl' | 'serverId'>,
  owner: Pick<ProjectOwner, 'auth' | 'credentials'>,
  use: (mint: {
    tokenId: string;
    label: Awaited<ReturnType<typeof prepareCliPrivateLabel>>;
    access: AccountApiTokenEncryptionAccess;
    formatCredential: (bearer: string) => string;
  }) => Promise<void>,
  limited?: Readonly<{ grant: ApiTokenGrantV1; machineId: string }>,
) {
  const { actionServerApiUrl: endpoint, serverId } = home;
  const accountId = readAccountIdFromToken(owner.auth.token);
  if (!accountId) throw new Error('Missing fixture Account ID');
  const contentPublicKey = Buffer.from(nacl.box.keyPair.fromSecretKey(owner.auth.accountMachineKey).publicKey).toString('base64');
  const context = { serverIdentityId: serverId, accountId, contentPublicKey };
  let accountXWingPublicKey: string | undefined;
  if (!limited) {
    const enrollment = AccountPqEnrollmentMutationResponseV1Schema.parse(await readJson(
      endpoint, owner.auth.token, '/v1/account/encryption', { operation: 'prepare_pq_enrollment' }, 'PATCH',
    ));
    if (enrollment.status !== 'enrolled') throw new Error(`Expected enrolled content keys, got ${enrollment.status}`);
    accountXWingPublicKey = enrollment.enrollment.binding.xWingDraft11Pk;
  }
  const tokenId = randomUUID();
  const label = await prepareCliPrivateLabel({
    endpoint, token: owner.auth.token, accountId, accountMode: 'e2ee',
    readXWingPublicKey: () => readOwnAccountXWingPublicKey(owner.credentials),
    recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: 'Neon caller fixture',
  });
  const wrappingSecret = randomBytes(32);
  const contentRoot = deriveAccountContentRootV2(owner.auth.accountSigningSeed);
  try {
    let access: AccountApiTokenEncryptionAccess;
    let permissionPublicKey: string | undefined;
    if (limited) {
      // The owner's token settings sign the grant and the confirmed recipient of the chosen Machine.
      const machines = MachineReadBatchResponseV1Schema.parse(await readJson(
        endpoint, owner.auth.token, '/v1/machines/read-batch', { machineIds: [limited.machineId] }, 'POST', MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1,
      ));
      const row = machines.results.find(result => result.machineId === limited.machineId);
      const computer = row?.status === 'found' ? readOwnMachineRecipientV1({
        homeId: serverId, accountId, contentRoot, machine: row.machine,
      }) : null;
      if (!computer) throw new Error('Limited token fixture could not read its confirmed Machine recipient');
      const { machineId, installationId, installationXWingPublicKey } = computer;
      const recipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
      try {
        const recipientPublicKey = Buffer.from(recipient.publicKey).toString('base64url');
        const proof = deriveApiTokenProofKeyPairV1(wrappingSecret);
        proof.secretKey.fill(0);
        permissionPublicKey = deriveApiTokenPermissionPublicKeyV1(contentRoot);
        const binding = signEmbedSessionRecipientBindingV2({ contentRoot, payload: {
          v: 2, homeId: serverId, accountId, tokenId, recipientPublicKey,
          proofPublicKey: Buffer.from(proof.publicKey).toString('base64url'), grant: limited.grant, expiresAt: null,
          computers: [{ machineId, installationId, installationXWingPublicKey }],
        } });
        access = { v: 3, serverIdentityId: serverId, contentPublicKey,
          embedSessionRecipientPublicKey: recipientPublicKey, embedSessionRecipientBinding: binding };
      } finally {
        recipient.secretKey.fill(0);
      }
    } else {
      assert(accountXWingPublicKey, 'Missing fixture Account recipient');
      access = await wrapApiTokenEncryptionAccessV2({
        context: { ...context, tokenId, accountXWingPublicKey }, wrappingSecret, contentRoot,
        contentPrivateKey: owner.auth.accountMachineKey, randomBytes,
      });
    }
    await use({ tokenId, label, access, formatCredential: bearer => formatAccountApiTokenCredentialV1({
      ...context, bearer, wrappingSecret: wrappingSecret.toString('base64url'),
      ...(accountXWingPublicKey ? { accountXWingPublicKey } : {}),
      ...(permissionPublicKey ? { permissionPublicKey } : {}),
    }) });
  } finally {
    wrappingSecret.fill(0);
    contentRoot.fill(0);
  }
}

export async function withExternalPatMcpClient(params: Readonly<{
  testDir: string; endpoint: string; sourceOptions?: string; token: string; launchSpec?: CliTestLaunchSpec;
}>, use: (client: ExternalMcpClient) => Promise<void>) {
  // Use the CLI's actual stdio protocol dependency and launch the public command
  // from a fresh Home directory with no signed-in terminal credential.
  const env = {
    CI: '1', NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH ?? '',
    ...(params.sourceOptions === undefined ? {} : { NODE_OPTIONS: params.sourceOptions }),
    HAPPIER_HOME_DIR: join(params.testDir, 'external-mcp'), HAPPIER_SERVER_URL: params.endpoint,
    HAPPIER_TOKEN: params.token, HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
  };
  const launch = await resolveCliTestLaunchSpecOrOverride(params.launchSpec,
    () => resolveCliTestLaunchSpec({ testDir: params.testDir, env }, { preferSourceEntrypoint: true }));
  try {
    const { client } = await connectStdioMcp({
      command: launch.command, args: [...launch.args, 'mcp', 'serve', '--server-url', params.endpoint], cwd: launch.cwd,
      env: { ...launch.env, ...env },
    });
    try {
      await use(client);
    } finally {
      await client.close();
    }
  } finally {
    if (!params.launchSpec) await launch.cleanup?.();
  }
}

type StatementFixture = Readonly<{
  testDir: string;
  sourceOptions?: string;
  launchSpec?: CliTestLaunchSpec;
  home: Pick<ProjectHome, 'actionServerApiUrl' | 'serverId'>;
  owner: Pick<ProjectOwner, 'auth' | 'credentials'>;
  address: { serverId: string; machineId: string };
  target: DatabaseTargetV1;
  recovery: { sql: string; value: string };
  executeAsPerson: (id: ActionId, input: unknown) => Promise<ActionExecuteResult>;
}>;

function readStatement(target: DatabaseTargetV1, sql: string) {
  return DatabaseReadStatementInputV1Schema.parse({
    operation: 'statement.run', target, mode: 'read', statement: { sql, parameters: [] },
  });
}

async function withStatementPat(params: StatementFixture, exercise: (credential: string) => Promise<void>) {
  const { home, owner } = params;
  await withEncryptedMint(home, owner, async ({ tokenId, label, access, formatCredential }) => {
    const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
      home.actionServerApiUrl, owner.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label, encryption: { access } },
    ));
    await exercise(formatCredential(token));
  });
}

async function readStatementSettlement(params: StatementFixture, operationId: string) {
  const observed = await params.executeAsPerson('action.operations.get', {
    ...params.address, operationId, waitForTerminal: true,
  });
  assert(observed.ok, `Statement observation refused: ${!observed.ok && observed.errorCode}`);
  const settled = ActionOperationGetV1ResponseSchema.parse(observed.result);
  assert.equal(settled.kind, 'found');
  const terminal = readActionOperationTerminalResultV1(settled.operation);
  assert(terminal, 'Statement has no terminal result');
  return terminal;
}

async function terminalStatement(params: StatementFixture, operationId: string) {
  const terminal = await readStatementSettlement(params, operationId);
  assert(terminal.ok, `Statement failed: ${!terminal.ok && terminal.errorCode}`);
  return DatabaseOperationResultV1Schema.parse(terminal.result);
}

function assertStatementValue(result: Awaited<ReturnType<typeof terminalStatement>>, value: string) {
  assert.partialDeepStrictEqual(result, {
    ok: true, operation: 'statement.run', results: [{ rows: [{ cells: [{ type: 'text', value }] }] }],
  });
}

export async function assertStandaloneMcpStatement(params: StatementFixture) {
  await withStatementPat(params, credential => withExternalPatMcpClient({
    testDir: params.testDir, endpoint: params.home.actionServerApiUrl, sourceOptions: params.sourceOptions,
    launchSpec: params.launchSpec, token: credential,
  }, async client => {
    const executed = parseMcpActionExecuteResult(await client.callTool({
      name: ACTION_EXECUTE_TOOL_NAME,
      arguments: { actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1,
        input: readStatement(params.target, params.recovery.sql), machineId: params.address.machineId },
    }));
    assert(executed.ok, `Standalone MCP Statement Run refused: ${!executed.ok && executed.errorCode}`);
    const accepted = ActionOperationAcceptedResultSchema.parse(executed.result);
    assertStatementValue(await terminalStatement(params, accepted.operationId), params.recovery.value);
  }));
}

export async function assertDatabaseWorkbenchStopPolicy(params: StatementFixture & Readonly<{
  sql: (query: string) => Promise<string>;
  setPolicy: (mode: 'off' | 'ask_first' | 'default') => Promise<void>;
}>) {
  const { testDir, home, address, target, recovery, sourceOptions, launchSpec, sql, setPolicy, executeAsPerson } = params;
  const endpoint = home.actionServerApiUrl;
  const machineTarget = { kind: 'machine', machineId: address.machineId } as const;

  await withStatementPat(params, async credential => {
    const sdk = connect({ endpoint, token: credential });
    const withRunningStatement = async (
      stop: (operationId: string, activeCount: () => Promise<number>) => Promise<void>,
    ) => {
      const requestId = randomUUID();
      const queryTag = `DBW_API_STOP_${requestId.replaceAll('-', '')}`;
      const queryMatch = `FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND state = 'active' AND query LIKE '%${queryTag}%'`;
      const activeCount = async () => Number(await sql(`SELECT count(*) ${queryMatch}`));
      const waiter = new AbortController();
      const executing = sdk.actions.invoke(DATABASE_STATEMENT_RUN_ACTION_ID_V1,
        readStatement(target, `SELECT pg_sleep(600) /* ${queryTag} */`), { target: machineTarget, requestId, signal: waiter.signal });
      void executing.catch(() => undefined);
      try {
        await waitFor(async () => await activeCount() === 1, { context: 'API statement is active in PostgreSQL before Stop' });
        const listed = ActionOperationListV1ResponseSchema.parse(await sdk.actions.execute(
          ACTION_OPERATION_LIST_ACTION_ID_V1, address, { target: machineTarget },
        ));
        const operations = listed.items.filter(operation => operation.requestId === requestId);
        assert.equal(operations.length, 1);
        const operationId = operations[0]!.operationId;
        await stop(operationId, activeCount);
        await waitFor(async () => await activeCount() === 0, { context: 'Stop removed the exact native PostgreSQL statement' });
        const stopped = await readStatementSettlement(params, operationId);
        if (stopped.ok) {
          assert.partialDeepStrictEqual(DatabaseOperationResultV1Schema.parse(stopped.result),
            { ok: false, code: 'database_cancelled' });
        } else {
          assert(['cancelled', 'database_cancelled'].includes(stopped.errorCode), `Unexpected Stop result: ${stopped.errorCode}`);
        }
      } catch (error) {
        try {
          await sql(`SELECT pg_cancel_backend(pid) ${queryMatch}`);
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Stop failed and cleanup could not cancel the fixture statement');
        }
        throw error;
      } finally {
        waiter.abort();
        await executing.catch(() => undefined);
      }
    };
    try {
      await setPolicy('off');
      await withRunningStatement(async operationId => {
        assert.deepEqual(await sdk.actions.execute(ACTION_OPERATION_CANCEL_ACTION_ID_V1, {
          ...address, operationId,
        }, { target: machineTarget }), { kind: 'requested' });
      });
      await withExternalPatMcpClient({ testDir, endpoint, sourceOptions, launchSpec, token: credential }, async client => {
        await withRunningStatement(async (operationId, activeCount) => {
          const stopFromMcp = async () => parseMcpActionExecuteResult(await client.callTool({
            name: ACTION_EXECUTE_TOOL_NAME,
            arguments: { actionId: ACTION_OPERATION_CANCEL_ACTION_ID_V1,
              input: { ...address, operationId }, machineId: address.machineId },
          }));
          await setPolicy('ask_first');
          const ask = await stopFromMcp();
          assert(ask.ok, `Standalone MCP Stop refused: ${!ask.ok && ask.errorCode}`);
          const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(ask.result);
          assert.partialDeepStrictEqual(await executeAsPerson('approval.request.get', { artifactId }), {
            ok: true, result: { artifactId, request: { actionId: ACTION_OPERATION_CANCEL_ACTION_ID_V1, status: 'open' } },
          });
          assert.equal(await activeCount(), 1);

          await setPolicy('off');
          assert.partialDeepStrictEqual(await stopFromMcp(), { ok: false, errorCode: 'action_disabled' });
          assert.equal(await activeCount(), 1);

          await setPolicy('default');
          assert.deepEqual(await stopFromMcp(), { ok: true, result: { kind: 'requested' } });
        });
      });
      const executed = await sdk.actions.invoke(DATABASE_STATEMENT_RUN_ACTION_ID_V1,
        readStatement(target, recovery.sql), { target: machineTarget });
      const accepted = ActionOperationAcceptedResultSchema.safeParse(executed);
      const result = accepted.success
        ? await terminalStatement(params, accepted.data.operationId)
        : DatabaseOperationResultV1Schema.parse(executed);
      assertStatementValue(result, recovery.value);
    } finally {
      await sdk.close();
    }
  });
}
