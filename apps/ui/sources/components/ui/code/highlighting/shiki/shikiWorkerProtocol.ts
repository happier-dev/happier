import type { LanguageRegistration, ThemeRegistration } from 'shiki';

import type { ShikiScopeToken } from './shikiTokenTypes';

export type ShikiWorkerInlineToken = Readonly<{ text: string; color: string }>;

export type ShikiWorkerTokenizeLinesRequest = Readonly<{
    id: number;
    type: 'tokenizeLines';
    languageId: string;
    themeId: string;
    code: string;
    lineCount: number;
    theme?: ThemeRegistration;
    grammars?: readonly LanguageRegistration[];
}>;

export type ShikiWorkerTokenizeScopeLinesRequest = Readonly<{
    id: number;
    type: 'tokenizeScopeLines';
    languageId: string;
    themeId: string;
    lines: readonly string[];
    theme?: ThemeRegistration;
    grammars?: readonly LanguageRegistration[];
}>;

export type ShikiWorkerClearThemeRequest = Readonly<{
    id: number;
    type: 'clearTheme';
    themeId: string;
}>;

export type ShikiWorkerRequest =
    | ShikiWorkerTokenizeLinesRequest
    | ShikiWorkerTokenizeScopeLinesRequest
    | ShikiWorkerClearThemeRequest;

export type ShikiWorkerResponse =
    | Readonly<{
        id: number;
        ok: true;
        type: 'tokenizeLines';
        tokensByLine: readonly (readonly ShikiWorkerInlineToken[])[];
        fg: string;
    }>
    | Readonly<{
        id: number;
        ok: true;
        type: 'tokenizeScopeLines';
        scopeLines: readonly (readonly ShikiScopeToken[])[];
    }>
    | Readonly<{
        id: number;
        ok: true;
        type: 'clearTheme';
    }>
    | Readonly<{
        id: number;
        ok: false;
        error: string;
    }>;

export type ShikiWorkerPort = {
    onmessage: ((event: MessageEvent<ShikiWorkerRequest>) => void) | null;
    postMessage: (message: ShikiWorkerResponse) => void;
};
