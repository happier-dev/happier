// @happier-test-preparation source
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const uiRoot = join(repoRoot, 'apps/ui');
const srcRoot = join(uiRoot, 'sources');

const WEB_RESOLVE_EXTS = ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json'];
const ASSET_EXT_RE = /\.(?:webp|png|jpe?g|gif|svg|ttf|otf|woff2?|mp3|wav|mp4|webm|bundle|wasm)$/i;

const workspacePkgCache = new Map();
function loadWorkspacePkg(pkgName) {
    if (workspacePkgCache.has(pkgName)) return workspacePkgCache.get(pkgName);
    const shortName = pkgName.replace(/^@happier-dev\//, '');
    for (const dir of [
        join(repoRoot, 'packages', shortName),
        join(repoRoot, 'packages', 'plugins', shortName.replace(/^plugins-/, '')),
    ]) {
        const pkgJsonPath = join(dir, 'package.json');
        if (existsSync(pkgJsonPath)) {
            const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
            if (pkg.name === pkgName) {
                const entry = { dir, pkg };
                workspacePkgCache.set(pkgName, entry);
                return entry;
            }
        }
    }
    workspacePkgCache.set(pkgName, null);
    return null;
}

function resolveFileWithExts(base) {
    if (existsSync(base) && statSync(base).isFile()) return base;
    if (base.endsWith('.js')) {
        const stem = base.slice(0, -3);
        for (const ext of ['.web.tsx', '.web.ts', '.tsx', '.ts', '.web.js', '.js']) {
            if (existsSync(stem + ext) && statSync(stem + ext).isFile()) return stem + ext;
        }
    }
    for (const ext of WEB_RESOLVE_EXTS) {
        if (existsSync(base + ext) && statSync(base + ext).isFile()) return base + ext;
    }
    if (existsSync(base) && statSync(base).isDirectory()) {
        for (const ext of WEB_RESOLVE_EXTS) {
            const idx = join(base, `index${ext}`);
            if (existsSync(idx) && statSync(idx).isFile()) return idx;
        }
    }
    return null;
}

function resolveExportTarget(dir, target) {
    if (!target) return null;
    if (typeof target === 'string') {
        const candidate = resolve(dir, target);
        const srcAlt = candidate.replace(/\/dist\//, '/src/').replace(/\.js$/, '.ts');
        if (existsSync(srcAlt) && statSync(srcAlt).isFile()) return srcAlt;
        return resolveFileWithExts(candidate);
    }
    if (typeof target === 'object') {
        for (const key of ['react-native', 'browser', 'import', 'default', 'require']) {
            if (target[key]) {
                const res = resolveExportTarget(dir, target[key]);
                if (res) return res;
            }
        }
    }
    return null;
}

function resolveWorkspaceModule(specifier) {
    const parts = specifier.split('/');
    const pkgName = specifier.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    const subpath = specifier.startsWith('@') ? parts.slice(2).join('/') : parts.slice(1).join('/');
    const ws = loadWorkspacePkg(pkgName);
    if (!ws) return null;
    const { dir, pkg } = ws;
    const exportKey = subpath ? `./${subpath}` : '.';
    if (pkg.exports && typeof pkg.exports === 'object') {
        if (pkg.exports[exportKey]) {
            const res = resolveExportTarget(dir, pkg.exports[exportKey]);
            if (res) return res;
        }
        for (const [pattern, target] of Object.entries(pkg.exports)) {
            if (pattern.includes('*')) {
                const [pre, post] = pattern.split('*');
                if (exportKey.startsWith(pre) && exportKey.endsWith(post)) {
                    const matched = exportKey.slice(pre.length, exportKey.length - post.length);
                    const subTarget = typeof target === 'string'
                        ? target.replace('*', matched)
                        : (target.import || target.default || target.require || '')?.replace?.('*', matched);
                    if (subTarget) {
                        const res = resolveExportTarget(dir, subTarget);
                        if (res) return res;
                    }
                }
            }
        }
    }
    if (!subpath) {
        return resolveExportTarget(dir, pkg.source || pkg['react-native'] || pkg.module || pkg.main || 'src/index.ts');
    }
    return resolveFileWithExts(join(dir, 'src', subpath)) || resolveFileWithExts(join(dir, subpath));
}

function extractStaticModuleSpecifiers(filePath) {
    if (filePath.endsWith('.json')) return [];
    const text = readFileSync(filePath, 'utf8');
    const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false);
    const specs = [];
    function visit(node) {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            if (!node.importClause?.isTypeOnly) {
                const nb = node.importClause?.namedBindings;
                if (!node.importClause || node.importClause.name || (nb && ts.isNamespaceImport(nb))) {
                    specs.push(node.moduleSpecifier.text);
                } else if (nb && ts.isNamedImports(nb) && nb.elements.some((el) => !el.isTypeOnly)) {
                    specs.push(node.moduleSpecifier.text);
                }
            }
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
            if (!node.isTypeOnly) {
                const ec = node.exportClause;
                if (!ec || ts.isNamespaceExport(ec) || (ts.isNamedExports(ec) && ec.elements.some((el) => !el.isTypeOnly))) {
                    specs.push(node.moduleSpecifier.text);
                }
            }
        } else if (
            ts.isCallExpression(node)
            && ts.isIdentifier(node.expression)
            && node.expression.text === 'require'
            && node.arguments.length === 1
            && ts.isStringLiteral(node.arguments[0])
        ) {
            specs.push(node.arguments[0].text);
        }
        ts.forEachChild(node, visit);
    }
    visit(sf);
    return specs;
}

