import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

/** Convert a fresh disposable Account through the mounted App before its Machine enrolls. */
export async function convertLiveUsageAccountToPlain({ page, home, request }) {
    const row = page.getByTestId('settings-account-encryption-mode');
    const toggle = row.getByRole('switch').or(row.and(page.getByRole('switch')));
    await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 120_000 });
    await expect(toggle).toBeEnabled({ timeout: 120_000 });
    const migrated = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === home.origin && url.pathname === '/v1/account/encryption/migrate'
            && response.request().method() === 'POST';
    }, { timeout: 120_000 });
    void migrated.catch(() => undefined);
    await toggle.click();
    const confirm = page.getByTestId('actions.confirmation-review.decision-approve')
        .or(page.getByTestId('web-modal-confirm')).filter({ visible: true });
    await confirm.first().click({ timeout: 60_000 });
    const response = await migrated;
    assert.equal(response.status(), 200, 'plain_conversion_refused');
    assert.equal((await response.json()).mode, 'plain');
    const readback = await request('/v1/account/encryption');
    assert.equal(readback.status, 200, 'signed_plain_readback_refused');
    assert.equal((await readback.json()).mode, 'plain', 'signed_plain_readback');
}
