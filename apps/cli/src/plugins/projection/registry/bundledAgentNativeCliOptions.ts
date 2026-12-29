import { claudeCliNativeOptions, claudeCliSessionCommandConfig } from '@happier-dev/plugins-claude/agent/cli/command';
import { codexCliNativeOptions, codexCliSessionCommandConfig } from '@happier-dev/plugins-codex/agent/cli/command';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contribution-key';

import { readBundledAgentNativeCliOptionValueCounter, type CountNativeCliOptionValues } from './bundledAgentNativeCliOptionValues';

type NativeCliOptionRules = {
  isInitialPromptFlag?(flag: string): boolean;
  refusal?(flag: string): string | undefined;
};
type NativeCliOptions = NativeCliOptionRules & { countValues: CountNativeCliOptionValues };

const rules: ReadonlyArray<readonly [string, NativeCliOptionRules]> = [
  [claudeCliSessionCommandConfig.sessionRuntimeId, claudeCliNativeOptions],
  [codexCliSessionCommandConfig.sessionRuntimeId, codexCliNativeOptions],
];

/** Bundled terminal commands whose released launch accepted native argv. */
export function readBundledAgentNativeCliOptionGrammar(agentId: string): NativeCliOptions | undefined {
  const agentRules = rules.find(([id]) => areSameAgentRoutingIdentityV1(agentId, id))?.[1];
  const countValues = readBundledAgentNativeCliOptionValueCounter(agentId);
  return agentRules && countValues ? { ...agentRules, countValues } : undefined;
}
