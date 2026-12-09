import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const UI_SOURCES = path.resolve(__dirname, '../..');
const REPO_ROOT = path.resolve(UI_SOURCES, '../../..');
const APP_LAYOUT = path.join(UI_SOURCES, 'app/(app)/_layout.tsx');
const NAV_EFFECTS_WEB = path.join(UI_SOURCES, 'components/navigation/root/RootLayoutNavigationEffects.web.tsx');
const REDIRECT_GATE = path.join(UI_SOURCES, 'components/navigation/root/RootLayoutRedirectGate.tsx');
const HEADER = path.join(UI_SOURCES, 'components/navigation/Header.tsx');
const PLUGIN_PRIVATE_CONTENT = path.join(UI_SOURCES, 'components/plugins/surfaces/pluginUiPrivateContent.tsx');

const EXTS_WEB = ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json'];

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

function readStaticValueImportSpecifiers(filePath: string): string[] {
    const code = fs.readFileSync(filePath, 'utf8');
    const kind = filePath.endsWith('.tsx') || filePath.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, false, kind);
    const specs = new Set<string>();
    for (const stmt of sf.statements) {
        if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
            const ic = stmt.importClause;
            if (!ic) {
                specs.add(stmt.moduleSpecifier.text);
                continue;
            }
            if (ic.isTypeOnly) continue;
            if (ic.name) {
                specs.add(stmt.moduleSpecifier.text);
                continue;
            }
            const nb = ic.namedBindings;
            if (!nb) continue;
            if (ts.isNamespaceImport(nb)) {
                specs.add(stmt.moduleSpecifier.text);
                continue;
            }
            if (ts.isNamedImports(nb) && nb.elements.some((el) => !el.isTypeOnly)) {
                specs.add(stmt.moduleSpecifier.text);
            }
        } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
            if (stmt.isTypeOnly) continue;
            const ec = stmt.exportClause;
            if (!ec) {
                specs.add(stmt.moduleSpecifier.text);
                continue;
            }
            if (ts.isNamespaceExport(ec)) {
                specs.add(stmt.moduleSpecifier.text);
                continue;
            }
            if (ts.isNamedExports(ec) && ec.elements.some((el) => !el.isTypeOnly)) {
                specs.add(stmt.moduleSpecifier.text);
            }
        }
    }
    return [...specs];
}

function resolveUiImport(fromFile: string, spec: string): string | null {
    if (spec.startsWith('@/')) return tryResolveFile(path.join(UI_SOURCES, spec.slice(2)));
    if (spec.startsWith('./') || spec.startsWith('../')) {
        const cleaned = spec.replace(/\.(js|mjs|cjs)$/, '');
        return tryResolveFile(path.resolve(path.dirname(fromFile), spec))
            || tryResolveFile(path.resolve(path.dirname(fromFile), cleaned));
    }
    return null;
}

function walkUiStaticGraph(entry: string): Set<string> {
    const visited = new Set<string>([entry]);
    const queue = [entry];
    while (queue.length > 0) {
        const cur = queue.shift()!;
        if (!/\.(tsx?|jsx?|mjs)$/.test(cur)) continue;
        for (const spec of readStaticValueImportSpecifiers(cur)) {
            const target = resolveUiImport(cur, spec);
            if (target && !visited.has(target)) {
                visited.add(target);
                queue.push(target);
            }
        }
    }
    return new Set([...visited].map((f) => path.relative(REPO_ROOT, f)));
}

