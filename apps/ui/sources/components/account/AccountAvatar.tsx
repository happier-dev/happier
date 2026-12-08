import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { hasSupporterPerks } from '@/sync/domains/plans/supporterPerks';

function selectSupporterRing({ data }: AccountPlanEntry): boolean {
    return data?.supporterRing === true && hasSupporterPerks(data);
}

export function AccountAvatar(props: Pick<React.ComponentProps<typeof Avatar>, 'id' | 'imageUrl' | 'thumbhash'> & { size: number }) {
    const { theme } = useUnistyles();
    const enabled = useFeatureDecision('supporter')?.state === 'enabled';
    const supporterRing = useAccountPlan(selectSupporterRing, { enabled });
    return (
        <View>
            <Avatar {...props} />
            {enabled && supporterRing ? (
                <View
                    testID="account-avatar-supporter-ring"
                    pointerEvents="none"
                    style={{
                        position: 'absolute',
                        inset: 0,
                        borderRadius: props.size / 2,
                        borderWidth: 2,
                        borderColor: theme.colors.supporter.accent,
                    }}
                />
            ) : null}
        </View>
    );
}
