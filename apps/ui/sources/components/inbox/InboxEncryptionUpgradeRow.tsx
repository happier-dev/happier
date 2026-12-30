import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { Icon } from '@/components/ui/icons/Icon';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { InboxWorkRow } from './InboxWorkRow';

/** One line for every Machine the Account's encryption upgrade waits for; it opens the first one's page, which says what to do. */
export const InboxEncryptionUpgradeRow = React.memo(function InboxEncryptionUpgradeRow({ serverId, machineIds, navigate, narrow }: Readonly<{
    serverId: string;
    machineIds: readonly string[];
    navigate: (route: string) => void;
    narrow: boolean;
}>) {
    const { theme } = useUnistyles();
    const machineId = machineIds[0]!;
    const label = useServerScopedMachineLabel(serverId, machineId);
    const name = label ?? getMachineDisplayName({ id: machineId, absence: 'unlisted' });
    return <InboxWorkRow testID="inbox.encryption-upgrade" title={t('settingsAccount.deviceSignIns.encryptionUpgradeWaiting')}
        phase="finished" narrow={narrow}
        facts={[machineIds.length > 1
            ? t('settingsAccount.deviceSignIns.encryptionUpgradeWaitingForMore', { name, count: machineIds.length - 1 }) : name]}
        mark={<Icon name="desktop" size={18} color={theme.colors.text.secondary} />}
        onPress={() => navigate(machinePageHref({ door: 'rail', target: { machineId, serverId } }))} />;
});
