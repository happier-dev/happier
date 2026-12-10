import { describe, expect, it } from "vitest";
import { build } from "esbuild";
import { resolve } from "node:path";
import { createBundledHighlighter } from "shiki/core";
import { bundledLanguages } from "shiki/langs";
import { createOnigurumaEngine } from "shiki/engine/oniguruma";

import { createShikiRegexEngine } from "./createShikiRegexEngine.web";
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
        "  return <span className=\"badge\" data-count={count}>{label}: {count + 1}</span>;",
        "}",
    ],
    python: [
        "from dataclasses import dataclass",
        "@dataclass",
        "class Metric:",
        "    name: str",
        "    value: float = 0.0",
        "    def formatted(self) -> str:",
        "        return f\"{self.name}={self.value:.2f}\" # format",
    ],
    rust: [
        "use std::collections::HashMap;",
        "pub fn sum_values(map: &HashMap<String, i64>) -> i64 {",
        "    map.values().copied().sum::<i64>() // sum",
        "}",
    ],
    sql: [
        "SELECT u.id, u.email, COUNT(o.id) AS order_count",
        "FROM users u",
        "LEFT JOIN orders o ON o.user_id = u.id",
        "WHERE u.active = TRUE AND o.total >= 100",
        "GROUP BY u.id, u.email ORDER BY order_count DESC;",
    ],
    bash: [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        "readonly DIR=\"${1:-/tmp}\"",
        "for f in \"$DIR\"/*.log; do",
        "  echo \"Processing: $f\"",
        "done",
    ],
    json: [
        "{",
        "  \"name\": \"happier\",",
        "  \"version\": 3,",
        "  \"enabled\": true,",
        "  \"tags\": [\"fast\", \"clean\"]",
        "}",
    ],
    yaml: [
        "service:",
        "  name: happier-api",
        "  replicas: 3",
        "  enabled: true",
        "  env:",
        "    - NODE_ENV=production",
    ],
    html: [
        "<!DOCTYPE html>",
        "<html lang=\"en\">",
        "  <body><main id=\"app\" class=\"shell\"><h1>Hello</h1></main></body>",
        "</html>",
    ],
    css: [
        ".panel > .title:hover {",
        "  color: #3b82f6;",
        "  padding: 8px 12px;",
        "  background-color: rgba(0, 0, 0, 0.2);",
        "}",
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

describe("web Shiki JavaScript regex engine and language fixture parity", () => {
    it("excludes Oniguruma WASM from the compiled web Shiki regex engine graph", async () => {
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
        const wasmInputs = inputs.filter((file) => /engine-oniguruma|shiki\/wasm|wasm-inlined|onig\.wasm/i.test(file));
        expect(wasmInputs, "web Shiki regex engine must not bundle or import Oniguruma WASM").toEqual([]);
        expect(
            inputs.some((file) => /engine-javascript/.test(file)),
            "web Shiki regex engine must use the JavaScript regex engine",
        ).toBe(true);
    });

    it("matches Oniguruma token and color output across all 14 fixture languages with zero thrown grammar errors", async () => {
        const theme = getHappierTextMateThemeRegistration({ isDark: true });
        const themeName = theme.name ?? "happier-dark";
        const languages = Object.keys(LANGUAGE_FIXTURES) as Array<keyof typeof LANGUAGE_FIXTURES>;

        const createWebHighlighter = createBundledHighlighter({
            langs: bundledLanguages,
            themes: {},
            engine: createShikiRegexEngine,
        });
        const createReferenceHighlighter = createBundledHighlighter({
            langs: bundledLanguages,
            themes: {},
            engine: () => createOnigurumaEngine(import("shiki/wasm")),
        });

        const [webHighlighter, referenceHighlighter] = await Promise.all([
            createWebHighlighter({ themes: [theme], langs: languages }),
            createReferenceHighlighter({ themes: [theme], langs: languages }),
        ]);

        try {
            for (const language of languages) {
                const lines = LANGUAGE_FIXTURES[language];
                const code = lines.join("\n");
                const webResult = webHighlighter.codeToTokens(code, { lang: language, theme: themeName });
                const refResult = referenceHighlighter.codeToTokens(code, { lang: language, theme: themeName });

                const webProjected = webResult.tokens.map((row) =>
                    row.map((token) => ({ text: token.content, color: token.color ?? webResult.fg ?? "#000" })),
                );
                const refProjected = refResult.tokens.map((row) =>
                    row.map((token) => ({ text: token.content, color: token.color ?? refResult.fg ?? "#000" })),
                );

                expect(
                    webProjected.map((row) => row.map((token) => token.text).join("")),
                    `${language}: exact source text preserved`,
                ).toEqual([...lines]);
                expect(
                    new Set(webProjected.flat().map((token) => token.color)).size,
                    `${language}: produces syntax highlighting colors`,
                ).toBeGreaterThan(1);
                expect(
                    webProjected,
                    `${language}: token and color parity against Oniguruma reference`,
                ).toEqual(refProjected);
            }

            // Grammars that use ES2024 regex features must also load and tokenize without throwing under ES2018 forgiving mode.
            await webHighlighter.loadLanguage("haskell");
            const haskellResult = webHighlighter.codeToTokens("double :: Int -> Int\ndouble x = x * 2", {
                lang: "haskell",
                theme: themeName,
            });
            expect(haskellResult.tokens).toHaveLength(2);
        } finally {
            webHighlighter.dispose();
            referenceHighlighter.dispose();
        }
    });
});
