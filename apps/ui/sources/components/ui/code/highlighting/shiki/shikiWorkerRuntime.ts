import { createHighlighterCore, type HighlighterCore, type LanguageRegistration, type ThemeRegistration } from 'shiki/core';
import { createOnigurumaEngine } from 'shiki/engine/oniguruma';

import type {
    ShikiWorkerInlineToken,
    ShikiWorkerPort,
    ShikiWorkerRequest,
} from './shikiWorkerProtocol';
import type { ShikiScopeToken } from './shikiTokenTypes';

export type { ShikiWorkerPort } from './shikiWorkerProtocol';

type TokenRow = readonly Readonly<{ content: string; color?: string }>[];

/** Dedicated off-main-thread Oniguruma WASM Shiki runtime. */
export function installShikiWorker(port: ShikiWorkerPort): void {
    let highlighterPromise: Promise<HighlighterCore> | null = null;
    const loadedThemes = new Set<string>();
    const loadedLanguages = new Set<string>(['text', 'plaintext', 'txt']);
    let queue: Promise<void> = Promise.resolve();

    function getHighlighter(): Promise<HighlighterCore> {
        if (!highlighterPromise) {
            const created = createHighlighterCore({
                themes: [],
                langs: [],
                engine: createOnigurumaEngine(import('shiki/wasm')),
            }).catch((error) => {
                if (highlighterPromise === created) {
                    highlighterPromise = null;
                }
                throw error;
            });
            highlighterPromise = created;
        }
        return highlighterPromise;
    }

    async function ensureThemeAndLanguage(
        highlighter: HighlighterCore,
        params: Readonly<{
            themeId: string;
            languageId: string;
            theme?: ThemeRegistration;
            grammars?: readonly LanguageRegistration[];
        }>,
    ): Promise<void> {
        if (params.theme && !loadedThemes.has(params.themeId)) {
            await highlighter.loadTheme(params.theme);
            loadedThemes.add(params.themeId);
        }
        if (params.grammars && params.grammars.length > 0 && !loadedLanguages.has(params.languageId)) {
            await highlighter.loadLanguage(...params.grammars);
            loadedLanguages.add(params.languageId);
        }
    }

    async function handleMessage(request: ShikiWorkerRequest): Promise<void> {
        try {
            if (request.type === 'clearTheme') {
                if (highlighterPromise && loadedThemes.has(request.themeId)) {
                    const current = highlighterPromise;
                    highlighterPromise = null;
                    loadedThemes.clear();
                    loadedLanguages.clear();
                    loadedLanguages.add('text');
                    loadedLanguages.add('plaintext');
                    loadedLanguages.add('txt');
                    try {
                        const instance = await current;
                        instance.dispose();
                    } catch {
                        // A failed highlighter has nothing to dispose.
                    }
                }
                port.postMessage({ id: request.id, ok: true, type: 'clearTheme' });
                return;
            }

            const highlighter = await getHighlighter();
            await ensureThemeAndLanguage(highlighter, request);

            if (request.type === 'tokenizeLines') {
                const res = highlighter.codeToTokens(request.code, {
                    lang: request.languageId,
                    theme: request.themeId,
                });
                const fg = typeof res.fg === 'string' ? res.fg : '#000';
                const tokens2d = (res.tokens ?? []) as readonly TokenRow[];
                const out: Array<readonly ShikiWorkerInlineToken[]> = [];
                for (let i = 0; i < request.lineCount; i++) {
                    const row = tokens2d[i] ?? [];
                    out.push(row.map((token) => ({
                        text: token.content ?? '',
                        color: token.color ?? fg,
                    })));
                }
                port.postMessage({
                    id: request.id,
                    ok: true,
                    type: 'tokenizeLines',
                    tokensByLine: out,
                    fg,
                });
                return;
            }

            // The public grammar API gives scopes directly. includeExplanation instead
            // aligns two tokenization passes and throws on Shiki 3.22's Wolfram grammar.
            const grammar = highlighter.getLanguage(request.languageId);
            let state: Parameters<typeof grammar.tokenizeLine>[1] = null;
            const scopeLines: Array<readonly ShikiScopeToken[]> = request.lines.map((line) => {
                const row = grammar.tokenizeLine(line, state);
                state = row.ruleStack;
                return row.tokens.map((token) => ({
                    text: line.slice(token.startIndex, token.endIndex),
                    column: token.startIndex,
                    scopes: token.scopes,
                })).filter((token) => token.text.length > 0);
            });
            port.postMessage({
                id: request.id,
                ok: true,
                type: 'tokenizeScopeLines',
                scopeLines,
            });
        } catch (error) {
            port.postMessage({
                id: request.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    port.onmessage = (event) => {
        const request = event.data;
        if (!request || typeof request.id !== 'number') return;
        queue = queue.then(() => handleMessage(request));
    };
}
