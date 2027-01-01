import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ENTRY_DIR = path.dirname(fileURLToPath(import.meta.url)), SRC = path.dirname(ENTRY_DIR);
const isFile = (file: string) => { try { return statSync(file).isFile(); } catch { return false; } };

/** Every file of ours that `file` loads before a page can start: what it imports by name, not what it fetches later with import(). */
function staticGraph(file: string, seen = new Map<string, string>(), from = ''): Map<string, string> {
    if (seen.has(file)) return seen;
    seen.set(file, from);
    if (!/\.(tsx?|js)$/.test(file)) return seen;
    const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, spec] of code.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^;'"]*?from\s+)?['"](\.[^'"]+)['"]/gm)) {
        const base = path.resolve(path.dirname(file), spec!);
        const target = ['', '.tsx', '.ts', '.js', '/index.tsx', '/index.ts'].map((end) => base + end).find(isFile);
        if (target) staticGraph(target, seen, path.relative(SRC, file));
    }
    return seen;
}

describe('what every page downloads', () => {
    it('leaves out the copy of other pages', () => {
        const graph = staticGraph(path.join(ENTRY_DIR, '_mount.tsx')), files = [...graph].map(([file, from]) => `${path.relative(SRC, file)} (from ${from})`);
        expect(files.length).toBeGreaterThan(20); // the walk really followed the imports
        // Links and counts that every page needs are fine. A page's prose is not: i18n/siteData alone brings all of it, about 75 KB gzipped.
        expect(files.filter((f) => /^i18n\/siteData\b|^data\/(?!downloads\.ts|community\.ts)/.test(f))).toEqual([]);
    });
});
