import * as React from 'react';
import type { BuiltinWidgetIdV1 } from '@happier-dev/protocol/widgets';
import type { Session } from '@/sync/domains/state/storageTypes';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildSessionDetailsHref } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useOpenApprovalArtifactsForSession } from '@/sync/domains/state/storage';
import { ChangesGlance } from './ChangesGlance';
import { EnvironmentGlance } from './EnvironmentGlance';
import { LinksGlance } from './LinksGlance';
import { RunningGlance } from './RunningGlance';
import { UsageGlance } from './UsageGlance';
import { LocalServicesGlance } from './LocalServicesGlance';
import { useSessionSummaryModel } from '../summary/useSessionSummaryModel';
import { SessionSummaryCard } from '../summary/SessionSummaryCard';
import { SessionAgentPlanCard } from '../plan/SessionAgentPlanCard';
import { createSessionSummaryDestinations } from '../summary/sessionSummaryDestinations';

export type SessionBuiltinWidgetBodyProps = Readonly<{
    id: BuiltinWidgetIdV1;
    session: Session;
    serverId: string;
    testID: string;
}>;

export function BuiltinSessionWidgetBody(props: SessionBuiltinWidgetBodyProps) {
    if (props.id === 'changes') return <ChangesWidgetBody {...props} />;
    if (props.id === 'local_services') return <ServicesWidgetBody {...props} />;
    if (props.id === 'environment' || props.id === 'running' || props.id === 'usage' || props.id === 'links') {
        return <SectionWidgetBody {...props} />;
    }
    return (
        <AppSessionTranscriptSourceProvider sessionId={props.session.id} serverId={props.serverId}>
            <SummaryWidgetBody {...props} />
        </AppSessionTranscriptSourceProvider>
    );
}

function ServicesWidgetBody(props: SessionBuiltinWidgetBodyProps) {
    const router = useRouter();
    return <LocalServicesGlance {...props} sessionId={props.session.id} frameStyle="plain" presentation="body" measurementOnly={false}
        onAfterDetailsOpen={() => router.push(buildScopedSessionRouteHref({ sessionId: props.session.id,
            serverId: props.serverId, suffix: '/details' }) as Parameters<typeof router.push>[0])} />;
}

/** A Companion row section as a copy elsewhere: its rows, opening the Session where a row leads to a pane. */
function SectionWidgetBody(props: SessionBuiltinWidgetBodyProps) {
    const router = useRouter();
    const common = { session: props.session, sessionId: props.session.id, serverId: props.serverId, frameStyle: 'plain' as const,
        presentation: 'body' as const, measurementOnly: false, testID: props.testID };
    const openSession = () => router.push(buildScopedSessionRouteHref({ sessionId: props.session.id, serverId: props.serverId }) as Parameters<typeof router.push>[0]);
    switch (props.id) {
        case 'environment': return <EnvironmentGlance {...common} onOpenPane={openSession} />;
        case 'running': return <RunningGlance {...common} onOpenPane={openSession} />;
        case 'usage': return <UsageGlance {...common} />;
        default: return <LinksGlance {...common} />;
    }
}

function ChangesWidgetBody(props: SessionBuiltinWidgetBodyProps) {
    const router = useRouter();
    return <ChangesGlance {...props} sessionId={props.session.id} frameStyle="plain" presentation="body" measurementOnly={false}
        onOpenReview={target => router.push(buildSessionDetailsHref({ sessionId: props.session.id, serverId: props.serverId,
            details: { kind: 'scmReview', ...target } }) as Parameters<typeof router.push>[0])} />;
}

function SummaryWidgetBody(props: SessionBuiltinWidgetBodyProps) {
    const model = useSessionSummaryModel({ session: props.session, serverId: props.serverId });
    const router = useRouter();
    const approvals = useOpenApprovalArtifactsForSession({ sessionId: props.session.id, serverId: props.serverId });
    const destinations = React.useMemo(() => createSessionSummaryDestinations({
        address: { sessionId: props.session.id, serverId: props.serverId },
        navigate: href => router.push(href as Parameters<typeof router.push>[0]),
        approvalId: approvals[0]?.artifact.id,
    }), [approvals, props.serverId, props.session.id, router]);
    return props.id === 'agent_plan'
        ? <SessionAgentPlanCard plan={model.plan} agentLabel={model.agentLabel}
            activity={model.needsYou ? 'held' : model.status?.state === 'thinking' ? 'working' : 'idle'}
            presentation="body" testID={props.testID} />
        : <SessionSummaryCard model={model} session={props.session} serverId={props.serverId}
            density="comfortable" presentation="full" destinations={destinations}
            onOpenFullSurface={() => router.push(buildScopedSessionRouteHref({ sessionId: props.session.id,
                serverId: props.serverId }) as Parameters<typeof router.push>[0])} testID={props.testID} />;
}
