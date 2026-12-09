import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { OPAQUE_MODULE, UI_PACKAGE_ROOT, evaluateMetroModule, transformLikeMetro } from '@/dev/testkit/performance/metroModuleEvaluation';

const REPO_ROOT = resolve(UI_PACKAGE_ROOT, '../..');
const NATIVE_EXTS = ['.ios.tsx', '.ios.ts', '.ios.js', '.native.tsx', '.native.ts', '.native.js', '.tsx', '.ts', '.jsx', '.js', '.cjs', '.mjs', '.json'];

function indexWorkspacePackages(): Map<string, { dir: string; pkg: { name?: string; exports?: Record<string, unknown> } }> {
    const map = new Map<string, { dir: string; pkg: { name?: string; exports?: Record<string, unknown> } }>();
    const visit = (dir: string, depth: number) => {
        if (depth > 3 || !existsSync(dir)) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
            const full = join(dir, entry.name);
            const pkgPath = join(full, 'package.json');
            if (existsSync(pkgPath)) {
                try {
                    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string; exports?: Record<string, unknown> };
                    if (pkg.name?.startsWith('@happier-dev/')) {
                        map.set(pkg.name, { dir: full, pkg });
                        continue;
                    }
                } catch {
                    // ignore
                }
            }
            visit(full, depth + 1);
        }
    };
    visit(join(REPO_ROOT, 'packages'), 0);
    return map;
}

const WORKSPACE_PACKAGES = indexWorkspacePackages();

function resolveFileWithExts(base: string): string | null {
    if (existsSync(base) && statSync(base).isFile()) return base;
    if (base.endsWith('.js') || base.endsWith('.mjs')) {
        const stem = base.replace(/\.(?:m?js)$/u, '');
        for (const ext of NATIVE_EXTS) {
            if (existsSync(stem + ext) && statSync(stem + ext).isFile()) return stem + ext;
        }
    }
    for (const ext of NATIVE_EXTS) {
        if (existsSync(base + ext) && statSync(base + ext).isFile()) return base + ext;
    }
    if (existsSync(base) && statSync(base).isDirectory()) {
        for (const ext of NATIVE_EXTS) {
            const idx = join(base, `index${ext}`);
            if (existsSync(idx) && statSync(idx).isFile()) return idx;
        }
    }
    return null;
}

function resolveExportTarget(entry: unknown): string | null {
    if (typeof entry === 'string') return entry;
    if (!entry || typeof entry !== 'object') return null;
    const record = entry as Record<string, unknown>;
    return resolveExportTarget(record['react-native'] ?? record['happier-source'] ?? record.default ?? record.import ?? record.require);
}

function resolveStaticWorkspaceSpecifier(fromFile: string, spec: string): string | null {
    if (spec.startsWith('@/')) return resolveFileWithExts(join(UI_PACKAGE_ROOT, 'sources', spec.slice(2)));
    if (spec.startsWith('./') || spec.startsWith('../')) return resolveFileWithExts(resolve(dirname(fromFile), spec));
    if (spec.startsWith('@happier-dev/')) {
        const parts = spec.split('/');
        const pkgName = `${parts[0]}/${parts[1]}`;
        const subpath = parts.length > 2 ? `./${parts.slice(2).join('/')}` : '.';
        const info = WORKSPACE_PACKAGES.get(pkgName);
        if (!info) return null;
        const exp = info.pkg.exports?.[subpath];
        if (exp) {
            const target = resolveExportTarget(exp);
            if (target) {
                const resolved = resolveFileWithExts(resolve(info.dir, target));
                if (resolved) return resolved;
            }
        }
        return subpath === '.'
            ? resolveFileWithExts(join(info.dir, 'src/index'))
            : resolveFileWithExts(join(info.dir, 'src', subpath.slice(2)));
    }
    return null;
}

function extractStaticValueImports(file: string): string[] {
    if (file.endsWith('.json')) return [];
    const text = readFileSync(file, 'utf8');
    const specs: string[] = [];
    const importRe = /(?:^|[\n;])\s*(?:import|export)\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gu;
    for (const match of text.matchAll(importRe)) {
        const clause = (match[1] ?? '').trim();
        if (/^\{\s*(?:type\s+[^,}]+(?:\s*,\s*type\s+[^,}]+)*)\s*,?\s*\}$/u.test(clause)) continue;
        if (match[2]) specs.push(match[2]);
    }
    const sideEffectRe = /(?:^|[\n;])\s*import\s+['"]([^'"]+)['"]/gu;
    for (const match of text.matchAll(sideEffectRe)) {
        if (match[1]) specs.push(match[1]);
    }
    const requireRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/gu;
    for (const match of text.matchAll(requireRe)) {
        if (match[1]) specs.push(match[1]);
    }
    return specs;
}

