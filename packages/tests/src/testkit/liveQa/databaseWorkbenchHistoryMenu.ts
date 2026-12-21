import type { Page } from '@playwright/test';

export function databaseWorkbenchHistoryMenu(page: Page) {
    const menu = page.getByRole('menu', { name: 'History', exact: true });
    const statements = menu.getByRole('group', { name: 'On this device · statements only', exact: true });
    return {
        // History keeps repeated executions and displays the newest first.
        statement: (sql: string) => statements.getByRole('menuitem', { name: sql, exact: true }).first(),
        clear: menu.getByRole('menuitem', { name: 'Clear history', exact: true }),
    };
}
