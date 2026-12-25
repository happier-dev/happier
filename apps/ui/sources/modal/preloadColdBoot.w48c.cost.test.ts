import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const UI_SOURCES = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(UI_SOURCES, '../../..');
const EXTS_WEB = ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json'];

const pkgMap = new Map<string, { dir: string; pkg: Record<string, any> }>();
function scanPkgs(dir: string): void {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (ent.name === 'node_modules') continue;
        const full = path.join(dir, ent.name);
        let isDir = false; try { isDir = fs.statSync(full).isDirectory(); } catch { continue; }
        if (!isDir) continue;
        const pj = path.join(full, 'package.json');
        if (fs.existsSync(pj)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(pj, 'utf8')) as Record<string, any>;
                if (typeof parsed.name === 'string') pkgMap.set(parsed.name, { dir: full, pkg: parsed });
            } catch {
                // ignore unreadable workspace package manifests
            }
        }
        if (ent.name === 'plugins') scanPkgs(full);
    }
}
scanPkgs(path.join(REPO_ROOT, 'packages'));

function tryResolveFile(base: string): string | null {
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
    for (const ext of EXTS_WEB) {
        const candidate = `${base}${ext}`;
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
        for (const ext of EXTS_WEB) {
            const idx = path.join(base, `index${ext}`);
            if (fs.existsSync(idx) && fs.statSync(idx).isFile()) return idx;
        }
    }
    return null;
}

function resolveExportTarget(pkgDir: string, target: unknown): string | null {
    if (!target) return null;
    if (typeof target === 'string') {
        const trimmed = target.replace(/^\.\//, '');
        const srcCandidate = trimmed.replace(/^dist\//, 'src/').replace(/\.js$/, '');
        return tryResolveFile(path.join(pkgDir, srcCandidate)) || tryResolveFile(path.join(pkgDir, trimmed));
    }
    if (typeof target === 'object') {
        const record = target as Record<string, unknown>;
        for (const key of ['happier-source', 'source', 'react-native', 'browser', 'import', 'default', 'require']) {
            if (record[key]) {
                const resolved = resolveExportTarget(pkgDir, record[key]);
                if (resolved) return resolved;
            }
        }
    }
    return null;
}

function resolveWorkspacePackage(spec: string): string | null {
    for (const [name, info] of pkgMap.entries()) {
        if (spec === name || spec.startsWith(`${name}/`)) {
            const sub = spec === name ? '.' : `./${spec.slice(name.length + 1)}`;
            const exps = info.pkg.exports as Record<string, unknown> | undefined;
            if (exps && typeof exps === 'object') {
                if (exps[sub]) {
                    const resolved = resolveExportTarget(info.dir, exps[sub]);
                    if (resolved) return resolved;
                }
                for (const [pat, val] of Object.entries(exps)) {
                    if (!pat.includes('*')) continue;
                    const [pre, suf] = pat.split('*');
                    if (sub.startsWith(pre!) && sub.endsWith(suf!)) {
                        const mid = sub.slice(pre!.length, sub.length - suf!.length);
                        if (typeof val === 'string') {
                            const resolved = resolveExportTarget(info.dir, val.replace('*', mid));
                            if (resolved) return resolved;
                        } else if (val && typeof val === 'object') {
                            const mapped: Record<string, unknown> = {};
                            for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
                                mapped[k] = typeof v === 'string' ? v.replace('*', mid) : v;
                            }
                            const resolved = resolveExportTarget(info.dir, mapped);
                            if (resolved) return resolved;
                        }
                    }
                }
            }
            if (sub === '.') {
                return tryResolveFile(path.join(info.dir, 'src/index')) || resolveExportTarget(info.dir, info.pkg.main);
            }
            return tryResolveFile(path.join(info.dir, 'src', sub.slice(2))) || tryResolveFile(path.join(info.dir, sub.slice(2)));
        }
    }
    return null;
}

const specCache = new Map<string, string[]>();
function readStaticValueImportSpecifiers(filePath: string): string[] {
    const cached = specCache.get(filePath);
    if (cached) return cached;
    const code = fs.readFileSync(filePath, 'utf8');
    const kind = filePath.endsWith('.tsx') || filePath.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, false, kind);
    const specs = new Set<string>();
    for (const stmt of sf.statements) {
        if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
            const ic = stmt.importClause;
            if (!ic) { specs.add(stmt.moduleSpecifier.text); continue; }
            if (ic.isTypeOnly) continue;
            if (ic.name) { specs.add(stmt.moduleSpecifier.text); continue; }
            const nb = ic.namedBindings;
            if (!nb) continue;
            if (ts.isNamespaceImport(nb)) { specs.add(stmt.moduleSpecifier.text); continue; }
            if (ts.isNamedImports(nb) && nb.elements.some((el) => !el.isTypeOnly)) specs.add(stmt.moduleSpecifier.text);
        } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
            if (stmt.isTypeOnly) continue;
            const ec = stmt.exportClause;
            if (!ec) { specs.add(stmt.moduleSpecifier.text); continue; }
            if (ts.isNamespaceExport(ec)) { specs.add(stmt.moduleSpecifier.text); continue; }
            if (ts.isNamedExports(ec) && ec.elements.some((el) => !el.isTypeOnly)) specs.add(stmt.moduleSpecifier.text);
        }
    }
    const out = [...specs];
    specCache.set(filePath, out);
    return out;
}

