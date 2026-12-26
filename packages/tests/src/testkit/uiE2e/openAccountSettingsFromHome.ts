import type { Page } from '@playwright/test';

export async function openAccountSettingsFromHome(page: Page) {
    await page.bringToFront();
    await page.getByTestId('app-rail-account')
        .or(page.getByTestId('main-header-account-avatar')).filter({ visible: true }).click();
    await page.getByTestId('connection-popover-settings').click();
    await page.getByTestId('settings-overview-account')
        .or(page.getByTestId('settings-catalog-page-item.account')).filter({ visible: true }).click();
}
