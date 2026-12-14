import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useStorage } from '@/sync/domains/state/storage';

export function AccountAvatar(props: Pick<React.ComponentProps<typeof Avatar>, 'id' | 'imageUrl' | 'thumbhash'> & { size: number }) {
    const { theme } = useUnistyles();
    const enabled = useFeatureDecision('supporter')?.state === 'enabled';
    const supporterRing = useStorage(state => state.profile.supporterRingVisible === true);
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
