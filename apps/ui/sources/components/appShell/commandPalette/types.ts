import type { UniversalSearchFileSearchMode } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import type { IconName } from '@/components/ui/icons/Icon';
import type { ThemeMiniatureData } from '@/theme/profiles/themeProfileTypes';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { KeyboardCommandId } from '@/keyboard/types';
import type { KeyboardActionInvocation } from '@/keyboard/runtime';

/**
 * One admitted command produced by `buildCommandPaletteCommands`. It is the
 * catalog's output shape, not a presentation model: rows, matching, selection
 * and keyboard behavior belong to SelectionList.
 */
export interface Command {
    id: string;
    /** Commands already governed by an Action keep that Action's caller policy. */
    actionSpecId?: string;
    /** A command with an Action can supply its ordinary child invocation for automation. */
    invokeAction?: (context: ActionExecutorContext) => Promise<ActionExecuteResult>;
    /** What Search already lists as its own result: a recent Session, or a setting's control. */
    kind?: 'recentSession' | 'settingOperation';
    /** Intentionally useful before the user has entered a Search query. */
    emptyQuerySuggested?: boolean;
    searchMode?: UniversalSearchFileSearchMode;
    title: string;
    subtitle?: string;
    /** Lines the subtitle may take; 0 shows all of it. */
    subtitleLines?: number;
    searchText?: string;
    icon?: IconName;
    /**
     * A product mark drawn in place of `icon` by the Search surface (keeps the mark's art out of the catalog's eager
     * graph): Ask Happier's mark, or a theme's own miniature from its compact library header (⌘K Change theme).
     */
    mark?: 'askHappier' | Readonly<{ kind: 'theme'; miniature: ThemeMiniatureData }>;
    shortcut?: string;
    category?: string;
    /** Active-screen grouping used only before typing; query matching keeps ordinary categories. */
    contextCategory?: string;
    /** The shared SelectionList opens this group and acquires its commands on demand. */
    loadCommands?: () => Promise<readonly Command[]>;
    /** The same Action form with editable contextual targets. */
    chooseTarget?: () => void | Promise<void>;
    /** Canonical keyboard command identity for the shared shortcut editor. */
    shortcutCommandId?: KeyboardCommandId;
    /** The contributed Action retains its selected presentation before Search dismisses it. */
    openWithDismissal?: (dismiss: () => void) => Promise<void>;
    action: (invocation?: KeyboardActionInvocation) => void | Promise<void>;
}