let cachedGraph = null;
function collectProdColdBootStaticGraph() {
    if (cachedGraph) return cachedGraph;
    const seeds = [
        join(uiRoot, 'index.ts'),
        join(srcRoot, 'app/_layout.tsx'),
        join(srcRoot, 'app/(app)/_layout.tsx'),
        join(srcRoot, 'app/(app)/index.tsx'),
    ].filter((file) => existsSync(file));

    const parent = new Map();
    const externalImporters = new Map();
    for (const seed of seeds) parent.set(seed, null);
    const queue = [...seeds];

    for (let i = 0; i < queue.length; i += 1) {
        const current = queue[i];
        // Dev-only Tauri MCP bridge and demo-only boot are eliminated by Metro prod DCE.
        if (current.endsWith('installTauriMcpWebviewDriverScripts.ts')) continue;
        if (current.endsWith('demoMode/runtime/demoBoot.ts')) continue;
        if (ASSET_EXT_RE.test(current)) continue;
        let specs;
        try {
            specs = extractStaticModuleSpecifiers(current);
        } catch {
            continue;
        }
        for (const spec of specs) {
            if (spec.includes('installTauriMcpWebviewDriverScripts') || spec.includes('demoMode/runtime/demoBoot')) continue;
            let resolved = null;
            if (spec.startsWith('@/')) resolved = resolveFileWithExts(join(srcRoot, spec.slice(2)));
            else if (spec.startsWith('.')) resolved = resolveFileWithExts(resolve(dirname(current), spec));
            else if (spec.startsWith('@happier-dev/')) resolved = resolveWorkspaceModule(spec);
            else {
                if (!externalImporters.has(spec)) externalImporters.set(spec, []);
                externalImporters.get(spec).push(current);
                continue;
            }
            if (!resolved || ASSET_EXT_RE.test(resolved)) continue;
            if (!parent.has(resolved)) {
                parent.set(resolved, current);
                queue.push(resolved);
            }
        }
    }

    const formatChain = (target) => {
        if (!parent.has(target)) return null;
        const chain = [];
        let cursor = target;
        while (cursor) {
            chain.push(relative(repoRoot, cursor));
            cursor = parent.get(cursor);
        }
        return chain.reverse().join(' -> ');
    };

    cachedGraph = { reachable: parent, externalImporters, formatChain };
    return cachedGraph;
}

