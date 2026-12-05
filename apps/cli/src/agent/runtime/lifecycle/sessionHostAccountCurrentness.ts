import { AsyncLocalStorage } from 'node:async_hooks';
import { createAccountEncryptionCurrentnessObservation } from '@happier-dev/sync-client';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

import { AccountEncryptionCurrentnessUnavailableError } from '@/api/client/accountEncryptionCurrentness';
import { registerConnectedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { readAccountE2eeCustody } from '@/persistence';
import { describeProtectedSessionHostAccountCurrentness, type SessionHostAccountCurrentnessScope } from '@/session/transport/rpc/localSessionRpcChannel';

import { readStoredCredentialLaunchIdentity } from './sessionHostCredentialHold';

type Account = Readonly<{ accountId: string; credentialEpoch: number }>;
type Scope = SessionHostAccountCurrentnessScope;
type Witness = AccountEncryptionCurrentnessResponse | null;
type Binding = {
  scope: Scope;
  held: ReturnType<typeof createAccountEncryptionCurrentnessObservation>;
  release: () => void;
  sessions: number;
};

function streamKey(scope: Scope): string {
  return 'requester' in scope ? 'session:' + scope.requester.sessionId : 'installed';
}

function matches(left: Scope, right: Scope): boolean {
  if (left.accountId !== right.accountId || left.serverId !== right.serverId) return false;
  if ('requester' in left) return 'requester' in right
    && left.requester.sessionId === right.requester.sessionId && left.requester.bearerDigest === right.requester.bearerDigest;
  return 'credentialEpoch' in right && left.credentialEpoch === right.credentialEpoch;
}

const requesterCustodyObserver = new AsyncLocalStorage<(credentials: StoredCredentials) => void>();

/** Observe the already verified result of the protected credential file owner. */
export function observeProtectedSessionHostAccountCurrentness(credentials: StoredCredentials): void {
  requesterCustodyObserver.getStore()?.(credentials);
}

/** The peer-checked daemon connection lends an observation to an exact admitted local bearer. */
export function createSessionHostAccountCurrentness() {
  const streams = new Map<string, { scope: Scope; signal: AbortSignal; witness: Witness }>();
  const bindings = new Map<string, Binding>();
  const apply = (held: Binding['held'], witness: Witness) => {
    if (!witness) {
      held.disconnected();
      return;
    }
    if (!held.getDiagnosticState().connected) held.connected({ refresh: false });
    held.receiveWitness(witness);
  };
  function attach(account: Account | null, credentials: StoredCredentials) {
    const serverId = configuration.activeServerId;
    const serverBaseUrl = normalizeServerHttpBaseUrl(resolveServerHttpBaseUrl());
    const protectedScope = credentials.requesterSessionCredentialScope;
    const requester = protectedScope?.requesterSession;
    let scope: Scope;
    if (requester && protectedScope) {
      if (protectedScope.serverId !== serverId || requester.attribution.serverId !== serverId
        || normalizeServerHttpBaseUrl(protectedScope.serverHttpBaseUrl) !== serverBaseUrl) return;
      scope = describeProtectedSessionHostAccountCurrentness({
        accountId: requester.attribution.accountId, serverId, sessionId: requester.sessionId, token: credentials.token,
      });
    } else {
      const identity = readStoredCredentialLaunchIdentity(credentials);
      if (!account || identity?.accountId !== account.accountId || identity.credentialEpoch !== account.credentialEpoch) return;
      scope = { ...account, serverId };
    }
    const current = streams.get(streamKey(scope));
    if (!current || current.signal.aborted || !matches(current.scope, scope)) return;
    const key = JSON.stringify([streamKey(scope), serverId, serverBaseUrl, credentials.token]);
    let binding = bindings.get(key);
    if (!binding) {
      const held = createAccountEncryptionCurrentnessObservation({
        accountId: scope.accountId,
        accountE2eeCustody: () => readAccountE2eeCustody(credentials),
        readFresh: async () => { throw new AccountEncryptionCurrentnessUnavailableError(); },
        unavailable: () => new AccountEncryptionCurrentnessUnavailableError(),
      });
      apply(held, current.witness);
      const release = registerConnectedAccountEncryptionCurrentness(
        { accountId: scope.accountId, token: credentials.token, serverBaseUrl }, held, { pushOnly: true },
      );
      binding = { scope, held, release, sessions: 0 };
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
  }
  return {
    attach,
    async withProtectedCustody<T>(run: () => Promise<T>): Promise<T> {
      let release: (() => void) | undefined;
      try {
        return await requesterCustodyObserver.run(credentials => { release ??= attach(null, credentials); }, run);
      } finally {
        release?.();
      }
    },
    hold(scope: Scope, signal: AbortSignal) {
      const key = streamKey(scope);
      const current = { scope, signal, witness: null as Witness };
      streams.set(key, current);
      for (const binding of bindings.values()) if (streamKey(binding.scope) === key) apply(binding.held, null);
      signal.addEventListener('abort', () => {
        if (streams.get(key) !== current) return;
        streams.delete(key);
        for (const binding of bindings.values()) if (streamKey(binding.scope) === key) apply(binding.held, null);
      }, { once: true });
      return (witness: Witness) => {
        if (streams.get(key) !== current || signal.aborted) return;
        current.witness = witness;
        for (const binding of bindings.values()) if (matches(scope, binding.scope)) apply(binding.held, witness);
      };
    },
  };
}
