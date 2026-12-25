import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { machineSecretGrantSubjectKey } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import type { MachineSessionSecretGrantContentV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import type { readRestrictedSpawnConnectedServiceSelectionV1, readRestrictedSpawnSavedSecretSelectionV1, readRestrictedSpawnTeamDirectSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import type { SessionSecretGrantWithheldV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';

import type { ApiMachineClient } from '@/api/apiMachine';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { readConfirmedRestrictedMachineInstallation, readUnsignedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import type { StartSkills } from '@/prompts/skills/runtime/startSkills';
import { readInstalledRestrictedSessionGrants } from '@/session/transport/http/restrictedSessionGrantRead';

import type { readRestrictedSessionHttpAuthority } from './commitRestrictedDaemonSessionBirth';
import type { openRestrictedDaemonSession } from './resolveRestrictedDaemonSessionAttach';

export type RestrictedDaemonSessionConnectedServiceGrant = Readonly<{
  account: Readonly<{ service: Readonly<{ pluginId: string; localId: string }>; accountId: string }>;
  content: Extract<MachineSessionSecretGrantContentV1, { kind: 'connectedService' }>;
}>;

type TeamDirectSelection = NonNullable<ReturnType<typeof readRestrictedSpawnTeamDirectSelectionV1>>[number];

/** A member's direct Team pick on this Session with the material their own device opened and sealed to this Machine. */
export type RestrictedDaemonSessionTeamGrant = Readonly<{
  pick: TeamDirectSelection['pick'];
  disclosedMember: TeamDirectSelection['disclosedMember'];
  content: Extract<MachineSessionSecretGrantContentV1, { kind: 'teamCredential' }>;
}>;

/** What a Restricted birth's own grants carry: secret values by name, each picked connected account's credential by service, each direct Team pick's material, and the Skills chosen for the Session. */
export type RestrictedDaemonSessionGrants = Readonly<{
  environment: Readonly<Record<string, string>>;
  connectedServices: ReadonlyMap<string, RestrictedDaemonSessionConnectedServiceGrant>;
  teamCredentials: readonly RestrictedDaemonSessionTeamGrant[];
  startSkills?: StartSkills;
}>;

/** One read of the new Session's grants: every selected Saved Secret and connected account, or `null` when any is missing. */
export async function readRestrictedDaemonSessionEnvironment(input: Readonly<{
  sessionId: string;
  binding: ExternalActionExecutionAuthorizationBindingV1;
  authority: NonNullable<ReturnType<typeof readRestrictedSessionHttpAuthority>>;
  token: string;
  selection: NonNullable<ReturnType<typeof readRestrictedSpawnSavedSecretSelectionV1>>;
  /** The picked connected account per service, delivered as this Session's own grant. */
  connectedSelection: NonNullable<ReturnType<typeof readRestrictedSpawnConnectedServiceSelectionV1>>;
  /** The member's direct Team picks, delivered as this Session's own grants. */
  teamSelection: readonly TeamDirectSelection[];
  /** The variables whose values the start itself brought, delivered as this Session's own grant. */
  suppliedSecretNames: readonly string[];
  /** The Skills the start names; those with a version bring their files in one grant. */
  chosenSkills: StartSkills['chosen'];
  /** Opens this Session with the key its grants were made with. */
  openSession: () => ReturnType<typeof openRestrictedDaemonSession>;
  onReadiness?: ApiMachineClient['onRestrictedSessionBirthReadiness'];
  remainingStartupMs?: () => number;
  signal?: AbortSignal;
}>): Promise<RestrictedDaemonSessionGrants | Readonly<{ withheld: SessionSecretGrantWithheldV1['reason'] }> | null> {
  const { binding, token, authority, sessionId, selection, connectedSelection, teamSelection, suppliedSecretNames, chosenSkills, signal } = input;
  const { custodianAccountId, machineId, installationId, serverIdentityId: homeId } = binding;
  const startEnvironment = { kind: 'startEnvironment' as const };
  const startSkills = { kind: 'startSkills' as const };
  const bringsSkills = chosenSkills.some(skill => skill.digest !== undefined);
  const credentials = [...[...selection, ...connectedSelection, ...teamSelection].map(({ credential }) => credential),
    ...(suppliedSecretNames.length > 0 ? [startEnvironment] : []), ...(bringsSkills ? [startSkills] : [])];
  const readSelectedGrants = (grants: ReadonlyMap<string, MachineSessionSecretGrantContentV1>): RestrictedDaemonSessionGrants | null => {
    const open = (credential: (typeof credentials)[number]) =>
      grants.get(machineSecretGrantSubjectKey({ v: 1, kind: 'session', sessionId, machineId, installationId, credential }));
    const environment: Record<string, string> = {};
    for (const { name, credential } of selection) {
      const content = open(credential);
      if (content?.kind !== 'savedSecret') return null;
      environment[name] = content.value;
    }
    if (suppliedSecretNames.length > 0) {
      const content = open(startEnvironment);
      if (content?.kind !== 'startEnvironment') return null;
      for (const name of suppliedSecretNames) {
        const value = content.values[name];
        if (value === undefined) return null;
        environment[name] = value;
      }
    }
    const connectedServices = new Map<string, RestrictedDaemonSessionConnectedServiceGrant>();
    for (const { serviceId, credential } of connectedSelection) {
      const content = open(credential);
      if (content?.kind !== 'connectedService') return null;
      connectedServices.set(serviceId, Object.freeze({
        account: Object.freeze({ service: credential.service, accountId: credential.accountId }), content }));
    }
    const teamCredentials: RestrictedDaemonSessionTeamGrant[] = [];
    for (const { pick, disclosedMember, credential } of teamSelection) {
      const content = open(credential);
      if (content?.kind !== 'teamCredential') return null;
      teamCredentials.push(Object.freeze({ pick, disclosedMember, content }));
    }
    const skills = bringsSkills ? open(startSkills) : undefined;
    if (bringsSkills && skills?.kind !== 'startSkills') return null;
    return Object.freeze({ environment: Object.freeze(environment), connectedServices, teamCredentials: Object.freeze(teamCredentials),
      ...(chosenSkills.length > 0 ? { startSkills: { chosen: chosenSkills,
        contents: new Map(skills?.kind === 'startSkills' ? skills.skills.map(skill => [skill.skillId, skill]) : []) } } : {}) });
  };
  const signIn = { scope: { v: 1 as const, homeId, machineId, installationId }, token, serverId: authority.projection.serverId };
  const confirmed = await readConfirmedRestrictedMachineInstallation(signIn)
    ?? (binding.accountEncryptionMode === 'plain' ? await readUnsignedRestrictedMachineInstallation(signIn) : null);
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
  let sessionKey: Uint8Array | undefined;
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
        installationXWingSeed: seed, credentials,
        readSessionCipher: async () => {
          if (binding.accountEncryptionMode === 'plain') return null;
          const session = await input.openSession();
          if (session?.material.mode !== 'e2ee') return undefined;
          sessionKey?.fill(0);
          sessionKey = session.material.dataEncryptionKey;
          return createSessionDataKeyCipher(sessionKey);
        },
        authorizeRequest: request => authority.authorizeRequest(request, readSignal), signal: readSignal,
      });
      if (grants && 'withheld' in grants) return grants;
      const selected = grants && readSelectedGrants(grants);
      if (selected || publicationBeforeRead || !canAwaitPublication) return selected;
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
    sessionKey?.fill(0);
    unsubscribe?.();
  }
}
