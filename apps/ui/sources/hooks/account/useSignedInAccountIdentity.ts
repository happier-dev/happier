import { formatAccountDisplayName, resolveViewerAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';

const ACCOUNT_NAME_KEYS = ['name', 'username'] as const;
const selectAccountName = (profile: Parameters<typeof formatAccountDisplayName>[0]) => formatAccountDisplayName(profile);
const ACCOUNT_HINT_KEYS = ['name', 'username', 'id'] as const;
const ACCOUNT_SHORT_ID_LENGTH = 5;
const selectAccountHint = (profile: Readonly<{ id: string; name?: string | null; username?: string | null }>) => {
    const username = profile.username?.trim();
    return username && username !== profile.name?.trim() ? username
        : t('accountDisplay.shortId', { id: profile.id.slice(-ACCOUNT_SHORT_ID_LENGTH) });
};

/** The signed-in Account by name, and what tells it apart from another with the same name: its username, else a short id. */
export function useSignedInAccountIdentity(): Readonly<{ name: string; hint: string }> {
    const name = useProfile(selectAccountName, ACCOUNT_NAME_KEYS);
    const hint = useProfile(selectAccountHint, ACCOUNT_HINT_KEYS);
    return { name: resolveViewerAccountDisplayName(name), hint };
}
