import { parseSessionSlashCommand, type ParsedSessionSlashCommand } from './parseSessionSlashCommand';
import { resolveAgentPromptSlashCommandsRunAnywhere } from '@happier-dev/agents';
import { normalizeSlashCommandName } from '@happier-dev/protocol/sessions/slashCommands';
import { parseCompact } from '@happier-dev/protocol/sessions/messages/special-commands';
import type { PromptInvocationBehaviorV1, PromptInvocationsV1 } from '@happier-dev/protocol/prompts/library/promptInvocationsV1';
import { GOAL_SLASH_COMMAND_TOKEN_V1, isPromptInvocationAvailable, normalizePromptInvocationTokenV1, PASSTHROUGH_SLASH_COMMAND_TOKENS_V1 } from '@happier-dev/protocol/prompts/library/promptInvocationsV1';
import { findBuiltInPrompt } from './builtInPrompts';
import { renderPromptTemplateTextV1 } from './renderPromptTemplateTextV1';
import { isExecutionRunsFeatureAction } from '@/sync/domains/actions/isExecutionRunsFeatureAction';
import { resolvePromptInvocationComposerSendAction } from './promptInvocationBehavior';

export type SessionComposerSendResolution =
    | { kind: 'noop' }
    | { kind: 'send'; text: string }
    | { kind: 'planFirst'; text: string }
    | ParsedSessionSlashCommand
    | { kind: 'goal'; command: 'open' | 'status' | 'pause' | 'resume' | 'complete' | 'clear' }
    | { kind: 'goal'; command: 'set'; objective: string }
    | {
        kind: 'template';
        invocationId: string;
        token: string;
        title: string;
        targetArtifactId: string;
        targetServerId?: string;
        behavior: PromptInvocationBehaviorV1;
        allowArgs: boolean;
        rest: string;
    };

export function sendsSessionComposerMessage(resolved: SessionComposerSendResolution): boolean {
    return resolved.kind === 'planFirst' || (resolved.kind === 'send' && !parseCompact(resolved.text).isCompact)
        || (resolved.kind === 'template' && resolvePromptInvocationComposerSendAction(resolved.behavior) === 'send');
}

function resolveGoalCommand(input: string): Extract<SessionComposerSendResolution, { kind: 'goal' }> | null {
    const trimmed = input.trim();
    if (!trimmed.startsWith(GOAL_SLASH_COMMAND_TOKEN_V1)) return null;

    const firstSpace = trimmed.search(/\s/);
    const token = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
    if (token !== GOAL_SLASH_COMMAND_TOKEN_V1) return null;

    const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace).trim();
    if (!rest) return { kind: 'goal', command: 'open' };

    const commandEnd = rest.search(/\s/);
    const command = commandEnd === -1 ? rest : rest.slice(0, commandEnd);
    const commandRest = commandEnd === -1 ? '' : rest.slice(commandEnd).trim();

    if (command === 'set') {
        return commandRest.length > 0 ? { kind: 'goal', command: 'set', objective: commandRest } : null;
    }
    if (
        command === 'status' ||
        command === 'pause' ||
        command === 'resume' ||
        command === 'complete' ||
        command === 'clear'
    ) {
        return commandRest.length === 0 ? { kind: 'goal', command } : null;
    }

    return null;
}

/** Only a leading `/token` can invoke a prompt template; anything else never reads the catalog. */
export function canInvokePromptTemplate(input: string): boolean {
    const trimmed = input.trim();
    return trimmed.startsWith('/') && !trimmed.startsWith('//');
}

export function readPlanFirstComposerToken(input: string): string | undefined {
    return /^\/(swarm|crew)(?=\s|$)/u.exec(input.trimStart())?.[1];
}

