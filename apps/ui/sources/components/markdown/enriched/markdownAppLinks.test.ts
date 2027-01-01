import { describe, expect, it, vi } from 'vitest';
import { hrefForDestinationRef, resolveCompactAppDestinations, resolveDestinationRefFromHref } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { DESIGN_PLUGIN_ID, DESIGN_STUDIO_ID, resolveDesignStudioArtifactPath } from '@happier-dev/plugins-design';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { buildPluginAppPageRoutePath, parsePluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { openMarkdownLinkUrl, sanitizeEnrichedMarkdownLinkTargets } from './enrichedMarkdownLinkHandling';

describe('Markdown app link dispatch', () => {
    it('opens app links inside this client before workspace-file handling', async () => {
        const openAppHref = vi.fn(() => true);
        const onLinkPress = vi.fn(() => true);
        const openUrl = vi.fn(async () => {});
        const unavailable = vi.fn();
        const url = 'happier://settings/machines/add?path=anotherComputer';
        expect(sanitizeEnrichedMarkdownLinkTargets(`[Add machine](${url})`)).toContain(url);
        await openMarkdownLinkUrl(url, openUrl, { openAppHref, onLinkPress, unavailable });
        expect(openAppHref).toHaveBeenCalledWith('/settings/machines/add?path=anotherComputer');
        expect(onLinkPress).not.toHaveBeenCalled();
        expect(openUrl).not.toHaveBeenCalled();
        expect(unavailable).not.toHaveBeenCalled();
    });

    it.each([
        ['machine/m1?serverId=home-b&tab=security&page=network', '/machines/m1?serverId=home-b&tab=security&page=network'],
        ['machine/m1/installables?serverId=home-b', '/machines/m1?serverId=home-b&tab=setup&page=tools'],
    ])('opens %s at its Machine destination', async (legacy, canonical) => {
        const catalog = resolveCompactAppDestinations({
            pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false },
        });
        const unavailable = vi.fn();
        const opened: string[] = [];
        await openMarkdownLinkUrl(`happier://${legacy}`, async () => {}, {
            openAppHref: (href) => {
                const destination = resolveDestinationRefFromHref(catalog, href);
                if (!destination) return false;
                const route = hrefForDestinationRef(catalog, destination);
                if (!route) return false;
                opened.push(route);
                return true;
            },
            unavailable,
        });
        expect(opened).toEqual([canonical]);
        expect(unavailable).not.toHaveBeenCalled();
    });

    it('preserves the saved Built location through the app link used in Review and result Markdown', async () => {
        const catalog = resolveCompactAppDestinations({
            pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false },
        });
        const subPath = resolveDesignStudioArtifactPath(DESIGN_WORK_ARTIFACT_KIND_V1, 'work', {
            serverId: 'home', number: 5, viewId: 'phone',
        }) ?? '';
        const path = buildPluginAppPageRoutePath({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID, subPath });
        const url = `happier:/${path}`;
        const destinations: unknown[] = [];
        const unavailable = vi.fn();
        expect(sanitizeEnrichedMarkdownLinkTargets(`[Built 5](${url})`)).toContain(url);
        await openMarkdownLinkUrl(url, async () => {}, {
            openAppHref: href => {
                const destination = resolveDestinationRefFromHref(catalog, href);
                const route = destination && hrefForDestinationRef(catalog, destination);
                if (!route) return false;
                destinations.push(parsePluginAppPageRoutePath(route));
                return true;
            },
            unavailable,
        });
        expect(destinations).toEqual([{
            pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID, subPath: 'work/work/built/5/home/phone',
        }]);
        expect(unavailable).not.toHaveBeenCalled();
    });

    it('keeps unsupported and malformed app links harmless and visible', async () => {
        const openAppHref = vi.fn(() => false);
        const onLinkPress = vi.fn();
        const openUrl = vi.fn(async () => {});
        const unavailable = vi.fn();
        for (const url of ['happier://unknown-screen', 'happier://%', 'happier://capture']) {
            await openMarkdownLinkUrl(url, openUrl, { openAppHref, onLinkPress, unavailable });
        }
        expect(unavailable).toHaveBeenCalledTimes(3);
        expect(onLinkPress).not.toHaveBeenCalled();
        expect(openUrl).not.toHaveBeenCalled();
    });

    it('preserves relative file interception and ordinary external opening', async () => {
        const openAppHref = vi.fn(() => true);
        const onLinkPress = vi.fn((url: string) => url === './src/main.ts');
        const openUrl = vi.fn(async () => {});
        const unavailable = vi.fn();
        await openMarkdownLinkUrl('./src/main.ts', openUrl, { openAppHref, onLinkPress, unavailable });
        await openMarkdownLinkUrl('https://example.com', openUrl, { openAppHref, onLinkPress, unavailable });
        expect(onLinkPress).toHaveBeenCalledWith('./src/main.ts');
        expect(openUrl).toHaveBeenCalledWith('https://example.com');
        expect(openAppHref).not.toHaveBeenCalled();
        expect(unavailable).not.toHaveBeenCalled();
    });
});
