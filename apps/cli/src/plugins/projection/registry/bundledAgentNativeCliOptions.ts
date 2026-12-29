import { claudeCliNativeOptions, claudeCliSessionCommandConfig } from '@happier-dev/plugins-claude/agent/cli/command';
import { codexCliNativeOptions, codexCliSessionCommandConfig } from '@happier-dev/plugins-codex/agent/cli/command';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contribution-key';

type NativeCliOptions = {
  countValues(args: readonly string[], index: number, terminalPrompt?: boolean): number;
  isInitialPromptFlag?(flag: string): boolean;
  refusal?(flag: string): string | undefined;
};

const grammar: ReadonlyArray<readonly [string, NativeCliOptions]> = [
  [claudeCliSessionCommandConfig.sessionRuntimeId, claudeCliNativeOptions],
  [codexCliSessionCommandConfig.sessionRuntimeId, codexCliNativeOptions],
];

/** Bundled terminal commands whose released launch accepted native argv. */
export function readBundledAgentNativeCliOptionGrammar(agentId: string): NativeCliOptions | undefined {
  return grammar.find(([id]) => areSameAgentRoutingIdentityV1(agentId, id))?.[1];
}
