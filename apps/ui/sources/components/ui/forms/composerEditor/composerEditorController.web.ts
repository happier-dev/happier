import { Editor, Extension, type NodeViewRenderer } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model';
import { EditorState, NodeSelection, Plugin, TextSelection, type Transaction } from '@tiptap/pm/state';
import { Step, StepResult } from '@tiptap/pm/transform';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { INLINE_REFERENCE_ATTACHMENT_SCHEME_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { parseMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { reconcileStructuredInputMentionsWithTextChange } from '@/components/sessions/agentInput/structuredInputMentions';
import { normalizeImportedComposerText } from '@/components/sessions/composer/normalizeImportedComposerText';
import { isComposerPlatformModPressed } from '@/keyboard/composer';
import { createComposerEditorExtensions } from './composerEditorSchema.web';
import { boundComposerEditorReferences, composerTextToDoc, mapComposerDoc } from './composerTextDocMapping';
import type { ComposerEditorDecoration, ComposerEditorHistoryDirection, ComposerEditorHistoryEffect, ComposerEditorReference, ComposerEditorSelection } from './composerEditorTypes';
import { forwardStoppedWebTextInputKeyDown } from '@/keyboard/webTextInputKeyDown';

export type ComposerEditorDocument = Readonly<{
    text: string;
    references: readonly ComposerEditorReference[];
    selection: ComposerEditorSelection;
}>;

export type ComposerChipRenderer = (host: HTMLElement, reference: ComposerEditorReference, selected: boolean, remove: () => void) => Readonly<{
    update: (reference: ComposerEditorReference, selected: boolean) => void;
    destroy: () => void;
}>;

export type ComposerEditorControllerOptions = Readonly<{
    text: string;
    references?: readonly ComposerEditorReference[];
    decorations?: readonly ComposerEditorDecoration[];
    attachmentIds?: readonly string[];
    editable?: boolean;
    /**
     * `composing` reports an uncommitted IME composition: the document is provisional until the
     * composition ends, after which one settled (`composing: false`) report carries the
     * committed document.
     */
    onChange?: (document: ComposerEditorDocument, composing: boolean) => void;
    onSelection?: (document: ComposerEditorDocument, composing: boolean) => void;
    onKeyDown?: (event: KeyboardEvent, document: ComposerEditorDocument) => boolean;
    onPasteFiles?: (event: ClipboardEvent) => boolean;
    onPasteText?: (text: string, range: ComposerEditorSelection) => boolean;
    onFocus?: () => void;
    onBlur?: () => void;
    onCaretChange?: () => void;
    onOpenLink?: (url: string) => void;
    renderChip?: ComposerChipRenderer;
}>;

/** Projection-relevant equality: the projection recomputes `start`/`end` from the document. */
function sameBinding(left: ComposerEditorReference, right: ComposerEditorReference): boolean {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)] as Array<keyof ComposerEditorReference>);
    for (const key of keys) {
        if (key !== 'start' && key !== 'end' && left[key] !== right[key]) return false;
    }
    return true;
}

function drawDropCaret(): HTMLElement {
    const caret = document.createElement('span');
    caret.setAttribute('data-composer-drop-caret', '');
    caret.setAttribute('aria-hidden', 'true');
    return caret;
}

/** Keeps the custody operation on the same history entry as its document edit. */
class ComposerHistoryStep extends Step {
    constructor(readonly effect: ComposerEditorHistoryEffect, readonly direction: ComposerEditorHistoryDirection = 'redo') { super(); }
    apply(doc: ProseMirrorNode) { return StepResult.ok(doc); }
    invert() { return new ComposerHistoryStep(this.effect, this.direction === 'redo' ? 'undo' : 'redo'); }
    map() { return this; }
    toJSON() { return { stepType: 'composerHistoryEffect' }; }
}

type ComposerEditorDelegate = {
    nodeView: NodeViewRenderer;
    decorations: (state: EditorState) => DecorationSet;
    appendTransaction: (
        transactions: readonly Transaction[],
        previous: EditorState,
        state: EditorState,
    ) => Transaction | null;
    handleKeyDown: (view: EditorView, event: KeyboardEvent) => boolean;
    handlePaste: (view: EditorView, event: ClipboardEvent) => boolean;
    handleKeyUp: () => boolean;
    handleCopy: (view: EditorView, event: ClipboardEvent) => boolean;
    handleCut: (view: EditorView, event: ClipboardEvent) => boolean;
    handleCompositionStart: () => boolean;
    handleCompositionEnd: () => boolean;
    handleClick: (view: EditorView, position: number, event: MouseEvent) => boolean;
    onUpdate: () => void;
    onSelectionUpdate: (params: { transaction: Transaction }) => void;
    onFocus: () => void;
    onBlur: () => void;
};

