import { Typography } from '@/constants/Typography';
import React from 'react';
import { View, TouchableOpacity, Pressable } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { UserProfile } from '@/sync/domains/social/friendTypes';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { t } from '@/text';
import { useRouter } from 'expo-router';
import { Text } from '@/components/ui/text/Text';
import { shadowLevelStyle } from '@/shadowElevation';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';

const USERNAME_PREFIX = '@';


interface UserSearchResultProps {
    user: UserProfile;
    onAddFriend: () => void;
    isProcessing?: boolean;
}

export function UserSearchResult({ 
    user, 
    onAddFriend, 
    isProcessing = false 
}: UserSearchResultProps) {
    const router = useRouter();
    const { theme } = useUnistyles();
    const displayName = formatAccountDisplayName(user) ?? t('accountDisplay.unnamed');
    const avatarUrl = user.avatar?.url || user.avatar?.path;
    
    const label = user.status === 'friend' ? t('friends.alreadyFriends')
        : user.status === 'pending' ? t('friends.acceptRequest') // They asked first: adding them accepts.
        : user.status === 'requested' ? t('friends.requestSent')
        : t('friends.addFriend');
    const isDisabled = isProcessing || user.status === 'friend' || user.status === 'requested';

    return (
        <Pressable 
            style={styles.container}
            onPress={() => router.push(`/user/${user.id}`)}
        >
            <View style={styles.content}>
                <Avatar
                    id={user.id}
                    size={48}
                    imageUrl={avatarUrl}
                    thumbhash={user.avatar?.thumbhash}
                />
                
                <View style={styles.info}>
                    <Text style={styles.name}>{displayName}</Text>
                    <Text style={styles.username}>{USERNAME_PREFIX}{user.username}</Text>
                </View>

                <TouchableOpacity
                    style={[
                        styles.button, 
                        isDisabled && styles.buttonDisabled
                    ]}
                    onPress={onAddFriend}
                    disabled={isDisabled}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    accessibilityState={{ disabled: isDisabled, busy: isProcessing }}
                >
                    {/* Processing locks the button onto its disabled fill; the spinner takes that fill's ink, not a fixed white. */}
                    {isProcessing ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                        : <Text style={isDisabled ? styles.buttonTextDisabled : styles.buttonText}>{label}</Text>}
                </TouchableOpacity>
            </View>
        </Pressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        backgroundColor: theme.colors.surface.base,
        borderRadius: 12,
        marginHorizontal: theme.space.s16,
        marginVertical: theme.space.s4,
        ...shadowLevelStyle(theme.colors.shadowLevels[1]),
    },
    content: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: theme.space.s16,
    },
    info: {
        flex: 1,
        marginLeft: theme.space.s16,
    },
    name: {
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
        marginBottom: theme.space.s2,
    },
    username: {
        fontSize: 14,
        color: theme.colors.text.secondary,
    },
    button: {
        backgroundColor: theme.colors.button.primary.background,
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s10,
        borderRadius: 8,
        minWidth: 100,
        alignItems: 'center',
    },
    buttonDisabled: {
        backgroundColor: theme.colors.border.default,
    },
    buttonText: {
        color: theme.colors.button.primary.tint,
        ...Typography.variant('label', 'semiBold'),
    },
    buttonTextDisabled: {
        color: theme.colors.text.secondary,
        ...Typography.variant('label'),
    },
}));
