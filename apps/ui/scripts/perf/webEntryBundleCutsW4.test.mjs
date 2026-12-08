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
                const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
                if (!externalImporters.has(pkgName)) externalImporters.set(pkgName, []);
                externalImporters.get(pkgName).push(current);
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

test('W4-C1: MCPToolView.tsx and MachineResourcesToolBody.tsx stay off cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/tools/renderers/system/MCPToolView.tsx',
        'components/tools/renderers/system/MachineResourcesToolBody.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(chain, null, `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`);
    }
});

test('W4-C2: SessionAuthoringControls, SessionPlacementChips, TriggerPopover, ApprovalReviewFacts, FileViewerBody, and seti file icons stay off cold-boot entry', () => {
    const { externalImporters, formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/sessions/authoring/controls/SessionAuthoringControls.tsx',
        'components/sessions/new/placement/SessionPlacementChips.tsx',
        'components/workflows/triggers/TriggerPopover.tsx',
        'components/approvals/ApprovalReviewFacts.tsx',
        'components/approvals/ActionConfirmationReview.tsx',
        'components/workspaces/files/file/FileViewerBody.tsx',
        'components/ui/media/FileIcon.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(chain, null, `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`);
    }
    const setiImporters = externalImporters.get('@peoplesgrocers/seti-ui-file-icons') ?? [];
    assert.deepEqual(
        setiImporters.map((importer) => formatChain(importer)),
        [],
        '@peoplesgrocers/seti-ui-file-icons must stay off the static cold-boot entry graph',
    );
});

test('W4-C3: StoryDeckVideoCard, SessionMediaVideoPreview, and expo-video stay off cold-boot entry', () => {
    const { externalImporters, formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/ui/storyDeck/StoryDeckVideoCard.tsx',
        'components/sessions/media/SessionMediaVideoPreview.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(chain, null, `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`);
    }
    const videoImporters = externalImporters.get('expo-video') ?? [];
    assert.deepEqual(
        videoImporters.map((importer) => formatChain(importer)),
        [],
        'expo-video must stay off the static cold-boot entry graph',
    );
});

test('W4-C4: PluginHostedWebFrame.web.tsx and HostedPluginTarget.web.tsx stay off cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/plugins/hostedWeb/PluginHostedWebFrame.web.tsx',
        'components/browser/adapters/HostedPluginTarget.web.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(chain, null, `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`);
    }
});

test('W4-C5: QrCodeScannerView, expo-camera, UpdatesContent, and nativeRemoteSshBootstrap stay off cold-boot entry', () => {
    const { externalImporters, formatChain } = collectProdColdBootStaticGraph();
    for (const absTarget of [
        join(srcRoot, 'components/qr/QrCodeScannerView.tsx'),
        join(srcRoot, 'components/updates/UpdatesContent.tsx'),
        join(repoRoot, 'packages/cli-common/src/systemTasks/nativeRemoteSshBootstrap.ts'),
    ]) {
        const chain = formatChain(absTarget);
        assert.equal(chain, null, `${relative(repoRoot, absTarget)} must stay off the static cold-boot entry graph; reached via:\n${chain}`);
    }
    const cameraImporters = externalImporters.get('expo-camera') ?? [];
    assert.deepEqual(
        cameraImporters.map((importer) => formatChain(importer)),
        [],
        'expo-camera must stay off the static cold-boot entry graph',
    );
});

test('W4-C6: localVoiceEngine, localVoiceTtsController, DaemonVoiceInferenceClient, and expo-speech stay off cold-boot entry', () => {
    const { externalImporters, formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'voice/local/localVoiceEngine.ts',
        'voice/backends/tts/localVoiceTtsController.ts',
        'voice/runtime/daemonInference/DaemonVoiceInferenceClient.ts',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(chain, null, `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`);
    }
    const speechImporters = externalImporters.get('expo-speech') ?? [];
    assert.deepEqual(
        speechImporters.map((importer) => formatChain(importer)),
        [],
        'expo-speech must stay off the static cold-boot entry graph',
    );
});

test('W4-C7: MarkdownView and react-native-enriched-markdown stay off cold-boot entry', () => {
    const { externalImporters, formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/markdown/MarkdownView.tsx',
        'components/markdown/enriched/EnrichedMarkdownTextAdapter.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(chain, null, `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`);
    }
    const mdImporters = externalImporters.get('react-native-enriched-markdown') ?? [];
    assert.deepEqual(
        mdImporters.map((importer) => formatChain(importer)),
        [],
        'react-native-enriched-markdown must stay off the static cold-boot entry graph',
    );
});

test('W4-C8: useInboxSessionHandoff and runSessionHandoffPickerFlow stay off cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'hooks/inbox/useInboxSessionHandoff.ts',
        'sync/domains/sessionHandoff/runSessionHandoffPickerFlow.ts',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(chain, null, `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`);
    }
});

test('W4-C9: agentAddModalConfig.tsx stays off cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    const chain = formatChain(join(srcRoot, 'components/settings/agents/add/agentAddModalConfig.tsx'));
    assert.equal(chain, null, `agentAddModalConfig.tsx must stay off the static cold-boot entry graph; reached via:\n${chain}`);
});

test('W4-C10: PluginSurfaceHost.tsx stays off cold-boot entry via lazy surface host wrappers', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    const chain = formatChain(join(srcRoot, 'components/plugins/surfaces/PluginSurfaceHost.tsx'));
    assert.equal(chain, null, `PluginSurfaceHost.tsx must stay off the static cold-boot entry graph; reached via:\n${chain}`);
});

test('W4-C11: NewSessionMachineSelectionContent, AgentSetupForm, and AgentSignInTerminal stay off cold-boot entry', () => {
    const { formatChain } = collectProdColdBootStaticGraph();
    for (const relTarget of [
        'components/sessions/new/components/NewSessionMachineSelectionContent.tsx',
        'components/machines/agents/AgentSetupForm.tsx',
        'components/machines/agents/AgentSignInTerminalSheet.tsx',
        'components/machines/agents/AgentSignInTerminal.tsx',
    ]) {
        const chain = formatChain(join(srcRoot, relTarget));
        assert.equal(chain, null, `${relTarget} must stay off the static cold-boot entry graph; reached via:\n${chain}`);
    }
});
