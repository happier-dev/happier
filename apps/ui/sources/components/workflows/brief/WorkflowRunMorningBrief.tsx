import * as React from 'react';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { MorningBriefView } from './MorningBriefView';
import { showMorningBriefSendSheet } from './MorningBriefSendSheet';
import { useMorningBrief } from './useMorningBrief';

/** The brief a Run made, at the top of that Run's page. Every other Run draws nothing here. */
export function WorkflowRunMorningBrief({ testID, opened, lifetime }: Readonly<{ testID: string; opened: WorkflowRunGetResultV1 | null; lifetime: ServerAccountScopeLifetime | null }>) {
    const { brief, problem, retry } = useMorningBrief({ runId: opened?.run.id ?? null, opened, lifetime });
    if (problem) return <SurfaceStateCard testID={`${testID}.failed`} kind="error" title={t('morningBrief.failed')} reason={problem} action={{ label: t('common.retry'), onPress: retry }} />;
    return brief && lifetime ? <MorningBriefView testID={testID} brief={brief} serverId={lifetime.scope.serverId} now={Date.now()}
        onSend={() => showMorningBriefSendSheet({ brief, lifetime })} /> : null;
}
