import * as React from 'react';
import { Platform, View } from 'react-native';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import { StyleSheet } from 'react-native-unistyles';
import { renderPromptTemplateTextV1, type RenderedPromptTemplateTextV1 } from '@happier-dev/protocol/prompts/library/renderPromptTemplateTextV1';
import type { PromptInvocationEntryV1 } from '@happier-dev/protocol/prompts/library/promptInvocationsV1';
import type { PromptLibraryListItem } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { HAPPIER_PROMPT_PICKER_METRICS } from '@happier-dev/plugin-ui/presentation';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { KeyHint } from '@/components/ui/keyboard/KeyHint';
import { SelectionListSearchHeader } from '@/components/ui/selectionList/SelectionListSearchHeader';
import { useHardwareKeyboard } from '@/components/ui/selectionList/useHardwareKeyboard';
import { resolveCommandMenuComboboxAccessibility } from '@/components/ui/commandMenu/commandMenuAccessibility';
import { useCommandMenuKeyboard } from '@/components/ui/commandMenu/useCommandMenuKeyboard';
import type { CommandMenuAnchor, CommandMenuItem } from '@/components/ui/commandMenu';
import { useUserMessageHistoryEntries, type UserMessageHistoryEntriesSnapshot } from '@/hooks/session/useUserMessageHistoryEntries';
import { BUILT_IN_PROMPTS } from '@/sync/domains/input/slashCommands/builtInPrompts';
import { useStorage } from '@/sync/domains/state/storage';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { useNativeKeyboardInput } from '@/keyboard/KeyboardShortcutProvider';
import type { NormalizedKeyboardEvent } from '@/keyboard/types';
import { useShallow } from 'zustand/react/shallow';
import { AgentInputCommandMenu } from './AgentInputCommandMenu';
import { buildPromptPickerRows, type PromptPickerRow } from './promptPickerRows';
import { usePromptPickerLibrary } from './usePromptPickerLibrary';
import { resolvePromptPickerKeyAction } from './promptPickerKeyboard';
import { SurfaceStateCard } from '@/components/ui/surfaces';
import { PromptPickerFooter, PromptPickerPreview, PromptPickerRowContent, PromptPickerSaveRow, PromptPickerSkeletonRow } from './PromptPickerParts';
import type { SaveMessageAsPromptSaved } from '@/components/sessions/transcript/messageActions/useSaveMessageAsPrompt';
import type { PromptPickerActionPort } from './promptPickerActionPort';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';

/** The library half of the picker, as the open leaf's data owner publishes it. */
export type PromptPickerLibrarySnapshot = Readonly<{
    documents: readonly PromptLibraryListItem[];
    invocations: readonly PromptInvocationEntryV1[];
    coverage: 'complete' | 'partial' | 'unavailable';
    isLoading: boolean;
    error: boolean;
    read: (artifactId: string, serverId?: string | null) => Promise<string>;
    setFavorite: (artifactId: string, favorite: boolean) => Promise<void>;
    /** Adds a prompt this picker just created (Save in place) without re-listing the library. */
    adopt: (item: PromptLibraryListItem) => void;
    retry: () => void;
}>;

export type AgentInputPromptPickerProps = Readonly<{
    anchor: CommandMenuAnchor;
    serverId: string;
    sessionId: string | null;
    composerRef?: ComposerRefV1;
    onRequestClose: () => void;
    onApply: (expand: () => Promise<RenderedPromptTemplateTextV1>, mode: 'insert' | 'send', signal?: AbortSignal) => Promise<boolean>;
    onActionPortChange?: (port: PromptPickerActionPort | null) => void;
    canSend: boolean;
}>;

/** The lab's picker heights: with the preview pane, and the single list (`fprompts` R1 / ST). */
const PICKER_HEIGHT_WITH_PREVIEW = 430;
/** Room for the list and the preview side by side: one prompt per line, its text legible. */
const PICKER_WIDTH_WITH_PREVIEW = 880;
/**
 * Names on the left, the prompt's text on the right, about 2:3 until someone drags the divider (owner 11-08).
 * The preview keeps its readable floor; the list keeps room for a short title beside its glyph and star.
 */
