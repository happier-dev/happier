import * as React from 'react';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { CommunityIndexPublisherDestinationV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { CommunityIndexEngagementV1Schema, type CommunityIndexEngagementV1 } from '@happier-dev/protocol/registries';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { Modal } from '@/modal';
import { notifyCommunityFollowingChanged } from '@/sync/api/communityIndex/apiCommunityIndexFollowing';
import { readStorePublisherActionRouting, type StorePublishDestination } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';
import type { StoreListingToggle } from './StoreListingByline';

type StoreListingEngagementMutation =
    | Readonly<{ kind: 'like'; actionId: typeof COMMUNITY_INDEX_ACTION_IDS_V1.like; input: Readonly<{ slug: string; liked: boolean }> }>
    | Readonly<{ kind: 'follow'; actionId: typeof COMMUNITY_INDEX_ACTION_IDS_V1.follow; input: Readonly<{ accountId: string; following: boolean }> }>;

type StoreListingEngagement = Readonly<{
    identity: string;
    value: CommunityIndexEngagementV1;
    destination?: CommunityIndexPublisherDestinationV1;
}>;

type StoreListingEngagementToggles = Readonly<{
    like: StoreListingToggle | null;
    follow: StoreListingToggle | null;
    /** Set while this viewer's own Like and Follow couldn't be read; asks for them again. */
    retry: (() => void) | null;
}>;

const NO_ENGAGEMENT: StoreListingEngagementToggles = { like: null, follow: null, retry: null };

/** Without a usable sign-in there is nothing of this viewer's to read, so nothing failed. */
const NOT_SIGNED_IN: ReadonlySet<string | null> = new Set(['account_service_sign_in_required', 'directory_identity_not_linked']);

/** Read and change engagement at the exact Index that serves the listing. */
export function useStoreListingEngagement(
    destination: StorePublishDestination | undefined,
    summary: Readonly<{ itemId: string; publisher?: Readonly<{ accountId?: string }> }> | null | undefined,
    refreshListing: () => void,
): StoreListingEngagementToggles {
    const scope = destination?.scope ?? null;
    const { executeForPresentation, executeValue, ready } = useMountedActionExecution(scope);
    const slug = summary?.itemId;
    const creatorAccountId = summary?.publisher?.accountId;
    const engagementIdentity = destination && slug
        ? JSON.stringify([
            destination.id, destination.scope.serverId, destination.scope.accountId,
            ...(destination.kind === 'account_service' ? [destination.endpoint, destination.publisherSubject ?? null] : [null, null]),
            slug, creatorAccountId ?? null,
        ])
        : null;
    const [engagement, setEngagement] = React.useState<StoreListingEngagement | null>(null);
    const [failedIdentity, setFailedIdentity] = React.useState<string | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const engagementIdentityRef = React.useRef(engagementIdentity);
    engagementIdentityRef.current = engagementIdentity;
    const likeId = COMMUNITY_INDEX_ACTION_IDS_V1.like;
    const followId = COMMUNITY_INDEX_ACTION_IDS_V1.follow;
    React.useEffect(() => {
        setEngagement(null);
        setFailedIdentity(null);
        if (!ready || !slug || !engagementIdentity || !destination) return;
        let active = true;
        void (async () => {
            const routing = await readStorePublisherActionRouting(destination);
            if (!active || !routing) return;
            const next = await executeValue(COMMUNITY_INDEX_ACTION_IDS_V1.engagementRead, { slug, ...routing });
            if (active) setEngagement({ identity: engagementIdentity, value: CommunityIndexEngagementV1Schema.parse(next), ...routing });
        })().catch((error: unknown) => {
            if (active && !NOT_SIGNED_IN.has(readActionErrorCodeV1(error) ?? null)) setFailedIdentity(engagementIdentity);
        });
        return () => { active = false; };
    }, [attempt, destination, engagementIdentity, executeValue, ready, slug]);
    const retry = React.useCallback(() => setAttempt(current => current + 1), []);
    // Each press returns its mutation's promise to its own button, whose pressable holds it pending; Like and Follow
    // never share a pending slot.
    const run = React.useCallback(async (mutation: StoreListingEngagementMutation) => {
        if (!ready || !engagementIdentity || engagement?.identity !== engagementIdentity) return;
        const identity = engagementIdentity;
        try {
            const result = await executeForPresentation(mutation.actionId, {
                ...mutation.input, ...(engagement.destination ? { destination: engagement.destination } : {}),
            });
            if (result?.ok && mutation.kind === 'follow' && scope) notifyCommunityFollowingChanged(scope);
            if (result && engagementIdentityRef.current === identity) {
                presentActionExecutionResult(result);
                if (result.ok) {
                    setEngagement(current => current?.identity === identity ? {
                        ...current,
                        value: mutation.kind === 'like'
                            ? { ...current.value, liked: mutation.input.liked }
                            : { ...current.value, following: mutation.input.following },
                    } : current);
                    refreshListing();
                }
            }
        } catch (error) {
            if (engagementIdentityRef.current === identity) {
                Modal.alert(t('common.error'), error instanceof Error ? error.message : t('common.unknown'));
            }
        }
    }, [engagement, engagementIdentity, executeForPresentation, ready, refreshListing, scope]);
    const viewerAccountId = engagement?.destination?.accountId ?? scope?.accountId;
    return React.useMemo(() => {
        if (failedIdentity !== null && failedIdentity === engagementIdentity) return { ...NO_ENGAGEMENT, retry };
        if (!viewerAccountId || !slug || !engagement || engagement.identity !== engagementIdentity) return NO_ENGAGEMENT;
        const { value } = engagement;
        return {
            like: { on: value.liked, disabled: !ready,
                onPress: () => run({ kind: 'like', actionId: likeId, input: { slug, liked: !value.liked } }) },
            follow: creatorAccountId && creatorAccountId !== viewerAccountId ? { on: value.following, disabled: !ready,
                onPress: () => run({ kind: 'follow', actionId: followId, input: { accountId: creatorAccountId, following: !value.following } }),
            } : null,
            retry: null,
        };
    }, [creatorAccountId, engagement, engagementIdentity, failedIdentity, followId, likeId, ready, retry, run, slug, viewerAccountId]);
}
