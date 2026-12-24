import {
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationProviderConnectionReconciliationSnapshotV1Schema,
  type ConversationProviderConnectionReconciliationSnapshotV1,
} from '@happier-dev/channels-protocol/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { PluginWebSocketConnection } from '@happier-dev/plugin-sdk/http';
import { describe, expect, it, vi } from 'vitest';

import * as slackActions from './slackActions.js';
import { SLACK_PLUGIN_ID, SLACK_SOCKET_BACKGROUND_SERVICE_ID, SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID } from './slackPluginConstants.js';
import { createSlackSocketSupervisor } from './slackSocketSupervisor.js';

function makeSlackSnapshot(index: number): ConversationProviderConnectionReconciliationSnapshotV1 {
  return ConversationProviderConnectionReconciliationSnapshotV1Schema.parse({
    v: 1,
    connectionId: `slack-conn-${index}`,
    providerConnectionKey: `slack:team:T${index}:app:A${index}`,
    providerConfigVersion: 1,
    providerConfig: {
      teamId: `T${index}`,
      appId: `A${index}`,
      botUserId: `U${index}`,
      botId: `B${index}`,
      label: `Workspace ${index}`,
    },
    credentialRef: {
      service: { pluginId: SLACK_PLUGIN_ID, localId: 'slack-bot' },
      accountId: `slack:T${index}:U${index}`,
    },
    authorityEpoch: 7,
    enabled: true,
    deletionState: 'none',
    requiresFullSharedMessageContent: false,
  });
}

