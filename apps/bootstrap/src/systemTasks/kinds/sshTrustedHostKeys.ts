import { readFileSync } from 'node:fs';

import { resolveDefaultKnownHostsPath, writeKnownHostsTextSync } from '@happier-dev/cli-common/ssh';
import {
  createExecutionRunnerFromKind,
  parseKnownHostsText,
  parseSshKnownHostLine,
  splitKnownHostsHostToken,
  SystemTaskExecutionError,
  type ParsedSshKnownHostLine,
  type SystemTaskRegistryEntry,
} from '@happier-dev/cli-common/systemTasks';
import type { SystemTaskJsonValue } from '@happier-dev/protocol/system/tasks/spec';
import { SSH_TRUSTED_HOST_KEY_TASK_KINDS } from '@happier-dev/protocol/remoteHosts/remoteHostActionIdsV1';
import { REMOTE_HOST_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostActionsV1';

function projectKey(entry: ParsedSshKnownHostLine, token: string) {
  const explicitPort = /^\[(.+)\]:(\d+)$/u.exec(token);
  return {
    host: explicitPort?.[1] ?? token,
    port: explicitPort ? Number(explicitPort[2]) : 22,
    algorithm: entry.keyType,
    fingerprintSha256: entry.fingerprint,
  };
}

function keyIdentity(key: ReturnType<typeof projectKey>): string {
  return JSON.stringify([key.host, key.port, key.algorithm, key.fingerprintSha256]);
}

function listKeys(text: string) {
  const keys = parseKnownHostsText(text).flatMap(entry =>
    splitKnownHostsHostToken(entry.host).map(token => projectKey(entry, token)));
  return new Map(keys.map(key => [keyIdentity(key), key]));
}

function readTrustFile(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

function removeReviewedKeys(path: string, keys: readonly ReturnType<typeof projectKey>[], clear: boolean): void {
  const reviewed = new Set(keys.map(keyIdentity));
  writeKnownHostsTextSync(path, text => {
    const current = listKeys(text);
    if ((clear && reviewed.size !== current.size) || [...reviewed].some(key => !current.has(key))) {
      throw new SystemTaskExecutionError(clear ? 'trusted_host_keys_changed' : 'trusted_host_key_changed',
        'Saved SSH host trust changed. Review the current keys before removing them.');
    }

    return (text.match(/[^\n]*\n|[^\n]+$/gu) ?? []).map(line => {
      const entry = parseSshKnownHostLine(line);
      if (!entry) return line;
      const tokens = splitKnownHostsHostToken(entry.host);
      const retained = tokens.filter(token => !reviewed.has(keyIdentity(projectKey(entry, token))));
      if (retained.length === tokens.length) return line;
      return retained.length === 0 ? '' : line.replace(/^(\s*)\S+/u, (_, indent: string) => indent + retained.join(','));
    }).join('');
  });
}

export function createSshTrustedHostKeyRegistryEntries(): SystemTaskRegistryEntry[] {
  return Object.entries(SSH_TRUSTED_HOST_KEY_TASK_KINDS).map(([id, kind]) => ({
    kind,
    handler: createExecutionRunnerFromKind({
      async run(ctx): Promise<SystemTaskJsonValue> {
        const path = resolveDefaultKnownHostsPath();
        if (id === 'remote_hosts.trusted_keys.list') {
          if (!REMOTE_HOST_ACTION_INPUT_SCHEMAS_V1[id].safeParse(ctx.params).success) {
            throw new SystemTaskExecutionError('invalid_params', 'Invalid SSH trusted host keys request.');
          }
          return { status: 'listed', keys: [...listKeys(readTrustFile(path)).values()] };
        }
        if (id === 'remote_hosts.trusted_keys.remove') {
          const input = REMOTE_HOST_ACTION_INPUT_SCHEMAS_V1[id].safeParse(ctx.params);
          if (!input.success) throw new SystemTaskExecutionError('invalid_params', 'Invalid SSH trusted host key.');
          removeReviewedKeys(path, [input.data.key], false);
        } else {
          const input = REMOTE_HOST_ACTION_INPUT_SCHEMAS_V1['remote_hosts.trusted_keys.clear'].safeParse(ctx.params);
          if (!input.success) throw new SystemTaskExecutionError('invalid_params', 'Invalid SSH trusted host keys.');
          removeReviewedKeys(path, input.data.keys, true);
        }
        return { status: 'removed' };
      },
    }),
  }));
}
