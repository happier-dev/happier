import { isRecord, PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import { toManagedServiceResponse, type ManagedServiceHandle } from '@happier-dev/plugin-sdk/managed-services';

import { isId } from '../externalSessions/source.js';
import { KILO_ACP_COMMAND, KILO_NATIVE_STORE_ENV_KEYS, KILO_SERVER_PASSWORD_ENV, KILO_SERVER_USERNAME_ENV } from './command.js';

type KiloHistory = NonNullable<NonNullable<AgentAcpRuntimeOptions['definition']>['history']>;
type Message = Readonly<{ id: string; role: 'user' | 'assistant'; created: number }>;

function unavailable(message: string, effectAttempted = false): PluginError {
  return new PluginError({ code: 'agent_session_fork_unavailable', message, retryable: false, effectAttempted });
}

async function readMessages(
  server: ManagedServiceHandle,
  sessionPath: string,
  directory: string,
  signal: AbortSignal,
  effectAttempted: boolean,
): Promise<readonly Message[]> {
  const response = toManagedServiceResponse(await server.request({
    pathAndQuery: `${sessionPath}/message?${new URLSearchParams({ directory })}`,
    signal,
  }));
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404) throw unavailable('The Kilo session is unavailable.', effectAttempted);
    throw new Error(`Kilo history request failed (${response.status})`);
  }
  const value: unknown = await response.json();
  if (!Array.isArray(value)) throw new Error('Kilo returned invalid history');
  return value.map((entry: unknown) => {
    const info = isRecord(entry) ? entry.info : null;
    if (!isRecord(info) || typeof info.id !== 'string' || !isId(info.id) || (info.role !== 'user' && info.role !== 'assistant')
      || !isRecord(info.time) || typeof info.time.created !== 'number') {
      throw new Error('Kilo returned an invalid message coordinate');
    }
    return { id: info.id, role: info.role, created: info.time.created };
  });
}

export function createKiloAcpHistory(services: Pick<PluginServices, 'logger' | 'managedServices'>): KiloHistory {
  return {
    projectAssistantMessageProviderCheckpoint(update) {
      return isRecord(update) && typeof update.messageId === 'string' && isId(update.messageId) ? { kind: 'kilo_message_id', messageId: update.messageId } : null;
    },
    fork: {
      kind: 'selectedOperation',
      minimumAgentVersion: '7.8.40',
      launchEnvironmentKeys: KILO_NATIVE_STORE_ENV_KEYS,
      async requestSelected({ sourceProviderSessionId, sourceCwd, newCwd, providerCheckpoint, environment, nativeLaunch, signal }) {
        if (!isId(sourceProviderSessionId)) throw unavailable('The Kilo source session is unavailable.');
        const messageId = isRecord(providerCheckpoint) && providerCheckpoint.kind === 'kilo_message_id'
          ? providerCheckpoint.messageId : null;
        if (!isId(messageId)) throw unavailable('The selected Kilo turn is unavailable.');

        if (environment.KILO_DB === ':memory:') throw unavailable('The Kilo source session is not stored on disk.');
        const username = 'kilo';
        const env = {
          // Default the vendor storage overrides explicitly so the auxiliary launch cannot inherit a different store selection.
          XDG_DATA_HOME: '',
          KILO_DB: '',
          KILO_DISABLE_CHANNEL_DB: 'false',
          KILO_SKIP_MIGRATIONS: 'false',
          ...environment,
          [KILO_SERVER_USERNAME_ENV]: username,
        };
        const server = await services.managedServices.supervise({
          id: 'kilo-fork',
          mode: {
            kind: 'spawn',
            launch: {
              executable: { kind: 'systemTool', id: KILO_ACP_COMMAND.toolId },
              args: ['serve', '--hostname', '127.0.0.1'],
              cwd: newCwd,
              env,
            },
            endpoint: { kind: 'assignAndInject', host: '127.0.0.1', port: { kind: 'allocated' }, inject: { argument: '--port' } },
          },
          healthCheck: { kind: 'http', target: { kind: 'servicePath', path: '/global/health' } },
          clientAccess: { kind: 'hostBasic', username, injectPasswordEnvironmentKey: KILO_SERVER_PASSWORD_ENV },
        }, { signal, nativeLaunch });
        try {
          await server.waitUntilHealthy({ signal });
          const sourcePath = `/session/${sourceProviderSessionId}`;
          const source = await readMessages(server, sourcePath, sourceCwd, signal, false);
          const anchor = source.findIndex(message => message.id === messageId && message.role === 'assistant');
          if (anchor < 0) throw unavailable('The selected Kilo turn is unavailable.');
          const boundary = source.findIndex((message, index) => index > anchor && message.role === 'user');
          const prefix = source.slice(0, boundary < 0 ? source.length : boundary);
          // Kilo excludes the boundary message. At a verified tip the request omits the boundary.
          const cutoff = boundary < 0 ? {} : { messageID: source[boundary]!.id };
          signal.throwIfAborted();
          const response = toManagedServiceResponse(await server.request({
            pathAndQuery: `${sourcePath}/fork?${new URLSearchParams({ directory: newCwd })}`,
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify(cutoff)),
            signal,
          }));
          if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            if (response.status === 404) throw unavailable('The Kilo source session is unavailable.');
            throw new Error(`Kilo fork request failed (${response.status})`);
          }
          const child: unknown = await response.json();
          if (!isRecord(child) || typeof child.id !== 'string' || !isId(child.id) || child.id === sourceProviderSessionId) {
            throw unavailable('Kilo did not return a distinct child session.', true);
          }
          // The vendor treats a vanished cutoff as Latest and assigns fresh IDs to copied records.
          const actual = await readMessages(server, `/session/${child.id}`, newCwd, signal, true);
          if (actual.length !== prefix.length || actual.some((message, index) =>
            message.role !== prefix[index]?.role || message.created !== prefix[index]?.created)) {
            throw unavailable('Kilo forked a different turn boundary.', true);
          }
          return child.id;
        } finally {
          try { await server.dispose(); }
          catch { services.logger.warn('Kilo fork service cleanup failed'); }
        }
      },
    },
  };
}
