import * as React from 'react';
import type { MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

/**
 * Machine → Security → Account access: the Home's persisted access class for this Machine. It is read-only here; a
 * Machine changes class only by pairing again with the class chosen (RESTRICTED-E-1208 contract). A Home that does not
 * project the class shows nothing rather than a guessed value.
 */
export const MachineAccessClassSection = React.memo(function MachineAccessClassSection(props: Readonly<{
    accessClass: MachineAccessClassV1 | undefined;
    machineName: string;
}>) {
    if (!props.accessClass) return null;
    const restricted = props.accessClass === 'restricted';
    return (
        <ItemGroup testID="machine-security-access-class-section" title={t('machineDetailPage.security.accessClassTitle')}
            description={t('machineDetailPage.security.accessClassDescription', { machine: props.machineName })}>
            <Item testID="machine-security-access-class" showChevron={false}
                title={t(restricted ? 'machineDetailPage.security.accessClassRestricted' : 'machineDetailPage.security.accessClassFull')}
                subtitle={t(restricted ? 'machineDetailPage.security.accessClassRestrictedBody' : 'machineDetailPage.security.accessClassFullBody')} />
        </ItemGroup>
    );
});
