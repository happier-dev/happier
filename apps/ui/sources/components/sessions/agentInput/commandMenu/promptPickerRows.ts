import { isPromptInvocationAvailable, type PromptInvocationEntryV1 } from '@happier-dev/protocol/prompts/library/promptInvocationsV1';
import type { PromptLibraryListItem } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { BuiltInPrompt } from '@/sync/domains/input/slashCommands/builtInPrompts';
import type { UserMessageHistoryEntry } from '@/hooks/session/useUserMessageHistoryEntries';
import { isPromptLibraryReferenceInHome } from '@/sync/ops/promptLibrary/promptLibraryReferences';
import { readableMessageText } from '@/components/sessions/transcript/messageDisplayText';

export type PromptPickerRow = Readonly<{
    id: string;
    title: string;
    group: 'favorites' | 'library' | 'history';
    tokens: readonly string[];
}> & (
    | Readonly<{ kind: 'doc'; document: PromptLibraryListItem }>
    | Readonly<{ kind: 'builtIn'; prompt: BuiltInPrompt }>
    | Readonly<{ kind: 'history'; entry: UserMessageHistoryEntry }>
);

const EMPTY_TOKENS: readonly string[] = Object.freeze([]);
const readableHistoryTitleCache = new WeakMap<UserMessageHistoryEntry, Readonly<{ text: string; title: string; lower: string }>>();

function readHistoryEntryTitle(entry: UserMessageHistoryEntry): Readonly<{ title: string; lower: string }> {
    const cached = readableHistoryTitleCache.get(entry);
    if (cached && cached.text === entry.text) return cached;
    const title = readableMessageText(entry.text);
    const next = { text: entry.text, title, lower: title.toLocaleLowerCase() };
    readableHistoryTitleCache.set(entry, next);
    return next;
}

export function buildPromptPickerRows(input: Readonly<{
    documents: readonly PromptLibraryListItem[];
    invocations: readonly PromptInvocationEntryV1[];
    builtIns: readonly BuiltInPrompt[];
    history: readonly UserMessageHistoryEntry[];
    sessionId: string | null;
    serverId?: string | null;
    query: string;
}>): readonly PromptPickerRow[] {
    const query = input.query.trim().toLocaleLowerCase();
    const hasQuery = query.length > 0;
    const matchesString = (value: string) => value.toLocaleLowerCase().includes(query);
    const matchesDocument = (document: PromptLibraryListItem, tokens: readonly string[]) => {
        if (!hasQuery) return true;
        if (matchesString(document.title)) return true;
        for (const tag of document.tags) {
            if (matchesString(tag)) return true;
        }
        for (const token of tokens) {
            if (matchesString(token)) return true;
        }
        return false;
    };
    const tokensByDocument = new Map<string, string[]>();
    for (const entry of input.invocations) {
        if (!isPromptInvocationAvailable(entry, { sessionId: input.sessionId })) continue;
        if (!isPromptLibraryReferenceInHome(entry.target, entry.target.artifactId, input.serverId ?? undefined)) continue;
        const tokens = tokensByDocument.get(entry.target.artifactId);
        if (tokens) tokens.push(entry.token);
        else tokensByDocument.set(entry.target.artifactId, [entry.token]);
    }
    const favoriteRows: PromptPickerRow[] = [];
    const libraryRows: PromptPickerRow[] = [];
    for (const document of input.documents) {
        const tokens = tokensByDocument.get(document.artifactId) ?? EMPTY_TOKENS;
        if (!matchesDocument(document, tokens)) continue;
        if (document.favorite) {
            favoriteRows.push({ id: `doc:${document.artifactId}`, title: document.title, group: 'favorites', tokens, kind: 'doc', document });
        } else {
            libraryRows.push({ id: `doc:${document.artifactId}`, title: document.title, group: 'library', tokens, kind: 'doc', document });
        }
    }
    for (const prompt of input.builtIns) {
        if (!hasQuery || matchesString(prompt.title) || matchesString(prompt.token)) {
            libraryRows.push({ id: `builtIn:${prompt.token}`, title: prompt.title, group: 'library', tokens: [prompt.token], kind: 'builtIn', prompt });
        }
    }
    const rows: PromptPickerRow[] = favoriteRows.length > 0 ? [...favoriteRows, ...libraryRows] : libraryRows;
    for (const entry of input.history) {
        const { title, lower } = readHistoryEntryTitle(entry);
        if (!hasQuery || lower.includes(query)) {
            rows.push({ id: `history:${JSON.stringify([entry.serverId, entry.sessionId, entry.messageId])}`, title, group: 'history', tokens: EMPTY_TOKENS, kind: 'history', entry });
        }
    }
    return rows;
}
