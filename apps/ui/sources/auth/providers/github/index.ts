import { createExternalOAuthProvider } from '@/auth/providers/externalOAuthProvider';
import type { IconName } from '@/components/ui/icons/Icon';

export const githubAuthProvider = createExternalOAuthProvider({
    id: 'github',
    displayName: 'GitHub',
    badgeIconName: 'github-logo' satisfies IconName,
    supportsProfileBadge: true,
    connectButtonColor: '#24292e',
});
