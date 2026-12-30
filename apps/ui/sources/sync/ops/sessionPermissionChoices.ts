import { isClaudeSessionEditPermissionChoice } from '@happier-dev/agents/permissions';
import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import type { NativePermissionChoicesV1, NativePermissionChoiceAvailabilityV1, SessionPermissionRespondRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { CLAUDE_ALLOW_ALL_EDITS_CHOICE_ID, NativePermissionChoicesV1Schema } from '@happier-dev/protocol/sessions/permissions/nativeChoicesV1';
import type { ResolvedMcpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { buildSessionPermissionRespondRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { parseParenIdentifier } from '@happier-dev/session-core/tools';

import { getPermissionFooterCopy } from '@/agents/catalog/permissionUiCopy';
import type { PendingNativeAnswerContent } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import type { SpokenPermissionDecision } from '@/sync/domains/permissions/resolveSpokenPermissionDecision';
import { resolveSessionPermissionAnswerPolicy, resolveSessionPermissionAnswers, supportsSessionPermissionPersistence,
    type resolveSessionPermissionBehavior } from './sessionPermissionAnswers';

export type PermissionRuleReach = 'tool' | 'subcommand' | 'command';

export type SessionPermissionChoice = Readonly<{
    id: string;
    label: string;
    decision?: NativePermissionChoicesV1['choices'][number]['decision'];
    scope?: NativePermissionChoicesV1['choices'][number]['scope'];
    changesSessionMode?: true;
    rulePreview?: string;
    /** What the remembered answer covers, in words; absent when only the producer's own `rulePreview` says it. */
    coverage?: string;
    /** The reach those words describe: a whole tool, a command with one subcommand, or a whole command. */
    covers?: PermissionRuleReach;
    allowsFeedback?: boolean;
    availability?: NativePermissionChoiceAvailabilityV1;
    followUp?: NonNullable<NativePermissionChoicesV1['choices'][number]['followUp']>;
    response: Omit<SessionPermissionRespondRpcParamsV1, 'id' | 'turnId' | 'answers'>;
    catalog?: Readonly<{ identity: ResolvedMcpToolIdentityV1; source?: string }>;
}>;

/** Project retained boolean answers into the Action's decision or native choice. */
export function buildSessionPermissionChoiceActionAnswer({ response, allowsFeedback }: SessionPermissionChoice, feedback?: string) {
    const { approved, ...answer } = response;
    if (answer.nativeChoice && allowsFeedback === true && feedback !== undefined) {
        return { ...answer, nativeChoice: { ...answer.nativeChoice, feedback } };
    }
    if (answer.nativeChoice || answer.decision !== undefined || approved === undefined) return answer;
    return { ...answer, decision: approved ? 'allow' as const : 'deny' as const };
}

/** The words of an answer already given: its offered choice's, else plain Yes or No. */
export function presentGivenPermissionAnswer(choices: readonly SessionPermissionChoice[], given: PendingNativeAnswerContent): string {
    const id = given.nativeChoice?.choiceId;
    const choice = choices.find(candidate => {
        const { nativeChoice, ...response } = candidate.response;
        if (id !== undefined || nativeChoice) return nativeChoice?.choiceId === id;
        const answer = buildSessionPermissionRespondRpcParamsV1({ id: given.id, ...buildSessionPermissionChoiceActionAnswer({ ...candidate, response }) });
        return (['approved', 'decision', 'mode', 'allowedTools', 'execPolicyAmendment'] as const)
            .every(field => sameStrictJsonValue(answer[field] ?? null, given[field] ?? null));
    });
    return choice?.label ?? t(given.approved ? 'common.yes' : 'common.no');
}

/** The same option kind drives permission presentation and automatic plain decisions. */
export function getSessionPermissionChoiceKind(choice: Pick<SessionPermissionChoice, 'decision' | 'scope' | 'response'>):
    'approve' | 'approve_for_session' | 'deny' | 'stop' {
    const decision = choice.decision ?? choice.response.decision;
    if (decision === 'denied') return 'deny';
    if (decision === 'abort') return 'stop';
    return choice.scope === 'once' ? 'approve' : 'approve_for_session';
}

export function isRefusingPermissionChoice(choice: Pick<SessionPermissionChoice, 'decision' | 'scope' | 'response'>): boolean {
    const kind = getSessionPermissionChoiceKind(choice);
    return kind === 'deny' || kind === 'stop';
}

const SCOPE_BREADTH: Readonly<Record<NonNullable<SessionPermissionChoice['scope']>, number>> = { once: 0, session: 1, localPersistent: 2 };

/**
 * The one primary: the narrowest-scope allow the viewer can choose (once before session before always).
 * Ties keep the agent's order. A refusal is never primary, and a choice with no scope is never chosen over one.
 */
export function selectPrimaryPermissionChoice(choices: readonly SessionPermissionChoice[]): string | null {
    let primary: SessionPermissionChoice | null = null;
    for (const choice of choices) {
        if (choice.scope === undefined || isRefusingPermissionChoice(choice) || choice.availability?.allowed === false) continue;
        if (primary?.scope === undefined || SCOPE_BREADTH[choice.scope] < SCOPE_BREADTH[primary.scope]) primary = choice;
    }
    return primary?.id ?? null;
}

/**
 * The choices' names on a compact surface (the notch's pills): session grants usually use their scope,
 * but mode changes keep the label that describes their effect. Two lasting grants are told apart by what each
 * saves: the tool catalog's (every session) or the producer's own (here). Names that would still repeat keep
 * the producer's words. Callers keep `choice.label` as the accessible name so the full consequence is read.
 */
export function resolveSessionPermissionChoiceShortLabels(choices: readonly SessionPermissionChoice[]): ReadonlyMap<string, string> {
    const lasting = choices.filter(choice => choice.scope === 'localPersistent' && !isRefusingPermissionChoice(choice));
    const short = (choice: SessionPermissionChoice): string => {
        if (isRefusingPermissionChoice(choice)) return choice.label;
        if (choice.scope === 'session') {
            return choice.changesSessionMode || choice.response.mode !== undefined ? choice.label : t('capabilities.session.ask.allowSession');
        }
        if (choice.scope !== 'localPersistent') return choice.label;
        if (lasting.length === 1) return t('settingsDesktop.overlay.notchAlwaysAllow');
        return t(choice.catalog ? 'settingsDesktop.overlay.notchAlwaysAllowEverywhere' : 'settingsDesktop.overlay.notchAlwaysAllowHere');
    };
    const labels = choices.map(choice => [choice.id, short(choice)] as const);
    const counts = new Map<string, number>();
    for (const [, label] of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    return new Map(labels.map(([id, label], index) => [id, (counts.get(label) ?? 0) > 1 ? choices[index]!.label : label]));
}

/** Yes grants this occurrence; No prefers Deny, otherwise the offered Stop. */
export function selectSessionPermissionChoiceForDecision(
    choices: readonly SessionPermissionChoice[],
    decision: SpokenPermissionDecision,
): SessionPermissionChoice | undefined {
    if (decision !== 'approved' && decision !== 'denied') {
        const matches = choices.filter(choice => typeof decision === 'object'
            ? decision.choiceIds.includes(choice.id)
            : choice.scope === decision && !isRefusingPermissionChoice(choice));
        const [match] = matches;
        return matches.length === 1 && match?.availability?.allowed !== false ? match : undefined;
    }
    let stop: SessionPermissionChoice | undefined;
    for (const choice of choices) {
        if (choice.availability?.allowed === false) continue;
        const kind = getSessionPermissionChoiceKind(choice);
        if (decision === 'approved') {
            const approval = choice.decision ?? choice.response.decision;
            if (choice.scope === 'once' && (approval === 'approved' || approval === undefined && choice.response.approved === true)) return choice;
        } else {
            if (kind === 'deny') return choice;
            if (kind === 'stop') stop ??= choice;
        }
    }
    return stop;
}

/** Catalog consent is available only for the existing external, persistent request scope. */
export function canPersistSessionMcpPermission(input: Readonly<{
    identity?: ResolvedMcpToolIdentityV1 | null; source?: string; canWriteCatalog: boolean;
}>): boolean {
    return input.canWriteCatalog && Boolean(input.identity && input.identity.server !== 'happier')
        && supportsSessionPermissionPersistence(input.source);
}

/** The Session's choices, shared by its transcript and every permission presenter. */
type SessionPermissionChoicesInput = Readonly<{
    toolName: string;
    toolInput?: unknown;
    source?: string;
    suggestions?: unknown;
    mcpTool?: ResolvedMcpToolIdentityV1;
    canWriteCatalog?: boolean;
    permissionBehavior?: ReturnType<typeof resolveSessionPermissionBehavior>;
    /** Retained transcript content is decoded at this presentation boundary. */
    nativeChoices?: unknown;
    nativeChoiceAvailability?: readonly NativePermissionChoiceAvailabilityV1[];
}>;

type NativeChoice = NativePermissionChoicesV1['choices'][number];

/** Labels that say nothing beyond the answer itself: its decision and scope name it. */
const PLAIN_GRANT = /^(?:allow(?: once| always| for this session| for session)?|always allow|approve(?: once)?|yes)$/i;
const PLAIN_REFUSAL: Readonly<Record<string, () => string>> = {
    deny: () => t('notifications.actions.deny'), 'deny once': () => t('notifications.actions.deny'), no: () => t('common.no'),
    reject: () => t('tools.exitPlanMode.reject'), 'reject once': () => t('tools.exitPlanMode.reject'),
    stop: () => t('common.stop'), cancel: () => t('common.cancel'),
};
const isPlainRefusal = (label: string) => Object.hasOwn(PLAIN_REFUSAL, label.toLowerCase());
const refuses = ({ decision }: NativeChoice) => decision === 'denied' || decision === 'abort';

/**
 * Whether the App's word for a grant would hide something: a mode change, a "once" that names or saves more than this
 * once, or an "always" for a Session that Happier itself does not limit to it. Such an answer keeps the Agent's words.
 */
function grantsMoreThanTheAppWouldSay({ decision, followUp, label, response, scope }: NativeChoice): boolean {
    if (response.mode !== undefined) return true;
    if (scope === 'once') return /always|session/i.test(label) || decision !== 'approved' || followUp !== undefined
        || response.allowedTools !== undefined || response.updatedPermissions !== undefined || response.execPolicyAmendment !== undefined;
    return scope === 'session' && /always/i.test(label) && decision !== 'approved_for_session';
}

/** The answers Happier's own Agent plugins and MCP host offer that say more than their decision and scope. */
function resolveHappierGrantLabel(choice: NativeChoice): string | null {
    const { decision, label, response, rulePreview, scope } = choice;
    if (scope === 'session' && label === 'Allow all edits for this session'
        && (response.mode === 'acceptEdits' || (choice.id === CLAUDE_ALLOW_ALL_EDITS_CHOICE_ID && response.allowedTools?.length))) {
        return t('capabilities.session.offered.allEdits');
    }
    if (response.mode !== undefined) {
        if (scope !== 'session') return null;
        if (label === `Approve plan (${response.mode})`) {
            const mode = response.mode === 'default' ? null : response.mode === 'acceptEdits' ? t('agentInput.permissionMode.acceptEdits')
                : response.mode === 'bypassPermissions' ? t('agentInput.permissionMode.bypassPermissions') : response.mode;
            return mode === null ? t('tools.exitPlanMode.approve') : `${t('tools.exitPlanMode.approve')} (${mode})`;
        }
        return null;
    }
    if (grantsMoreThanTheAppWouldSay(choice)) return null;
    if (scope === 'once') {
        if (label === 'Allow network once') return t('capabilities.session.offered.networkOnce');
        const step = /^Run (.+) once \((\d+\/\d+)\)$/.exec(label);
        return step ? t('capabilities.session.offered.runStepOnce', { command: step[1]!, step: step[2]! }) : null;
    }
    if (scope === 'localPersistent') {
        if (choice.followUp && label === 'Always allow for this Account') return t('capabilities.session.offered.forAccount');
        if (decision === 'approved_execpolicy_amendment' && label === 'Allow this command rule') return t('capabilities.session.offered.commandRule');
        const agent = /^Always allow in (\S+)$/.exec(label);
        return agent ? t('capabilities.session.offered.alwaysIn', { agent: agent[1]! }) : null;
    }
    // The rule itself names what is allowed ("Bash", "Bash(git push:*)"); a name it does not carry stays the producer's.
    const name = /^Allow (.+) for this session$/.exec(label)?.[1];
    return name && (rulePreview === name || rulePreview?.endsWith(`(${name}:*)`)) ? t('capabilities.session.offered.namedForSession', { name }) : null;
}

/**
 * What a remembered answer covers ("Every git push in this Session"), for the rules Claude's plugin writes: a tool
 * (`Bash`), or a command and its arguments (`Bash(git push:*)`). Any other rule keeps the producer's own words.
 */
function describeToolRuleCoverage({ response, rulePreview, scope }: Pick<NativeChoice, 'response' | 'rulePreview'> & Readonly<{ scope?: NativeChoice['scope'] }>): Readonly<{ coverage: string; covers: PermissionRuleReach }> | null {
    const single = response.allowedTools ? response.allowedTools.length === 1 && response.allowedTools[0] === rulePreview
        : Array.isArray(response.updatedPermissions) && response.updatedPermissions.length === 1;
    const rule = single ? /^([\w-]+)(?:\(([^(),*:]+):\*\))?$/.exec(rulePreview ?? '') : null;
    if (!rule || (scope !== 'session' && scope !== 'localPersistent')) return null;
    const [, tool, command] = rule;
    const covers = command === undefined ? 'tool' : /\s/.test(command) ? 'subcommand' : 'command';
    const what = command === undefined ? t('capabilities.session.offered.coversTool', { name: tool! })
        : t(covers === 'subcommand' ? 'capabilities.session.offered.coversSubcommand' : 'capabilities.session.offered.coversCommand', { name: command });
    return { covers, coverage: scope === 'session' ? t('capabilities.session.offered.coversInSession', { what })
        : `${what} · ${t('capabilities.session.toolAsk.savedForLater')}` };
}

/** An answer in the App's words when its meaning is one the App knows, whichever Agent sent it; else the Agent's own. */
function presentNativePermissionChoiceLabel(offeredChoice: NativeChoice): string {
    const choice = { ...offeredChoice, label: offeredChoice.label.trim() };
    const { label } = choice;
    if (refuses(choice)) {
        // What a press does names it, never a label that says the opposite.
        if (PLAIN_GRANT.test(label)) return choice.decision === 'abort' ? t('common.stop') : t('notifications.actions.deny');
        return choice.scope !== 'localPersistent' && isPlainRefusal(label) ? PLAIN_REFUSAL[label.toLowerCase()]!() : toSentenceCase(label);
    }
    if (isPlainRefusal(label) || PLAIN_GRANT.test(label) && !grantsMoreThanTheAppWouldSay(choice)) {
        return choice.scope === 'once' ? t('settingsDesktop.overlay.notchAllowOnce')
            : choice.scope === 'session' ? t('capabilities.session.ask.allowSession') : t('settingsDesktop.overlay.notchAlwaysAllow');
    }
    return resolveHappierGrantLabel(choice) ?? toSentenceCase(label);
}

/**
 * The words of every offered answer, by its place in the offer: what its button says, and what the settled line says
 * once it was pressed. Two answers the App would name the same keep the Agent's words, which tell them apart.
 */
export function presentNativePermissionChoiceLabels(choices: readonly NativeChoice[]): readonly string[] {
    // Beside the Account's own tool setting, the Session grant for that tool is just "for this session".
    const catalog = choices.find(choice => choice.followUp && choice.scope === 'localPersistent');
    const grantsOneTool = ({ response }: NativeChoice) => response.allowedTools?.length === 1
        && response.allowedTools[0] === catalog?.response.allowedTools?.[0];
    const known = choices.map(choice => catalog && choice.scope === 'session' && !refuses(choice) && choice.response.mode === undefined
        && (choice.decision === 'approved_for_session' || grantsOneTool(choice))
        ? t('capabilities.session.ask.allowSession') : presentNativePermissionChoiceLabel(choice));
    return known.map((name, index) => {
        const { label } = choices[index]!;
        const contradicts = refuses(choices[index]!) ? PLAIN_GRANT.test(label.trim()) : isPlainRefusal(label.trim());
        return contradicts || known.indexOf(name) === known.lastIndexOf(name) ? name : toSentenceCase(label);
    });
}

/** The producer's words, in the sentence case every Happier label uses (an ACP agent may name its options in lowercase). */
function toSentenceCase(label: string): string {
    const first = label.charAt(0);
    return first === first.toLocaleLowerCase() && first !== first.toLocaleUpperCase()
        ? first.toLocaleUpperCase() + label.slice(1) : label;
}

export function resolveSessionPermissionChoices(input: SessionPermissionChoicesInput): readonly SessionPermissionChoice[] {
    if (input.nativeChoices !== undefined) {
        const native = NativePermissionChoicesV1Schema.safeParse(input.nativeChoices);
        if (!native.success) return [];
        const { requirementId } = native.data;
        // A shared id does not say which answer a press gives, so nothing is granted from such an offer; a refusal with
        // an id of its own still answers it.
        const idCounts = new Map<string, number>();
        for (const { id } of native.data.choices) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
        const choices = idCounts.size === native.data.choices.length ? native.data.choices
            : native.data.choices.filter(choice => refuses(choice) && idCounts.get(choice.id) === 1);
        const availability = new Map(input.nativeChoiceAvailability?.map(value => [value.choiceId, value]));
        const labels = presentNativePermissionChoiceLabels(choices);
        const grants: SessionPermissionChoice[] = [];
        const refusals: SessionPermissionChoice[] = [];
        for (const [index, choice] of choices.entries()) {
            const choiceAvailability = availability.get(choice.id);
            if (choiceAvailability?.allowed === false
                && (choiceAvailability.reason === 'permission_exceeds_ceiling' || choiceAvailability.reason === 'policy_denied_field')
                && isClaudeSessionEditPermissionChoice(native.data.source, choice.id)) continue;
            const coverage = describeToolRuleCoverage(choice);
            const projected: SessionPermissionChoice = {
                id: choice.id, label: labels[index]!, decision: choice.decision, scope: choice.scope,
                ...(choice.scope === 'session' && choice.response.mode !== undefined ? { changesSessionMode: true } : {}),
                ...(choice.rulePreview !== undefined ? { rulePreview: choice.rulePreview } : {}),
                ...coverage,
                ...(choice.allowsFeedback !== undefined ? { allowsFeedback: choice.allowsFeedback } : {}),
                ...(choice.followUp !== undefined ? { followUp: choice.followUp } : {}),
                ...(choice.followUp && input.mcpTool ? { catalog: { identity: input.mcpTool, source: input.source } } : {}),
                ...(choiceAvailability ? { availability: choiceAvailability } : {}),
                response: { nativeChoice: { requirementId, choiceId: choice.id } },
            };
            const group = isRefusingPermissionChoice(projected) ? refusals : grants;
            group.push(projected);
        }
        return grants.concat(refusals);
    }
    return resolveStoredSessionPermissionChoices(input);
}

/** C6 frozen reader for stored occurrences predating producer-owned choices. */
function resolveStoredSessionPermissionChoices(input: SessionPermissionChoicesInput): readonly SessionPermissionChoice[] {
    const { toolName, permissionBehavior } = input;
    const policy = resolveSessionPermissionAnswerPolicy({ permissionBehavior, suggestions: input.suggestions });
    const answers = resolveSessionPermissionAnswers({ toolName, protocol: policy.protocol, source: input.source });
    const deny: SessionPermissionChoice = { id: 'deny', label: t('common.no'), response: { approved: false, decision: 'denied' } };
    if (!answers.includes('allowOnce')) return [deny];
    const copy = getPermissionFooterCopy(permissionBehavior?.promptProtocol);
    if (copy.protocol === 'unavailable') return [deny];
    const choices: SessionPermissionChoice[] = [{ id: 'allow', label: t('settingsDesktop.overlay.notchAllowOnce'), scope: 'once',
        response: { approved: true, ...(copy.protocol === 'codexDecision' ? { decision: 'approved' as const } : {}) } }];
    const persistent = supportsSessionPermissionPersistence(input.source);
    if (copy.protocol === 'codexDecision') {
        const raw = input.toolInput && typeof input.toolInput === 'object' ? input.toolInput as Record<string, unknown> : {};
        const amendment = raw.proposedExecpolicyAmendment ?? raw.proposed_execpolicy_amendment;
        const command = Array.isArray(amendment) ? amendment.filter((part): part is string => typeof part === 'string' && part.length > 0) : [];
        if (persistent && permissionBehavior?.footer?.supportsExecPolicyAmendment === true && command.length > 0) {
            choices.push({ id: 'allow_execpolicy', label: t(copy.yesAlwaysAllowCommandKey), scope: 'localPersistent', rulePreview: command.join(' '),
                response: { approved: true, decision: 'approved_execpolicy_amendment', execPolicyAmendment: { command } } });
        }
        if (answers.includes('allowForSession')) choices.push({ id: 'always_allow', label: t(copy.yesForSessionKey), scope: 'session',
            response: { approved: true, decision: 'approved_for_session' } });
    } else {
        if (persistent && ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(toolName)) {
            choices.push({ id: 'allow_all_edits', label: t(copy.yesAllowAllEditsKey), scope: 'session', response: {
                approved: true, mode: 'acceptEdits',
                ...(policy.usePermissionUpdates ? { updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] } : {}),
            } });
        }
        const toolRule = (id: SessionPermissionChoice['id'], label: string, identifier: string) => {
            const parsed = parseParenIdentifier(identifier);
            const coverage = describeToolRuleCoverage({ scope: 'session', rulePreview: identifier, response: { approved: true, allowedTools: [identifier] } });
            choices.push({ id, label, scope: 'session', rulePreview: identifier, ...coverage, response: { approved: true, allowedTools: [identifier],
                ...(policy.usePermissionUpdates ? { updatedPermissions: [{ type: 'addRules',
                    rules: [parsed ? { toolName: parsed.name, ...(parsed.spec ? { ruleContent: parsed.spec } : {}) } : { toolName: identifier }],
                    behavior: 'allow', destination: 'session' }] } : {}),
            } });
        };
        if (answers.includes('allowForSession')) {
            toolRule('always_allow', `${t(copy.yesForToolKey)} ${toolName}`, toolName);
            const command = extractShellCommand(input.toolInput);
            if (['bash', 'execute', 'shell'].includes(toolName.toLowerCase()) && command && isBroadShellGrantEligible(command)) {
                const [cmd, sub] = command.trim().split(/\s+/).filter(Boolean);
                if (cmd && sub && !sub.startsWith('-') && ['git', 'npm', 'yarn', 'pnpm', 'cargo', 'docker', 'kubectl', 'gh', 'brew'].includes(cmd)) {
                    toolRule('allow_subcommand', `${t('claude.permissions.yesForSubcommand')} (${cmd} ${sub})`, `${toolName}(${cmd} ${sub}:*)`);
                }
                if (cmd) toolRule('allow_command', `${t('claude.permissions.yesForCommandName')} (${cmd})`, `${toolName}(${cmd}:*)`);
            }
        }
    }
    const sessionGrant = choices.find(choice => choice.id === 'always_allow');
    if (sessionGrant && input.mcpTool && canPersistSessionMcpPermission({ identity: input.mcpTool,
        source: input.source, canWriteCatalog: input.canWriteCatalog === true })) {
        choices.push({ id: 'mcp_always_allow', label: t('capabilities.session.toolAsk.alwaysAllow'),
            response: sessionGrant.response, catalog: { identity: input.mcpTool, source: input.source } });
    }
    choices.push(deny, { id: 'stop', label: t(copy.stopKey), response: { approved: false,
        decision: permissionBehavior?.footer?.stopHandling === 'denyOnly' ? 'denied' : 'abort' } });
    return choices;
}

/** Existing Session rule eligibility, also used to recognize its selected grants. */
export function isBroadShellGrantEligible(command: string): boolean {
    const trimmed = command.trim();
    return trimmed.length > 0 && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed) && !/^unset(?:\s|$)/.test(trimmed)
        && !/[;&|<>`\r\n]/.test(trimmed) && !trimmed.includes('$(');
}
