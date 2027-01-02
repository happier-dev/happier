import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { MachineSessionSecretGrantContentV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';

import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

import { createRequesterAgentReads } from '@/session/creation/requesterAgentReads';

import { lendConnectedAccount } from './lendConnectedAccounts';
import { createSessionGrantConnectedAccounts } from './sessionGrantConnectedAccounts';

const account = { service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, accountId: 'work' };
const purpose = { consumer: { pluginId: 'happier.agent.kimi', localId: 'kimi' }, purpose: 'primary' };
const credentialRevision = 'csr_abcdefghijklmnopqrstuv';

it.each(['plain', 'e2ee'] as const)("a %s person's lent account keeps its own settings on the other computer", async accountMode => {
  const secret = new Uint8Array(32).fill(8);
  const seal = (kind: 'credential' | 'configuration', payload: unknown) => sealQualifiedConnectedAccountContentEnvelope({ kind, payload,
    randomBytes: length => new Uint8Array(length).fill(7), ...(accountMode === 'plain' ? { accountMode }
      : { accountMode, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy' as const, secret, contentRoot: deriveAccountContentRootV2(secret) } }) });
  const row = { authenticationModeId: 'api-key', revisionSemantics: 'revisioned', credentialRevision, configurationRevision: 'settings-1' };
  // The person's Home is the boundary.
  const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.includes('/v4/connect/qualified/credential')) return { status: 200, data: { ref: account, ...row, metadata: { scopes: [], kind: 'token' },
      content: seal('credential', { v: 1, values: { accessToken: 'kimi-key', credentialKind: 'token', apiKind: 'code' } }) } };
    if (url.includes('/v4/connect/qualified/configuration')) return { status: 200, data: { target: { kind: 'account', ref: account }, ...row,
      configurationContent: seal('configuration', { values: { region: 'global', apiKind: 'code' }, secretRefs: {} }) } };
    throw new Error(`Unexpected Home read ${url}`);
  });
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'lent-account-settings-'));
  onTestFinished(async () => { home.mockRestore(); await rm(happyHomeDir, { recursive: true, force: true }); });

  const credentials = { token: 'person', encryption: accountMode === 'plain' ? null : { type: 'legacy' as const, secret } };
  const serverHttpBaseUrl = 'http://home.test';
  const reads = createRequesterAgentReads({ credentials, serverHttpBaseUrl, isCurrent: async () => true });
  const { content: lent } = await lendConnectedAccount({ credentials, serverHttpBaseUrl, accountMode, reads }, account);
  if ('refusal' in lent) throw new Error(lent.refusal);
  const content = MachineSessionSecretGrantContentV1Schema.parse(lent);
  if (content.kind !== 'connectedService') throw new Error('Expected the account');

  const registry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, pluginIds: [account.service.pluginId],
    resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({ kind: 'development', registeredRootId: `test:${pluginId}`, canonicalRoot: rootPath, observedRevision: 1 }) });
  const { owner } = createSessionGrantConnectedAccounts({ grants: new Map([['happier.agent.kimi/kimi-code', { account, content }]]), registry,
    reloadController: { acquireRuntimeRegistry: async () => ({ registry, release: async () => {} }), isRuntimeRegistryCurrent: () => true } });
  const lease = owner.activatePurposeBindings({ subject: { kind: 'operation', operationId: 'start', consumer: purpose.consumer, isCurrent: () => true },
    purposes: [purpose], bindings: [{ purpose, target: { kind: 'account', account } }] });
  try {
    await expect(owner.materialize({ exactPurposeBindingSubjectId: lease.subjectId, purpose, serviceRefs: [account.service],
      request: { kind: 'environment', keys: ['KIMI_API_KEY', 'KIMI_CODE_BASE_URL'] }, signal: new AbortController().signal }))
      .resolves.toEqual({ kind: 'environment', env: { KIMI_API_KEY: 'kimi-key', KIMI_CODE_BASE_URL: 'https://api.kimi.ai/coding/v1' } });
  } finally { lease.dispose(); }
});