export function resolveSessionComposerSend(args: {
    input: string;
    /** Prompt for an explicit empty-composer action, without changing its draft. */
    emptyInputFallback?: string;
    executionRunsEnabled: boolean;
    goalControlsAvailable?: boolean;
    promptInvocationsV1?: PromptInvocationsV1 | null;
    sessionId?: string | null;
    agentId?: string | null;
    allowPlanFirst?: boolean;
    agentCommands?: readonly Readonly<{ command: string }>[];
}): SessionComposerSendResolution {
    const trimmedStart = args.input.trimStart();
    if (trimmedStart.length === 0 && args.emptyInputFallback) {
        return { kind: 'send', text: args.emptyInputFallback };
    }

    if (trimmedStart.startsWith('//')) {
        // Escape hatch: `//cmd` should send `/cmd` to the agent unchanged, bypassing local interception.
        const rest = trimmedStart.slice(2).trim();
        if (rest.length === 0) return { kind: 'noop' };
        return { kind: 'send', text: `/${rest}` };
    }

    const parsedSlash = parseSessionSlashCommand(args.input);
    if (parsedSlash?.kind === 'action') {
        // If the UI feature is disabled, do not intercept execution-run start commands: pass through as normal message.
        if (!args.executionRunsEnabled && isExecutionRunsFeatureAction(parsedSlash.actionId)) {
            return { kind: 'send', text: args.input };
        }
        return parsedSlash;
    }

    const goalCommand = resolveGoalCommand(args.input);
    if (goalCommand) {
        return args.goalControlsAvailable === true || (goalCommand.command === 'set' && Boolean(args.sessionId))
            ? goalCommand
            : { kind: 'send', text: args.input };
    }

    // Built-in core slash prompts (for example /happier-diagnose) are available without
    // a live provider process and cannot be shadowed by user prompt invocations.
    {
        const trimmed = args.input.trim();
        if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
            const firstSpace = trimmed.search(/\s/);
            const rawToken = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
            const normalizedToken = normalizePromptInvocationTokenV1(rawToken);
            if (!PASSTHROUGH_SLASH_COMMAND_TOKENS_V1.has(normalizedToken)) {
                const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace).trim();
                const builtIn = findBuiltInPrompt(normalizedToken);
                if (builtIn) {
                    if (!builtIn.allowArgs && rest.length > 0) {
                        return { kind: 'send', text: args.input };
                    }
                    return {
                        kind: 'send',
                        text: renderPromptTemplateTextV1({
                            templateMarkdown: builtIn.body,
                            argsText: rest,
                        }).text,
                    };
                }
            }
        }
    }

    // Saved invocations cannot override commands handled by the agent.
    const invocations = args.promptInvocationsV1?.entries;
    if (Array.isArray(invocations) && invocations.length > 0) {
        const trimmed = args.input.trim();
        if (canInvokePromptTemplate(args.input)) {
            const firstSpace = trimmed.search(/\s/);
            const rawToken = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
            const normalizedToken = normalizePromptInvocationTokenV1(rawToken);

            if (!PASSTHROUGH_SLASH_COMMAND_TOKENS_V1.has(normalizedToken)) {
                const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace).trim();
                for (const entry of invocations) {
                    if (!entry || typeof entry !== 'object') continue;
                    if (!isPromptInvocationAvailable(entry, { sessionId: args.sessionId ?? null })) continue;
                    const token = entry.token;
                    if (!token) continue;
                    if (normalizePromptInvocationTokenV1(token) !== normalizedToken) continue;

                    const allowArgs = entry.allowArgs;
                    if (!allowArgs && rest.trim().length > 0) {
                        return { kind: 'send', text: args.input };
                    }

                    const invocationId = entry.id;
                    const title = entry.title;
                    const behavior = entry.behavior;
                    const targetArtifactId = entry.target.artifactId;

                    if (!invocationId || !targetArtifactId) return { kind: 'send', text: args.input };

                    return {
                        kind: 'template',
                        invocationId,
                        token,
                        title,
                        targetArtifactId,
                        ...(entry.target.serverId ? { targetServerId: entry.target.serverId } : {}),
                        behavior,
                        allowArgs,
                        rest,
                    };
                }
            }
        }
    }

    const planFirstToken = args.allowPlanFirst === false ? undefined : readPlanFirstComposerToken(args.input);
    if (planFirstToken && !args.agentCommands?.some(({ command }) => normalizeSlashCommandName(command) === planFirstToken)
        && !(args.agentId && resolveAgentPromptSlashCommandsRunAnywhere(args.agentId).includes(planFirstToken))) {
        const text = trimmedStart.slice(planFirstToken.length + 1).trim();
        return text ? { kind: 'planFirst', text } : { kind: 'noop' };
    }
    return { kind: 'send', text: args.input };
}