describe('W35-D Slack Socket supervisor fingerprint & concurrent fact publication cost contracts', () => {
  it('avoids repeated readSlackConnectionConfiguration parses per reconcile and publishes facts concurrently across independent connections', async () => {
    const snapshots = [makeSlackSnapshot(1), makeSlackSnapshot(2), makeSlackSnapshot(3)];
    const byId = Object.fromEntries(snapshots.map((s) => [s.connectionId, s]));

    const supervisor = createSlackSocketSupervisor();
    const controller = new AbortController();
    const signal = controller.signal;
    let background!: BackgroundServiceContext;

    let inFlightFactReports = 0;
    let peakFactReports = 0;
    let reportedFactCount = 0;
    let listCalls = 0;
    let resolveList2!: () => void;
    const list2Started = new Promise<void>((resolve) => { resolveList2 = resolve; });

    const execute = vi.fn(async (action: string | Readonly<{ pluginId: string; localId: string }>, input: unknown, options?: Readonly<{ signal?: AbortSignal }>) => {
      if (action === 'automation.event.sources.list') {
        return { kind: 'page', revision: '1', nextCursor: null, definitions: [] };
      }
      if (action === 'automation.event.source.status.report') return {};
      if (typeof action === 'string') throw new Error(`Unexpected host action ${action}`);
      if (action.pluginId === SLACK_PLUGIN_ID && action.localId === SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID) {
        await supervisor.runWorkerAttempt(ConversationProviderConnectionReconciliationSnapshotV1Schema.parse(input), {
          ...background,
          surface: 'plugin',
          signal: options?.signal ?? signal,
          contribution: {
            id: SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID,
            qualifiedId: `${SLACK_PLUGIN_ID}/actions/${SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID}`,
          },
          caller: {
            kind: 'plugin',
            pluginId: SLACK_PLUGIN_ID,
            occurrenceId: 'slack-gen-1',
            sourceCustody: { kind: 'managed', immutableGenerationId: 'slack-gen-1', installSource: 'npm' },
            contribution: background.contribution,
            originSurface: 'background',
            materialization: { machineId: 'machine-1', materializationId: 'mat-1', pluginId: SLACK_PLUGIN_ID },
          },
        } as unknown as PluginInvocationContext);
        return;
      }
      if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionsList) {
        listCalls += 1;
        if (listCalls === 2) resolveList2();
        return byId;
      }
      if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.transportFactReport) {
        inFlightFactReports += 1;
        peakFactReports = Math.max(peakFactReports, inFlightFactReports);
        reportedFactCount += 1;
        await new Promise((r) => setTimeout(r, 20));
        inFlightFactReports -= 1;
        return { kind: 'recorded' };
      }
      throw new Error(`Unexpected action ${action.localId}`);
    });

    const openSockets: PluginWebSocketConnection[] = [];
    background = {
      plugin: { id: SLACK_PLUGIN_ID, version: '0.0.0' },
      contribution: {
        id: SLACK_SOCKET_BACKGROUND_SERVICE_ID,
        qualifiedId: `${SLACK_PLUGIN_ID}/backgroundServices/${SLACK_SOCKET_BACKGROUND_SERVICE_ID}`,
      },
      surface: 'background',
      invokedAtMs: 1_700_000_000_000,
      signal,
      services: {
        actions: { execute },
        connectedAccounts: {
          materialize: vi.fn(async (_purpose, _spec, options) => {
            const idx = options?.expectedAccount?.accountId?.match(/T(\d+)/)?.[1] ?? '1';
            return { kind: 'environment', env: { SLACK_BOT_TOKEN: `xoxb-${idx}`, SLACK_APP_TOKEN: `xapp-${idx}` } };
          }),
          watch: vi.fn(() => ({ dispose() {} })),
        },
        http: {
          openWebSocket: vi.fn(async ({ url }: Readonly<{ url: string }>) => {
            const idx = url.match(/ticket=(\d+)/)?.[1] ?? '1';
            let sentHello = false;
            let closeResolve!: () => void;
            const closed = new Promise<Readonly<{ kind: 'local'; wasClean: true }>>((resolve) => {
              closeResolve = () => resolve({ kind: 'local', wasClean: true });
            });
            const socket: PluginWebSocketConnection = {
              url,
              protocol: '',
              closed,
              async send() {},
              async receive(opts) {
                opts?.signal?.throwIfAborted();
                if (!sentHello) {
                  sentHello = true;
                  return { kind: 'text', text: JSON.stringify({ type: 'hello', connection_info: { app_id: `A${idx}` } }) };
                }
                const c = await closed;
                return { kind: 'closed', close: c };
              },
              close: closeResolve,
              dispose: closeResolve,
            };
            openSockets.push(socket);
            return socket;
          }),
          request: vi.fn(async ({ url, headers, body: sent }: Readonly<{ url: string; headers?: Record<string, string>; body?: Uint8Array }>) => {
            const auth = String(headers?.Authorization ?? new URLSearchParams(new TextDecoder().decode(sent)).get('token') ?? '');
            const idx = auth.match(/-(\d+)/)?.[1] ?? '1';
            const body = url.includes('auth.test')
              ? { ok: true, team_id: `T${idx}`, user_id: `U${idx}`, bot_id: `B${idx}` }
              : url.includes('bots.info')
                ? { ok: true, bot: { id: `B${idx}`, user_id: `U${idx}`, app_id: `A${idx}`, name: `Bot${idx}` } }
                : { ok: true, url: `wss://wss-primary.slack.com/link?ticket=${idx}` };
            return {
              status: 200,
              finalUrl: url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify(body)),
            };
          }),
        },
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), diagnostic: vi.fn() },
      },
    } as unknown as BackgroundServiceContext;

    let running: Promise<void> | undefined;
    try {
      // Start supervisor run: first reconcile starts all 3 workers; each worker sends hello -> queues `providerReadiness: ready` fact!
      running = supervisor.run(background);
      await list2Started;
      await vi.waitFor(() => {
        expect(reportedFactCount).toBe(3);
      }, { timeout: 2_000 });
      // BEFORE: sequential publishFacts loop -> peakFactReports === 1. AFTER: 3 concurrent!
      expect(peakFactReports).toBeGreaterThanOrEqual(3);

      // Trigger one more clean reconcile with 3 active workers and count readSlackConnectionConfiguration calls!
      const configSpy = vi.spyOn(slackActions, 'readSlackConnectionConfiguration');
      const listsBefore = listCalls;
      try {
        supervisor.invalidateConnections();
        await vi.waitFor(() => {
          expect(listCalls).toBeGreaterThan(listsBefore);
        }, { timeout: 2_000 });
        await new Promise((r) => setTimeout(r, 20));
        // BEFORE: 3 connections x 3 parses (fingerprint(entry), fingerprint(snapshot), eligible(snapshot)) = 9 parses!
        // AFTER: 1 parse per snapshot = 3 parses!
        expect(configSpy).toHaveBeenCalledTimes(3);
      } finally {
        configSpy.mockRestore();
      }
    } finally {
      controller.abort();
      for (const s of openSockets) s.close();
      await running?.catch(() => {});
      await supervisor.dispose();
    }
  });
});