const PICKER_LIST_PREFERRED_RATIO = 0.4;
const PICKER_LIST_MIN_WIDTH_PX = 240;
/** The composer popover layout's edge padding on a wide window (`useAgentInputPopoverLayout`). */
const PICKER_WINDOW_MARGIN_PX = 16;
const PICKER_HEIGHT = 380;
const EMPTY_FOLDERS: ReadonlyMap<string, string> = new Map();
const EMPTY_SESSION_NAMES_ARRAY: readonly string[] = Object.freeze([]);
const EMPTY_SESSION_NAMES_MAP: ReadonlyMap<string, string> = new Map();

/** This data-active leaf is mounted by the composer controller only while open. */
export function AgentInputPromptPicker(props: AgentInputPromptPickerProps) {
    const library = usePromptPickerLibrary(props.serverId);
    const history = useUserMessageHistoryEntries({ scope: 'global', enabled: true, serverId: props.serverId });
    const folders = library.folders;
    const folderNames = React.useMemo(() => folders.length
        ? new Map(folders.map((folder) => [folder.id, folder.name]))
        : EMPTY_FOLDERS, [folders]);
    const sessionNames = usePromptPickerSessionNames(history.entries);
    return <PromptPickerView {...props} library={library} history={history} folderNames={folderNames} sessionNames={sessionNames} />;
}

/** Names of the sessions the loaded history came from, read only while the picker is open. */
function usePromptPickerSessionNames(entries: UserMessageHistoryEntriesSnapshot['entries']): ReadonlyMap<string, string> {
    const ids = React.useMemo(() => [...new Set(entries.map((entry) => entry.sessionId))], [entries]);
    const scope = React.useMemo(() => ({ sessions: ids }), [ids]);
    const names = useStorage(useShallow((state) => {
        if (ids.length === 0) return EMPTY_SESSION_NAMES_ARRAY;
        return ids.map((id) => {
            const session = state.sessions[id];
            return session ? getSessionName(session, session.serverId) : '';
        });
    }), scope);
    return React.useMemo(() => (ids.length === 0
        ? EMPTY_SESSION_NAMES_MAP
        : new Map(ids.map((id, index) => [id, names[index] ?? '']))), [ids, names]);
}

export type PromptPickerViewProps = AgentInputPromptPickerProps & Readonly<{
    library: PromptPickerLibrarySnapshot;
    history: UserMessageHistoryEntriesSnapshot;
    folderNames: ReadonlyMap<string, string>;
    sessionNames: ReadonlyMap<string, string>;
    /** Fixed clock for specimens; the live picker reads the time it opened. */
    nowMs?: number;
    /** Specimens show the hints a hardware keyboard would see. */
    hardwareKeyboard?: boolean;
    /** Specimens open on a typed query. */
    initialQuery?: string;
}>;

