import { createCatalogDefinedAcpBackend, type CatalogDefinedAcpBackendOptions } from '@/agent/acp/catalog/createCatalogDefinedAcpBackend';
import type { AgentBackend } from '@/agent/core';
import { createKimiWireSource } from './kimiWireSource';
import { requireCurrentKimiRuntime } from '@/backends/kimi/cli/runtimeDiscovery';
import { isKimiAcpReleaseAtLeast } from './kimiAcpVersion';

export type KimiBackendOptions = CatalogDefinedAcpBackendOptions;

/** ACP owns execution; the native journal supplies otherwise omitted background turns. */
export function createKimiBackend(options: KimiBackendOptions): AgentBackend {
  return createCatalogDefinedAcpBackend('kimi', {
    ...options,
    initialSessionModeId: 'default',
    canUseAgentModes: (version) => isKimiAcpReleaseAtLeast(version, '2.9.0'),
    projectPlanReview: ({ toolCall, options }) => {
      if (toolCall.title !== 'ExitPlanMode') return null;
      // The final text block is ACP's approval prompt, after the optional plan body.
      const body = toolCall.content?.slice(0, -1).find((part) => part.type === 'content' && part.content.type === 'text');
      const plan = body?.type === 'content' && body.content.type === 'text' ? body.content.text : undefined;
      const choices = options.flatMap(({ optionId, kind, name }) =>
        kind === 'allow_once' || kind === 'reject_once' ? [{ id: optionId, label: name, approved: kind === 'allow_once' }] : []);
      return { plan, choices };
    },
    providerTurnSource: createKimiWireSource(),
    prepareProcessLaunch: async () => {
      const runtime = await requireCurrentKimiRuntime({
        processEnv: { ...process.env, ...options.env },
        cwd: options.cwd,
      });
      return { command: runtime.command, args: ['acp'] };
    },
  });
}
