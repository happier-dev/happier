import * as React from 'react';
import type { DeploymentReceiptReadDetailV1 } from '@happier-dev/deployments';
import type { DeploymentEnvironmentHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentReferenceFactV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DeploymentActions } from './deploymentActions';

type AppliedReference = NonNullable<NonNullable<NonNullable<DeploymentReceiptReadDetailV1['content']>['ownServer']>['referenceAddresses']>[number];
/** One member's answer about one reference the running release was deployed with, and the service it pointed at then. */
export type DeploymentReferenceStatus = Pick<DeploymentReferenceFactV1, 'name' | 'phase' | 'status'> & Pick<AppliedReference, 'source'>;

/**
 * Whether the addresses the running release was deployed with are still current, read from each serving member while
 * Variables is open. A member that can't be read leaves its references `unknown`, never changed. Null until a first
 * answer; a later read keeps the last one for the same release until it settles.
 */
export function useDeploymentReferenceFacts(input: Readonly<{
    active: boolean;
    environment: DeploymentEnvironmentHeaderV1 | undefined;
    link: DeploymentTargetLinkHeaderV1 | null;
    receipt: DeploymentReceiptReadDetailV1 | null;
    lifetime: ServerAccountScopeLifetime | null;
    read: DeploymentActions['readReferenceFacts'] | undefined;
}>) {
    const { active, environment, link, receipt, lifetime, read } = input;
    const serving = active && link?.targetKind === 'ownServer' && receipt?.deployment.id === link.activeDeploymentId
        && receipt?.deployment.targetLinkId === link.id ? receipt : null;
    const references = serving?.content?.ownServer?.referenceAddresses;
    // Revision is sampled when requested. An unrelated Environment update does not trigger a comparison.
    const key = active && references?.length && environment
        ? JSON.stringify([environment.id, serving?.deployment.id, link?.id,
            link?.members.filter(member => member.state === 'active').map(member => [member.machineId, member.installationId]).sort()]) : null;
    const [state, setState] = React.useState<Readonly<{ key: string; lifetime: ServerAccountScopeLifetime;
        loading: boolean; statuses: readonly DeploymentReferenceStatus[] | null }> | null>(null);
    const flight = React.useRef<AbortController | null>(null);
    const refresh = useEventCallback(async () => {
        if (!key || !references || !environment || !serving || !link || !lifetime?.isCurrent() || !read) return;
        flight.current?.abort();
        const controller = new AbortController();
        flight.current = controller;
        setState(previous => ({ key, lifetime, loading: true,
            statuses: previous?.key === key && previous.lifetime === lifetime ? previous.statuses : null }));
        const byMember = new Map<string, AppliedReference[]>();
        for (const reference of references) {
            const member = JSON.stringify([reference.machineId, reference.installationId]);
            const held = byMember.get(member);
            if (held) held.push(reference);
            else byMember.set(member, [reference]);
        }
        const statuses = (await Promise.all([...byMember.values()].map(async (applied): Promise<DeploymentReferenceStatus[]> => {
            const { machineId, installationId } = applied[0]!;
            const serves = link.members.some(member => member.state === 'active'
                && member.machineId === machineId && member.installationId === installationId);
            const result = serves ? await read({ environmentId: environment.id, expectedRevision: environment.revision,
                deploymentId: serving.deployment.id, targetLinkId: link.id, machineId, installationId },
            { signal: controller.signal }).catch(() => null) : null;
            const facts = result?.ok && 'referenceFacts' in result ? result.referenceFacts : [];
            return applied.map(({ name, phase, source }) => ({ name, phase, source,
                status: facts.find(fact => fact.name === name && fact.phase === phase)?.status ?? 'unknown' }));
        }))).flat();
        if (controller.signal.aborted || !lifetime.isCurrent()) return;
        flight.current = null;
        setState({ key, lifetime, loading: false, statuses });
    });
    React.useEffect(() => {
        if (!key || !lifetime) return;
        void refresh();
        const retired = lifetime.onRetire(() => { flight.current?.abort(); setState(null); });
        return () => { retired.dispose(); flight.current?.abort(); };
    }, [key, lifetime, read, refresh]);
    const current = key && lifetime?.isCurrent() && state?.key === key && state.lifetime === lifetime ? state : null;
    return React.useMemo(() => current?.statuses
        ? { loading: current.loading, statuses: current.statuses, refresh } : null, [current, refresh]);
}
