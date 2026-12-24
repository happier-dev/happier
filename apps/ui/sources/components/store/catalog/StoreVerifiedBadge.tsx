import * as React from 'react';
import { View } from 'react-native';
import type { RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';
import { useUnistyles } from 'react-native-unistyles';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { StatusPill } from '@/components/ui/status/StatusPill';

import { storeVerificationLabel } from './storeCommunityFacts';

export function StoreVerifiedBadge(props: Readonly<{ publisher?: RegistryItemSummaryV1['publisher']; testID?: string; iconOnly?: boolean }>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const label = storeVerificationLabel(props.publisher);
    if (!label) return null;
    if (props.iconOnly) return <View accessible accessibilityRole="image" accessibilityLabel={label} testID={props.testID}>
        <Icon name="shield-check" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
    </View>;
    return <StatusPill variant="neutral" chrome="plain" size="compact" label={label} accessibilityLabel={label}
        testID={props.testID} leading={<Icon name="seal-check" size={ICON_SIZE.xs} color={theme.colors.text.secondary}
            testID={props.testID ? `${props.testID}.checkmark` : undefined} />} />;
}