type PooledComposerEditorHost = {
    delegate: ComposerEditorDelegate;
    editor: Editor;
};

// Bounded by active composer topology (primary session composer + docked/new-session composer).
// Recycling a detached Editor avoids rebuilding TipTap's ExtensionManager, ProseMirror Schema DFA,
// plugins, and EditorView DOM listeners on every session switch.
const MAX_POOLED_COMPOSER_EDITORS = 2;
const BASELINE_EDITOR_DOM_ATTRIBUTES = new Set([
    'class',
    'contenteditable',
    'translate',
    'role',
    'data-happier-text-input',
]);
const pooledComposerEditors: PooledComposerEditorHost[] = [];

const INACTIVE_DELEGATE: ComposerEditorDelegate = {
    nodeView: () => ({ dom: document.createElement('span') }),
    decorations: () => DecorationSet.empty,
    appendTransaction: () => null,
    handleKeyDown: () => false,
    handlePaste: () => false,
    handleKeyUp: () => false,
    handleCopy: () => false,
    handleCut: () => false,
    handleCompositionStart: () => false,
    handleCompositionEnd: () => false,
    handleClick: () => false,
    onUpdate: () => undefined,
    onSelectionUpdate: () => undefined,
    onFocus: () => undefined,
    onBlur: () => undefined,
};

function createEmptyComposerDoc(editor: Editor): ProseMirrorNode {
    return editor.schema.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph' }] });
}

function resetEditorDomForPool(dom: HTMLElement): void {
    const attrNames: string[] = [];
    for (let index = 0; index < dom.attributes.length; index += 1) {
        const name = dom.attributes[index]?.name;
        if (name && !BASELINE_EDITOR_DOM_ATTRIBUTES.has(name.toLowerCase())) {
            attrNames.push(name);
        }
    }
    for (const name of attrNames) dom.removeAttribute(name);
    dom.style.cssText = '';
}

function acquirePooledComposerEditorHost(
    element: HTMLElement,
    editable: boolean,
    delegate: ComposerEditorDelegate,
): Readonly<{ host: PooledComposerEditorHost; reused: boolean }> {
    for (let index = pooledComposerEditors.length - 1; index >= 0; index -= 1) {
        const candidate = pooledComposerEditors[index]!;
        if (candidate.editor.isDestroyed) {
            pooledComposerEditors.splice(index, 1);
            continue;
        }
        if (candidate.editor.view.dom.ownerDocument !== element.ownerDocument) continue;
        pooledComposerEditors.splice(index, 1);
        candidate.delegate = delegate;
        element.appendChild(candidate.editor.view.dom);
        (candidate.editor.options as unknown as { element: HTMLElement }).element = element;
        if (candidate.editor.isEditable !== editable) {
            candidate.editor.setEditable(editable, false);
        }
        return { host: candidate, reused: true };
    }

    const host: PooledComposerEditorHost = { delegate, editor: null as unknown as Editor };
    const proxyNodeView: NodeViewRenderer = (args) => host.delegate.nodeView(args);
    const proxyPresentation = Extension.create({
        name: 'composerPresentation',
        addProseMirrorPlugins() {
            return [new Plugin({
                props: {
                    decorations: (state) => host.delegate.decorations(state),
                },
                appendTransaction: (transactions, previous, state) =>
                    host.delegate.appendTransaction(transactions, previous, state),
            })];
        },
    });
    host.editor = new Editor({
        element,
        extensions: [...createComposerEditorExtensions(proxyNodeView), proxyPresentation],
        content: { type: 'doc', content: [{ type: 'paragraph' }] },
        editable,
        injectCSS: false,
        // The core Delete extension only emits `delete` events (a deferred combined transform per
        // document change); nothing here listens to them.
        enableCoreExtensions: { delete: false },
        editorProps: {
            attributes: { 'data-happier-text-input': 'true' },
            handleKeyDown: (view, event) => host.delegate.handleKeyDown(view, event),
            handlePaste: (view, event) => host.delegate.handlePaste(view, event),
            handleDrop: () => true,
            handleDOMEvents: {
                keyup: () => host.delegate.handleKeyUp(),
                copy: (view, event) => host.delegate.handleCopy(view, event),
                cut: (view, event) => host.delegate.handleCut(view, event),
                compositionstart: () => host.delegate.handleCompositionStart(),
                compositionend: () => host.delegate.handleCompositionEnd(),
            },
            handleClick: (view, position, event) => host.delegate.handleClick(view, position, event),
        },
        onUpdate: () => host.delegate.onUpdate(),
        onSelectionUpdate: (args) => host.delegate.onSelectionUpdate(args),
        onFocus: () => host.delegate.onFocus(),
        onBlur: () => host.delegate.onBlur(),
    });
    return { host, reused: false };
}

