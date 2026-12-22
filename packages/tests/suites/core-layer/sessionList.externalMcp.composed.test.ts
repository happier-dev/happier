import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import {
  ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
  AccountApiTokensCreateActionOutputV1Schema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { readJson, withExternalPatMcpClient } from '../../src/testkit/databaseWorkbenchCallers';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { parseMcpActionExecuteResult } from '../../src/testkit/externalMcp';

it('tells a signed standalone MCP caller that listing encrypted Sessions needs a keyed client', async () => {
  const testDir = await mkdtemp(join(tmpdir(), 'happier-session-list-mcp-'));
  let home: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  try {
    home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal' });
    const { actionServerApiUrl: endpoint, sourceOptions } = home;
    const account = await home.createAccount('Session list MCP');
    const accountId = readAccountIdFromToken(account.auth.token);
    if (!accountId) throw new Error('Missing fixture Account ID');

    const tokenId = randomUUID();
    const label = await prepareCliPrivateLabel({
      endpoint,
      token: account.auth.token,
      accountId,
      accountMode: 'e2ee',
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(account.credentials),
      recipientCensusPath: PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
      binding: { entity: 'account_api_token', field: 'label', id: tokenId },
      value: 'Session list MCP regression',
    });
    const { token, apiToken } = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
      endpoint, account.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label },
    ));
    expect(apiToken.hasEncryptionAccess).toBe(false);

    await withExternalPatMcpClient({ testDir, endpoint, sourceOptions, token }, async client => {
      const named = parseMcpActionExecuteResult(await client.callTool({ name: 'session_list', arguments: {} }));
      const generic = parseMcpActionExecuteResult(await client.callTool({
        name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId: 'session.list', input: {} },
      }));
      expect.soft(named).toMatchObject({ ok: false, errorCode: 'client_required' });
      expect.soft(generic).toMatchObject({ ok: false, errorCode: 'client_required' });
    });
  } finally {
    try { await home?.stop(); } finally { await rm(testDir, { recursive: true, force: true }); }
  }
});