function countStaticWorkspaceGraph(relPathFromUi: string): number {
    const entry = resolve(UI_PACKAGE_ROOT, relPathFromUi);
    const visited = new Set<string>();
    const stack = [entry];
    while (stack.length > 0) {
        const current = stack.pop()!;
        if (visited.has(current)) continue;
        visited.add(current);
        for (const spec of extractStaticValueImports(current)) {
            const target = resolveStaticWorkspaceSpecifier(current, spec);
            if (target && !visited.has(target)) stack.push(target);
        }
    }
    return visited.size;
}

function collectMetroEagerRequires(relPathFromUi: string, platform: 'ios' | 'android'): string[] {
    const file = resolve(UI_PACKAGE_ROOT, relPathFromUi);
    const code = transformLikeMetro(file, platform);
    const loaded: string[] = [];
    evaluateMetroModule(code, (specifier) => {
        loaded.push(specifier);
        if (specifier === 'react-native') {
            return {
                Platform: { OS: platform, select: (obj: Record<string, unknown>) => obj[platform] ?? obj.default },
                Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) },
                StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1, flatten: (s: unknown) => s },
                Dimensions: { get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }), addEventListener: () => ({ remove() {} }) },
                PixelRatio: { get: () => 3, getFontScale: () => 1, roundToNearestPixel: (n: number) => n },
                AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
                NativeModules: {},
                TurboModuleRegistry: { get: () => null, getEnforcing: () => OPAQUE_MODULE },
            };
        }
        return OPAQUE_MODULE;
    });
    return loaded;
}

describe('native iOS/Android cold-open entry & route module cuts (W25-C)', () => {
    it('keeps defineLiveActivityBackgroundWakeTask static graph under 10 files and avoids eager expo-notifications / expo-constants at boot', () => {
        const staticFileCount = countStaticWorkspaceGraph(
            'sources/activity/adapters/ios/backgroundWake/defineLiveActivityBackgroundWakeTask.ts',
        );
        expect(staticFileCount).toBeLessThan(10);

        const iosEager = collectMetroEagerRequires(
            'sources/activity/adapters/ios/backgroundWake/defineLiveActivityBackgroundWakeTask.ts',
            'ios',
        );
        expect(iosEager).toContain('expo-task-manager');
        expect(iosEager).not.toContain('expo-notifications');
        expect(iosEager).not.toContain('expo-constants');

        const androidEager = collectMetroEagerRequires(
            'sources/activity/adapters/ios/backgroundWake/defineLiveActivityBackgroundWakeTask.ts',
            'android',
        );
        expect(androidEager).not.toContain('expo-task-manager');
        expect(androidEager).not.toContain('expo-notifications');
        expect(androidEager).not.toContain('expo-constants');
    });

    it('keeps defineSessionChangedBackgroundWakeTask static graph under 10 files and avoids eager expo-notifications at boot', () => {
        const staticFileCount = countStaticWorkspaceGraph(
            'sources/activity/notifications/backgroundWake/defineSessionChangedBackgroundWakeTask.ts',
        );
        expect(staticFileCount).toBeLessThan(10);

        for (const platform of ['ios', 'android'] as const) {
            const eager = collectMetroEagerRequires(
                'sources/activity/notifications/backgroundWake/defineSessionChangedBackgroundWakeTask.ts',
                platform,
            );
            expect(eager).toContain('expo-task-manager');
            expect(eager).not.toContain('expo-notifications');
        }
    });

    it('keeps session/[id]/index.tsx and desktop/opening.tsx free of eager first-party requires when Expo Router builds the native route tree', () => {
        const firstParty = /^(?:@\/|\.\.?\/|@happier-dev\/)/u;
        for (const routeFile of [
            'sources/app/(app)/session/[id]/index.tsx',
            'sources/app/(app)/desktop/opening.tsx',
        ]) {
            const eager = collectMetroEagerRequires(routeFile, 'ios').filter((spec) => firstParty.test(spec));
            expect(eager, `${routeFile} eagerly evaluated first-party modules on native cold open`).toEqual([]);
        }
    });

    it('keeps app/_layout.tsx free of eager expo-font and libsodium.lib requires at native module evaluation', () => {
        const iosEager = collectMetroEagerRequires('sources/app/_layout.tsx', 'ios');
        expect(iosEager).not.toContain('expo-font');
        expect(iosEager.some((spec) => spec.includes('libsodium.lib'))).toBe(false);
    });
});
