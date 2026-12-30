import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';

import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';

type DirectPermissionDecision = 'allow' | 'deny';

const EXPLICIT_OPTION_LABEL = {
    allow: /^(?:(?:yes|oui|ja|s[iíì]|sim|tak|да|はい|是的?|好)(?:$|\s*[,.:，．：。、])|(?:approve|allow(?: once)?|accept|ok|continue|proceed|允许)$)/iu,
    deny: /^(?:(?:no|non|nein|n[aã]o|nie|нет|いいえ|否|不)(?:$|\s*[,.:，．：。、])|(?:deny|reject|decline|拒绝)$)/iu,
};

function pickOptionLabel(options: readonly string[], decision: DirectPermissionDecision): string | null {
    const matches: string[] = [];
    const cancels: string[] = [];
    for (const option of options) {
        const label = option.normalize('NFC').split(/[(\[（［–—]| -/u, 1)[0]?.trim();
        if (!label) continue;
        if (EXPLICIT_OPTION_LABEL[decision].test(label)) matches.push(option);
        else if (decision === 'deny' && /^cancel$/iu.test(label)) cancels.push(option);
    }
    const candidates = matches.length > 0 ? matches : cancels;
    return candidates.length === 1 ? candidates[0]! : null;
}

// Undefined leaves ordinary decisions to the caller. Null means the question needs an explicit choice.
export function resolveAskUserQuestionDecisionAnswers(
    request: PendingPermissionRequest | null | undefined,
    decision: DirectPermissionDecision,
): ReadonlyArray<Readonly<{ question: string; values: readonly string[] }>> | null | undefined {
    if (!request || typeof request.tool !== 'string') return undefined;
    const questions = buildAgentRequestSemanticSummary({
        kind: 'user_action',
        toolName: request.tool,
        toolInput: request.arguments,
    }).questions;
    if (questions.length === 0) return undefined;

    const answers: Array<Readonly<{ question: string; values: readonly string[] }>> = [];
    for (const questionSummary of questions) {
        const question = questionSummary.question;
        const options = questionSummary.choices.map((choice) => choice.label);
        if (!question || options.length === 0) return null;

        const answer = pickOptionLabel(options, decision);
        if (!answer) return null;
        answers.push({ question, values: [answer] });
    }

    return answers;
}
