import type { RegexEngine } from 'shiki';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

/** Web matches native JavaScript regex engine so Oniguruma WASM is never loaded on web. */
export async function createShikiRegexEngine(): Promise<RegexEngine> {
    return createJavaScriptRegexEngine({ target: 'ES2018', forgiving: true });
}
