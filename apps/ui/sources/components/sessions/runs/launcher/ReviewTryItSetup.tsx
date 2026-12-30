import * as React from 'react';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { browserProfileName } from '@/components/browser/profile/BrowserProfileStatus';
import { readSavedBrowserProfiles } from '@/components/browser/profile/readSavedBrowserProfiles';
import { ReviewTryItApp, type ReviewTryItService, type ReviewTryItSignIn } from '@/components/reviews/start/ReviewTryItApp';
import type { ReviewTryItStep } from '@/components/reviews/start/reviewTryItDraft';
import { useLocalServicePresentationFeatures } from '@/components/sessions/localServices/useLocalServicePublicPreviewFeature';
import { useLocalServiceLiveFeeds } from '@/components/sessions/localServices/useLocalServiceLiveFeeds';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { selectLocalServiceInventoryPresentationRows } from '@/sync/domains/local/services/inventory/store';
import { selectLocalServiceLaunchTargets } from '@/sync/domains/local/services/launch/store';
import { buildLocalServiceRows } from '@/sync/domains/local/services/serviceRow';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** The apps running for the reviewed folder, best first. Mounted only while the review has a Try it step. */
export const ReviewTryItServices = React.memo(function ReviewTryItServices(props: Readonly<{
    serverId: string;
    machineId: string;
    directory: string;
    sessionId: string | null;
    onChange: (services: readonly ReviewTryItService[]) => void;
}>) {
    const { localServicesArm } = useLocalServicePresentationFeatures(props.serverId);
    const feeds = useLocalServiceLiveFeeds({ available: localServicesArm === 'available', machineId: props.machineId,
        serverId: props.serverId, sessionId: props.sessionId ?? undefined, workspaceRoot: props.directory, scope: 'workspace' });
    const inventoryRows = selectLocalServiceInventoryPresentationRows(feeds.inventoryState);
    const encoded = React.useMemo(() => {
        const found = new Map<string, string | null>();
        for (const row of buildLocalServiceRows({ inventoryRows, sessionId: props.sessionId, scope: 'workspace',
            launchTargets: feeds.launcherState ? selectLocalServiceLaunchTargets(feeds.launcherState) : [] })) {
            if (row.internal || row.status !== 'running') continue;
            // Testers run on this Machine, so they open the service where it listens, not through a preview link.
            const url = row.target.endpointUrl ?? (row.port ? `${row.scheme === 'https' ? 'https' : 'http'}://localhost:${row.port}/` : null);
            if (url && !found.has(url)) found.set(url, row.appName);
        }
        return JSON.stringify([...found]);
    }, [feeds.launcherState, inventoryRows, props.sessionId]);
    const { onChange } = props;
    // Scan clocks move all the time; only another address or name is news here.
    React.useLayoutEffect(() => {
        onChange((JSON.parse(encoded) as [string, string | null][]).map(([url, name]) => ({ url, name })));
    }, [encoded, onChange]);
    React.useLayoutEffect(() => () => onChange([]), [onChange]);
    return null;
});

/** The step's shared line over its draft: the app that runs or was named, and the saved sign-in it uses. */
export function ReviewTryItSetup(props: Readonly<{
    testID: string;
    scope: ServerAccountScope;
    machineId: string;
    step: ReviewTryItStep;
    services: readonly ReviewTryItService[];
    onTryItChange: (change: (tryIt: ReviewTryItStep['tryIt']) => ReviewTryItStep['tryIt']) => void;
    disabled: boolean;
}>) {
    const { machineId, onTryItChange } = props;
    const { executeValue, ready } = useMountedActionExecution(props.scope);
    const [read, setRead] = React.useState<Readonly<{ machineId: string; signIns: readonly ReviewTryItSignIn[]; error: string | null }> | null>(null);
    const load = useEventCallback(async () => {
        try {
            const profiles = await readSavedBrowserProfiles(executeValue, machineId);
            // Only a person's own profile keeps a sign-in between starts.
            setRead({ machineId, error: null, signIns: profiles.filter(profile => profile.storageMode === 'user')
                .map(profile => ({ profileId: profile.profileId, name: browserProfileName(profile) })) });
        } catch (error) {
            setRead({ machineId, signIns: [], error: resolveActionExecutionErrorMessage(error, t('common.requestFailed')) });
        }
    });
    const signInId = props.step.tryIt.signIn?.profileId ?? null;
    // A kept sign-in is named in the line, so its profile is read without opening Change.
    const named = signInId !== null;
    React.useEffect(() => { if (ready && named) void load(); }, [load, machineId, named, ready]);
    const current = read?.machineId === machineId ? read : null;
    return <ReviewTryItApp testID={props.testID} services={props.services}
        appUrl={props.step.tryIt.app?.url ?? props.services[0]?.url ?? null}
        signInId={signInId} signIns={current?.signIns ?? null} signInError={current?.error ?? null}
        onOpen={() => { if (ready) void load(); }}
        onAppChange={url => {
            const name = props.services.find(service => service.url === url)?.name;
            onTryItChange(tryIt => ({ ...tryIt, app: { url, ...(name ? { name } : {}) } }));
        }}
        onSignInChange={profileId => {
            const name = current?.signIns.find(signIn => signIn.profileId === profileId)?.name;
            onTryItChange(({ signIn: _previous, ...tryIt }) => profileId === null ? tryIt
                : { ...tryIt, signIn: { profileId, ...(name ? { name } : {}) } });
        }}
        disabled={props.disabled} />;
}