/** One searchable list over favourites, the library and what you sent (lab fprompts R1). */
export function PromptPickerView(props: PromptPickerViewProps) {
    const { library, history } = props;
    const [query, setQuery] = React.useState(props.initialQuery ?? '');
    const [selectedId, setSelectedIdState] = React.useState<string | null>(null);
    const selectedIdRef = React.useRef<string | null>(null);
    const setSelectedId = React.useCallback((id: string | null) => {
        selectedIdRef.current = id;
        setSelectedIdState(id);
    }, []);
    const [applyError, setApplyError] = React.useState(false);
    const [inputFocused, setInputFocused] = React.useState(false);
    const [openedAtMs] = React.useState(() => props.nowMs ?? Date.now());
    const detectedKeyboard = useHardwareKeyboard();
    const hardwareKeyboard = props.hardwareKeyboard ?? detectedKeyboard;
    const width = useWindowWidth();
    const isPhone = useDeviceType() === 'phone';
    const builtRows = React.useMemo(() => buildPromptPickerRows({ documents: library.documents, invocations: library.invocations,
        builtIns: BUILT_IN_PROMPTS, history: history.entries, sessionId: props.sessionId, serverId: props.serverId, query }),
    [library.documents, library.invocations, history.entries, props.sessionId, props.serverId, query]);
    // Save in place (lab R1s): a starred Sent before row rises into Favourites as a name field; once
    // saved it is a library prompt, so for the rest of this open it no longer repeats under Sent before.
    const [saving, setSaving] = React.useState<Extract<PromptPickerRow, { kind: 'history' }> | null>(null);
    const [moved, setMoved] = React.useState<ReadonlySet<string>>(() => new Set());
    // Rows may keep an earlier render's handlers; they read whether a save is open from here.
    const savingRef = React.useRef(saving);
    savingRef.current = saving;
    const rows = React.useMemo(() => {
        const remaining = builtRows.filter((row) => !moved.has(row.id) && row.id !== saving?.id);
        if (!saving) return remaining;
        const afterFavorites = remaining.findIndex((row) => row.group !== 'favorites');
        const at = afterFavorites < 0 ? remaining.length : afterFavorites;
        return [...remaining.slice(0, at), { ...saving, group: 'favorites' as const }, ...remaining.slice(at)];
    }, [builtRows, moved, saving]);
    const searchInput = React.useRef<{ focus?: () => void } | null>(null);
    const openingFocusAssigned = React.useRef(false);
    // A platform ref can detach and reattach during an ordinary render. Opening
    // focus belongs to this picker instance, not each attachment of its input.
    const searchInputRef = React.useCallback((node: { focus?: () => void } | null) => {
        searchInput.current = node;
        if (!node || openingFocusAssigned.current) return;
        openingFocusAssigned.current = true;
        focusOnMount(node);
    }, []);
    const startSave = React.useCallback((row: PromptPickerRow) => {
        if (row.kind !== 'history') return;
        setSaving(row);
        setSelectedId(row.id);
    }, []);
    const cancelSave = React.useCallback(() => {
        setSaving(null);
        searchInput.current?.focus?.();
    }, []);
    const { adopt } = library;
    const finishSave = React.useCallback((saved: SaveMessageAsPromptSaved) => {
        const historyRowId = saving?.id;
        adopt({ artifactId: saved.artifactId, title: saved.title, folderId: null, tags: [], favorite: saved.favorite, updatedAtMs: Date.now() });
        if (historyRowId) setMoved((previous) => new Set(previous).add(historyRowId));
        setSaving(null);
        setSelectedId(`doc:${saved.artifactId}`);
        searchInput.current?.focus?.();
    }, [adopt, saving?.id]);
    const selectedIndex = Math.max(0, rows.findIndex((row) => row.id === selectedId));
    const selected = rows[selectedIndex];
    const move = (direction: number) => {
        if (rows.length) setSelectedId(rows[(selectedIndex + direction + rows.length) % rows.length]!.id);
    };
    const readRow = React.useCallback(async (row: PromptPickerRow): Promise<string> => {
        if (row.kind === 'doc') return library.read(row.document.artifactId, props.serverId);
        return row.kind === 'builtIn' ? row.prompt.body : row.entry.text;
    }, [library.read, props.serverId]);
    const apply = React.useCallback(async (row: PromptPickerRow | undefined, mode: 'insert' | 'send', signal?: AbortSignal): Promise<boolean> => {
        // The row being named is a form, not a prompt to insert.
        if (!row || row.id === saving?.id || (mode === 'send' && !props.canSend) || signal?.aborted) return false;
        setApplyError(false);
        try {
            const accepted = await props.onApply(async () => {
                const markdown = await readRow(row);
                return row.kind === 'history' ? { text: markdown }
                    : renderPromptTemplateTextV1({ templateMarkdown: markdown, argsText: '' });
            }, mode, signal);
            if (!accepted) setApplyError(true);
            return accepted;
        } catch { setApplyError(true); return false; }
    }, [props.onApply, props.canSend, readRow, saving?.id]);
    const actionState = React.useRef({ rows, selected, apply, history, library });
    actionState.current = { rows, selected, apply, history, library };
    React.useLayoutEffect(() => {
        if (!props.onActionPortChange) return;
        props.onActionPortChange({
            select(selection) {
                const current = actionState.current;
                const row = current.rows.find(candidate => selection.kind === 'doc'
                    ? candidate.kind === 'doc' && candidate.document.artifactId === selection.artifactId
                    : selection.kind === 'builtIn' ? candidate.kind === 'builtIn' && candidate.prompt.token === selection.token
                    : candidate.kind === 'history' && candidate.entry.serverId === selection.serverId
                        && candidate.entry.sessionId === selection.sessionId && candidate.entry.messageId === selection.messageId);
                if (!row) return current.library.isLoading || current.history.isLoading ? 'notReady' : 'notFound';
                setSelectedId(row.id);
                return 'selected';
            },
            apply(mode, signal) {
                const current = actionState.current;
                const row = selectedIdRef.current
                    ? current.rows.find(candidate => candidate.id === selectedIdRef.current) : current.selected;
                return current.apply(row, mode, signal);
            },
            history: {
                read: () => actionState.current.history,
                page: signal => actionState.current.history.loadMore(signal),
                retry: signal => actionState.current.history.retry(signal),
                stop: () => actionState.current.history.stop(),
            },
        });
        return () => props.onActionPortChange?.(null);
    }, [props.onActionPortChange]);
    const toggleFavorite = React.useCallback(async (row: PromptPickerRow | undefined) => {
        if (row?.kind === 'history') { startSave(row); return; }
        if (row?.kind !== 'doc') return;
        try { await library.setFavorite(row.document.artifactId, !row.document.favorite); } catch { setApplyError(true); }
    }, [library.setFavorite, startSave]);
    const keyboard = useCommandMenuKeyboard({ open: true, onMoveUp: () => move(-1), onMoveDown: () => move(1),
        onSelect: () => { void apply(selected, 'insert'); }, onClose: props.onRequestClose });
    const handleKey = (event: NormalizedKeyboardEvent): boolean => {
        if (event.isComposing) return false;
        const action = resolvePromptPickerKeyAction(event, resolveKeyboardPlatform());
        if (action) {
            if (action === 'favorite') void toggleFavorite(selected);
            else void apply(selected, action);
            return true;
        }
        if (event.metaKey || event.ctrlKey || event.altKey || (event.shiftKey && event.key !== 'Tab')) return false;
        return keyboard.handleKey(event);
    };
    useNativeKeyboardInput(inputFocused ? {
        bindings: ['Enter', 'Mod+Enter', 'Mod+D', 'ArrowUp', 'ArrowDown', 'Escape'], handleKey,
    } : null);
    const onKeyPress: React.ComponentProps<typeof SelectionListSearchHeader>['onKeyPress'] = (event) => {
        // Web's DOM bridge carries modifiers. Native physical keys belong exclusively
        // to the provider bridge; its consumed Return must not also insert via TextInput.
        if (Platform.OS !== 'web') return;
        const keyEvent: PickerKeyEvent = { ...(event.nativeEvent as PickerKeyEvent | undefined), ...('key' in event ? event as PickerKeyEvent : {}) };
        if (!keyEvent.key || keyEvent.key === 'Tab') return;
        if (handleKey({ key: keyEvent.key, code: keyEvent.code ?? '',
            metaKey: keyEvent.metaKey === true, ctrlKey: keyEvent.ctrlKey === true, shiftKey: keyEvent.shiftKey === true,
            altKey: keyEvent.altKey === true, repeat: keyEvent.repeat === true, isComposing: keyEvent.isComposing === true })) {
            event.preventDefault?.();
            event.stopPropagation?.();
        }
    };
    const groups = React.useMemo(() => ({
        favorites: t('agentInput.promptPicker.favorites'),
        library: t('agentInput.promptPicker.library'),
        history: t('agentInput.promptPicker.sentBefore'),
    }), []);
    const items: readonly CommandMenuItem[] = React.useMemo(() => rows.map((row) => ({ id: row.id, label: row.title,
        // While a row is being named, the pointer resting where it rose from never takes the selection.
        onHighlight: () => { if (!savingRef.current) setSelectedId(row.id); },
        group: groups[row.group], renderRow: () => row.kind === 'history' && row.id === saving?.id
            ? <PromptPickerSaveRow row={row} serverId={props.serverId} nowMs={openedAtMs} onSaved={finishSave} onCancel={cancelSave} />
            : <PromptPickerRowContent row={row} query={query} nowMs={openedAtMs}
                folderNames={props.folderNames} sessionNames={props.sessionNames}
                onToggleFavorite={() => { void toggleFavorite(row); }} /> })),
    [rows, groups, query, openedAtMs, props.folderNames, props.sessionNames, props.serverId, toggleFavorite, saving?.id, finishSave, cancelSave]);
    const libraryUnavailable = library.error || (!library.isLoading && library.coverage === 'unavailable');
    const hasFavorites = rows.some((row) => row.group === 'favorites');
    const wide = width >= 760;
    const menuTestID = 'agent-input-prompt-picker';
    const searchAccessibility = items.length > 0
        ? resolveCommandMenuComboboxAccessibility({ testID: menuTestID, items, selectedIndex })
        : undefined;
    return <AgentInputCommandMenu
        open anchor={props.anchor} query={query} items={items} selectedIndex={selected ? selectedIndex : -1}
        onMoveUp={() => move(-1)} onMoveDown={() => move(1)} onSelect={(_, index) => { void apply(rows[index], 'insert'); }}
        onRequestClose={props.onRequestClose} preserveHostFocus={false} maxWidth={width} placement="top" phoneSheetTitle={t('agentInput.promptPicker.title')}
        // Where a preview stands beside the list, the picker takes the room both need, centred on the composer.
        {...(wide ? { centerOnAnchorMaxWidth: Math.min(PICKER_WIDTH_WITH_PREVIEW, width - PICKER_WINDOW_MARGIN_PX * 2) } : { matchAnchorWidth: true })} fillHeight emptyStateAlign="start" maxHeight={wide ? PICKER_HEIGHT_WITH_PREVIEW : PICKER_HEIGHT}
        testID={menuTestID}
        leadingEmptyGroup={!query && !library.isLoading && !libraryUnavailable && !hasFavorites && rows.length > 0
            ? { title: groups.favorites, hint: t('agentInput.promptPicker.favoritesInvite') } : undefined}
        emptyState={library.isLoading && !rows.length ? <PromptPickerSkeletonRow testID="prompt-picker-loading" />
            // The list's own empty states: one quiet line on the rows' label edge, said as it changes.
            : <SurfaceStateCard testID="prompt-picker-empty" size="line" lineDensity="menu" kind="empty" accessibilitySemantics="status"
                title={query ? t('agentInput.promptPicker.noMatchesFor', { query: query.trim() }) : t('agentInput.promptPicker.empty')}
                action={query ? { label: t('agentInput.promptPicker.clear'), onPress: () => setQuery(''), testID: 'prompt-picker-empty:action' } : undefined} />}
        header={<View>
            <SelectionListSearchHeader value={query} onChangeText={(value) => { setQuery(value); setSelectedId(null); }}
                placeholder={t('agentInput.promptPicker.placeholder')} canPop={false} onKeyPress={onKeyPress}
                onSubmitEditing={() => { void apply(selected, 'insert'); }}
                onInputFocus={() => setInputFocused(true)} onInputBlur={() => setInputFocused(false)}
                {...searchAccessibility}
                testID="prompt-picker-header" inputTestID="prompt-picker-search" inputRef={searchInputRef}
                // The phone sheet carries its own title and close, so the field keeps only itself.
                rightAdornment={isPhone ? undefined : hardwareKeyboard ? <KeyHint label="esc" />
                    : <IconButton iconName="x" accessibilityLabel={t('common.close')} variant="plain" onPress={props.onRequestClose} testID="prompt-picker-close" />}
                style={styles.header} />
            {libraryUnavailable ? <SurfaceStateCard testID="prompt-picker-library-error" size="line" lineDensity="menu" kind="error"
                accessibilitySemantics="alert" title={t('agentInput.promptPicker.libraryError')}
                action={{ label: t('common.retry'), onPress: library.retry, testID: 'prompt-picker-library-error:action' }} />
                : library.coverage === 'partial' && !library.isLoading ? <SurfaceStateCard testID="prompt-picker-library-partial" size="line"
                    lineDensity="menu" kind="unavailable" accessibilitySemantics="status" title={t('agentInput.promptPicker.partialLibrary')} />
                : null}
        </View>}
        // The preview slot stays when the window narrows (no preview content then), so the list and a history row
        // being named keep their place across 760 px instead of remounting (HUNT-UI-STATE C3).
        preview={{
            content: wide && selected ? <PromptPickerPreview row={selected} read={readRow} nowMs={openedAtMs}
                folderNames={props.folderNames} sessionNames={props.sessionNames} /> : null,
            resizeKey: 'promptPicker',
            minListWidthPx: PICKER_LIST_MIN_WIDTH_PX,
            minPreviewWidthPx: HAPPIER_PROMPT_PICKER_METRICS.previewWidthPx,
            preferredListRatio: PICKER_LIST_PREFERRED_RATIO,
        }}
        footer={<PromptPickerFooter history={history} hardwareKeyboard={hardwareKeyboard} wide={wide}
            canSend={props.canSend} applyError={applyError} libraryLoading={library.isLoading && rows.length > 0} />}
    />;
}

type PickerKeyEvent = Readonly<{
    key?: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; repeat?: boolean; isComposing?: boolean;
}>;

/** The field takes focus once, when the picker opens; later renders never steal it back. */
function focusOnMount(node: { focus?: () => void } | null) {
    if (node) setTimeout(() => node.focus?.(), 0);
}

const styles = StyleSheet.create((theme) => ({
    header: {
        backgroundColor: 'transparent',
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border.default,
    },
}));
