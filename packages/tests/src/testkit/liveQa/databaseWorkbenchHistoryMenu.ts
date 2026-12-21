import type { Page } from '@playwright/test';

export function databaseWorkbenchHistoryMenu(page: Page) {
    const menu = page.locator('[data-surface="menu"][data-part="root"]')
        .filter({ has: page.getByRole('heading', { name: 'On this device · statements only', exact: true }), visible: true });
    const options = menu.getByRole('button');
    return {
        // The mounted button's name also includes the result subtitle. History shows the newest execution first.
        statement: (sql: string) => options.filter({ has: page.getByText(sql, { exact: true }) }).first(),
        clear: menu.getByRole('button', { name: 'Clear history', exact: true }),
    };
}