function resolveImport(fromFile: string, spec: string): string | null {
    if (spec.startsWith('@/')) return tryResolveFile(path.join(UI_SOURCES, spec.slice(2)));
    if (spec.startsWith('./') || spec.startsWith('../')) {
        const cleaned = spec.replace(/\.(js|mjs|cjs)$/, '');
        return tryResolveFile(path.resolve(path.dirname(fromFile), spec))
            || tryResolveFile(path.resolve(path.dirname(fromFile), cleaned));
    }
    if (spec.startsWith('@happier-dev/')) return resolveWorkspacePackage(spec);
    return null;
}

function walkRepoWebStaticGraph(entryRel: string): Set<string> {
    const entry = path.join(REPO_ROOT, entryRel);
    const visited = new Set<string>([entry]);
    const queue = [entry];
    while (queue.length > 0) {
        const cur = queue.shift()!;
        if (!/\.(tsx?|jsx?|mjs|cjs)$/.test(cur)) continue;
        for (const spec of readStaticValueImportSpecifiers(cur)) {
            const target = resolveImport(cur, spec);
            if (target && !visited.has(target)) {
                visited.add(target);
                queue.push(target);
            }
        }
    }
    return new Set([...visited].map((file) => path.relative(REPO_ROOT, file)));
}

describe('Web cold-boot preload chunk killer contracts: modal, AuthContext, and text (W48-C)', () => {
    it('keeps ModalProvider.tsx and ModalDialogHost.web.tsx free of eager dialog UI and popover barrel drags on web', () => {
        const modalProviderPath = path.join(REPO_ROOT, 'apps/ui/sources/modal/ModalProvider.tsx');
        const directSpecs = readStaticValueImportSpecifiers(modalProviderPath);
        expect(directSpecs).not.toContain('@/components/ui/popover');
        expect(directSpecs).toContain('@/components/ui/popover/OverlayPortal');
        expect(directSpecs).not.toContain('./components/WebAlertModal');
        expect(directSpecs).not.toContain('./components/WebPromptModal');
        expect(directSpecs).not.toContain('./components/CustomModal');

        const webHostSpecs = readStaticValueImportSpecifiers(path.join(REPO_ROOT, 'apps/ui/sources/modal/ModalDialogHost.web.tsx'));
        expect(webHostSpecs).not.toContain('./components/WebAlertModal');
        expect(webHostSpecs).not.toContain('./components/WebPromptModal');
        expect(webHostSpecs).not.toContain('./components/CustomModal');
        expect(webHostSpecs).toContain('@/components/ui/performance/retryableLazy');

        const reachable = walkRepoWebStaticGraph('apps/ui/sources/modal/index.ts');
        const forbidden = [
            'apps/ui/sources/modal/components/WebAlertModal.tsx',
            'apps/ui/sources/modal/components/WebPromptModal.tsx',
            'apps/ui/sources/modal/components/CustomModal.tsx',
            'apps/ui/sources/modal/components/BaseModal.tsx',
            'apps/ui/sources/modal/components/card/ModalCardFrame.tsx',
            'apps/ui/sources/components/ui/popover/Popover.tsx',
            'apps/ui/sources/components/plugins/surfaces/CorePluginUiPresentationScope.tsx',
            'packages/triage-protocol/src/v1/index.ts',
        ];
        expect(forbidden.filter((rel) => reachable.has(rel))).toEqual([]);
        // BEFORE: 7,523 transitive repo modules. AFTER: <= 3,550.
        expect(reachable.size).toBeLessThanOrEqual(3_550);

        const currentRouteReachable = walkRepoWebStaticGraph('apps/ui/sources/components/appShell/workspace/currentRouteLocation.tsx');
        // BEFORE: 2,819 modules (pulled triage-protocol/v1 + protocol/plugins/ui barrel). AFTER: <= 2,000.
        expect(currentRouteReachable.size).toBeLessThanOrEqual(2_000);
    });

    it('keeps AuthContext.tsx free of non-boot logout/login/exchange/cache/connectionManager static drags and narrows credentialAuthority', () => {
        const authContextPath = path.join(REPO_ROOT, 'apps/ui/sources/auth/context/AuthContext.tsx');
        const directSpecs = readStaticValueImportSpecifiers(authContextPath);
        const forbiddenDirect = [
            '@/sync/domains/plugins/availability/projection',
            '@/auth/flows/legacyHomeCredentialExchange',
            '@/sync/runtime/orchestration/concurrentSessionCache',
            '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth',
            '@/sync/domains/state/storageStore',
            '@/sync/engine/account/syncAccount',
            '@/track',
            '@/utils/system/sentry',
            '@/sync/runtime/orchestration/connectionManager',
            '@/sync/api/account/revokeCurrentHomeSignIn',
            '@/auth/flows/accountCredentialJourney',
        ];
        expect(forbiddenDirect.filter((spec) => directSpecs.includes(spec))).toEqual([]);

        const credAuthoritySpecs = readStaticValueImportSpecifiers(
            path.join(REPO_ROOT, 'apps/ui/sources/auth/context/credentialAuthority.ts'),
        );
        expect(credAuthoritySpecs).not.toContain('@happier-dev/protocol/auth/accountApiTokens');
        expect(credAuthoritySpecs).toContain('@happier-dev/protocol/auth/accountApiTokenCredentialV1');

        const credAuthorityReachable = walkRepoWebStaticGraph('apps/ui/sources/auth/context/credentialAuthority.ts');
        expect(['packages/protocol/src/auth/accountApiTokens.ts', 'packages/protocol/src/actions/actionSpecs.ts']
            .filter((rel) => credAuthorityReachable.has(rel))).toEqual([]);
        // BEFORE: 1,318 modules. AFTER: a few schemas and the Action id lists a restricted computer's scope names.
        expect(credAuthorityReachable.size).toBeLessThanOrEqual(30);

        // The English texts load with the App however many files they are split into.
        const authReachable = new Set([...walkRepoWebStaticGraph('apps/ui/sources/auth/context/AuthContext.tsx')]
            .filter((rel) => !rel.startsWith('apps/ui/sources/text/translations/')));
        // BEFORE: 7,523 transitive repo modules. AFTER: <= 2,000.
        expect(authReachable.size).toBeLessThanOrEqual(2_000);
    });

    it('keeps English boot in localeBundlesSync.ts free of non-English locale loaders and expo-asset', () => {
        const localeBundlesSyncSpecs = readStaticValueImportSpecifiers(
            path.join(REPO_ROOT, 'apps/ui/sources/text/localeBundlesSync.ts'),
        );
        expect(localeBundlesSyncSpecs).not.toContain('./localeBundleLoaders');
        const textReachable = walkRepoWebStaticGraph('apps/ui/sources/text/index.ts');
        expect(textReachable.has('apps/ui/sources/text/localeBundleLoaders.web.ts')).toBe(false);
        expect(textReachable.has('apps/ui/sources/text/localeAssets.generated.web.js')).toBe(false);
    });
});
