import type { editor, IPosition, IRange } from 'monaco-editor';
import type { EditorDecoration, EditorDecorationLayer } from '../codeEditorTypes';

type Collection = Pick<editor.IEditorDecorationsCollection, 'set' | 'getRange' | 'clear'>;
type DecorationEditor = Readonly<{
    getModel: () => Pick<editor.ITextModel, 'validateRange' | 'getLineMaxColumn' | 'getLineCount'> | null;
    createDecorationsCollection: () => Collection;
    onMouseDown: (listener: (event: editor.IEditorMouseEvent) => void) => { dispose(): void };
    onKeyDown?: (listener: (event: import('monaco-editor').IKeyboardEvent) => void) => { dispose(): void };
    getPosition: () => IPosition | null;
    setPosition: (position: IPosition) => void;
    revealLineInCenter: (line: number) => void;
    focus: () => void;
}>;

export function createMonacoDecorations(editor: DecorationEditor, monaco: Pick<typeof import('monaco-editor'), 'editor' | 'KeyCode'>,
    press: (layer: EditorDecorationLayer, item: EditorDecoration) => void) {
    const layers = new Map<EditorDecorationLayer, { collection: Collection; items: readonly EditorDecoration[] }>();
    function projectTrackedItem(item: EditorDecoration, range: IRange): EditorDecoration {
        if ('lineCount' in item) return { ...item, startLine: range.startLineNumber, lineCount: range.endLineNumber - range.startLineNumber + 1 };
        if ('severity' in item) return { ...item, startLine: range.startLineNumber, startCharacter: range.startColumn - 1, endLine: range.endLineNumber, endCharacter: range.endColumn - 1 };
        return { ...item, startLine: range.startLineNumber, endLine: range.endLineNumber };
    }
    function hasTracked(layer: EditorDecorationLayer): boolean {
        const owned = layers.get(layer);
        if (!owned) return false;
        for (let index = 0; index < owned.items.length; index += 1) {
            if (owned.collection.getRange(index)) return true;
        }
        return false;
    }
    const mouse = editor.onMouseDown((event) => {
        const line = event.target.position?.lineNumber;
        if (!line) return;
        const element = event.target.element;
        for (const layer of ['change', 'diagnostic', 'blame'] as const) {
            if (!element?.closest('.happier-editor-layer-' + layer)) continue;
            const owned = layers.get(layer);
            if (owned) {
                for (let index = 0; index < owned.items.length; index += 1) {
                    const range = owned.collection.getRange(index);
                    if (!range) continue;
                    if (range.startLineNumber <= line && range.endLineNumber >= line) {
                        press(layer, projectTrackedItem(owned.items[index]!, range));
                        return;
                    }
                }
            }
            return;
        }
    });
    function decoration(layer: EditorDecorationLayer, item: EditorDecoration, range: IRange) {
        const marker = 'happier-editor-layer-' + layer + ' happier-editor-' + layer + '-' + ('kind' in item ? item.kind : 'severity' in item ? item.severity : item.tone ?? 'run');
        return { range, options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            linesDecorationsClassName: marker, ...('severity' in item ? { inlineClassName: 'happier-editor-diagnostic-' + item.severity, hoverMessage: { value: item.message } } : {}) } };
    }
    function set(layer: EditorDecorationLayer, items: readonly EditorDecoration[]) {
        const model = editor.getModel();
        if (!model) return;
        const owned = layers.get(layer) ?? { collection: editor.createDecorationsCollection(), items: [] };
        layers.set(layer, owned);
        owned.items = items;
        owned.collection.set(items.map((item) => {
            const endLine = 'lineCount' in item ? item.startLine + Math.max(0, item.lineCount - 1) : item.endLine;
            const firstLine = Math.max(1, Math.min(model.getLineCount(), item.startLine));
            const deleted = 'kind' in item && item.kind === 'deleted';
            const anchorColumn = deleted ? (item.anchor === 'before' ? 1 : model.getLineMaxColumn(firstLine)) : 1;
            const range: IRange = model.validateRange({ startLineNumber: item.startLine, startColumn: 'startCharacter' in item ? item.startCharacter + 1 : anchorColumn,
                endLineNumber: endLine, endColumn: deleted ? anchorColumn : 'endCharacter' in item ? item.endCharacter + 1 : model.getLineMaxColumn(Math.max(1, Math.min(model.getLineCount(), endLine))) });
            return decoration(layer, item, range);
        }));
    }
    function remove(layer: EditorDecorationLayer, id: string) {
        const owned = layers.get(layer);
        if (!owned?.items.some(item => item.id === id)) return;
        const remaining = owned.items.flatMap((item, index) => {
            const range = owned.collection.getRange(index);
            return item.id !== id && range ? [{ item, range }] : [];
        });
        owned.items = remaining.map(({ item }) => item);
        owned.collection.set(remaining.map(({ item, range }) => decoration(layer, item, range)));
    }
    function navigate(direction: 1 | -1) {
        const owned = layers.get('change');
        if (!owned || owned.items.length === 0) return;
        const line = editor.getPosition()?.lineNumber ?? 1;
        let bestIndex = -1;
        let bestRange: IRange | null = null;
        let wrapIndex = -1;
        let wrapRange: IRange | null = null;
        for (let index = 0; index < owned.items.length; index += 1) {
            const range = owned.collection.getRange(index);
            if (!range) continue;
            const startLine = range.startLineNumber;
            if (direction === 1) {
                if (wrapRange === null || startLine < wrapRange.startLineNumber) {
                    wrapIndex = index;
                    wrapRange = range;
                }
                if (startLine > line && (bestRange === null || startLine < bestRange.startLineNumber)) {
                    bestIndex = index;
                    bestRange = range;
                }
            } else {
                if (wrapRange === null || startLine >= wrapRange.startLineNumber) {
                    wrapIndex = index;
                    wrapRange = range;
                }
                if (startLine < line && (bestRange === null || startLine >= bestRange.startLineNumber)) {
                    bestIndex = index;
                    bestRange = range;
                }
            }
        }
        const chosenIndex = bestIndex >= 0 ? bestIndex : wrapIndex;
        const chosenRange = bestRange ?? wrapRange;
        if (chosenIndex < 0 || !chosenRange) return;
        const item = projectTrackedItem(owned.items[chosenIndex]!, chosenRange);
        editor.setPosition({ lineNumber: item.startLine, column: 1 });
        editor.revealLineInCenter(item.startLine);
        editor.focus();
        press('change', item);
    }
    const keyboard = editor.onKeyDown?.((event) => {
        if (event.browserEvent.isComposing || !event.altKey || event.ctrlKey || event.metaKey || event.keyCode !== monaco.KeyCode.F5) return;
        if (!hasTracked('change')) return;
        event.preventDefault(); event.stopPropagation();
        navigate(event.shiftKey ? -1 : 1);
    });
    return { set, remove, navigate, dispose: () => { keyboard?.dispose(); mouse.dispose(); for (const layer of layers.values()) layer.collection.clear(); layers.clear(); } };
}
