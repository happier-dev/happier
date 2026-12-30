import React, { useState, useCallback } from 'react';
import type { ScrollView, ScrollViewProps } from 'react-native';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { UserSearchResult } from '@/components/friends/UserSearchResult';
import { searchUsersPageByUsername } from '@/sync/api/social/apiFriends';
import { readFriendMutationProfile } from '@/sync/ops/friends';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useAuth } from '@/auth/context/AuthContext';
import { UserProfile } from '@/sync/domains/social/friendTypes';
import { Modal } from '@/modal';
import { t } from '@/text';
import { trackFriendsConnect } from '@/track';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { KeyboardAwareScrollView } from '@/components/ui/keyboardAvoidance';
import { useSearch } from '@/hooks/search/useSearch';
import { useRequireFriendsEnabled } from '@/hooks/friends/useRequireFriendsEnabled';
import { HappyError } from '@/utils/errors/errors';
import { RequireFriendsIdentityForFriends } from '@/components/friends/RequireFriendsIdentityForFriends';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useDestinationPageTitle } from '@/components/appShell/workspace/DestinationInstanceHost';

type KeyboardAwareItemListProps = ScrollViewProps & Readonly<{
    children?: React.ReactNode;
}>;

const FriendsSearchKeyboardAwareItemList = React.forwardRef<ScrollView, KeyboardAwareItemListProps>(
    function FriendsSearchKeyboardAwareItemList({ children, ...props }, ref) {
        return (
            <ItemList ref={ref} {...props}>
                {children}
            </ItemList>
        );
    },
);

/** One query's answer: its first page and, while the Home has more people for it, where that goes on. */
type FriendSearchAnswer = Readonly<{ query: string; users: readonly UserProfile[]; nextCursor: string | null }>;
const NO_USERS: readonly UserProfile[] = Object.freeze([]);

export function SearchFriendsScreen() {
    useDestinationPageTitle(t('friends.addFriend'));
    const enabled = useRequireFriendsEnabled();
    return enabled ? <EnabledFriendsSearch /> : null;
}

