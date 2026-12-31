import { expect, type Locator, type Page } from '@playwright/test';

const routingSettingsId = 'settings.plugins.detail.happier.agent.codex.settings.agent-settings/codex-mode';

export async function openCodexAppServerOption(page: Page): Promise<Locator> {
    const disclosure = page.getByTestId(`${routingSettingsId}.disclosure`);
    await disclosure.getByRole('button', { expanded: false }).click({ timeout: 60_000 });
    const appServer = page.getByTestId(`${routingSettingsId}.codexBackendMode:"appServer"`);
    await expect(appServer).toBeVisible({ timeout: 60_000 });
    await expect(appServer).toBeEnabled({ timeout: 60_000 });
    return appServer;
}

export async function selectCodexAppServer(page: Page): Promise<void> {
    const appServer = await openCodexAppServerOption(page);
    if (await appServer.getAttribute('aria-checked') === 'true') return;
    await appServer.click();
    await expect(appServer).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 });
}
