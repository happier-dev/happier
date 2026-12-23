import { DEFAULT_AGENT_ID } from '@happier-dev/protocol/agents/defaultAgent';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { countClaudeCliOptionValues } from '@happier-dev/agents/cli/claude-argv';
import { argvBeforeOptionTerminator } from './processArgs';

/** Project root controls without consuming native option operands or changing their argv indices. */
export function readCliInvocationOptionArgs(
    argv: readonly string[],
    agentId = argv[0]?.startsWith('-') || !argv[0] ? DEFAULT_AGENT_ID : argv[0],
): readonly string[] {
    const options = argvBeforeOptionTerminator(argv);
    if (!areSameAgentRoutingIdentityV1(agentId, 'claude')) return options;
    const controls = [...options];
    for (let index = 0; index < options.length; index += 1) {
        const values = countClaudeCliOptionValues(options, index);
        for (let operand = index + 1; operand <= index + values; operand += 1) {
            if (options[operand]?.startsWith('-')) controls[operand] = '';
        }
        index += values;
    }
    return controls;
}
