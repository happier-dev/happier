import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionFollowUnavailableNotice } from '@/components/sessions/follow/SessionFollowUnavailableNotice';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { t } from '@/text';

const styles = StyleSheet.create(() => ({
    pending: { flex: 1, justifyContent: 'center' },
}));

export function SessionFollowRouteAvailability({ serverId, header, onBack, children }: React.PropsWithChildren<{
    serverId: string;
    header: React.ReactNode;
    onBack: () => void;
}>) {
    const followingDecision = useFeatureDecision('sessions.following', { scopeKind: 'spawn', serverId });
    if (followingDecision?.state === 'disabled' || followingDecision?.state === 'unsupported') {
        return <>
            {header}
            <SessionFollowUnavailableNotice onBack={onBack} />
        </>;
    }
    if (followingDecision?.state === 'unknown' && followingDecision.blockerCode === 'probe_failed') {
        return <>
            {header}
            <SessionFollowUnavailableNotice
                reason="unreachable"
                onBack={onBack}
                // The canonical exact-Home feature probe, asked again. Nothing else on this
                // route can change the answer, and no second probe is introduced here.
                onRetry={() => { void getServerFeaturesSnapshot({ serverId, force: true }); }}
            />
        </>;
    }
    if (!followingDecision || followingDecision.state === 'unknown') {
        return <>
            {header}
            <View style={styles.pending}>
                <SurfaceStateCard testID="session-follow-checking" kind="loading" size="page" title={t('common.loading')} />
            </View>
        </>;
    }
    return <>{header}{children}</>;
}