test('bundledPluginTranslationKeys.generated.ts is not statically reachable at runtime from cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    const target = join(srcRoot, 'text/bundledPluginTranslationKeys.generated.ts');
    const chain = formatChain(target);
    assert.equal(
        chain,
        null,
        `bundledPluginTranslationKeys.generated.ts must stay off the runtime cold-boot graph; reached via:\n${chain}`,
    );
});

test('AppShellColumn secondary rail destinations and fuse.js stay off cold-boot entry', () => {
    const { externalImporters, formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/reviews/ReviewsListHost.tsx',
        'components/settings/shell/SettingsSidebar.tsx',
        'components/workflows/column/WorkflowsColumn.tsx',
        'components/boards/BoardsColumn.tsx',
        'components/projects/ProjectsColumn.tsx',
        'components/machines/collection/MachinesColumn.tsx',
        'components/projects/deployments/ServicesColumn.tsx',
        'components/discussions/DiscussionsColumn.tsx',
        'components/settings/plugins/PluginsNavigationColumn.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(
            chain,
            null,
            `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`,
        );
    }

    const fuseImporters = externalImporters.get('fuse.js') ?? [];
    assert.deepEqual(
        fuseImporters.map((importer) => formatChain(importer)),
        [],
        'fuse.js must stay off the static cold-boot entry graph',
    );
});

test('the Local Models shelf and its non-English copy stay off the cold web entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    for (const target of [
        'components/settings/localModels/LocalModelsSettingsView.tsx',
        'components/settings/localModels/buildLocalModelRows.ts',
        'text/translations/localModelsTranslations.ts',
    ]) {
        assert.equal(formatChain(join(srcRoot, target)), null, target);
    }
});

test('useApprovalReview.tsx stays off cold-boot entry via lazy ApprovalReviewModal', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    const target = join(srcRoot, 'components/approvals/useApprovalReview.tsx');
    const chain = formatChain(target);
    assert.equal(
        chain,
        null,
        `useApprovalReview.tsx must stay off the static cold-boot entry graph; reached via:\n${chain}`,
    );
});

test('ToolInlineBody.tsx and tool renderer _registry.tsx stay off cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/tools/shell/views/ToolInlineBody.tsx',
        'components/tools/renderers/core/_registry.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(
            chain,
            null,
            `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`,
        );
    }
});

test('heavy builtin widget bodies (MachineWidgetBody, UsageWidgetBody, ProjectBuiltinWidgetBody, ServiceCheckWidget) stay off cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/machines/widgets/MachineWidgetBody.tsx',
        'components/settings/usage/widgets/UsageWidgetBodyHost.tsx',
        'components/projects/widgets/ProjectBuiltinWidgetBodyHost.tsx',
        'components/projects/deployments/ServiceCheckWidget.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(
            chain,
            null,
            `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`,
        );
    }
});

test('usageQueryProjection.ts and 643 KiB usageModelPriceSnapshot.json stay off cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    for (const absTarget of [
        join(srcRoot, 'sync/api/account/usageQueryProjection.ts'),
        join(repoRoot, 'packages/protocol/src/usage/usageModelPriceCatalog.ts'),
        join(repoRoot, 'packages/protocol/src/usage/usageModelPriceSnapshot.json'),
    ]) {
        const chain = formatChain(absTarget);
        assert.equal(
            chain,
            null,
            `${relative(repoRoot, absTarget)} must stay off the static cold-boot entry graph; reached via:\n${chain}`,
        );
    }
});

test('HubSetupSection expandable setup panels (AddMachinePanel, ConnectComputerPanel, HomePairingPanel) stay off cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/hub/setup/AddMachinePanel.tsx',
        'components/hub/setup/ConnectComputerPanel.tsx',
        'components/auth/pairing/HomePairingPanel.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(
            chain,
            null,
            `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`,
        );
    }
});
