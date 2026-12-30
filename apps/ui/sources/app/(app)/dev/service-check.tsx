import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ChecksRoleOffSpecimen } from '@/components/dev/deployments/ChecksRoleOffSpecimen';
import { METRIC_CHECK_STATES, MetricChecksSpecimen } from '@/components/dev/deployments/MetricChecksSpecimen';
import { ServiceCheckKeyFlowSpecimen } from '@/components/dev/deployments/ServiceCheckKeyFlowSpecimen';
import { SHARED_SERVICE_CHECK_STATES, SharedServiceChecksSpecimen } from '@/components/dev/deployments/SharedServiceChecksSpecimen';

/**
 * Dev-only: a Key flow check's page and the Checks list (lab p7Flows/p7Surfaces). `?state=failing|unknown|passing`, `?view=page|list|cards`.
 * `?who=member` shows what a colleague set up instead, with `?state=ready|loading|partial|unpublished|offline|denied|failed|none`.
 * `?who=sandbox` shows checks saved on a machine that doesn't run them, with `?state=member` for a person who may not change that.
 * `?who=numbers` shows checks of numbers beside addresses, with `?state=mixed|fine|loading|unavailable|none|refused`.
 */
export default function ServiceCheckDevScreen() {
    const params = useLocalSearchParams<{ state?: string; view?: string; who?: string }>();
    const view = params.view === 'list' || params.view === 'cards' ? params.view : 'page';
    if (params.who === 'sandbox') return <ChecksRoleOffSpecimen view={view} manages={params.state !== 'member'} />;
    if (params.who === 'numbers') return <MetricChecksSpecimen view={view === 'cards' ? 'cards' : 'list'}
        state={METRIC_CHECK_STATES.find(state => state === params.state) ?? 'mixed'} />;
    if (params.who === 'member') return <SharedServiceChecksSpecimen view={view}
        state={SHARED_SERVICE_CHECK_STATES.find(state => state === params.state) ?? 'ready'} />;
    const state = params.state === 'unknown' || params.state === 'passing' ? params.state : 'failing';
    return <ServiceCheckKeyFlowSpecimen state={state} view={view} />;
}
