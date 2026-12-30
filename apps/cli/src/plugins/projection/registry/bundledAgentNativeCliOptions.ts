import { claudeCliNativeOptions, claudeCliSessionCommandConfig } from '@happier-dev/plugins-claude/agent/cli/command';
import { codexCliNativeOptions, codexCliSessionCommandConfig } from '@happier-dev/plugins-codex/agent/cli/command';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contribution-key';

import { readBundledAgentNativeCliOptionValueCounter, type CountNativeCliOptionValues } from './bundledAgentNativeCliOptionValues';

type NativeCliOptionRules = {
  isExistingConversationFlag?(flag: string): boolean;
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

export function hasBundledAgentNativeConversationSelector(agentId: string, args: readonly string[]): boolean {
  const options = readBundledAgentNativeCliOptionGrammar(agentId);
  if (!options?.isExistingConversationFlag) return false;
  for (let index = 0; index < args.length;) {
    const arg = args[index]!;
    if (arg === '--') break;
    const [flag] = arg.split('=', 1);
    if (options.isExistingConversationFlag(flag!)) return true;
    index += 1 + (arg.includes('=') ? 0 : options.countValues(args, index));
  }
  return false;
}
