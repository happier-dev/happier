import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { neutral, warn } from '@happier-dev/cli-common/output';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import { readStoredCredentialCustodyForServerId, type StoredCredentials } from '@/persistence';
import { listServerProfiles } from '@/server/serverProfiles';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { isInteractiveTerminal, type promptInput } from '@/terminal/prompts/promptInput';

/**
 * The key files of these Homes whose recovery key may exist nowhere else. A paired computer keeps only keys
 * derived from it, and a changed recovery key was saved before it took effect. The Home knows of no saved copy, only
 * of a password that also opens the Account's keys; without that answer the key here counts as the only one. So does a
 * key file that can't be read.
 */
async function findOnlyRecoveryKeyFiles(serverIds: Iterable<string>, signal?: AbortSignal): Promise<string[]> {
  const files: string[] = [];
  for (const serverId of serverIds) {
    const credentials = await readStoredCredentialCustodyForServerId(serverId);
    const ownFile = join(configuration.serversDir, serverId, 'access.key');
    const file = existsSync(ownFile) || serverId !== 'cloud' ? ownFile : configuration.legacyPrivateKeyFile;
    if (!credentials) {
      if (existsSync(file)) files.push(file);
      continue;
    }
    if (credentials.encryption?.type !== 'legacy' || credentials.encryption.secret.length !== 32
      || credentials.encryption.recoveryLocator || await passwordOpensAccountKeys(serverId, credentials, signal)) continue;
    files.push(file);
  }
  return files;
}

async function passwordOpensAccountKeys(serverId: string, credentials: StoredCredentials, signal?: AbortSignal): Promise<boolean> {
  try {
    const profile = serverId === configuration.activeServerId ? null : (await listServerProfiles()).find(({ id }) => id === serverId);
    if (profile === undefined) return false;
    const { readAccountSecurityRoute } = await import('./accountSecurity');
    const { renewCredentialForActionInvocation } = await import('@/auth/refreshStoredCredentials');
    const serverHttpBaseUrl = profile ? resolveServerProfileApiUrl(profile) : resolveServerHttpBaseUrl();
    const current = credentials.refreshCredential
      ? await renewCredentialForActionInvocation(serverId, credentials, { serverHttpBaseUrl, signal }) : credentials;
    const security = await readAccountSecurityRoute(serverHttpBaseUrl, current, signal);
    return security.encryptionMode === 'e2ee' && security.password.status === 'enrolled';
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

/**
 * Asks before a command deletes the sign-ins of these Homes, when a recovery key among them may be the only copy or the
 * command gives its own `reason` to ask. False means the person declined; without a terminal it refuses instead.
 */
export async function confirmSignInRemoval(params: Readonly<{
  serverIds: Iterable<string>;
  yes: boolean;
  json?: boolean;
  /** Also asks when no key is at risk. */
  reason?: string;
  question: string;
  signal?: AbortSignal;
  promptInputFn?: typeof promptInput;
  nonInteractiveInstruction?: string;
}>): Promise<boolean> {
  if (params.yes) return true;
  const files = await findOnlyRecoveryKeyFiles(params.serverIds, params.signal);
  const notice = [
    ...(params.reason ? [params.reason] : []),
    ...(files.length > 0 ? [
      'This deletes your recovery key from this computer. It may be the only copy, and without it your encrypted Sessions may be lost for good.',
      `To save it first, copy the value of "secret" from ${files.length === 1 ? 'this file' : 'each of these files'} to a safe place. It works as your recovery key:`,
      ...files.map(file => `  ${file}`),
      'If the file can\'t be read, keep a copy of the file itself.',
    ] : []),
  ];
  if (notice.length === 0) return true;
  if (params.json || !isInteractiveTerminal()) {
    const instruction = params.nonInteractiveInstruction ?? 'Nothing was removed. Add --yes to continue anyway.';
    throw Object.assign(new Error([...notice, instruction].join('\n')), { code: 'invalid_arguments' });
  }
  console.log(warn(notice[0]));
  for (const line of notice.slice(1)) console.log(`  ${line}`);
  if (await promptConfirmYesNo(params.question, { default: 'no', signal: params.signal, promptInputFn: params.promptInputFn })) return true;
  console.log(neutral('Cancelled. Nothing was removed.'));
  return false;
}
