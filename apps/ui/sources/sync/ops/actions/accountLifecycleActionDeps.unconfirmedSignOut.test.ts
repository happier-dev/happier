import { afterEach, expect, it, vi } from 'vitest';
import * as currentAuthModule from '@/auth/context/currentAuth';
import { Modal } from '@/modal';
import { preloadTranslations, t } from '@/text';
import { SUPPORTED_LANGUAGE_CODES } from '@/text/_all';
import { commitPreferredLanguage } from '@/text/preferredLanguage';
import { createUiAccountLifecycleAction } from './accountLifecycleActionDeps';

const SERVER = 'srv-unconfirmed-sign-out';
const ACCOUNT = 'acc-unconfirmed-sign-out';

afterEach(() => { commitPreferredLanguage(null); vi.restoreAllMocks(); });

async function readMessage(actionId: 'account.signOut' | 'account.credentials.forgetAll') {
    // Auth has left the device; the Home gave no confirmation. Only that answer and the dialog are replaced.
    vi.spyOn(currentAuthModule, 'getCurrentAuth').mockReturnValue({
        logout: async () => ({ kind: 'completed', homeSignOut: 'unconfirmed' }),
    } as never);
    const alert = vi.spyOn(Modal, 'alertAsync').mockResolvedValue(undefined);
    alert.mockClear();
    const action = createUiAccountLifecycleAction({
        accountId: ACCOUNT, serverId: SERVER, endpointUrl: 'https://unconfirmed-sign-out.example.test',
        credentials: { token: 't' }, assertCurrent: () => {},
    } as never, async () => {});
    await expect(action({ actionId, input: { serverId: SERVER, accountId: ACCOUNT }, context: { surface: 'ui' } } as never))
        .resolves.toMatchObject({ ok: true, result: { status: actionId === 'account.signOut' ? 'signed_out' : 'forgotten' } });
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body] = alert.mock.calls[0]!;
    return `${title}\n${body}`;
}

it.each(SUPPORTED_LANGUAGE_CODES)('names the way to the Devices list after an unconfirmed sign-out, in %s', async language => {
    await preloadTranslations(language);
    commitPreferredLanguage(language);
    if (language !== 'en') expect(t('settingsAccount.devices')).not.toBe('Devices');
    const path = `${t('settings.title')} → ${t('settings.account')} → ${t('settingsAccount.devices')}`;
    const one = await readMessage('account.signOut');
    const every = await readMessage('account.credentials.forgetAll');
    expect(one).toContain(path);
    expect(every).toContain(path);
    // Several Homes may be behind Forget all, so it doesn't speak of one Home and one Account.
    expect(every).not.toBe(one);
});
