import { expect, type Locator, type Page } from '@playwright/test';
import { sessionListRowTestId } from './sessionListRowTestId';

type SessionRowAddress = Readonly<{ serverId: string; sessionId: string }>;

/** A control of one row. CollectionRowContent keeps the controls beside navigation, so bind to their nearest common row. */
export function sessionListRowControl(page: Page, address: SessionRowAddress, controlTestId: string): Locator {
    const row = page.getByTestId(sessionListRowTestId(address.serverId, address.sessionId));
    // Refuse an ancestor containing another Session.
    return row.locator(`xpath=ancestor::*[count(.//*[@role="button" and @data-testid and starts-with(@data-testid, "session-list-item-")]) = 1 and count(.//*[@data-testid="${controlTestId}"]) = 1][1]`)
        .getByTestId(controlTestId);
}

export async function openSessionListRowMenu(page: Page, address: SessionRowAddress): Promise<void> {
    const row = page.getByTestId(sessionListRowTestId(address.serverId, address.sessionId));
    await expect(row).toHaveCount(1, { timeout: 60_000 });
    await row.hover();
    const trigger = sessionListRowControl(page, address, 'session-item-more-menu');
    // Hover actions commit asynchronously; the SDK waits for this row's trigger.
    await trigger.waitFor({ state: 'visible' });
    await trigger.click({ force: true });
}

export async function selectSessionListRowMenuItem(page: Page, itemId: string): Promise<void> {
    const option = page.getByTestId(`dropdown-option-${itemId}`);
    await expect(option).toHaveCount(1, { timeout: 60_000 });
    await option.click({ force: true });
}

export async function openSessionListRowMenuAndSelectItem(params: Readonly<{
    page: Page;
    serverId: string;
    sessionId: string;
    itemId: string;
}>): Promise<void> {
    await openSessionListRowMenu(params.page, params);
    await selectSessionListRowMenuItem(params.page, params.itemId);
}
