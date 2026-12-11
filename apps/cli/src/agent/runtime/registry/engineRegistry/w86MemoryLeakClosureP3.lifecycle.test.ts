import { EventEmitter, getEventListeners } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createNativeAgentSessionPublications } from './nativeAgentSessionPublications';
import { waitForPollInterval } from '@/cli/commands/auth/wait';
import { createConnectedAccountContributionRegistry } from '@/plugins/runtime/connectedAccounts/contributionRegistry';
import { stopDisposableDaemon } from '@/plugins/authoring/packedTest';
import type { ResolvedConnectedAccountDescriptorContribution } from '@/plugins/projection/registry/types';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createConnectedAccountDescriptor(pluginId: string, localId: string): ResolvedConnectedAccountDescriptorContribution {
  return {
    provenance: 'external' as const,
    source: { kind: 'path' as const },
    pluginId,
    definition: {
      id: localId,
      title: `${pluginId} account`,
      authentication: {
        defaultModeId: 'manual',
        modes: [{
          id: 'manual',
          kind: 'manual' as const,
          outcomeReconciliation: 'none' as const,
          fields: [{ id: 'token', title: 'Token', schema: { type: 'string' as const }, secret: true as const }],
        }],
      },
    },
  };
}

describe('w86 CLI lifecycle memory leak closure pass #3', () => {
  it('C1: createNativeAgentSessionPublications removes its abort listener on dispose()', () => {
    const controller = new AbortController();
    const CYCLES = 100;
    const baseline = getEventListeners(controller.signal, 'abort').length;

    for (let i = 0; i < CYCLES; i += 1) {
      const pubs = createNativeAgentSessionPublications({
        agentId: 'codex',
        session: null,
        signal: controller.signal,
        isCurrent: () => true,
        supportsInFlightSteer: false,
      });
      pubs.dispose();
    }

    const leaked = getEventListeners(controller.signal, 'abort').length - baseline;
    console.log(`[METRIC][C1] cycles=${CYCLES} leakedAbortListeners=${leaked}`);
    expect(leaked).toBe(0);
  });

  it('C2: waitForPollInterval removes its abort listener once the poll delay settles', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const CYCLES = 100;
    const baseline = getEventListeners(controller.signal, 'abort').length;

    for (let i = 0; i < CYCLES; i += 1) {
      const p = waitForPollInterval(10, controller.signal);
      await vi.advanceTimersByTimeAsync(10);
      await p;
    }

    const leaked = getEventListeners(controller.signal, 'abort').length - baseline;
    console.log(`[METRIC][C2] cycles=${CYCLES} leakedAbortListeners=${leaked}`);
    expect(leaked).toBe(0);
  });

  it('C3: createConnectedAccountContributionRegistry removes retirement abort listeners on dispose()', async () => {
    const retirement = new AbortController();
    const CYCLES = 80;
    const baseline = getEventListeners(retirement.signal, 'abort').length;

    for (let i = 0; i < CYCLES; i += 1) {
      const pluginId = 'acme.connected';
      const occurrenceId = `occ-${i}` as PluginRuntimeOccurrenceId;
      const registration = {
        pluginId,
        localId: 'svc',
        occurrenceId,
        realm: 'account' as const,
        runtime: {
          authentication: {
            modes: {
              manual: {
                kind: 'manual' as const,
                async complete() {
                  return { status: 'connected' as const, accountId: 'a', displayName: 'a', scopes: [] };
                },
              },
            },
          },
          async refresh() { return { status: 'connected' as const }; },
          async revoke() { return { status: 'remoteUnsupported' as const }; },
          async status() { return { status: 'connected' as const, displayName: 'a' }; },
          async materialize() { return { kind: 'environment' as const, env: {} }; },
        },
      };
      const registry = createConnectedAccountContributionRegistry({
        descriptors: [createConnectedAccountDescriptor(pluginId, 'svc')],
        readRegistrations: () => [registration as never],
        readPluginOccurrenceId: () => occurrenceId,
        readPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'archive' }),
        isPluginOccurrenceCurrent: () => true,
        activateOnDemand: async () => undefined,
        resolveRetirementSignal: () => retirement.signal,
      });

      const lease = await registry.resolveAccount({ pluginId, localId: 'svc' });
      expect(lease).not.toBeNull();
      lease!.authentication.acquire(() => ({ dispose: vi.fn() }) as never);
      registry.dispose();
    }

    const leaked = getEventListeners(retirement.signal, 'abort').length - baseline;
    console.log(`[METRIC][C3] cycles=${CYCLES} leakedAbortListeners=${leaked}`);
    expect(leaked).toBe(0);
  });

  it('C4: stopDisposableDaemon clears its 12s/2s race timers as soon as child exits', async () => {
    vi.useFakeTimers();
    const CYCLES = 50;

    for (let i = 0; i < CYCLES; i += 1) {
      const emitter = new EventEmitter();
      const fakeChild = Object.assign(emitter, {
        pid: 10_000 + i,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill: vi.fn((sig?: NodeJS.Signals) => {
          fakeChild.signalCode = sig ?? 'SIGTERM';
          queueMicrotask(() => emitter.emit('exit', null, fakeChild.signalCode));
          return true;
        }),
      });

      await stopDisposableDaemon(fakeChild as unknown as ChildProcess);
    }

    const danglingTimers = vi.getTimerCount();
    console.log(`[METRIC][C4] cycles=${CYCLES} danglingTimers=${danglingTimers}`);
    expect(danglingTimers).toBe(0);
  });
});