/** Owns editor transactions; bindings stay on node identity across steps and undo. */
export function createComposerEditorController(element: HTMLElement, initial: ComposerEditorControllerOptions) {
    let options = initial;
    let applyingExternal = false;
    let composing = false;
    let pasteInline = false;
    let compositionText: string | null = null;
    let deferred: ComposerEditorControllerOptions | null = null;
    // The deferred value's text echoed the editor's own text (before or during the composition).
    let deferredEcho = false;
    // A document change was reported as composing and still needs its settled report.
    let heldChange = false;
    let dropOffset: number | null = null;
    let mounted = false;
    let destroyed = false;
    let compositionEvents: EventTarget | undefined;
    let historyScope = {};
    const isComposing = () => composing || editor.view.composing;
    let previousAttachmentIds = new Set(initial.attachmentIds ?? []);
    const removedAttachmentIds = new Set<string>();
    const bindings = new WeakMap<ProseMirrorNode, ComposerEditorReference>();
    const chipRefreshers = new Set<() => void>();
    // ProseMirror documents are immutable. Selection, geometry and controlled echoes
    // all read the same projection until the document or its opaque bindings change.
    let mappedDocument: ProseMirrorNode | null = null;
    let mapped: ReturnType<typeof mapComposerDoc>;
    const mapping = (doc = editor.state.doc) => {
        if (mappedDocument !== doc) {
            mapped = mapComposerDoc(doc, node => bindings.get(node));
            mappedDocument = doc;
        }
        return mapped;
    };
    const read = (): ComposerEditorDocument => {
        const current = mapping();
        const selection = editor.state.selection;
        return { text: current.text, references: current.references,
            selection: { start: current.positionToOffset(selection.from), end: current.positionToOffset(selection.to) } };
    };
    const isRemovedAttachment = (node: ProseMirrorNode) => {
        const reference = bindings.get(node);
        if (!reference) return false;
        const parsed = parseMentionRefV1(reference.ref);
        return parsed?.scheme === INLINE_REFERENCE_ATTACHMENT_SCHEME_V1 && removedAttachmentIds.has(parsed.opaque);
    };
    const nodeView: NodeViewRenderer = ({ node: initialNode, getPos }) => {
        let node = initialNode;
        let selected = false;
        const dom = document.createElement('span');
        dom.contentEditable = 'false';
        dom.setAttribute('data-composer-chip', '');
        // A chip placed while the person is composing settles in; a loaded draft's chips arrive still.
        if (mounted && !destroyed && !editor.isDestroyed && editor.view.hasFocus()) {
            dom.setAttribute('data-entering', '');
            dom.addEventListener('animationend', () => dom.removeAttribute('data-entering'), { once: true });
        }
        dom.setAttribute('role', 'img');
        dom.addEventListener('keydown', event => {
            const reference = bindings.get(node);
            if (reference?.activation !== 'button' || !reference.onOpen || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            event.stopPropagation();
            reference.onOpen(dom);
        });
        let rendered: ReturnType<ComposerChipRenderer> | undefined;
        const remove = () => {
            const position = getPos();
            if (position === undefined || destroyed || editor.isDestroyed) return;
            const current = editor.state.doc.nodeAt(position);
            if (current !== node) return;
            editor.view.dispatch(editor.state.tr.delete(position, position + node.nodeSize).scrollIntoView());
            editor.view.focus();
        };
        const refresh = () => {
            const reference = bindings.get(node);
            if (!reference) return;
            dom.setAttribute('role', reference.activation === 'button' ? 'button' : 'img');
            if (reference.activation === 'button') dom.tabIndex = 0;
            else dom.removeAttribute('tabindex');
            dom.setAttribute('aria-label', reference.accessibilityLabel ?? reference.label);
            if (options.renderChip) {
                if (rendered) rendered.update(reference, selected);
                else rendered = options.renderChip(dom, reference, selected, remove);
            } else dom.textContent = reference.label;
        };
        chipRefreshers.add(refresh);
        refresh();
        return {
            dom,
            update: next => { if (next.type !== node.type) return false; node = next; refresh(); return true; },
            selectNode: () => { selected = true; dom.setAttribute('data-selected', 'true'); refresh(); },
            deselectNode: () => { selected = false; dom.removeAttribute('data-selected'); refresh(); },
            ignoreMutation: () => true,
            destroy: () => { chipRefreshers.delete(refresh); rendered?.destroy(); },
        };
    };
    const insertPlainText = (text: string) => {
        const content = editor.schema.nodeFromJSON(composerTextToDoc(text, [])).firstChild!.content;
        editor.view.dispatch(editor.state.tr.replaceSelection(new Slice(content, 0, 0)).scrollIntoView());
    };
    const clipboard = (event: ClipboardEvent, cut: boolean) => {
        if (isComposing() || !event.clipboardData) return false;
        const current = read();
        const { start, end } = current.selection;
        if (start === end) return false;
        let text = current.text.slice(start, end);
        for (const reference of [...current.references].reverse()) {
            if (reference.start < start || reference.end > end) continue;
            text = text.slice(0, reference.start - start) + (reference.readableMarker ?? reference.label)
                + text.slice(reference.end - start);
        }
        event.clipboardData.setData('text/plain', text);
        event.preventDefault();
        if (cut && options.editable !== false) editor.view.dispatch(editor.state.tr.deleteSelection().scrollIntoView());
        return true;
    };
    const activeDelegate: ComposerEditorDelegate = {
        nodeView,
        decorations(state) {
            const current = mapping(state.doc);
            const decorations: Decoration[] = [];
            for (const entry of options.decorations ?? []) {
                const from = current.offsetToPosition(entry.start);
                const to = current.offsetToPosition(entry.end);
                if (from >= to) continue;
                const treatment = typeof entry.treatment === 'string' ? entry.treatment : entry.treatment.kind;
                decorations.push(Decoration.inline(from, to, {
                    'data-composer-decoration': treatment,
                    ...(entry.label ? { title: entry.label, 'aria-description': entry.label } : {}),
                }));
            }
            // A range selection paints the chips it covers like the text around them.
            if (!state.selection.empty && !(state.selection instanceof NodeSelection)) {
                const { from, to } = state.selection;
                state.doc.nodesBetween(from, to, (node, position) => {
                    if (node.type.name === 'composerReference' && position >= from && position + node.nodeSize <= to) {
                        decorations.push(Decoration.node(position, position + node.nodeSize, { 'data-in-selection': '' }));
                    }
                });
            }
            // A keyed widget keeps its node across unrelated updates, so the caret's fade-in plays once.
            if (dropOffset !== null) decorations.push(Decoration.widget(current.offsetToPosition(dropOffset), drawDropCaret, { key: 'composer-drop-caret' }));
            return DecorationSet.create(state.doc, decorations);
        },
        appendTransaction(transactions, _previous, state) {
            for (const transaction of transactions) {
                for (const step of transaction.steps) {
                    if (step instanceof ComposerHistoryStep) {
                        for (const id of step.effect(step.direction)) removedAttachmentIds.delete(id);
                    }
                }
            }
            if (removedAttachmentIds.size === 0 || !transactions.some(transaction => transaction.docChanged)) return null;
            const removals: Array<{ from: number; to: number }> = [];
            state.doc.descendants((node, position) => {
                if (node.type.name === 'composerReference' && isRemovedAttachment(node)) removals.push({ from: position, to: position + node.nodeSize });
            });
            if (removals.length === 0) return null;
            const transaction = state.tr.setMeta('addToHistory', false);
            for (const range of removals.reverse()) transaction.delete(range.from, range.to);
            return transaction;
        },
        handleKeyDown(_view, event) {
            if (isComposing() || event.isComposing || event.keyCode === 229) return false;
            pasteInline = event.key.toLowerCase() === 'v' && event.shiftKey && !event.altKey
                && isComposerPlatformModPressed(event, { platformOS: 'web' });
            if (event.key === 'Enter' && editor.state.selection instanceof NodeSelection) {
                const selection = editor.state.selection;
                const reference = bindings.get(selection.node);
                if (reference?.activation === 'button' && reference.onOpen) {
                    const origin = editor.view.nodeDOM(selection.from);
                    reference.onOpen(origin instanceof HTMLElement ? origin : undefined);
                    return true;
                }
            }
            if (options.onKeyDown?.(event, read())) return true;
            // The editor below consumes every Enter, so a Mod+Enter command (a Workflow's Start) never heard one from here.
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                forwardStoppedWebTextInputKeyDown(event);
                if (event.defaultPrevented) return true;
            }
            if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight')
                && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
                const { selection, tr } = editor.state;
                if (selection instanceof NodeSelection && selection.node.type.name === 'composerReference') {
                    const position = event.key === 'ArrowLeft' ? selection.from : selection.to;
                    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, position)));
                    return true;
                }
                if (selection.empty) {
                    const node = event.key === 'ArrowLeft' ? selection.$head.nodeBefore : selection.$head.nodeAfter;
                    if (node?.type.name === 'composerReference') {
                        const position = selection.head + (event.key === 'ArrowLeft' ? -node.nodeSize : node.nodeSize);
                        editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, position)));
                        return true;
                    }
                }
            }
            if (event.key !== 'Backspace' && event.key !== 'Delete') return false;
            const { selection, tr } = editor.state;
            if (selection instanceof NodeSelection && selection.node.type.name === 'composerReference') {
                editor.view.dispatch(tr.deleteSelection().scrollIntoView());
                return true;
            }
            if (!selection.empty) return false;
            const neighbor = event.key === 'Backspace' ? selection.$from.nodeBefore : selection.$from.nodeAfter;
            if (neighbor?.type.name !== 'composerReference') return false;
            const from = event.key === 'Backspace' ? selection.from - neighbor.nodeSize : selection.from;
            if (event.key === 'Backspace') editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, from)));
            else editor.view.dispatch(tr.delete(from, from + neighbor.nodeSize).scrollIntoView());
            return true;
        },
        handlePaste(_view, event) {
            if (!event.clipboardData || options.editable === false) return false;
            const keepInline = pasteInline;
            pasteInline = false;
            if (!isComposing() && options.onPasteFiles?.(event)) return true;
            const plain = event.clipboardData.getData('text/plain');
            if (!plain) return false;
            const { text } = normalizeImportedComposerText(plain);
            const consumed = !keepInline && !isComposing() && options.onPasteText?.(text, read().selection);
            if (text && !consumed) insertPlainText(text);
            event.preventDefault();
            return true;
        },
        handleKeyUp: () => { pasteInline = false; return false; },
        handleCopy: (_view, event) => clipboard(event, false),
        handleCut: (_view, event) => clipboard(event, true),
        handleCompositionStart: () => { composing = true; compositionText = read().text; return false; },
        handleCompositionEnd: () => {
            composing = false;
            // The browser's final input mutation belongs to ProseMirror first.
            queueMicrotask(() => {
                if (destroyed || editor.isDestroyed) return;
                if (deferred) {
                    const next = deferred;
                    deferred = null;
                    const current = read();
                    // An echo of the editor's own text is older than the committed
                    // composition: keep the live document and apply only presentation.
                    update(deferredEcho
                        ? { ...next, text: current.text, references: current.references }
                        : next);
                }
                compositionText = null;
                if (heldChange && !isComposing()) {
                    heldChange = false;
                    options.onChange?.(read(), false);
                }
                if (!isComposing()) compositionEvents?.dispatchEvent(new Event('settled'));
            });
            return false;
        },
        handleClick(_view, position, event) {
            if (!event.metaKey && !event.ctrlKey) return false;
            const current = mapping();
            const offset = current.positionToOffset(position);
            const entry = options.decorations?.find(entry => offset >= entry.start && offset <= entry.end && typeof entry.treatment === 'object');
            if (!entry || typeof entry.treatment !== 'object') return false;
            options.onOpenLink?.(entry.treatment.url);
            return true;
        },
        onUpdate: () => {
            if (!applyingExternal) {
                // A settled report supersedes anything held during the composition.
                heldChange = isComposing();
                options.onChange?.(read(), heldChange);
            }
            options.onCaretChange?.();
        },
        onSelectionUpdate: ({ transaction }) => {
            // TipTap emits selectionUpdate before update for the same edit. The
            // combined change already carries its selection; cursor-only changes
            // (including replacing a selection with equal text) still need reporting.
            const reportsChange = !transaction.getMeta('preventUpdate') && !transaction.before.eq(editor.state.doc);
            if (!reportsChange) {
                if (!applyingExternal) options.onSelection?.(read(), isComposing());
                options.onCaretChange?.();
            }
        },
        onFocus: () => options.onFocus?.(),
        onBlur: () => { pasteInline = false; options.onBlur?.(); },
    };
    const { host, reused } = acquirePooledComposerEditorHost(element, initial.editable !== false, activeDelegate);
    const editor = host.editor;

    function bind(doc: ProseMirrorNode, text: string, references: readonly ComposerEditorReference[]) {
        const bound = boundComposerEditorReferences(text, references);
        let index = 0;
        let changed = false;
        doc.descendants(node => {
            if (node.type.name === 'composerReference') {
                const reference = bound[index++];
                if (!reference) return;
                const previous = bindings.get(node);
                if (!previous || !sameBinding(previous, reference)) changed = true;
                bindings.set(node, reference);
            }
        });
        // A controlled echo rebinding equal references keeps the projection it would rebuild.
        if (changed) mappedDocument = null;
    }
    function replaceDocument(text: string, references: readonly ComposerEditorReference[], selection?: ComposerEditorSelection,
        history = false, effect?: ComposerEditorHistoryEffect) {
        const next = editor.schema.nodeFromJSON(composerTextToDoc(text, references));
        bind(next, text, references);
        const current = editor.state.doc;
        let transaction: Transaction = editor.state.tr;
        const start = current.content.findDiffStart(next.content);
        if (start !== null) {
            const end = current.content.findDiffEnd(next.content)!;
            const overlap = Math.max(0, start - Math.min(end.a, end.b));
            transaction = transaction.replace(start, end.a + overlap, next.slice(start, end.b + overlap));
        }
        bind(transaction.doc, text, references);
        const mapped = mapping(transaction.doc);
        if (selection) transaction.setSelection(TextSelection.create(transaction.doc,
            mapped.offsetToPosition(selection.start), mapped.offsetToPosition(selection.end)));
        if (effect) {
            const scope = historyScope;
            closeHistory(transaction).step(new ComposerHistoryStep(direction => scope === historyScope ? effect(direction) : []));
        }
        applyingExternal = true;
        try { editor.view.dispatch(transaction.setMeta('addToHistory', history)); }
        finally { applyingExternal = false; }
        for (const refresh of chipRefreshers) refresh();
    }
    function update(next: ComposerEditorControllerOptions) {
        if (isComposing()) {
            deferred = next;
            deferredEcho = next.text === compositionText || next.text === mapping().text;
            return;
        }
        // Applied directly, this value supersedes an echo deferred during the composition; the
        // settle microtask must not replay that older value over it.
        deferred = null;
        if (next.attachmentIds) {
            const ids = new Set(next.attachmentIds);
            for (const id of previousAttachmentIds) if (!ids.has(id)) removedAttachmentIds.add(id);
            for (const id of ids) removedAttachmentIds.delete(id);
            previousAttachmentIds = ids;
        }
        const previous = options;
        options = next;
        if (editor.isEditable !== (next.editable !== false)) editor.setEditable(next.editable !== false, false);
        const current = mapping();
        const references = boundComposerEditorReferences(next.text, next.references ?? []);
        const sameDocument = current.text === next.text && current.references.length === references.length
            && current.references.every((reference, index) => {
                const incoming = references[index]!;
                return reference.start === incoming.start && reference.end === incoming.end
                    && reference.ref === incoming.ref && reference.token === incoming.token;
            });
        if (sameDocument) {
            // A controlled acknowledgement can refresh presentation/bindings without
            // constructing a second document or issuing an empty editor transaction.
            bind(editor.state.doc, next.text, references);
            for (const refresh of chipRefreshers) refresh();
            if (previous.decorations !== next.decorations) editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
        } else {
            historyScope = {};
            replaceDocument(next.text, references);
        }
    }
    const initialReferences = initial.references ?? [];
    const hasInitialContent =
        initial.text.length > 0
        || initialReferences.length > 0
        || (initial.decorations?.length ?? 0) > 0;
    if (hasInitialContent) {
        if (reused) {
            const nextDoc = editor.schema.nodeFromJSON(composerTextToDoc(initial.text, initialReferences));
            bind(nextDoc, initial.text, initialReferences);
            const mappedNext = mapping(nextDoc);
            const endPos = mappedNext.offsetToPosition(initial.text.length);
            const freshState = EditorState.create({
                schema: editor.schema,
                doc: nextDoc,
                selection: TextSelection.create(nextDoc, endPos, endPos),
                plugins: editor.state.plugins,
            });
            applyingExternal = true;
            try { editor.view.updateState(freshState); }
            finally { applyingExternal = false; }
        } else {
            replaceDocument(initial.text, initialReferences, { start: initial.text.length, end: initial.text.length });
        }
    }
    mounted = true;
    return {
        editor, read, update,
        afterComposition(edit: () => boolean): boolean
            | ((signal: AbortSignal, canWrite: () => boolean) => Promise<boolean>) {
            if (destroyed) return false;
            if (!isComposing()) return edit();
            return async (signal, canWrite) => {
                if (signal.aborted || destroyed) return false;
                if (isComposing()) {
                    // Subscribe to this editor's composition or teardown. The dictation
                    // attempt still owns the words while the editor holds its marked text.
                    const events = compositionEvents ??= new EventTarget();
                    await new Promise<void>(resolve => {
                        const done = () => {
                            events.removeEventListener('settled', done);
                            signal.removeEventListener('abort', done);
                            resolve();
                        };
                        events.addEventListener('settled', done);
                        signal.addEventListener('abort', done);
                    });
                }
                return !signal.aborted && !destroyed && !isComposing() && canWrite() && edit();
            };
        },
        setTextAndSelection(text: string, selection: ComposerEditorSelection, bindings?: readonly ComposerEditorReference[],
            effect?: ComposerEditorHistoryEffect) {
            if (destroyed || isComposing()) return false;
            deferred = null;
            const previous = read();
            const references = bindings ?? reconcileStructuredInputMentionsWithTextChange({
                previousText: previous.text,
                nextText: text,
                previousSelection: previous.selection,
                mentions: previous.references.map(reference => ({ ...reference, tokenText: reference.token })),
            }).map(({ tokenText: _tokenText, ...reference }) => reference);
            replaceDocument(text, references, selection, true, effect);
            options.onChange?.(read(), false);
            return true;
        },
        setSelection(selection: ComposerEditorSelection) {
            if (isComposing()) return;
            const current = mapping();
            editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc,
                current.offsetToPosition(selection.start), current.offsetToPosition(selection.end))));
        },
        getCaretRect() {
            const coords = editor.view.coordsAtPos(editor.state.selection.head);
            return { left: coords.left, top: coords.top, height: coords.bottom - coords.top };
        },
        offsetAtPoint(point: Readonly<{ x: number; y: number }>): number | null {
            const position = editor.view.posAtCoords({ left: point.x, top: point.y });
            return position ? mapping().positionToOffset(position.pos) : null;
        },
        setDropCaret(offset: number | null) {
            if (offset === dropOffset) return;
            dropOffset = offset;
            editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            compositionEvents?.dispatchEvent(new Event('settled'));
            host.delegate = INACTIVE_DELEGATE;
            deferred = null;
            mappedDocument = null;
            if (
                !editor.isDestroyed
                && !editor.view.composing
                && pooledComposerEditors.length < MAX_POOLED_COMPOSER_EDITORS
            ) {
                const dom = editor.view.dom;
                if (dom.ownerDocument.activeElement === dom) dom.blur();
                (editor as unknown as { isFocused: boolean }).isFocused = false;
                // Swap to a fresh empty state before detaching so every chip NodeView destroys
                // immediately, history resets cleanly, and no prior session document is retained.
                const emptyState = EditorState.create({
                    schema: editor.schema,
                    doc: createEmptyComposerDoc(editor),
                    plugins: editor.state.plugins,
                });
                editor.view.updateState(emptyState);
                chipRefreshers.clear();
                dom.remove();
                resetEditorDomForPool(dom);
                pooledComposerEditors.push(host);
                return;
            }
            chipRefreshers.clear();
            editor.destroy();
        },
    };
}
