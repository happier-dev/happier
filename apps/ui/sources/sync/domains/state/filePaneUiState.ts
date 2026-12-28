import { z } from 'zod/mini';
import { createPersistentUiState } from './persistentUiState';
import { retainShallow } from './structuralSharing';
import { createWorkspaceLayoutStore } from '@/components/appShell/workspace/workspaceLayoutStore';
import { PersistedPaneScopeSchema } from '@/components/appShell/panes/model/paneScopePersistenceSchema';
import { readPaneOwnerAccount } from '@/components/appShell/panes/paneAccountScope';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { parseRecentWorkspaceFiles } from '@/sync/domains/workspaces/files/recentWorkspaceFiles';
import { FileEditorAiSuggestionDailyUsageSchema, EMPTY_FILE_EDITOR_AI_SUGGESTION_USAGE } from '@/sync/domains/workspaces/languageIntelligence/fileEditorAiSuggestionUsage';

type PersistedPaneScope = z.infer<typeof PersistedPaneScopeSchema>;

/**
 * Saved panes name files and hold unsaved text, so each is filed under its Account as well as its pane scope, and
 * erasing one Account takes exactly its own. Readers name only the scope and see the Account signed in now. A pane an
 * older App saved, or one opened before its Account was known, has only its scope and waits for `takeOver`.
 */
function createAccountPaneState() {
    const stored = createPersistentUiState('pane-scopes-v1', value => PersistedPaneScopeSchema.parse(value), { syncWebKeys: 'subscribed' });
    const keyOf = (scopeId: string) => {
        const account = readPaneOwnerAccount(scopeId);
        return account ? `${serverAccountScopeKeySuffix(account)}:${scopeId}` : scopeId;
    };
    // An Account's key starts with the length of its Home's id; a pane scope starts with a word.
    const scopeIdOf = (key: string) => {
        let at = 0;
        for (let length = /^(\d+):/.exec(key); length && at < key.length; length = /^(\d+):/.exec(key.slice(at))) {
            at += length[0].length + Number(length[1]);
        }
        return at === 0 ? key : key.slice(at + 1);
    };
    const readOwn = (scopeId: string) => stored.read(keyOf(scopeId));
    const read = (scopeId: string) => readOwn(scopeId) ?? stored.read(scopeId);
    let current: Readonly<Record<string, PersistedPaneScope>> | undefined;
    return {
        readAll: () => {
            const entries: [string, PersistedPaneScope][] = [];
            for (const scopeId of new Set(Object.keys(stored.readAll()).map(scopeIdOf))) {
                const pane = read(scopeId);
                if (pane) entries.push([scopeId, pane]);
            }
            return current = retainShallow(current, Object.fromEntries(entries));
        },
        read,
        /** Only what the Account signed in now saved itself. */
        readOwn,
        readStrict: (scopeId: string, admission?: (value: unknown) => PersistedPaneScope) =>
            stored.readStrict(keyOf(scopeId), admission) ?? stored.readStrict(scopeId, admission),
        set: (scopeId: string, pane: PersistedPaneScope) => {
            const key = keyOf(scopeId);
            stored.setStrict(key, pane);
            if (key !== scopeId) stored.removeStrict(scopeId);
        },
        remove: (scopeId: string) => {
            stored.removeStrict(keyOf(scopeId));
            stored.removeStrict(scopeId);
        },
        /** Files every waiting pane whose Account is known now under it, unless that Account saved its own. */
        takeOver: () => {
            for (const [scopeId, pane] of Object.entries(stored.readAll())) {
                const key = keyOf(scopeId);
                if (scopeIdOf(scopeId) !== scopeId || key === scopeId) continue;
                if (stored.readStrict(key) === undefined) stored.setStrict(key, pane);
                stored.removeStrict(scopeId);
            }
        },
        subscribe: stored.subscribe,
        subscribeKey: (scopeId: string, listener: () => void) => stored.subscribeKey(keyOf(scopeId), listener),
    };
}

export const paneUiState = createAccountPaneState();
// Stored in parts so a save writes only what changed; values are the unparsed layouts the
// workspace owner's reader admits. A removed destination still restores as its tombstone.
export const workspaceLayoutsState = createWorkspaceLayoutStore();
export const recentWorkspaceFilesState = createPersistentUiState('recent-workspace-files-v1', value => parseRecentWorkspaceFiles({ paths: value }).paths ?? []);
export const fileEditorAiSuggestionUsageState = createPersistentUiState('editor-ai-usage-v1', value => z.catch(FileEditorAiSuggestionDailyUsageSchema, EMPTY_FILE_EDITOR_AI_SUGGESTION_USAGE).parse(value));
