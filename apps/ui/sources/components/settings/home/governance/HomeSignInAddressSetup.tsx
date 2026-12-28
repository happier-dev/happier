import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Text } from '@/components/ui/text/Text';
import { useHomeGovernanceSnapshot } from '@/hooks/home/useHomeGovernanceSnapshot';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { homeAdministrationReachPath } from './homeAdministrationRoutes';

export function HomeSignInAddressSetup({ scope }: Readonly<{ scope?: ServerAccountScope | null }>) {
    const router = useRouter();
    const { theme } = useUnistyles();
    const governance = useHomeGovernanceSnapshot(scope);
    if (!scope || !governance?.data?.capabilities.manageHomeSettings) {
        return <Text variant="meta">{t('managedMachines.creation.homeSignInAddressAdministrator')}</Text>;
    }
    return (
        <Text
            variant="meta"
            accessibilityRole="link"
            style={{ color: theme.colors.text.link }}
            testID="home-sign-in-address-setup"
            onPress={() => router.push(homeAdministrationReachPath(scope.serverId))}
        >
            {t('managedMachines.creation.homeSignInAddressSetPublic')}
        </Text>
    );
}
