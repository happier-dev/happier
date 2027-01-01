import { HAPPIER_FIELD_BOX_METRICS } from '@happier-dev/plugin-ui/presentation';

import type { Theme } from '@/theme';

/**
 * Shared prose/editor theme resolver for the unified `MarkdownEditor` (Lane F / F10).
 *
 * Both editing surfaces — the web `@tiptap/react` surface and the native
 * TipTap-in-WebView surface — need the SAME normalized prose token set
 * (background/text/links/code/selection). Before this module each surface
 * inlined its own `useUnistyles()` → token mapping, which drifts. This is the
 * single source of truth: pass the live Unistyles theme, get back the prose
 * tokens both surfaces consume.
 *
 * The returned shape is exactly `TiptapWebViewTheme` (the contract the native
 * `buildTiptapWebViewHtml` already consumes) plus an `isDark` flag, so the native
 * surface can hand the result straight to the HTML builder and the web surface can
 * read individual tokens.
 *
 * R18: this module is PURE TS (no `@tiptap/*` import) so it is safe to import from
 * the native graph. It echoes `code/editor/editorTheme.ts` in spirit.
 */

/**
 * Normalized prose tokens shared by both markdown editor surfaces.
 *
 * `MarkdownEditorTheme` is intentionally identical in shape to the WebView HTML
 * builder's `TiptapWebViewTheme` (the native surface assigns one to the other
 * directly). It is declared here — rather than imported from `bridge/` — so this
 * pure module never pulls the bridge (and its generated bundle string) into a
 * consumer that does not need it; the bridge's `TiptapWebViewTheme` is structurally
 * assignable to this type.
 */
export type MarkdownEditorTheme = Readonly<{
    /** Whether the active app theme is dark (drives in-WebView affordances). */
    isDark: boolean;
    /** Editor surface background — matches the raw editor (`surface.inset`). */
    backgroundColor: string;
    /** Primary prose text + caret color. */
    textColor: string;
    /** Muted text (blockquotes, secondary chrome). */
    secondaryTextColor: string;
    /** Borders, blockquote rule, horizontal rule. */
    dividerColor: string;
    /** Selection highlight background. */
    selectionBackgroundColor: string;
    /** Selection accent / focus foreground. */
    selectionAccentColor: string;
    /** Link text color. */
    linkColor: string;
    /** Inline-code + code-block background. */
    codeBackgroundColor: string;
    findMatchBackgroundColor?: string;
    findCurrentBackgroundColor?: string;
    findForegroundColor?: string;
}>;

/**
 * `framed` (default): a box with room around it, as an editor inside a section. `field`: the same box on its form's own
 * edges, among other fields. `canvas`: the document is the page.
 */
export type MarkdownEditorPresentation = 'framed' | 'field' | 'canvas';

type Inset = Readonly<{ horizontal: number; vertical: number }>;

/**
 * Where rich prose sits inside the field body: the rich panel's padding, the editing surface's frame and the
 * prose padding inside it. The one owner for the web surface, the native WebView's `.ProseMirror` and the
 * empty-document hint, so the hint sits where the caret blinks on every platform.
 */
export type MarkdownRichProseLayout = Readonly<{
    panel: Inset;
    frameWidth: number;
    prose: Inset;
    /** The first line's top-left corner, from the field body's origin. */
    firstLine: Readonly<{ top: number; left: number }>;
}>;

const FRAMED_RICH_LAYOUT = richProseLayout({ horizontal: 16, vertical: 12 }, 1, { horizontal: 10, vertical: 10 });
// Among a form's fields: the box keeps their edges, and its text starts where theirs does.
const FIELD_RICH_LAYOUT = richProseLayout({ horizontal: 0, vertical: 0 }, HAPPIER_FIELD_BOX_METRICS.borderWidthPx,
    { horizontal: HAPPIER_FIELD_BOX_METRICS.paddingLeftPx, vertical: 10 });
// The document is the page: the prose starts on the page's text edge, under the title.
const CANVAS_RICH_LAYOUT = richProseLayout({ horizontal: 0, vertical: 0 }, 0, { horizontal: 0, vertical: 0 });

function richProseLayout(panel: Inset, frameWidth: number, prose: Inset): MarkdownRichProseLayout {
    return Object.freeze({
        panel,
        frameWidth,
        prose,
        firstLine: Object.freeze({
            top: panel.vertical + frameWidth + prose.vertical,
            left: panel.horizontal + frameWidth + prose.horizontal,
        }),
    });
}

export function resolveMarkdownRichProseLayout(presentation: MarkdownEditorPresentation = 'framed'): MarkdownRichProseLayout {
    if (presentation === 'canvas') return CANVAS_RICH_LAYOUT;
    return presentation === 'field' ? FIELD_RICH_LAYOUT : FRAMED_RICH_LAYOUT;
}

/** The frame both surfaces draw around the prose. A form field takes the edge and corners of the field boxes beside it. */
export function resolveMarkdownEditorFrame(theme: MarkdownEditorThemeInput, presentation: MarkdownEditorPresentation = 'framed') {
    const field = presentation === 'field';
    return {
        borderWidth: resolveMarkdownRichProseLayout(presentation).frameWidth,
        borderColor: field ? theme.colors.border.strong : theme.colors.border.default,
        borderRadius: field ? HAPPIER_FIELD_BOX_METRICS.radiusPx : presentation === 'canvas' ? 0 : 10,
        backgroundColor: resolveMarkdownEditorTheme(theme, presentation).backgroundColor,
    };
}

/**
 * Minimal structural view of the Unistyles theme this resolver reads. Kept loose
 * (the live theme carries far more) but typed enough to catch a missing token.
 */
type MarkdownEditorThemeInput = {
    dark?: boolean;
    colors: {
        surface: { inset: string; elevated: string; base: string };
        edge: { fill: string };
        text: { primary: string; secondary: string; link: string };
        border: { default: string; strong: string };
        state: { active: { background: string; foreground: string } };
        find?: Pick<Theme['colors']['find'], 'matchAll' | 'matchCurrent' | 'matchCurrentForeground'>;
    };
};

/**
 * Resolves the shared prose tokens from a live Unistyles theme.
 *
 * Both surfaces call this with `useUnistyles().theme` so their token mapping can
 * never drift apart (F10). The native surface passes the result straight to
 * `buildTiptapWebViewHtml({ theme })`; the web surface reads the individual tokens
 * for its `EditorContent` styling.
 */
export function resolveMarkdownEditorTheme(theme: MarkdownEditorThemeInput, presentation: MarkdownEditorPresentation = 'framed'): MarkdownEditorTheme {
    const colors = theme.colors;
    return {
        isDark: Boolean(theme.dark),
        // A canvas editor sits on the page's own surface, a form field on the fill of the field boxes beside it (`resolveFieldBoxColors`),
        // a boxed one on the inset well.
        backgroundColor: presentation === 'canvas' ? colors.surface.base
            : presentation === 'field' ? colors.edge.fill : colors.surface.inset,
        textColor: colors.text.primary,
        secondaryTextColor: colors.text.secondary,
        dividerColor: colors.border.default,
        selectionBackgroundColor: colors.state.active.background,
        selectionAccentColor: colors.state.active.foreground,
        linkColor: colors.text.link,
        codeBackgroundColor: colors.surface.elevated,
        findMatchBackgroundColor: colors.find?.matchAll ?? colors.state.active.background,
        findCurrentBackgroundColor: colors.find?.matchCurrent ?? colors.state.active.background,
        findForegroundColor: colors.find?.matchCurrentForeground ?? colors.text.primary,
    };
}
