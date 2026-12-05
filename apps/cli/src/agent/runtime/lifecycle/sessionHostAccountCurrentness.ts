import { createAccountEncryptionCurrentnessObservation } from '@happier-dev/sync-client';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

import { AccountEncryptionCurrentnessUnavailableError } from '@/api/client/accountEncryptionCurrentness';
import { registerConnectedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import type { SessionHostAccountCurrentnessScope } from '@/session/transport/rpc/localSessionRpcChannel';

import { readStoredCredentialLaunchIdentity } from './sessionHostCredentialHold';

type Account = Pick<SessionHostAccountCurrentnessScope, 'accountId' | 'credentialEpoch'>;
type Witness = AccountEncryptionCurrentnessResponse | null;

type Binding = {
  account: Account;
  serverId: string;
  held: ReturnType<typeof createAccountEncryptionCurrentnessObservation>;
  release: () => void;
  sessions: number;
};

function matches(scope: SessionHostAccountCurrentnessScope, account: Account, serverId: string) {
  return scope.accountId === account.accountId && scope.credentialEpoch === account.credentialEpoch && scope.serverId === serverId;
}

/** One borrowed Home observation on the peer-checked daemon connection. */
export function createSessionHostAccountCurrentness() {
  let stream: { scope: SessionHostAccountCurrentnessScope; signal: AbortSignal; witness: Witness } | undefined;
  const bindings = new Map<string, Binding>();
  const apply = (held: Binding['held'], witness: Witness) => {
    if (!witness) {
      held.disconnected();
      return;
    }
    if (!held.getDiagnosticState().connected) held.connected({ refresh: false });
    held.receiveWitness(witness);
  };
  return {
    hold(scope: SessionHostAccountCurrentnessScope, signal: AbortSignal) {
      const current = { scope, signal, witness: null as Witness };
      stream = current;
      for (const binding of bindings.values()) apply(binding.held, null);
      signal.addEventListener('abort', () => {
        if (stream !== current) return;
        stream = undefined;
        for (const binding of bindings.values()) apply(binding.held, null);
      }, { once: true });
      return (witness: Witness) => {
        if (stream !== current || signal.aborted) return;
        current.witness = witness;
        for (const binding of bindings.values()) {
          if (matches(current.scope, binding.account, binding.serverId)) apply(binding.held, witness);
        }
      };
    },
    attach(account: Account, credentials: StoredCredentials) {
      const identity = readStoredCredentialLaunchIdentity(credentials);
      if (identity?.accountId !== account.accountId || identity.credentialEpoch !== account.credentialEpoch) return;
      const current = stream;
      const serverId = configuration.activeServerId;
      const serverBaseUrl = normalizeServerHttpBaseUrl(resolveServerHttpBaseUrl());
      if (!current || current.signal.aborted || !matches(current.scope, account, serverId)) return undefined;
      const key = `${serverId}\u0000${serverBaseUrl}\u0000${credentials.token}`;
      let binding = bindings.get(key);
      if (!binding) {
        const held = createAccountEncryptionCurrentnessObservation({
          accountId: account.accountId,
          accountE2eeCustody: () => readAccountE2eeCustody(credentials),
          readFresh: async () => { throw new AccountEncryptionCurrentnessUnavailableError(); },
          unavailable: () => new AccountEncryptionCurrentnessUnavailableError(),
        });
        apply(held, current.witness);
        const release = registerConnectedAccountEncryptionCurrentness(
          { accountId: account.accountId, token: credentials.token, serverBaseUrl }, held, { pushOnly: true },
        );
        binding = { account, serverId, held, release, sessions: 0 };
        bindings.set(key, binding);
      }
      binding.sessions++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--binding.sessions > 0) return;
        bindings.delete(key);
        binding.release();
        binding.held.dispose();
      };
    },
  };
}
