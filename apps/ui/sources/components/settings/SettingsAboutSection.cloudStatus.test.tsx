import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const routerMock = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routerMock.module);
// Opening a URL leaves the app (the platform's browser hand-off): the one boundary the row reaches.
vi.mock('@/utils/url/requestOpenExternalUrl', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/url/requestOpenExternalUrl')>()), requestOpenExternalUrl: vi.fn(async () => true) }));

const { SettingsAboutSection } = await import('./SettingsAboutSection');
const { SettingRow } = await import('@/components/settings/shell/SettingRow');
const { OVERVIEW_SETTINGS } = await import('@/components/settings/overview/overviewSettings');
const { useRouter } = await import('@/components/appShell/workspace/destinationRoute');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { requestOpenExternalUrl } = await import('@/utils/url/requestOpenExternalUrl');

function About() {
    const router = useRouter();
    return <SettingsAboutSection appVersion="1.0.0" handleGitHub={vi.fn()} handleVersionClick={vi.fn()}
        router={router} showChangelog={false} />;
}

function cloudStatusRow(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const setting = (OVERVIEW_SETTINGS.settings as Record<string, unknown>).cloudStatus;
    if (setting === undefined) return undefined;
    return screen.findAllByType(SettingRow).find((row) => row.props.setting === setting);
}

afterEach(standardCleanup);

describe('Settings About: Happier Cloud status', () => {
    it('opens the Happier Cloud status page from About when the app is on Happier Cloud', async () => {
        await upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_ORIGIN });
        const screen = await renderScreen(<About />);
        const row = cloudStatusRow(screen);
        expect(row).toBeDefined();
        await act(async () => { await row!.props.onPress(); });
        expect(requestOpenExternalUrl).toHaveBeenCalledWith('https://happier.dev/status');
    });

    it('leaves the row out on a self-hosted Home, whose health Happier Cloud does not report', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://home.example.test' });
        const screen = await renderScreen(<About />);
        expect(screen.findAllByType(SettingRow).length).toBeGreaterThan(0);
        expect(cloudStatusRow(screen)).toBeUndefined();
    });
});
