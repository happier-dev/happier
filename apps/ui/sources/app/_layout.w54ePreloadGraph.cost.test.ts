import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const UI_ROOT = path.resolve(__dirname, '../..');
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

describe('W54-E root layout secondary preload graph cost contract', () => {
    it('keeps non-first-paint bootstrap, embed, mobile bottom chrome, bots popover, and CodeBlockView.web detached from root layouts', () => {
        const rootImports = new Set(readStaticImports('sources/app/_layout.tsx'));
        expect(rootImports.has('sources/components/personalHome/bootstrap/index.ts')).toBe(false);
        expect(rootImports.has('sources/embed/runtime/EmbedSessionRuntimeProvider.tsx')).toBe(false);
        expect(rootImports.has('sources/embed/bridge/EmbedBridgeRuntime.tsx')).toBe(false);
        expect(rootImports.has('sources/components/sessions/new/components/NewSessionDockedHost.tsx')).toBe(false);
        expect(rootImports.has('sources/theme/ThemeTryBarHost.tsx')).toBe(false);
        expect(rootImports.has('sources/components/web/FaviconPermissionIndicator.tsx')).toBe(false);
        expect(rootImports.has('sources/track/settingsAnalytics/SettingsAnalyticsRuntime.tsx')).toBe(false);
        expect(rootImports.has('sources/activity/notifications/configureNotificationCategories.ts')).toBe(false);
        expect(rootImports.has('sources/activity/notifications/resolveForegroundNotificationBehavior.ts')).toBe(false);
        expect(rootImports.has('sources/components/organizationPolicy/OrganizationPolicyFieldNotice.tsx')).toBe(false);

        const reachable = walkReachable([
            'sources/app/_layout.tsx',
            'sources/app/(app)/_layout.tsx',
        ]);
        expect(reachable.has('sources/components/ui/code/blocks/CodeBlockView.web.tsx')).toBe(false);
        expect(reachable.has('sources/components/ssh/SshHostKeyTrustSheet.tsx')).toBe(false);
        // Shell defers MobileBottomChromePortal while publishing the cold 390px frame-1 reservation via DeferredMobileBottomChromeShellPortal.
        const appLayoutDirectImports = new Set(readStaticImports('sources/app/(app)/_layout.tsx'));
        expect(appLayoutDirectImports.has('sources/components/navigation/mobile/chrome/MobileBottomChromePortal.tsx')).toBe(false);
        const sidebarDirectImports = new Set(readStaticImports('sources/components/navigation/shell/SidebarNavigator.tsx'));
        expect(sidebarDirectImports.has('sources/components/navigation/mobile/chrome/MobileBottomChromePortal.tsx')).toBe(false);
        expect(reachable.has('sources/components/navigation/mobile/chrome/MobileBottomChromePortal.tsx')).toBe(false);
        expect(reachable.has('sources/components/sessions/bots/BotsPopoverContent.tsx')).toBe(false);
        expect(reachable.has('PKG:@happier-dev/protocol/embed')).toBe(false);
    });
});
