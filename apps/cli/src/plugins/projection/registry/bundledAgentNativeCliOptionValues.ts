import { countClaudeCliOptionValues } from '@happier-dev/agents/cli/claude-argv';
import { codexCliNativeOptions, codexCliSessionCommandConfig } from '@happier-dev/plugins-codex/agent/cli/command';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contribution-key';

export type CountNativeCliOptionValues = (args: readonly string[], index: number, terminalPrompt?: boolean) => number;

const counters: ReadonlyArray<readonly [string, CountNativeCliOptionValues]> = [
  ['claude', (args, index, terminalPrompt) =>
    countClaudeCliOptionValues(args, index, terminalPrompt ? 'terminalPositionalPrompt' : 'cli')],
  [codexCliSessionCommandConfig.sessionRuntimeId, codexCliNativeOptions.countValues],
];

/**
 * How many operands a bundled Agent's own option takes. Every command reads this
 * at its start, so nothing imported here may load the plugin SDK or the schemas.
 */
export function readBundledAgentNativeCliOptionValueCounter(agentId: string): CountNativeCliOptionValues | undefined {
  return counters.find(([id]) => areSameAgentRoutingIdentityV1(agentId, id))?.[1];
}
