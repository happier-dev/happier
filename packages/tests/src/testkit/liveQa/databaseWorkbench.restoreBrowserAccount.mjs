import assert from 'node:assert/strict';

import { formatDevAuthKeyBackup } from '../../../../../apps/stack/scripts/utils/auth/dev_key.mjs';
import { fillSecretField } from '../uiE2e/fillSecretField.ts';

export async function restoreDatabaseWorkbenchBrowserAccount({ fixture, page, open }) {
    const response = await open('/restore/manual');
    assert(response?.ok());
    const field = page.getByTestId('restore-manual-wizard').locator('input');
    const recoveryKey = formatDevAuthKeyBackup(Buffer.from(fixture.auth.accountSigningSeed).toString('base64url'));
    await fillSecretField(field, recoveryKey, 'the disposable Account recovery key');
    const profile = page.waitForResponse(response => response.ok() && new URL(response.url()).origin === fixture.home
        && new URL(response.url()).pathname === '/v1/account/profile');
    const submit = page.getByTestId('restore-manual-submit').click().catch(() => {
        throw new Error('Restore could not submit the disposable Account');
    });
    const [mountedProfile] = await Promise.all([profile, submit]);
    assert.equal((await mountedProfile.json()).id, fixture.accountId);
    const skip = page.getByTestId('onboarding-showcase-story-skip');
    const navigation = page.getByTestId('navigation-sidebar').or(page.getByTestId('main-app-tabbar')).first();
    await navigation.or(skip).first().waitFor();
    if (await skip.isVisible()) await skip.click();
    await navigation.waitFor();
}
