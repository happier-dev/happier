import * as React from 'react';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import type { DeploymentPosthogProjectSelectionV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import type { DeploymentPosthogReads } from '@/components/projects/deployments/DeploymentPosthogProjectCard';
import type { DeploymentPosthogProjectOption } from '@/components/projects/deployments/deploymentPosthogProjects';
import { showDeploymentTelemetrySheet, type DeploymentTelemetrySheetInput } from '@/components/projects/deployments/DeploymentTelemetrySheet';
import { ConnectedFlagPage } from '@/components/projects/deployments/versions/ConnectedFlagPage';
import type { ConnectedReleaseRow, ConnectedReleaseSnapshot } from '@/components/projects/deployments/versions/connectedReleaseRead';
import { DeploymentFlagsView } from '@/components/projects/deployments/versions/DeploymentFlagsView';
import { VISITOR_CONNECTED_RELEASES } from '@/dev/testkit/fixtures/visitorConnectedReleasesFixtures';
import { createManyVisitorFlags, createVisitorFlags, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const NOOP = () => {};
const LIFETIME: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'account-owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const FAILURE = { class: 'action', code: 'posthog_unavailable', retryable: true } as const;

const [FLAG] = VISITOR_CONNECTED_RELEASES;
/** What PostHog can say about who gets a flag: a share, everybody, nobody, or only that it has rules. */
const ROWS: readonly ConnectedReleaseRow[] = [
    { ...FLAG, id: '18', title: 'Large pictures on the first page' },
    { ...FLAG, id: '19', title: 'Delivery at the weekend', sharePercent: 100 },
    { ...FLAG, id: '20', title: 'Gift wrapping', sharePercent: null, onlyFor: true },
    { ...FLAG, id: '22', title: 'Old basket', state: 'disabled', enabled: false, sharePercent: 50 },
];
const READS = {
    'flags-posthog': { status: 'ready', rows: ROWS, hasMore: false, readingMore: false },
    'flags-posthog-look': { status: 'ready', rows: ROWS, hasMore: false, readingMore: false },
    'flags-posthog-many': { status: 'ready', rows: ROWS, hasMore: false, readingMore: false },
    'flags-posthog-only': { status: 'ready', rows: ROWS, hasMore: false, readingMore: false },
    'flags-posthog-more': { status: 'ready', rows: ROWS, hasMore: true, readingMore: false },
    'flags-posthog-empty': { status: 'ready', rows: [], hasMore: false, readingMore: false },
    'flags-posthog-loading': { status: 'loading', rows: [] },
    'flags-posthog-away': { status: 'unavailable', rows: [], failure: FAILURE },
    'flags-posthog-not-connected': { status: 'notConnected', rows: [] },
    'flags-posthog-no-access': { status: 'noAccess', rows: [], projectName: 'Little Kiln shop' },
} as const satisfies Readonly<Record<string, ConnectedReleaseSnapshot>>;

const ACCOUNT = { service: { pluginId: 'posthog', localId: 'posthog' }, accountId: 'nora' } as const;
const selection = (projectId: string, name: string): DeploymentPosthogProjectSelectionV1 => ({ origin: 'https://us.posthog.com', projectId, name, account: ACCOUNT });
const project = (id: string, name: string): DeploymentPosthogProjectOption => ({ id, name, organization: 'Little Kiln', selection: selection(id, name) });
const PROJECTS = [project('7', 'Little Kiln shop'), project('8', 'Help pages')] as const;
const MINE = { ...PROJECTS[0].selection, chooserAccountId: 'account-owner' };
const READY: DeploymentPosthogReads = {
    accounts: async () => ({ status: 'ready', value: [{ account: ACCOUNT, displayName: 'nora@littlekiln.example' }] }),
    projects: async () => ({ status: 'ready', value: { projects: PROJECTS, onlyProject: null } }),
};
/** The card in the telemetry sheet; where nothing is chosen yet, pressing "Choose…" leads to the named state. */
const SHEETS = {
    'posthog-choose': { reads: READY, saved: null },
    'posthog-loading': { reads: { ...READY, projects: () => new Promise<never>(NOOP) }, saved: null },
    'posthog-failed': { reads: { ...READY, projects: async () => ({ status: 'unavailable', failure: FAILURE }) }, saved: null },
    'posthog-none': { reads: { ...READY, accounts: async () => ({ status: 'ready', value: [] }) }, saved: null },
    'posthog-one': { reads: { ...READY, projects: async () => ({ status: 'ready', value: { projects: PROJECTS.slice(0, 1), onlyProject: PROJECTS[0] } }) }, saved: null },
    'posthog-done': { reads: READY, saved: MINE },
    'posthog-other': { reads: READY, saved: { ...MINE, chooserAccountId: 'nora' } },
    'posthog-read': { reads: READY, saved: { ...MINE, chooserAccountId: 'nora' }, mayChange: false },
    'posthog-not-saved': { reads: READY, saved: MINE, refuses: true },
} as const satisfies Readonly<Record<string, Readonly<{ reads: DeploymentPosthogReads; saved: typeof MINE | null; mayChange?: boolean; refuses?: boolean }>>>;

type ListState = keyof typeof READS;
type SheetState = keyof typeof SHEETS;
export const POSTHOG_FLAGS_STATES = [...(Object.keys(READS) as ListState[]), ...(Object.keys(SHEETS) as SheetState[]), 'flag-posthog', 'flag-posthog-rules'] as const;
export type PosthogFlagsSpecimenState = (typeof POSTHOG_FLAGS_STATES)[number];
export const isPosthogFlagsState = (state: string): state is PosthogFlagsSpecimenState => (POSTHOG_FLAGS_STATES as readonly string[]).includes(state);

/** What comes from PostHog (lab agents-at-work-1227, story 15: svc and the ph states), over fixture data. */
export function PosthogFlagsSpecimen({ state }: Readonly<{ state: PosthogFlagsSpecimenState }>) {
    if (state === 'flag-posthog' || state === 'flag-posthog-rules') return <ConnectedFlagPage flag={ROWS[state === 'flag-posthog' ? 0 : 2]!} environmentName="Production" onBack={NOOP} />;
    if (state in SHEETS) return <PosthogSheet state={state as SheetState} />;
    const list = state as ListState;
    return <DeploymentFlagsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={NOOP} onNew={list === 'flags-posthog-look' ? undefined : NOOP}
        changes={list === 'flags-posthog-only' ? [] : list === 'flags-posthog-many' ? createManyVisitorFlags() : createVisitorFlags()}
        connected={{ environment: { id: 'env-production', name: 'Production', production: true }, read: READS[list], onMore: NOOP, onRetry: NOOP, onConnect: NOOP, onOpen: NOOP }} />;
}

function PosthogSheet({ state }: Readonly<{ state: SheetState }>) {
    React.useEffect(() => {
        const scene: Readonly<{ reads: DeploymentPosthogReads; saved: typeof MINE | null; mayChange?: boolean; refuses?: boolean }> = SHEETS[state];
        const header = createDeploymentEnvironmentHeaderV1({ id: 'env-production' });
        const base = createDeploymentEnvironmentDetailV1({ environment: { ...header, telemetryPlacement: 'hosted',
            capabilities: { ...header.capabilities, manageBindings: scene.mayChange !== false } } });
        const done: DeploymentTelemetrySheetInput['setTelemetry'] = async () => scene.refuses ? { ok: false, error: 'machine_unavailable' }
            : { ok: true, environmentId: 'env-production', revision: 2, state: 'redeploy_required' };
        showDeploymentTelemetrySheet({ lifetime: LIFETIME, environmentName: 'production', posthogReads: scene.reads, onSaved: NOOP,
            detail: { ...base, content: { ...base.content, telemetry: { metrics: false, appLlmCost: false, exceptions: false, events: true }, ...(scene.saved ? { posthogProject: scene.saved } : {}) } } as DeploymentTelemetrySheetInput['detail'],
            setTelemetry: done, setBindings: async () => ({ ok: false, error: 'deployment_invalid' }) });
    }, [state]);
    return null;
}
