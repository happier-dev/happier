import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { REVIEW_QA_SLASH_TOKEN_V1 } from '@happier-dev/protocol/actions/specs/reviews';

export type ParsedSessionSlashCommand =
    | { kind: 'action'; actionId: ActionId; rest: string; reviewMode?: 'qa' };

// Built on the first slash-prefixed input: enumerating every Action spec materializes the whole
// catalog, which an ordinary prompt (every New Session Start) must not pay for.
let slashTokenToActionId: ReadonlyMap<string, ActionId> | null = null;

function readSlashTokenToActionId(): ReadonlyMap<string, ActionId> {
    if (slashTokenToActionId) return slashTokenToActionId;
    const entries = new Map<string, ActionId>();
    for (const spec of listActionSpecs()) {
        if (spec.surfaces.ui !== true) continue;
        const actionId = spec.id.trim();
        if (!actionId) continue;
        for (const token of spec.slash?.tokens ?? []) {
            const t = token.trim();
            if (t) entries.set(t, actionId as ActionId);
        }
    }
    slashTokenToActionId = entries;
    return entries;
}

function tokenize(input: string): { command: string; rest: string } | null {
    const trimmed = input.trim();
    if (!trimmed.startsWith('/')) return null;
    const separator = trimmed.search(/\s/);
    if (separator === -1) return { command: trimmed, rest: '' };
    return { command: trimmed.slice(0, separator), rest: trimmed.slice(separator + 1).trim() };
}

export function parseSessionSlashCommand(input: string): ParsedSessionSlashCommand | null {
    const tokens = tokenize(input);
    if (!tokens) return null;

    const actionId = readSlashTokenToActionId().get(tokens.command);
    if (actionId) return { kind: 'action', actionId, rest: tokens.rest,
        ...(tokens.command === REVIEW_QA_SLASH_TOKEN_V1 ? { reviewMode: 'qa' } : {}),
    };

    return null;
}
