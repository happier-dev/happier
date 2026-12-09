import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP_LAYOUT_PATH = resolve(__dirname, '_layout.tsx');
const AUTH_MOUNTS_PATH = resolve(__dirname, '../../components/appShell/runtime/AuthenticatedAppRuntimeMounts.tsx');

function readStaticImports(filePath: string): string[] {
    const source = readFileSync(filePath, 'utf8');
    const matches: string[] = [];
    for (const match of source.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?from\s+['"]([^'"]+)['"]\s*;/gm)) {
        if (match[1]) matches.push(match[1]);
    }
    return matches;
}

describe('Root (app)/_layout cold-boot preload diet cost contracts (W29-G)', () => {
    it('does not statically import heavy non-boot subtrees from (app)/_layout.tsx', () => {
        const staticImports = readStaticImports(APP_LAYOUT_PATH);

        // MobileBottomChromePortal pulls 190 exclusive modules and returns null on desktop web when workspace owns navigation.
        expect(staticImports).not.toContain('@/components/navigation/mobile/chrome/MobileBottomChromePortal');
        // DesktopMainWindowRuntimes pulls 40 exclusive modules and never renders on web.
        expect(staticImports).not.toContain('@/desktop/DesktopMainWindowRuntimes');
        // AuthenticatedAppRuntimeMounts pulls 33+ exclusive runtime/modal modules after boot.
        expect(staticImports).not.toContain('@/components/appShell/runtime/AuthenticatedAppRuntimeMounts');
        // PresentationNoticeHost pulls approval modals/glass and renders null until a notice is published.
        expect(staticImports).not.toContain('@/components/sessions/presentation/PresentationNoticeHost');
        // VoiceAnnouncer pulls the default Voice provider registry + attempt control.
        expect(staticImports).not.toContain('@/components/voice/surface/VoiceAnnouncer');
    });

    it('defers release-notes and onboarding-showcase mounts inside AuthenticatedAppRuntimeMounts.tsx', () => {
        const staticImports = readStaticImports(AUTH_MOUNTS_PATH);

        expect(staticImports).not.toContain('@/changelog/releaseNotes');
        expect(staticImports).not.toContain('@/onboarding/showcase');
    });
});
