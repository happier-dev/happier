import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { selectWorkflowStepSignInGrantsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { readDueStartSignIns } from './lendConnectedAccounts';

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const account = { service, accountId: 'picked' };
const picked = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
  source: 'connected' as const, selection: 'profile' as const, profileId: account.accountId } } };
const secret = new Uint8Array(32).fill(23);
const expiresAtMs = String(Date.now() + 86_400_000);

/** The person's Home, which keeps the picked account as it is now, or no longer. */
function homeWith(accessToken: string | null) {
  const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (!url.includes('/v4/connect/qualified/credential')) throw new Error(`Unexpected Home read ${url}`);
    if (!accessToken) return { status: 404, data: { error: 'connect_credential_not_found' } };
    return { status: 200, data: { ref: account, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
      credentialRevision: `csr_${accessToken.padEnd(22, '0')}`, configurationRevision: null,
      metadata: { kind: 'oauth', scopes: [], displayName: 'My subscription' },
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) },
        payload: { v: 1, values: { accessToken, refreshToken: 'only-the-person-renews', expiresAtMs } } }) } };
  });
  onTestFinished(() => home.mockRestore());
}

const readAtDueTime = async () => await readDueStartSignIns({ credentials: { token: 'person', encryption: { type: 'legacy', secret } },
  serverHttpBaseUrl: 'http://home.test', accountMode: 'e2ee', isCurrent: async () => true }, {
  definition: { inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'work', input: [], result: { kind: 'text' },
    document: { text: 'Work', references: [], attachments: [] }, execution: { connectedServices: picked, conversation: { kind: 'fresh' } } }] },
  workspace: { directory: '/tmp' }, executionTarget: { kind: 'session' } } });

it('brings the sign-in as it is when the Run is due, without the part that renews it', async () => {
  homeWith('renewed');
  const signIns = await readAtDueTime();
  const lent = selectWorkflowStepSignInGrantsV1(signIns, picked);
  expect(lent.ok && await lent.selected[0]!.open()).toMatchObject({ payload: { values: { accessToken: 'renewed', expiresAtMs } } });
  expect(JSON.stringify(signIns)).not.toContain('only-the-person-renews');
});

it('stops the step of an account that was disconnected and takes no other one', async () => {
  homeWith(null);
  const signIns = await readAtDueTime();
  expect(signIns?.accounts).toEqual([{ account, content: { refusal: 'connected_service_credential_reconnect_required' } }]);
  expect(selectWorkflowStepSignInGrantsV1(signIns, picked)).toEqual({ ok: false, code: 'connected_service_credential_reconnect_required' });
});

it('names the account whose sign-in has expired', async () => {
  homeWith('renewed');
  vi.spyOn(Date, 'now').mockReturnValue(Number(expiresAtMs) + 1);
  onTestFinished(() => { vi.mocked(Date.now).mockRestore(); });
  expect(selectWorkflowStepSignInGrantsV1(await readAtDueTime(), picked))
    .toEqual({ ok: false, code: 'access_only_expired', label: 'My subscription' });
});
