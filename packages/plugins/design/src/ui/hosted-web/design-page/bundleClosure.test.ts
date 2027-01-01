import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = resolve(import.meta.dirname, '../../..');
const UI_ROOT = resolve(SRC_ROOT, 'ui');

function collectSourceFiles(dir: string): string[] {
    const files: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...collectSourceFiles(full));
        } else if (/\.[cm]?tsx?$/u.test(entry.name) && !entry.name.includes('.test.')) {
            files.push(full);
        }
    }
    return files;
}

function resolveRelativeSource(fromFile: string, specifier: string): string | null {
    if (!specifier.startsWith('.')) return null;
    const base = resolve(dirname(fromFile), specifier).replace(/\.[cm]?js$/u, '');
    for (const ext of ['.ts', '.tsx', '.mts', '.cts', '/index.ts', '/index.tsx']) {
        const candidate = `${base}${ext}`;
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

function extractRelativeValueSpecifiers(source: string): string[] {
    const specifiers: string[] = [];
    // Static value imports & re-exports (skip `import type` and `export type`).
    const staticPattern = /^\s*(?:import|export)\s+(?!type\b)(?:[^;'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/gmu;
    for (const match of source.matchAll(staticPattern)) {
        specifiers.push(match[1]!);
    }
    // Dynamic relative imports.
    const dynamicPattern = /\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/gu;
    for (const match of source.matchAll(dynamicPattern)) {
        specifiers.push(match[1]!);
    }
    return specifiers;
}

function isDaemonActionHandlerModule(file: string): boolean {
    const rel = relative(SRC_ROOT, file).replaceAll('\\', '/');
    return /^actions\/(?:designActions|designRepoWork|.*Actions)\.ts$/u.test(rel);
}

describe('Design UI bundle closure', () => {
    it('keeps daemon Action handler modules out of the transitive Design browser and native UI closure', () => {
        const violations: string[] = [];
        const uiFiles = collectSourceFiles(UI_ROOT);
        const edgeCache = new Map<string, string[]>();
        const neighbors = (file: string): string[] => {
            let cached = edgeCache.get(file);
            if (!cached) {
                const source = readFileSync(file, 'utf8');
                cached = extractRelativeValueSpecifiers(source)
                    .map(spec => resolveRelativeSource(file, spec))
                    .filter((resolved): resolved is string => resolved !== null && resolved.startsWith(SRC_ROOT));
                edgeCache.set(file, cached);
            }
            return cached;
        };

        for (const root of uiFiles) {
            const queue: Array<readonly [string, readonly string[]]> = [[root, [relative(SRC_ROOT, root).replaceAll('\\', '/')]]];
            const visited = new Set<string>([root]);
            while (queue.length > 0) {
                const [current, chain] = queue.shift()!;
                for (const next of neighbors(current)) {
                    const nextRel = relative(SRC_ROOT, next).replaceAll('\\', '/');
                    if (isDaemonActionHandlerModule(next)) {
                        violations.push([...chain, nextRel].join(' -> '));
                        continue;
                    }
                    if (!visited.has(next)) {
                        visited.add(next);
                        queue.push([next, [...chain, nextRel]]);
                    }
                }
            }
        }
        expect(violations).toEqual([]);
    });
});
