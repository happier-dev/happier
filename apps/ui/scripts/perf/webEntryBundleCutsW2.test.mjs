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

const WEB_RESOLVE_EXTS = ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs'];

function resolveLocalModule(fromFile, specifier) {
    let base;
    if (specifier.startsWith('@/')) base = join(srcRoot, specifier.slice(2));
    else if (specifier.startsWith('.')) base = resolve(dirname(fromFile), specifier);
    else return null;

    if (existsSync(base) && statSync(base).isFile()) return base;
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

const STATIC_IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
const STATIC_REQUIRE_RE = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g;

function extractStaticModuleSpecifiers(file) {
    const text = readFileSync(file, 'utf8');
    const deps = [];
    for (const match of text.matchAll(STATIC_IMPORT_RE)) deps.push(match[1]);
    for (const match of text.matchAll(STATIC_REQUIRE_RE)) deps.push(match[1]);
    return deps;
}

function collectColdBootStaticGraph() {
    const seeds = [
        join(uiRoot, 'index.ts'),
        join(srcRoot, 'app/_layout.tsx'),
        join(srcRoot, 'app/(app)/_layout.tsx'),
        join(srcRoot, 'app/(app)/index.tsx'),
    ].filter((file) => existsSync(file));

    const parent = new Map();
    for (const seed of seeds) parent.set(seed, null);
    const queue = [...seeds];

    for (let i = 0; i < queue.length; i += 1) {
        const current = queue[i];
        // Dev-only Tauri MCP bridge is eliminated by Metro prod DCE (guarded by webEntryBundleCuts.test.mjs).
        if (current.endsWith('installTauriMcpWebviewDriverScripts.ts')) continue;
        let specs;
        try {
            specs = extractStaticModuleSpecifiers(current);
        } catch {
            continue;
        }
        for (const spec of specs) {
            const resolved = resolveLocalModule(current, spec);
            if (!resolved) continue;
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

    return { reachable: parent, formatChain };
}

function collectDirectStaticImportSpecs(filePath) {
    const text = readFileSync(filePath, 'utf8');
    const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true);
    const specs = [];
    for (const stmt of sf.statements) {
        if (
            ts.isImportDeclaration(stmt)
            && ts.isStringLiteral(stmt.moduleSpecifier)
            && !stmt.importClause?.isTypeOnly
        ) {
            specs.push(stmt.moduleSpecifier.text);
        }
        if (
            ts.isExportDeclaration(stmt)
            && stmt.moduleSpecifier
            && ts.isStringLiteral(stmt.moduleSpecifier)
            && !stmt.isTypeOnly
        ) {
            specs.push(stmt.moduleSpecifier.text);
        }
    }
    return specs;
}

test('defaultActionExecutor.ts is not statically reachable from Web/Tauri cold-boot entry', () => {
    const { formatChain } = collectColdBootStaticGraph();
    const target = join(srcRoot, 'sync/ops/actions/defaultActionExecutor.ts');
    const chain = formatChain(target);
    assert.equal(
        chain,
        null,
        `defaultActionExecutor.ts must stay off the static cold-boot entry graph; reached via:\n${chain}`,
    );
});

test('pluginUiPrivatePresentationHost.tsx lazy-loads heavy sub-renderers and keeps them off cold-boot entry', () => {
    const hostPath = join(srcRoot, 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx');
    const hostSpecs = collectDirectStaticImportSpecs(hostPath);
    const forbiddenHostFragments = [
        'SubjectTriggersSection',
        'CodeEditor',
        'PluginConnectedAccountPurposeTargetChooser',
        'PluginAutomationSubjectPicker',
        'WorktreeServiceStart',
        'ReviewRunnerPickerPresentation',
    ];
    const hostOffenders = hostSpecs.filter((spec) =>
        forbiddenHostFragments.some((fragment) => spec.includes(fragment)));
    assert.deepEqual(
        hostOffenders,
        [],
        `pluginUiPrivatePresentationHost.tsx must lazy-load heavy sub-renderers:\n${hostOffenders.join('\n')}`,
    );

    const { formatChain } = collectColdBootStaticGraph();
    for (const relTarget of [
        'components/workflows/triggers/SubjectTriggersSection.tsx',
        'components/ui/code/editor/surfaces/MonacoEditorSurface.web.tsx',
        'components/sharing/tasks/TaskShareSheet.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(
            chain,
            null,
            `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`,
        );
    }
});

test('MultiTextInput.web.tsx, composerEditorController.web.ts, and AgentInput.tsx stay off cold-boot entry', () => {
    const { formatChain } = collectColdBootStaticGraph();
    for (const relTarget of [
        'components/ui/forms/MultiTextInput.web.tsx',
        'components/ui/forms/composerEditor/composerEditorController.web.ts',
        'components/sessions/agentInput/AgentInput.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(
            chain,
            null,
            `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`,
        );
    }
});
