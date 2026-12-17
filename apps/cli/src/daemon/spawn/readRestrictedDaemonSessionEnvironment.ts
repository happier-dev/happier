import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { machineSecretGrantSubjectKey } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import type { readRestrictedSpawnSavedSecretSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import type { ApiMachineClient } from '@/api/apiMachine';
import { readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { readConfirmedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { readInstalledRestrictedSessionGrants } from '@/session/transport/http/restrictedSessionGrantRead';

import type { readRestrictedSessionHttpAuthority } from './commitRestrictedDaemonSessionBirth';

export async function readRestrictedDaemonSessionEnvironment(input: Readonly<{
  sessionId: string;
  binding: ExternalActionExecutionAuthorizationBindingV1;
  authority: NonNullable<ReturnType<typeof readRestrictedSessionHttpAuthority>>;
  token: string;
  selection: NonNullable<ReturnType<typeof readRestrictedSpawnSavedSecretSelectionV1>>;
  onReadiness?: ApiMachineClient['onRestrictedSessionBirthReadiness'];
  remainingStartupMs?: () => number;
  signal?: AbortSignal;
}>): Promise<Readonly<Record<string, string>> | null> {
  const { binding, token, authority, sessionId, selection, signal } = input;
  const { custodianAccountId, machineId, installationId, serverIdentityId: homeId } = binding;
  const readSavedSecretEnvironment = (grants: NonNullable<Awaited<ReturnType<typeof readInstalledRestrictedSessionGrants>>>) => {
    const environment: Record<string, string> = {};
    for (const { name, credential } of selection) {
      const content = grants.get(machineSecretGrantSubjectKey({ v: 1, kind: 'session', sessionId, machineId, installationId, credential }));
      if (content?.kind !== 'savedSecret') return null;
      environment[name] = content.value;
    }
    return Object.freeze(environment);
  };
  const confirmed = await readConfirmedRestrictedMachineInstallation({
    scope: { v: 1, homeId, machineId, installationId }, token, serverId: authority.projection.serverId,
  });
  signal?.throwIfAborted();
  if (!confirmed || confirmed.accountId !== custodianAccountId) return null;

  // Subscribe before the first read so publication during that read is retained.
  let observed = 0;
  let published = false;
  let wake: (() => void) | undefined;
  const unsubscribe = input.onReadiness?.(sessionId, source => {
    observed += 1;
    published ||= source === 'publication';
    wake?.();
  });
  let seed: Uint8Array | undefined;
  try {
    seed = await readOrCreateInstallationXWingSeed(confirmed.installation);
    const budget = input.remainingStartupMs?.() ?? 0;
    const canAwaitPublication = Boolean(unsubscribe && budget > 0);
    const deadline = canAwaitPublication ? AbortSignal.timeout(budget) : undefined;
    const readSignal = deadline && signal ? AbortSignal.any([deadline, signal]) : deadline ?? signal;
    for (;;) {
      const reading = observed;
      const publicationBeforeRead = published;
      if (readSignal?.aborted) return null;
      const grants = await readInstalledRestrictedSessionGrants({ sessionId, binding,
        serverUrl: authority.projection.serverHttpBaseUrl, installationPrivateKey: confirmed.installation.privateKey,
        installationXWingSeed: seed, credentials: selection.map(({ credential }) => credential),
        authorizeRequest: request => authority.authorizeRequest(request, readSignal), signal: readSignal,
      });
      const environment = grants && readSavedSecretEnvironment(grants);
      if (environment || publicationBeforeRead || !canAwaitPublication) return environment;
      if (observed !== reading) continue;
      await new Promise<void>(resolve => {
        const resume = () => {
          readSignal?.removeEventListener('abort', resume);
          wake = undefined;
          resolve();
        };
        wake = resume;
        readSignal?.addEventListener('abort', resume, { once: true });
        if (readSignal?.aborted) resume();
      });
    }
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    seed?.fill(0);
    unsubscribe?.();
  }
}
