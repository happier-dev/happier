import { describe, expect, it } from "vitest";
import { build } from "esbuild";
import { resolve } from "node:path";
import { createBundledHighlighter } from "shiki/core";
import { bundledLanguages } from "shiki/langs";

import { createShikiRegexEngine as createNativeShikiRegexEngine } from "./createShikiRegexEngine";
import { createShikiRegexEngine as createWebShikiRegexEngine } from "./createShikiRegexEngine.web";
import { getHappierTextMateThemeRegistration } from "./happierTextMateTheme";

const LANGUAGE_FIXTURES = {
    javascript: [
        "export function greet(name = \"world\") {",
        "  const count = 42; // comment",
        "  return `Hello, ${name} (${count})!`;",
        "}",
    ],
    typescript: [
        "export interface User { readonly id: number; name: string; }",
        "export const findUser = (users: readonly User[], id: number): User | undefined => users.find((u) => u.id === id);",
    ],
    tsx: [
        "import React from \"react\";",
        "export function Badge({ label, count }: { label: string; count: number }) {",
        "  return <span className=\"badge\" data-count={count}>{label}</span>;",
        "}",
    ],
    python: [
        "def fib(n: int) -> int:",
        "    # Fibonacci sequence",
        "    return n if n < 2 else fib(n - 1) + fib(n - 2)",
    ],
    rust: [
        "pub fn sum(values: &[i64]) -> i64 {",
        "    values.iter().copied().sum()",
        "}",
    ],
    sql: [
        "SELECT id, email FROM users WHERE active = TRUE ORDER BY created_at DESC LIMIT 10;",
    ],
    bash: [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        "echo \"count=${COUNT:-0}\"",
    ],
    json: [
        "{",
        "  \"name\": \"happier\",",
        "  \"enabled\": true,",
        "  \"count\": 3",
        "}",
    ],
    yaml: [
        "service:",
        "  name: happier-ui",
        "  retries: 3",
    ],
    html: [
        "<div class=\"card\"><h1>Happier</h1><p data-state=\"ready\">OK</p></div>",
    ],
    css: [
        ".card { color: #112233; padding: 12px 16px; }",
    ],
    go: [
        "package main",
        "import \"fmt\"",
        "func add(a, b int) int { return a + b }",
        "func main() { fmt.Println(add(2, 3)) }",
    ],
    markdown: [
        "# Heading 1",
        "",
        "Some **bold** and *italic* text with `inlineCode()` and [link](https://example.com).",
        "",
        "- item 1",
        "- item 2",
    ],
    diff: [
        "diff --git a/app.ts b/app.ts",
        "--- a/app.ts",
        "+++ b/app.ts",
        "@@ -1,3 +1,3 @@",
        " const a = 1;",
        "-const b = 2;",
        "+const b = 3;",
    ],
} as const;

describe("Shiki platform regex engine contract", () => {
    it("uses the Oniguruma WASM engine on web without bundling the JavaScript regex engine", async () => {
        const result = await build({
            entryPoints: [resolve(process.cwd(), "sources/components/ui/code/highlighting/shiki/createShikiRegexEngine.web.ts")],
            bundle: true,
            format: "cjs",
            platform: "node",
            write: false,
            metafile: true,
            resolveExtensions: [".web.ts", ".web.tsx", ".ts", ".tsx", ".mjs", ".js", ".json"],
        });

        const inputs = Object.keys(result.metafile!.inputs);
        const onigInputs = inputs.filter((file) => /engine-oniguruma|shiki\/wasm|wasm-inlined/i.test(file));
        const jsEngineInputs = inputs.filter((file) => /engine-javascript/i.test(file));

        expect(onigInputs.length, "web Shiki regex engine must bundle Oniguruma WASM").toBeGreaterThan(0);
        expect(jsEngineInputs, "web Shiki regex engine must not bundle the JavaScript regex engine").toEqual([]);
    });

    it("keeps the JavaScript regex engine on native without bundling Oniguruma WASM", async () => {
        const result = await build({
            entryPoints: [resolve(process.cwd(), "sources/components/ui/code/highlighting/shiki/createShikiRegexEngine.ts")],
            bundle: true,
            format: "cjs",
            platform: "node",
            write: false,
            metafile: true,
            resolveExtensions: [".ts", ".tsx", ".mjs", ".js", ".json"],
        });

        const inputs = Object.keys(result.metafile!.inputs);
        const wasmInputs = inputs.filter((file) => /engine-oniguruma|shiki\/wasm|wasm-inlined|onig\.wasm/i.test(file));

        expect(wasmInputs, "native Shiki regex engine must not bundle Oniguruma WASM").toEqual([]);
        expect(
            inputs.some((file) => /engine-javascript/i.test(file)),
            "native Shiki regex engine must use the JavaScript regex engine",
        ).toBe(true);
    });

    it("tokenizes all 14 core languages identically on web Oniguruma WASM and native JS regex engine", async () => {
        const theme = getHappierTextMateThemeRegistration({ isDark: true });
        const themeName = theme.name ?? "happier-dark";
        const languages = Object.keys(LANGUAGE_FIXTURES) as Array<keyof typeof LANGUAGE_FIXTURES>;

        const createWebHighlighter = createBundledHighlighter({
            langs: bundledLanguages,
            themes: {},
            engine: createWebShikiRegexEngine,
        });
        const createNativeHighlighter = createBundledHighlighter({
            langs: bundledLanguages,
            themes: {},
            engine: createNativeShikiRegexEngine,
        });

        const [webHighlighter, nativeHighlighter] = await Promise.all([
            createWebHighlighter({ themes: [theme], langs: languages }),
            createNativeHighlighter({ themes: [theme], langs: languages }),
        ]);

        try {
            for (const language of languages) {
                const lines = LANGUAGE_FIXTURES[language];
                const code = lines.join("\n");
                const webResult = webHighlighter.codeToTokens(code, { lang: language, theme: themeName });
                const nativeResult = nativeHighlighter.codeToTokens(code, { lang: language, theme: themeName });

                const webProjected = webResult.tokens.map((row) =>
                    row.map((token) => ({ text: token.content, color: token.color ?? webResult.fg ?? "#000" })),
                );
                const nativeProjected = nativeResult.tokens.map((row) =>
                    row.map((token) => ({ text: token.content, color: token.color ?? nativeResult.fg ?? "#000" })),
                );

                expect(
                    webProjected.map((row) => row.map((token) => token.text).join("")),
                    `${language}: web preserves exact source text`,
                ).toEqual([...lines]);
                expect(
                    new Set(webProjected.flat().map((token) => token.color)).size,
                    `${language}: web emits syntax highlighting colors`,
                ).toBeGreaterThan(1);
                expect(
                    nativeProjected,
                    `${language}: native JS regex engine matches web Oniguruma tokens and colors`,
                ).toEqual(webProjected);
            }

            // Web Oniguruma WASM natively supports grammars with ES2024 regex features such as Haskell.
            await webHighlighter.loadLanguage("haskell");
            const haskellResult = webHighlighter.codeToTokens("double :: Int -> Int\ndouble x = x * 2", {
                lang: "haskell",
                theme: themeName,
            });
            expect(haskellResult.tokens).toHaveLength(2);
        } finally {
            webHighlighter.dispose();
            nativeHighlighter.dispose();
        }
    });
});
