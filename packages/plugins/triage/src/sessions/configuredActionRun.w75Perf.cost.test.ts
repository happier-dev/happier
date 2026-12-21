import { describe, expect, it } from 'vitest';
import { runTriageConfiguredHandoffV1 } from './configuredActionRun.js';
import { testkitEntryRef, testkitLocator } from '../corpus/testkit/observations.test-support.js';
import { TriageReadActionsResultV1Schema } from '../actions/actionsCatalogProtocol.js';
import type { TriageActionV1 } from '../settings/actions.js';

describe('Triage runTriageConfiguredHandoffV1 W75 perf cost contract', () => {
  it('indexes options.entries in O(E+N) and prefetches localTerminal operations concurrently', async () => {
    const action = {
      actionId: 'custom-fix',
      label: 'Repair',
      enabled: true,
      appliesTo: ['issue'],
      profileId: null,
      workspaceMode: 'reference_only',
      target: { kind: 'agent', promptInvocationId: null, seededFallbackInstruction: 'Repair.', delivery: 'send' },
    } as const satisfies TriageActionV1;
    const catalog = TriageReadActionsResultV1Schema.parse({ v: 1, availability: 'parsed', revision: '1', actions: [action] });
    const repo = { kind: 'github', deployment: 'https://github.com', repository: 'example/repo' } as const;
    const checkout = { serverId: 'server-a', workspaceId: 'workspace-a', machineId: 'machine-a', rootPath: '/workspaces/example' };

    let entryRefReads = 0;
    const entries = Array.from({ length: 80 }, (_, i) => {
      const ref = testkitEntryRef({ entryId: String(i + 1) });
      return {
        key: `issue-${i}`,
        entryId: String(i + 1),
        get entryRef() {
          entryRefReads += 1;
          return ref;
        },
        display: { locator: testkitLocator({ displayPath: `example/repo #${i + 1}` }), scopeLabel: 'example/repo' },
        sourceInstance: { source: ref.source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
        presentation: { label: `Issue ${i}` },
        workflowSubject: 'issue' as const,
        repository: repo,
      };
    });

    let opInFlight = 0;
    let maxOpInFlight = 0;
    const host = {
      async executeAction(actionId: unknown, input: unknown) {
        if (actionId === 'action.operations.get') {
          opInFlight += 1;
          if (opInFlight > maxOpInFlight) maxOpInFlight = opInFlight;
          await new Promise((r) => setTimeout(r, 15));
          opInFlight -= 1;
          const opRef = input as { operationId: string };
          return {
            kind: 'found',
            operation: {
              version: 1,
              operationId: opRef.operationId,
              revision: 1,
              actionId: 'projects.compute.exec',
              state: 'succeeded',
              scope: { accountId: 'account-a', machineId: 'machine-a' },
              title: 'Project command',
              createdAt: 1,
              startedAt: 1,
              settledAt: 2,
              cancellation: 'unsupported',
              domainRef: {
                kind: 'projectCommand',
                purpose: 'exec',
                serverId: checkout.serverId,
                machineId: checkout.machineId,
                workspaceRefId: checkout.workspaceId,
                cwd: checkout.rootPath,
                sourceWorkspace: checkout,
              },
            },
          };
        }
        if (actionId === 'projects.list') {
          return {
            items: [{
              serverId: checkout.serverId,
              machineId: checkout.machineId,
              projectKey: { id: checkout.workspaceId },
              rootPath: checkout.rootPath,
              reachable: true,
              forge: repo,
            }],
            truncated: false,
          };
        }
        return catalog;
      },
      context: { surface: 'ui' },
      selectActionInput: async () => ({ status: 'cancelled' }),
    } as unknown as Parameters<typeof runTriageConfiguredHandoffV1>[0];

    const evidence = [
      ...entries.slice(40, 80).map((e) => ({
        kind: 'entry' as const,
        entry: {
          entryRef: testkitEntryRef({ entryId: e.entryId }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111',
        },
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        kind: 'localTerminal' as const,
        operationRef: { operationId: `op-${i}`, serverId: 'server-a', machineId: 'machine-a' },
        excerpt: `line ${i}`,
      })),
    ];

    entryRefReads = 0;
    await runTriageConfiguredHandoffV1(host, {
      task: 'fix',
      configuredActionId: 'custom-fix',
      context: { kind: 'repository', repository: repo, workspace: checkout },
      evidence,
      sessionChoice: { kind: 'new' },
      agentChoice: { kind: 'configured' },
      delivery: 'configured',
    } as Parameters<typeof runTriageConfiguredHandoffV1>[1], {
      entries: entries as unknown as Parameters<typeof runTriageConfiguredHandoffV1>[2]['entries'],
      signal: new AbortController().signal,
    });

    expect(entryRefReads).toBeLessThan(200);
    expect(maxOpInFlight).toBeGreaterThanOrEqual(4);
  });
});
