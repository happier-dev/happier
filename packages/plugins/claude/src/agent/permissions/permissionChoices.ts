import { createMcpCatalogPermissionChoiceV1 } from '@happier-dev/plugin-sdk/interactions';
import { extractShellCommand } from '@happier-dev/plugin-sdk/agents/runtime';
import { CLAUDE_ALLOW_ALL_EDITS_CHOICE_ID, type NativePermissionChoicesV1 } from '@happier-dev/plugin-sdk/sessions';
import type { ResolvedMcpToolIdentityV1 } from '@happier-dev/plugin-sdk/agents/runtime';

export const CLAUDE_NATIVE_EDIT_TOOLS: readonly string[] = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];

/** Claude's existing external MCP tool category. */
export function isClaudeExternalMcpTool(toolName: string): boolean {
    return toolName.startsWith('mcp__') && !toolName.startsWith('mcp__happier__') && !toolName.startsWith('mcp__happy__');
}

type NativeChoice = NativePermissionChoicesV1['choices'][number];

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Interpret the offers from Claude's can_use_tool request without broadening their rules. */
export function readClaudePermissionSuggestions(toolName: string, suggestions: readonly unknown[]) {
    let editGrant = false;
    const rules: NativeChoice[] = [];
    for (const [index, suggestion] of suggestions.entries()) {
        if (!isRecord(suggestion)) continue;
        if (suggestion.type === 'setMode' && suggestion.mode === 'acceptEdits' && suggestion.destination === 'session'
            && CLAUDE_NATIVE_EDIT_TOOLS.includes(toolName)) {
            editGrant = true;
        }
        if (suggestion.type !== 'addRules' || suggestion.behavior !== 'allow'
            || (suggestion.destination !== 'localSettings' && suggestion.destination !== 'projectSettings'
                && suggestion.destination !== 'session') || !Array.isArray(suggestion.rules) || suggestion.rules.length === 0) continue;
        const names: string[] = [];
        for (const rule of suggestion.rules) {
            if (!isRecord(rule) || rule.toolName !== toolName) break;
            if (rule.ruleContent !== undefined && typeof rule.ruleContent !== 'string') break;
            names.push(rule.ruleContent ? `${toolName}(${rule.ruleContent})` : toolName);
        }
        if (names.length !== suggestion.rules.length) continue;
        const sessionRule = suggestion.destination === 'session';
        rules.push({
            id: `claude_rule_${index}`, label: sessionRule ? 'Allow for this session' : 'Always allow in Claude',
            decision: 'approved', scope: sessionRule ? 'session' : 'localPersistent', rulePreview: names.join(', '),
            response: { approved: true, decision: 'approved', updatedPermissions: [suggestion] },
        });
    }
    return { editGrant, rules };
}

/** Claude's native permission response policy belongs to its request producer. */
export function buildClaudePermissionChoices(input: Readonly<{
    requestId: string; toolName: string; toolInput: unknown; allowSessionPersistence?: boolean;
    allowSessionEditGrant?: boolean;
    mcpTool?: ResolvedMcpToolIdentityV1 | null;
    nativeRules?: readonly NativeChoice[];
}>) {
    const { toolName } = input;
    const exitPlan = toolName === 'ExitPlanMode' || toolName === 'exit_plan_mode';
    const choices: NativePermissionChoicesV1['choices'][number][] = [{
        id: 'allow', label: 'Allow once', decision: 'approved', scope: 'once',
        response: { approved: true, decision: 'approved' },
    }];
    if (exitPlan && input.allowSessionPersistence !== false) {
        for (const mode of ['default', 'acceptEdits', 'bypassPermissions'] as const) {
            choices.push({ id: `approve:${mode}`, label: `Approve plan (${mode})`, decision: 'approved', scope: 'session',
                response: { approved: true, decision: 'approved', mode,
                    updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] } });
        }
    }
    if (!input.nativeRules && input.allowSessionPersistence !== false && isClaudeExternalMcpTool(toolName) && input.mcpTool) {
        const catalogChoice = createMcpCatalogPermissionChoiceV1({ mcpTool: input.mcpTool, existingChoices: choices,
            grant: { id: 'always_allow', label: 'Allow for this session', decision: 'approved', scope: 'session',
                response: { approved: true, decision: 'approved', allowedTools: [toolName] } },
        });
        if (catalogChoice) choices.push(catalogChoice);
    }
    const edit = CLAUDE_NATIVE_EDIT_TOOLS.includes(toolName);
    if (edit && input.allowSessionPersistence !== false && input.allowSessionEditGrant !== false) choices.push({
        id: CLAUDE_ALLOW_ALL_EDITS_CHOICE_ID, label: 'Allow all edits for this session', decision: 'approved', scope: 'session',
        // The Session host repeats this approval for edits; Claude receives a single yes.
        response: { approved: true, decision: 'approved', allowedTools: [...CLAUDE_NATIVE_EDIT_TOOLS] },
    });
    const addRule = (id: string, label: string, ruleContent?: string) => {
        const identifier = ruleContent ? `${toolName}(${ruleContent})` : toolName;
        choices.push({ id, label, decision: 'approved', scope: 'session', rulePreview: identifier,
            // The host repeats this answer. A rule inside Claude would run the tool without asking the host again.
            response: { approved: true, decision: 'approved', allowedTools: [identifier] } });
    };
    if (input.nativeRules) choices.push(...input.nativeRules);
    else if (input.allowSessionPersistence !== false && !edit && toolName && !exitPlan) {
        addRule('always_allow', `Allow ${toolName} for this session`);
        const command = extractShellCommand(input.toolInput)?.trim();
        if (['bash', 'execute', 'shell'].includes(toolName.toLowerCase()) && command
            && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(command) && !/^unset(?:\s|$)/.test(command)
            && !/[;&|<>`\r\n]/.test(command) && !command.includes('$(')) {
            const [cmd, sub] = command.split(/\s+/);
            if (cmd && sub && !sub.startsWith('-') && ['git', 'npm', 'yarn', 'pnpm', 'cargo', 'docker', 'kubectl', 'gh', 'brew'].includes(cmd)) {
                addRule('allow_subcommand', `Allow ${cmd} ${sub} for this session`, `${cmd} ${sub}:*`);
            }
            if (cmd) addRule('allow_command', `Allow ${cmd} for this session`, `${cmd}:*`);
        }
    }
    choices.push({ id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', ...(exitPlan ? { allowsFeedback: true } : {}), response: { approved: false, decision: 'denied' } },
        { id: 'stop', label: 'Stop', decision: 'abort', scope: 'once', response: { approved: false, decision: 'abort' } });
    return { requirementId: input.requestId, source: 'claude', choices } satisfies NativePermissionChoicesV1;
}
