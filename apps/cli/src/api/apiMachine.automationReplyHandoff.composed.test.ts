import axios, { AxiosHeaders } from 'axios';
import tweetnacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { AutomationResultDeliveryInputV1JsonSchema, AutomationResultDeliveryResultV1JsonSchema } from '@happier-dev/plugin-sdk/automations';
import { AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1, AutomationOccurrenceKeyV1Schema,
  sealAutomationConversationReplyContextStoredEnvelopeV1, sealAutomationRunResultStoredEnvelopeV1 } from '@happier-dev/protocol';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/socketRpc';

import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

import { ApiMachineClient } from './apiMachine';

const accountId = 'reply-owner';
const machineId = 'machine-1';
const pluginId = 'example.reply-delivery';
const opaqueContext = { conversationId: 'conversation-1', messageId: 'message-1' };
const occurrenceKey = AutomationOccurrenceKeyV1Schema.parse('A'.repeat(43));
const correspondence = { accountId, automationId: 'automation-1', runId: 'run-1', handoffId: 'handoff-1' };
const jwt = (subject: string) => `e30.${Buffer.from(JSON.stringify({ sub: subject, tokenEpoch: 1,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
const bytes = (fill: number) => new Uint8Array(32).fill(fill);

const recoverySecret = bytes(41);
const machineKey = bytes(42);
const enrolledRoot = bytes(43);
const rotatedRoot = deriveAccountContentRootV2(bytes(44));
const originalContentKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);

type SignIn = Readonly<{ encryption: StoredCredentials['encryption']; contentRoot: Uint8Array; contentKey: Uint8Array; rotated?: true }>;
const signIns = {
  'recovery-secret': { encryption: { type: 'legacy', secret: recoverySecret },
    contentRoot: deriveAccountContentRootV2(recoverySecret), contentKey: originalContentKey },
  'paired-terminal': { encryption: { type: 'dataKey', machineKey, contentRoot: enrolledRoot,
    publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey }, contentRoot: enrolledRoot, contentKey: machineKey },
  'rotated recovery-secret': { rotated: true, encryption: { type: 'legacy', secret: bytes(44), recoveryLocator: bytes(45),
    legacyContentKey: originalContentKey }, contentRoot: rotatedRoot, contentKey: originalContentKey },
  'rotated paired-terminal': { rotated: true, encryption: { type: 'rotatedContent', contentRoot: rotatedRoot, recoveryLocator: bytes(45) },
    contentRoot: rotatedRoot, contentKey: originalContentKey },
} satisfies Record<string, SignIn>;

async function readCurrentness(account: SignIn | null) {
  if (!account) return createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 7, updatedAt: 1 });
  const { publicKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(account.contentRoot));
  return createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', version: 7, updatedAt: 1, accountScopedWriteV2At: 1,
    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.box.keyPair.fromSecretKey(account.contentKey).publicKey),
    ...(account.rotated ? { rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) } : {}) });
}

/** The daemon's own registration, stored sign-in, RPC admission and plugin Action; only the Home's HTTP answers are supplied. */
async function withDaemon(
  input: Readonly<{ account: SignIn | null; stored: StoredCredentials | null }>,
  run: (daemon: Readonly<{ received: unknown[]; deliver: (change?: Readonly<{ accountId?: string; sealedFor?: string }>) => Promise<unknown>;
    witness: Readonly<{ mode: 'plain' | 'e2ee'; version: number; contentKeyFingerprint: string | null }> }>) => Promise<void>,
) {
  await withTempDir('happier-reply-handoff-', async happyHomeDir => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
    onTestFinished(() => { vi.restoreAllMocks(); env.restore(); reloadConfiguration(); });
    env.patch({ HAPPIER_HOME_DIR: happyHomeDir, HAPPIER_ACTIVE_SERVER_ID: 'reply-home',
      HAPPIER_SERVER_URL: 'https://reply-home.invalid', HAPPIER_WEBAPP_URL: 'https://reply-home.invalid' });
    reloadConfiguration();
    const token = jwt(accountId);
    if (input.stored) await writeStoredCredentialsForServerId(configuration.activeServerId, input.stored);
    const { installationId } = await readOrCreateInstallationIdentity();
    const currentness = await readCurrentness(input.account);
    vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      expect(AxiosHeaders.from(options?.headers).get('Authorization')).toBe(`Bearer ${token}`);
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: currentness.mode, updatedAt: 1 } };
      throw new Error(`Unexpected Home request: ${path}`);
    });

    const received: unknown[] = [];
    const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
      actions: { reply: { title: 'Deliver result', execution: { target: 'daemon' }, scopes: ['machine'],
        surfaces: ['plugin'], dangerLevel: 'safe', readOnly: false,
        inputSchema: AutomationResultDeliveryInputV1JsonSchema, resultSchema: AutomationResultDeliveryResultV1JsonSchema,
        run: value => { received.push(value); return { kind: 'accepted' as const, custodyId: 'custody-1' }; } } } });
    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true, controller: pluginReloadController,
      plugins: [{ manifest: plugin.manifest, includeAvailability: true,
        files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
      runtimeOptions: { resolveCurrentMachineId: () => machineId } });
    const client = new ApiMachineClient(token, { id: machineId, encryptionMode: 'plain',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    try {
      const rpc: RpcHandlerManager = Reflect.get(client, 'rpcHandlerManager');
      const witness = { mode: currentness.mode, version: currentness.version, contentKeyFingerprint: currentness.contentKeyFingerprint };
      const seal = input.account
        ? { mode: 'e2ee' as const, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
          material: { type: 'contentRoot' as const, contentRoot: input.account.contentRoot }, randomBytes: tweetnacl.randomBytes }
        : { mode: 'plain' as const };
      await run({ received, witness, deliver: async change => await rpc.handleRequest({
        method: `${machineId}:${AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1}`, requestId: 'reply-handoff',
        authorization: { kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.AUTOMATION_REPLY_HANDOFF_SERVER_ORIGIN },
        params: { v: 1, kind: 'automation.replyHandoff.dispatch',
          target: { accountId: change?.accountId ?? accountId, machineId, machineInstallationId: installationId,
            materializationId: runtime.registry.contributes.materializationIdsByPluginId?.[pluginId],
            actionRef: { pluginId, localId: 'reply' } },
          handoff: { handoffId: correspondence.handoffId, runId: correspondence.runId, automationId: correspondence.automationId,
            occurrenceKey, cause: { kind: 'conversation', occurrenceKey, occurredAt: 1 }, accountCurrentness: witness,
            resultEnvelope: sealAutomationRunResultStoredEnvelopeV1({ ...seal,
              correspondence: { ...correspondence, accountId: change?.sealedFor ?? accountId },
              result: { v: 1, kind: 'text', text: 'Completed.' } }),
            replyContextEnvelope: sealAutomationConversationReplyContextStoredEnvelopeV1({ ...seal,
              correspondence: { automationId: correspondence.automationId, occurrenceKey }, opaqueContext }) } },
      }) });
    } finally { await client.shutdown(); await runtime.dispose(); }
  });
}

const delivered = [expect.objectContaining({ runId: correspondence.runId, opaqueContext,
  result: { v: 1, kind: 'text', text: 'Completed.' } })];

it.each(Object.entries(signIns))('delivers an encrypted current-format reply with the %s sign-in', async (_name, account: SignIn) => {
  await withDaemon({ account, stored: { token: jwt(accountId), encryption: account.encryption } }, async ({ deliver, received, witness }) => {
    await expect(deliver()).resolves.toEqual({ kind: 'settled', settlement: { kind: 'accepted' }, accountCurrentness: witness });
    expect(received).toEqual(delivered);
  });
});

it('delivers a plain Account reply without any encryption key', async () => {
  await withDaemon({ account: null, stored: { token: jwt(accountId), encryption: null } }, async ({ deliver, received, witness }) => {
    await expect(deliver()).resolves.toEqual({ kind: 'settled', settlement: { kind: 'accepted' }, accountCurrentness: witness });
    expect(received).toEqual(delivered);
  });
});

it.each([
  ['no key on this computer', { token: jwt(accountId), encryption: null }],
  ['a terminal paired before the current format', { token: jwt(accountId), encryption: { type: 'dataKey', machineKey,
    publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey } }],
  ['another Account signed in on this computer', { token: jwt('someone-else'), encryption: signIns['paired-terminal'].encryption }],
] satisfies readonly (readonly [string, StoredCredentials])[])('keeps the reply for retry with %s', async (_name, stored) => {
  await withDaemon({ account: signIns['paired-terminal'], stored }, async ({ deliver, received, witness }) => {
    await expect(deliver()).resolves.toEqual({ kind: 'settled', settlement: { kind: 'retry', retryAfterMs: 0 }, accountCurrentness: witness });
    expect(received).toEqual([]);
  });
});

it("refuses someone else's reply", async () => {
  const account = signIns['paired-terminal'];
  await withDaemon({ account, stored: { token: jwt(accountId), encryption: account.encryption } }, async ({ deliver, received, witness }) => {
    await expect(deliver({ accountId: 'someone-else' })).resolves.toEqual({ kind: 'unavailable', code: 'targetMismatch' });
    await expect(deliver({ sealedFor: 'someone-else' })).resolves.toEqual({ kind: 'settled',
      settlement: { kind: 'blocked', code: 'targetMismatch' }, accountCurrentness: witness });
    expect(received).toEqual([]);
  });
});