function EnabledFriendsSearch() {
    const { credentials } = useAuth();
    const { serverId } = useActiveServerSnapshot();
    const { execute } = useMountedActionExecution(serverId);
    const [searchQuery, setSearchQuery] = useState('');
    const [processingUserId, setProcessingUserId] = useState<string | null>(null);
    const [receipts, setReceipts] = useState<{
        answer: FriendSearchAnswer;
        profiles: Readonly<Record<string, UserProfile>>;
    } | null>(null);

    const { results: [answer], isSearching, error: searchError } = useSearch<FriendSearchAnswer>(
        searchQuery,
        useCallback(async (raw: string) => {
            if (!credentials) return [];
            const query = raw.trim();
            return [{ query, ...await searchUsersPageByUsername(credentials, query) }];
        }, [credentials])
    );
    if (receipts && receipts.answer !== answer) setReceipts(null);

    // The pages after the first belong to the answer they continue; another answer never shows or awaits them.
    const [continued, setContinued] = useState<Readonly<{
        answer: FriendSearchAnswer; users: readonly UserProfile[]; nextCursor: string | null; status: 'ready' | 'loading' | 'failed';
    }> | null>(null);
    const more = continued && continued.answer === answer ? continued : null;
    const searchResults = React.useMemo(() => [...answer?.users ?? NO_USERS, ...more?.users ?? NO_USERS], [answer, more?.users]);
    const nextCursor = more ? more.nextCursor : answer?.nextCursor ?? null;
    const loadMore = useCallback(async () => {
        if (!credentials || !answer || nextCursor === null || more?.status === 'loading') return;
        const users = more?.users ?? NO_USERS;
        setContinued({ answer, users, nextCursor, status: 'loading' });
        let next: NonNullable<typeof continued>;
        try {
            const page = await searchUsersPageByUsername(credentials, answer.query, { cursor: nextCursor });
            next = { answer, users: [...users, ...page.users], nextCursor: page.nextCursor, status: 'ready' };
        } catch {
            next = { answer, users, nextCursor, status: 'failed' };
        }
        setContinued(current => current?.answer === answer ? next : current);
    }, [answer, credentials, more, nextCursor]);

    const handleAddFriend = useCallback(async (user: UserProfile) => {
        if (!credentials || !answer) return;

        setProcessingUserId(user.id);
        try {
            const updatedProfile = readFriendMutationProfile(
                await execute('friends.add', { uid: user.id }),
            );

            if (updatedProfile) {
                setReceipts(previous => ({
                    answer,
                    profiles: { ...(previous?.answer === answer ? previous.profiles : {}), [updatedProfile.id]: updatedProfile },
                }));
                trackFriendsConnect();
            } else {
                await Modal.alert(t('friends.userNotFound'));
            }
        } catch (error: unknown) {
            if (error instanceof HappyError && error.message === 'provider-required') {
                await Modal.alert(t('friends.bothMustHaveGithub'));
                return;
            }
            if (error instanceof HappyError && error.message === 'username-required') {
                await Modal.alert(t('friends.bothNeedUsername'));
                return;
            }
            if (error instanceof HappyError && error.message === 'friends-disabled') {
                await Modal.alert(t('friends.disabled'));
                return;
            }
            if (error instanceof Error && error.message.includes('yourself')) {
                await Modal.alert(t('friends.cannotAddYourself'));
            } else {
                await Modal.alert(t('errors.failedToSendRequest'));
            }
        } finally {
            setProcessingUserId(null);
        }
    }, [answer, credentials, execute]);

    const renderUserItem = ({ item }: { item: UserProfile }) => (
        <UserSearchResult
            user={(receipts?.answer === answer ? receipts.profiles[item.id] : undefined) ?? item}
            onAddFriend={() => handleAddFriend(item)}
            isProcessing={processingUserId === item.id}
        />
    );

    const renderSeparator = () => (
        <View style={styles.separator} />
    );
    
    const hasSearched = searchQuery.trim().length > 0;
    const searchErrorText =
        searchError === 'searchFailed' ? t('errors.searchFailed') : null;

    return (
        <KeyboardAwareScrollView
            style={styles.container}
            ScrollViewComponent={FriendsSearchKeyboardAwareItemList}
            keyboardShouldPersistTaps="handled"
        >
            <PageHeader title={t('friends.addFriend')} alwaysShowTitle description={t('friends.findInstructions')} />
            {/* Finding people needs a username first: the claim stands under this page's own title. */}
            <RequireFriendsIdentityForFriends>
                <CompactSearchField
                    placement="page"
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    placeholder={t('friends.searchPlaceholder')}
                    editable={!processingUserId}
                />
                {searchErrorText ? (
                    <SurfaceStateCard size="line" kind="error" title={searchErrorText} />
                ) : searchResults.length > 0 ? (
                    <ItemGroup>
                        {searchResults.map((item, index) => (
                            <React.Fragment key={item.id}>
                                {index > 0 ? renderSeparator() : null}
                                {renderUserItem({ item })}
                            </React.Fragment>
                        ))}
                        {/* While the next query is on its way, the earlier one has nothing more to offer. */}
                        {nextCursor === null || answer?.query !== searchQuery.trim() ? null : more?.status === 'failed' ? (
                            <ItemLoadStateRows testID="friends-search-more-failed" state={{ kind: 'failed', reason: t('errors.searchFailed'), onRetry: loadMore }} />
                        ) : (
                            <Item testID="friends-search-more" title={t('common.loadMore')} onPress={() => { void loadMore(); }}
                                loading={more?.status === 'loading'} showChevron={false} />
                        )}
                    </ItemGroup>
                ) : isSearching ? (
                    <ItemGroup>
                        <ItemLoadStateRows state={{ kind: 'loading' }} rows={2} lines={2} accessibilityLabel={t('friends.searching')} />
                    </ItemGroup>
                ) : hasSearched ? (
                    <ItemGroup surface="none">
                        <EmptyState layout="line" title={t('friends.noUserFound')} subtitle={t('friends.checkUsername')} />
                    </ItemGroup>
                ) : null}
            </RequireFriendsIdentityForFriends>
        </KeyboardAwareScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
    },
    separator: {
        height: 1,
        backgroundColor: theme.colors.border.default,
        marginHorizontal: theme.space.s16,
    },
}));
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { SearchFriendsScreen as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={SearchFriendsScreen} />; }
