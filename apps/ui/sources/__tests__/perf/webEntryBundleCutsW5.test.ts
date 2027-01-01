import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '../../../../..');
const uiRoot = join(repoRoot, 'apps/ui');
const srcRoot = join(uiRoot, 'sources');

const WEB_RESOLVE_EXTS = ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json'];
const ASSET_EXT_RE = /\.(?:webp|png|jpe?g|gif|svg|ttf|otf|woff2?|mp3|wav|mp4|webm|bundle|wasm)$/i;

type WorkspacePkgEntry = Readonly<{ dir: string; pkg: Record<string, unknown> }> | null;
const workspacePkgCache = new Map<string, WorkspacePkgEntry>();

function loadWorkspacePkg(pkgName: string): WorkspacePkgEntry {
    if (workspacePkgCache.has(pkgName)) return workspacePkgCache.get(pkgName) ?? null;
    const shortName = pkgName.replace(/^@happier-dev\//, '');
    for (const dir of [
        join(repoRoot, 'packages', shortName),
        join(repoRoot, 'packages', 'plugins', shortName.replace(/^plugins-/, '')),
    ]) {
        const pkgJsonPath = join(dir, 'package.json');
        if (existsSync(pkgJsonPath)) {
            const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as Record<string, unknown>;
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

function resolveFileWithExts(base: string): string | null {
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

function resolveExportTarget(dir: string, target: unknown): string | null {
    if (!target) return null;
    if (typeof target === 'string') {
        const candidate = resolve(dir, target);
        const srcAlt = candidate.replace(/\/dist\//, '/src/').replace(/\.js$/, '.ts');
        if (existsSync(srcAlt) && statSync(srcAlt).isFile()) return srcAlt;
        return resolveFileWithExts(candidate);
    }
    if (typeof target === 'object') {
        const obj = target as Record<string, unknown>;
        for (const key of ['happier-source', 'react-native', 'browser', 'import', 'default', 'require']) {
            if (obj[key]) {
                const res = resolveExportTarget(dir, obj[key]);
                if (res) return res;
            }
        }
    }
    return null;
}

function resolveWorkspaceModule(specifier: string): string | null {
    const parts = specifier.split('/');
    const pkgName = specifier.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    const subpath = specifier.startsWith('@') ? parts.slice(2).join('/') : parts.slice(1).join('/');
    const ws = loadWorkspacePkg(pkgName);
    if (!ws) return null;
    const { dir, pkg } = ws;
    const exportKey = subpath ? `./${subpath}` : '.';
    if (pkg.exports && typeof pkg.exports === 'object') {
        const exportsMap = pkg.exports as Record<string, unknown>;
        if (exportsMap[exportKey]) {
            const res = resolveExportTarget(dir, exportsMap[exportKey]);
            if (res) return res;
        }
        for (const [pattern, target] of Object.entries(exportsMap)) {
            if (pattern.includes('*')) {
                const [pre, post] = pattern.split('*');
                if (exportKey.startsWith(pre) && exportKey.endsWith(post)) {
                    const matched = exportKey.slice(pre.length, exportKey.length - post.length);
                    let subTarget: string | null = null;
                    if (typeof target === 'string') {
                        subTarget = target.replace('*', matched);
                    } else if (target && typeof target === 'object') {
                        const tObj = target as Record<string, unknown>;
                        const candidate = tObj['happier-source'] ?? tObj.import ?? tObj.default ?? tObj.require;
                        if (typeof candidate === 'string') subTarget = candidate.replace('*', matched);
                    }
                    if (subTarget) {
                        const res = resolveExportTarget(dir, subTarget);
                        if (res) return res;
                    }
                }
            }
        }
    }
    if (!subpath) {
        return resolveExportTarget(dir, pkg.source ?? pkg['react-native'] ?? pkg.module ?? pkg.main ?? 'src/index.ts');
    }
    return resolveFileWithExts(join(dir, 'src', subpath)) ?? resolveFileWithExts(join(dir, subpath));
}

function extractStaticModuleSpecifiers(filePath: string): string[] {
    if (filePath.endsWith('.json')) return [];
    const text = readFileSync(filePath, 'utf8');
    const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false);
    const specs: string[] = [];
    function visit(node: ts.Node) {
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

type ColdBootGraph = Readonly<{
    reachable: ReadonlyMap<string, string | null>;
    externalImporters: ReadonlyMap<string, readonly string[]>;
    formatChain: (absTarget: string) => string | null;
}>;

let cachedGraph: ColdBootGraph | null = null;

function collectProdColdBootStaticGraph(): ColdBootGraph {
    const seeds = [
        join(uiRoot, 'index.ts'),
        join(srcRoot, 'app/_layout.tsx'),
        join(srcRoot, 'app/(app)/_layout.tsx'),
        join(srcRoot, 'app/(app)/index.tsx'),
    ].filter((file) => existsSync(file));

    cachedGraph ??= collectStaticGraph(seeds);
    return cachedGraph;
}

function collectStaticGraph(seeds: readonly string[]): ColdBootGraph {
    const parent = new Map<string, string | null>();
    const externalImporters = new Map<string, string[]>();
    for (const seed of seeds) parent.set(seed, null);
    const queue = [...seeds];

    for (let i = 0; i < queue.length; i += 1) {
        const current = queue[i]!;
        if (current.endsWith('installTauriMcpWebviewDriverScripts.ts')) continue;
        if (current.endsWith('demoMode/runtime/demoBoot.ts')) continue;
        if (ASSET_EXT_RE.test(current)) continue;
        let specs: string[];
        try {
            specs = extractStaticModuleSpecifiers(current);
        } catch {
            continue;
        }
        for (const spec of specs) {
            if (spec.includes('installTauriMcpWebviewDriverScripts') || spec.includes('demoMode/runtime/demoBoot')) continue;
            let resolved: string | null = null;
            if (spec.startsWith('@/')) resolved = resolveFileWithExts(join(srcRoot, spec.slice(2)));
            else if (spec.startsWith('.')) resolved = resolveFileWithExts(resolve(dirname(current), spec));
            else if (spec.startsWith('@happier-dev/')) resolved = resolveWorkspaceModule(spec);
            else {
                const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!;
                const list = externalImporters.get(pkgName) ?? [];
                list.push(current);
                externalImporters.set(pkgName, list);
                continue;
            }
            if (!resolved || ASSET_EXT_RE.test(resolved)) continue;
            if (!parent.has(resolved)) {
                parent.set(resolved, current);
                queue.push(resolved);
            }
        }
    }

    const formatChain = (target: string): string | null => {
        if (!parent.has(target)) return null;
        const chain: string[] = [];
        let cursor: string | null = target;
        while (cursor) {
            chain.push(relative(repoRoot, cursor));
            cursor = parent.get(cursor) ?? null;
        }
        return chain.reverse().join(' -> ');
    };

    return { reachable: parent, externalImporters, formatChain };
}

describe('W5 cold-boot entry bundle cuts (static import graph contracts)', () => {
    it('W5-C1: Voice runtime (VoiceSessionRuntime, bundledConversationRuntimeHost, externalVoiceProviderActivation) and expo-audio stay off cold-boot entry', () => {
        const { externalImporters, formatChain } = collectProdColdBootStaticGraph();
        for (const relTarget of [
            'voice/session/VoiceSessionRuntime.tsx',
            'voice/registry/bundledConversationRuntimeHost.ts',
            'voice/registry/externalVoiceProviderActivation.ts',
            'voice/runtime/voiceAudioMode.ts',
            'voice/runtime/mic/createExpoAudioRecorder.ts',
        ]) {
            expect(formatChain(join(srcRoot, relTarget)), `${relTarget} must stay off cold-boot entry`).toBeNull();
        }
        const expoAudioImporters = externalImporters.get('expo-audio') ?? [];
        expect(
            expoAudioImporters.map((imp) => formatChain(imp)),
            'expo-audio must stay off the static cold-boot entry graph',
        ).toEqual([]);
    });

    it('W5-C2: Homes journey setup forms and sheets (HomeAddForm, ReconcileHomesSheet, UseServiceAsHomeSheet) stay off cold-boot entry', () => {
        const { formatChain } = collectProdColdBootStaticGraph();
        for (const relTarget of [
            'components/homes/add/HomeAddForm.tsx',
            'components/homes/journeys/reconcile/ReconcileHomesSheet.tsx',
            'components/homes/journeys/serviceHome/UseServiceAsHomeSheet.tsx',
            'components/navigation/accountEntry/useAccountEntryFlow.tsx',
        ]) {
            expect(formatChain(join(srcRoot, relTarget)), `${relTarget} must stay off cold-boot entry`).toBeNull();
        }
    });

    it('W5-C3: PinnedBoardNeedsYouCount and useBoardContent stay off cold-boot entry', () => {
        const { formatChain } = collectProdColdBootStaticGraph();
        for (const relTarget of [
            'components/boards/PinnedBoardNeedsYouCount.tsx',
            'components/boards/model/useBoardContent.ts',
        ]) {
            expect(formatChain(join(srcRoot, relTarget)), `${relTarget} must stay off cold-boot entry`).toBeNull();
        }
    });

    it('W5-C4: connectedAccountActionServicesImpl and cli-common connectedAccounts authenticationAttemptOwner stay off cold-boot entry', () => {
        const { formatChain } = collectProdColdBootStaticGraph();
        expect(
            formatChain(join(srcRoot, 'sync/ops/connectedAccounts/connectedAccountActionServicesImpl.ts')),
            'connectedAccountActionServicesImpl.ts must stay off cold-boot entry',
        ).toBeNull();
        expect(
            formatChain(join(repoRoot, 'packages/cli-common/src/connectedAccounts/authenticationAttemptOwner.ts')),
            'packages/cli-common/src/connectedAccounts/authenticationAttemptOwner.ts must stay off cold-boot entry',
        ).toBeNull();
    });

    it('W5-C4: synchronous OAuth callback capture stays off Broker operations', () => {
        const { formatChain } = collectStaticGraph([
            join(srcRoot, 'sync/ops/connectedAccounts/connectedAccountOAuthCallbackUrl.ts'),
        ]);
        expect(
            formatChain(join(repoRoot, 'packages/protocol/src/broker/brokerOAuthV1.ts')),
            'Pre-Router callback capture must stay independent of Broker operation schemas',
        ).toBeNull();
    });

    it('W5-C5: PreAuthOnboardingWizardEntry and E2eePasswordRecoveryScreen stay off authenticated cold-boot entry', () => {
        const { formatChain } = collectProdColdBootStaticGraph();
        for (const relTarget of [
            'components/onboarding/preAuth/PreAuthOnboardingWizardEntry.tsx',
            'components/onboarding/surfaces/useOnboardingWizardController.tsx',
            'components/account/auth/emailPassword/E2eePasswordRecoveryScreen.tsx',
        ]) {
            expect(formatChain(join(srcRoot, relTarget)), `${relTarget} must stay off cold-boot entry`).toBeNull();
        }
    });

    it('W5-C6: Desktop-only and non-first-paint AuthenticatedAppRuntimeMounts children stay off cold-boot entry', () => {
        const { formatChain } = collectProdColdBootStaticGraph();
        for (const relTarget of [
            'activity/adapters/desktop/runtime/DesktopActivityOverlayRuntime.web.tsx',
            'components/ui/code/model/diff/calculateDiff.ts',
            'sync/domains/browser/recording/DesktopBrowserRecordingReverseCaptureRuntime.tsx',
            'components/pets/runtime/DesktopPetOverlayRuntimeMount.tsx',
            'components/pets/runtime/PetAppShellCompanionMount.tsx',
            'activity/notifications/runtime/ActivityLocalNotificationRuntime.tsx',
            'activity/notifications/permission/PushNotificationPermissionPrimingRuntime.tsx',
            'components/machines/managed/RequesterMachineNoticeRuntime.tsx',
            'components/voice/attempt/VoiceKeyboardRuntime.tsx',
            'components/appShell/runtime/EntityDragRealmPreview.tsx',
            'activity/attention/runtime/SessionAttentionReminderRuntime.tsx',
            'components/appShell/runtime/ClientActionReverseRuntime.tsx',
            'activity/badges/ActivityBadgeRuntime.tsx',
        ]) {
            expect(formatChain(join(srcRoot, relTarget)), `${relTarget} must stay off cold-boot entry`).toBeNull();
        }
    });

    it('W5-C7: VoiceGlance popover body stays off cold-boot entry', () => {
        const { formatChain } = collectProdColdBootStaticGraph();
        for (const relTarget of [
            'components/voice/presence/VoiceGlance.tsx',
            'components/voice/presence/VoiceNeedsYouPrompts.tsx',
        ]) {
            expect(formatChain(join(srcRoot, relTarget)), `${relTarget} must stay off cold-boot entry`).toBeNull();
        }
    });

    it('W5-C8: Closed rail popovers and InboxContent (SidebarMachinesPopoverContent, InboxContent) stay off cold-boot entry', () => {
        const { formatChain } = collectProdColdBootStaticGraph();
        for (const relTarget of [
            'components/navigation/shell/sidebarFooter/SidebarMachinesPopoverContent.tsx',
            'components/inbox/InboxContent.tsx',
            'components/inbox/workGroups/InboxWorkItemRow.tsx',
        ]) {
            expect(formatChain(join(srcRoot, relTarget)), `${relTarget} must stay off cold-boot entry`).toBeNull();
        }
    });

    it('W5-C9: Session follow popover (AccountSessionFollowControl, SessionPeopleFollowSections) stays off cold-boot entry', () => {
        const { formatChain } = collectProdColdBootStaticGraph();
        for (const relTarget of [
            'components/sessions/follow/AccountSessionFollowControl.tsx',
            'components/sessions/collaboration/SessionPeopleFollowSections.tsx',
            'components/sessions/follow/FollowEditorPanel.tsx',
        ]) {
            expect(formatChain(join(srcRoot, relTarget)), `${relTarget} must stay off cold-boot entry`).toBeNull();
        }
    });

    it('W5-C10: SessionViewerDestinationScope and SessionBoardControllerProvider stay off cold-boot entry', () => {
        const { formatChain } = collectProdColdBootStaticGraph();
        for (const relTarget of [
            'components/sessions/viewer/SessionViewerDestinationScope.tsx',
            'components/sessions/board/SessionBoardControllerProvider.tsx',
        ]) {
            expect(formatChain(join(srcRoot, relTarget)), `${relTarget} must stay off cold-boot entry`).toBeNull();
        }
    });
});
