import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import type { DeploymentVersionView } from '@/components/projects/deployments/versions/deploymentVersionViews';
import { useDeploymentPresentationDemand } from '@/components/projects/deployments/useDeploymentPresentationDemand';
import { useDeploymentChanges, useDeploymentVersionActions } from '@/components/projects/deployments/versions/useDeploymentVersions';
import { useVersionEffect } from '@/components/projects/deployments/versions/useVersionEffect';
import { versionForEverybody } from '@/components/projects/deployments/versions/versionForEverybody';
import { VersionEffectLine } from '@/components/projects/deployments/versions/VersionNotes';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ExperimentVisitorRecord } from '@/sync/domains/workflows/experimentVisitorRecord';
import { findLast } from '@/utils/findLast';

import type { ExperimentView } from './experimentView';
import type { ExperimentGoBack } from './experimentVisitorView';

/**
 * After an experiment with visitors: what its site serves now, and the way back from a kept version. The Run is over, so
 * both come from the site's own versions; going back, and a check on what was kept, are the same as on the page of the test.
 */
export function useExperimentGoBack(input: Readonly<{
    runId: string;
    visitors: ExperimentVisitorRecord | undefined;
    ended: boolean;
    accountLifetime: ServerAccountScopeLifetime;
    canChange: boolean;
}>): Readonly<{ goBack?: ExperimentGoBack; servesOriginal: boolean; /** The site's own row, while everybody sees the kept version and the person may change it. */ version?: DeploymentVersionView }> {
    const { runId, visitors, accountLifetime, canChange } = input;
    const kept = visitors?.keep?.state === 'confirmed' && visitors.restore === undefined ? visitors.keep.versionId : undefined;
    const split = findLast(visitors?.rounds ?? [], (round) => round.split !== undefined)?.split;
    // What Stop heard, or a confirmed Keep, says it already; a Run stopped earlier no longer knows.
    const asks = input.ended && split !== undefined && visitors?.restore === undefined && (visitors?.keep === undefined || kept !== undefined);
    const projectSourceId = asks ? visitors?.projectSourceId ?? null : null;
    const demand = useDeploymentPresentationDemand(useLayoutPresentationActive());
    const { items } = useDeploymentChanges(projectSourceId === null ? null : accountLifetime, { projectSourceId }, demand);
    const actions = useDeploymentVersionActions(accountLifetime, projectSourceId);
    const row = projectSourceId === null ? undefined : items.find((change) => change.key === split?.key)?.environments.find((version) => version.environmentId === split?.environmentId);
    const router = useRouter();
    const openApproval = (id: string) => router.pushRetainingCurrent(buildApprovalHref(id, accountLifetime.scope.serverId));
    const { busy, note, run } = useVersionEffect(visitors?.place ?? row?.environmentName ?? '');
    if (row === undefined) return { servesOriginal: false };
    const served = versionForEverybody(row.serving);
    const servesOriginal = served === row.serving.originalVersionId;
    if (kept === undefined || kept === row.serving.originalVersionId) return { servesOriginal };
    if (servesOriginal) return { servesOriginal, goBack: { state: 'gone' } };
    if (busy === runId) return { servesOriginal, goBack: { state: 'going', ...(visitors?.place === undefined ? {} : { place: visitors.place }) } };
    if (served !== kept || !canChange || !row.mayChange) return { servesOriginal };
    return { servesOriginal, version: row, goBack: {
        state: 'offered',
        ...(note?.tone === 'waits' ? {} : { onPress: () => { void run(runId, () => actions.turnOff({ environmentId: row.environmentId, key: split!.key, expectedRevision: row.revision })); } }),
        ...(note ? { note: <VersionEffectLine note={note} onOpenApproval={openApproval} /> } : {}),
    } };
}

/** A stopped Run that no longer knows what its site answered: the site itself says that everybody sees today's version. */
export function withServedVersion(view: ExperimentView | null, servesOriginal: boolean): ExperimentView | null {
    return view?.visitors && view.visitors.now === null && view.end === 'stopped' && servesOriginal
        ? { ...view, visitors: { ...view.visitors, now: { kind: 'back', state: 'confirmed' } } } : view;
}
