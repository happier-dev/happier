import { DEFAULT_AGENT_ID } from '@happier-dev/protocol/agents/defaultAgent';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contribution-key';
import { countClaudeCliOptionValues } from '@happier-dev/agents/cli/claude-argv';
import { argvBeforeOptionTerminator } from './processArgs';

export const ROOT_PROMPT_FLAG = '--prompt';

export function isRootPromptFlag(arg: string): boolean {
    return arg === ROOT_PROMPT_FLAG || arg.startsWith(`${ROOT_PROMPT_FLAG}=`);
}

/** Project root controls without consuming native option operands or changing their argv indices. */
export function readCliInvocationOptionArgs(
    argv: readonly string[],
    agentId = argv[0]?.startsWith('-') || !argv[0] ? DEFAULT_AGENT_ID : argv[0],
): readonly string[] {
    const options = argvBeforeOptionTerminator(argv);
    const isClaude = areSameAgentRoutingIdentityV1(agentId, 'claude');
    const isRootLaunch = argv[0]?.startsWith('-');
    if (!isClaude && !isRootLaunch) return options;
    const controls = [...options];
    for (let index = 0; index < options.length; index += 1) {
        // The root parser validates the raw value. A misplaced flag is still its
        // operand and must not start a tmux window or switch the runner role.
        const values = isRootLaunch && options[index] === ROOT_PROMPT_FLAG
            ? Number(index + 1 < options.length)
            : isClaude ? countClaudeCliOptionValues(options, index) : 0;
        for (let operand = index + 1; operand <= index + values; operand += 1) {
            if (options[operand]?.startsWith('-')) controls[operand] = '';
        }
        index += values;
    }
    return controls;
}