describe('Root (app)/_layout cold-boot preload chunk & bundle tree-shaking contracts (W46-E)', () => {
    it('keeps (app)/_layout.tsx free of eager PageHeader and useRootStackRouteOptions imports, and keeps RootLayoutNavigationEffects.web.tsx free of Tauri/notification/theme-tryon static imports', () => {
        const specs = readStaticValueImportSpecifiers(APP_LAYOUT);
        expect(specs).not.toContain('@/components/ui/layout/PageHeader');
        expect(specs).not.toContain('@/components/navigation/root/useRootStackRouteOptions');
        expect(specs).toContain('@/components/ui/layout/navigationTitleChrome');

        const webEffectsSpecs = readStaticValueImportSpecifiers(NAV_EFFECTS_WEB);
        expect(webEffectsSpecs).not.toContain('@/desktop/deepLinks/installDesktopDeepLinks');
        expect(webEffectsSpecs).not.toContain('@/activity/notifications/runtime/useNotificationResponseRouting');
        expect(webEffectsSpecs).not.toContain('@/components/plugins/pages/pluginPageNavigation');
        expect(webEffectsSpecs).not.toContain('@/theme/profiles/themeTryOnRuntime');
        expect(webEffectsSpecs).not.toContain('@/components/ui/text/Text');
    });

    it('defers non-boot redirect and URL-override handlers inside RootLayoutRedirectGate.tsx', () => {
        const specs = readStaticValueImportSpecifiers(REDIRECT_GATE);
        expect(specs).not.toContain('@/components/sessions/access/KnownHomeGate');
        expect(specs).not.toContain('@/components/onboarding/state/resolvePostAuthLanding');
        expect(specs).not.toContain('@/sync/ops/home/connectHomeAtAddress');
        expect(specs).not.toContain('@/components/homes/add/homeConnectPresentation');
        expect(specs).not.toContain('@/sync/domains/server/activeServerSwitch');
        expect(specs).not.toContain('@/modal');
    });

    it('decouples Header.tsx from PageHeaderEntityParts and compactAppDestinationCatalog via stackHeaderActionsStore', () => {
        const headerReachable = walkUiStaticGraph(HEADER);
        expect(headerReachable.has('apps/ui/sources/components/ui/layout/PageHeaderEntityParts.tsx')).toBe(false);
        expect(headerReachable.has('apps/ui/sources/components/appShell/destinations/compactAppDestinationCatalog.ts')).toBe(false);
    });

    it('keeps heavy plugin presentation leaves lazy inside pluginUiPrivateContent.tsx', () => {
        const specs = readStaticValueImportSpecifiers(PLUGIN_PRIVATE_CONTENT);
        expect(specs).not.toContain('@/components/ui/code/blocks/CodeBlockView');
        expect(specs).not.toContain('./PluginVoicePresence');
        expect(specs).not.toContain('@/components/sessions/bots/face/SessionBotFace');
        expect(specs).not.toContain('@/components/sessions/authoring/ExecutableParticipantPickerPresentation');
        expect(specs).not.toContain('@/components/qr/QRCode');
        expect(specs).not.toContain('@/components/ui/surfaces/SceneArt');
    });

    it('eliminates Shiki, built-in pets, Voice hooks/attempt control, sync/ops barrel, PhoneMainTabLine, SessionChooserModal, and desktop deep links from (app)/_layout.tsx static web graph', () => {
        const reachable = walkUiStaticGraph(APP_LAYOUT);
        const forbidden = [
            'apps/ui/sources/components/ui/code/highlighting/shiki/shikiTokenize.ts',
            'apps/ui/sources/components/pets/builtIns/builtInPetRegistry.ts',
            'apps/ui/sources/voice/context/voiceHooks.ts',
            'apps/ui/sources/components/voice/attempt/useVoiceAttemptControl.ts',
            'apps/ui/sources/sync/ops.ts',
            'apps/ui/sources/components/navigation/shell/PhoneMainTabLine.tsx',
            'apps/ui/sources/components/sessions/selection/SessionChooserModal.tsx',
            'apps/ui/sources/desktop/deepLinks/installDesktopDeepLinks.ts',
            'apps/ui/sources/activity/notifications/runtime/useNotificationResponseRouting.ts',
        ];
        const leaked = forbidden.filter((rel) => reachable.has(rel));
        expect(leaked).toEqual([]);
    });
});
