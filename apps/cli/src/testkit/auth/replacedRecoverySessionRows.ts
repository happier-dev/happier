import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';

import * as persistence from '@/persistence';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { persistTerminalEnrollmentCredential } from '@/auth/persistTerminalEnrollmentCredential';
import { configuration, reloadConfiguration } from '@/configuration';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from './rotatedRecoveryAccount';

/** The environment keys `pairReplacedRecoveryMachine` selects; a test scopes and restores them. */
export const REPLACED_RECOVERY_MACHINE_ENV_KEYS = ['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS] as const;

/**
 * A Machine paired again after two recovery-key replacements, signed in to its Account's real Home. `store` writes a
 * Session row the way its writer created it: `retained` with the Account's original custody (before the replacements),
 * `current` with this Machine's current custody. The caller closes the Home.
 */
export async function pairReplacedRecoveryMachine(input: Readonly<{
  dir: string;
  homeId: string;
  accountId: string;
  patchEnv: (values: Readonly<Record<string, string | undefined>>) => void;
}>) {
  const { homeId, accountId } = input;
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account });
  input.patchEnv({ HAPPIER_HOME_DIR: input.dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])),
    HAPPIER_SERVER_URL: home.origin });
  reloadConfiguration();
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'paired',
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;
  await persistTerminalEnrollmentCredential({ token, runtimeOrigin: home.origin,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  // Pairing read the history once, to keep the original key; every case counts its own reads.
  home.state.historyReads = 0;
  const credentials = await persistence.readStoredCredentialsForServerId(configuration.activeServerId);
  if (credentials?.encryption?.type !== 'rotatedContent') throw new Error('Expected the re-paired rotated credential');
  const original = { token, encryption: { type: 'legacy' as const, secret: account.original } };
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: account.currentness.accountScopedWriteV2At });

  const store = async (row: Readonly<{ id: string; writer: 'retained' | 'current'; metadata: Record<string, unknown>;
    archivedAt?: number }>) => {
    const writer = row.writer === 'retained' ? original : credentials;
    const key = await createResourceDataKey({ credentials: writer, mode: 'e2ee', suite: 'self', purpose: 'session' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session producer');
    const fields = buildSessionMetadataEnvelopeCreateFields({ credentials: writer, accountEncryptionMode: 'e2ee',
      storedContentMode: 'e2ee', encryptionKey: key.dataKey, encryptionVariant: 'dataKey', writePolicy,
      metadata: row.metadata, agentState: null });
    home.state.sessions.set(row.id, createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture(row.id), encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey,
      agentState: null, metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, ...(row.archivedAt === undefined ? {} : { archivedAt: row.archivedAt }),
    }));
    return key.dataKey;
  };
  /** The currentness this Account's Home serves, read over HTTP as an operation admits it. */
  const readCurrentness = async () => await fetchAccountEncryptionCurrentness({ token, credentials });
  return { account, home, credentials, store, readCurrentness };
}
