import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const UI_ROOT = path.resolve(__dirname, '../../../..');
const UI_SRC = path.resolve(UI_ROOT, 'sources');
const EXTS = [
    '.web.tsx', '.web.ts', '.tsx', '.ts', '.web.jsx', '.web.js', '.jsx', '.js',
    '/index.web.tsx', '/index.web.ts', '/index.tsx', '/index.ts', '/index.js',
];

function resolveImport(fromFile: string, spec: string): string | null {
    if (!spec.startsWith('@/') && !spec.startsWith('.')) return `PKG:${spec}`;
    const base = spec.startsWith('@/')
        ? path.join(UI_SRC, spec.slice(2))
        : path.resolve(path.dirname(fromFile), spec);
    for (const candidate of [base, ...EXTS.map((ext) => `${base}${ext}`)]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return path.relative(UI_ROOT, candidate).replace(/\\/g, '/');
        }
    }
    return null;
}

function readStaticImports(relFile: string): string[] {
    const abs = path.join(UI_ROOT, relFile);
    let src = fs.readFileSync(abs, 'utf8');
    src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const out = new Set<string>();
    const re = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\bfrom\s+)?["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(src)) !== null) {
        const stmt = match[0];
        const brace = stmt.match(/\{([\s\S]*?)\}/);
        if (brace && !/import\s+[A-Za-z_$*]/.test(stmt) && !/export\s+\*/.test(stmt)) {
            const items = brace[1]!.split(',').map((item) => item.trim()).filter(Boolean);
            if (items.length > 0 && items.every((item) => item.startsWith('type '))) continue;
        }
        const resolved = resolveImport(abs, match[1]!);
        if (resolved) out.add(resolved);
    }
    return [...out];
}

function walkReachable(roots: readonly string[]): Set<string> {
    const visited = new Set<string>(roots);
    const queue = [...roots];
    for (let i = 0; i < queue.length; i += 1) {
        const cur = queue[i]!;
        if (cur.startsWith('PKG:')) continue;
        for (const next of readStaticImports(cur)) {
            if (!visited.has(next)) {
                visited.add(next);
                queue.push(next);
            }
        }
    }
    return visited;
}

describe('B4: SidebarNavigator detaches MobileBottomChromePortal from static preload graph', () => {
    it('excludes MobileBottomChromePortal, MobileBottomChromeHost, SystemMobileBottomChrome, and VoicePresenceAppShellMount from SidebarNavigator and root layouts', () => {
        const sidebarGraph = walkReachable(['sources/components/navigation/shell/SidebarNavigator.tsx']);
        const rootGraph = walkReachable([
            'sources/app/_layout.tsx',
            'sources/app/(app)/_layout.tsx',
        ]);

        const forbidden = [
            'sources/components/navigation/mobile/chrome/MobileBottomChromePortal.tsx',
            'sources/components/navigation/mobile/chrome/MobileBottomChromeHost.tsx',
            'sources/components/navigation/mobile/chrome/SystemMobileBottomChrome.tsx',
            'sources/components/voice/presence/VoicePresenceAppShellMount.tsx',
        ];
        for (const rel of forbidden) {
            expect(sidebarGraph.has(rel), `SidebarNavigator should not statically reach ${rel}`).toBe(false);
            expect(rootGraph.has(rel), `Root layouts should not statically reach ${rel}`).toBe(false);
        }
    });
});
