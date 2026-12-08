import * as React from 'react';
import type { DeploymentActivityV1, DeploymentReadLeaseV1 } from '@happier-dev/deployments';
import { useActiveServerAccountScopeLifetime, useProfile } from '@/sync/store/hooks';
import { readDeploymentProjectOwner } from '@/components/projects/deployments/useDeploymentProject';

/** The scoped profile supplies the initial fact. Later activity wakes borrow a finite read. */
export function useDeploymentDestinationSignal(onArrival: () => void): void {
    const lifetime = useActiveServerAccountScopeLifetime();
    const arrived = useProfile(profile => profile.deploymentArrival === true, ['deploymentArrival']);
    React.useEffect(() => {
        if (!lifetime) return;
        if (arrived && lifetime.isCurrent()) {
            onArrival();
            return;
        }
        const owner = readDeploymentProjectOwner(lifetime, undefined);
        let lease: DeploymentReadLeaseV1<DeploymentActivityV1> | null = null;
        let readAgain = false;

        const read = async () => {
            if (lease) {
                readAgain = true;
                return;
            }
            const current = owner.controller.acquireActivity({ mounted: true, visible: true, focused: true });
            lease = current;
            try {
                do {
                    readAgain = false;
                    await current.refresh();
                    if (lease !== current || !lifetime.isCurrent()) return;
                    const count = current.getSnapshot().value?.environmentCount;
                    if (count != null && count > 0) {
                        onArrival();
                        return;
                    }
                } while (readAgain);
            } finally {
                current.release();
                lease = null;
            }
        };
        const unsubscribe = owner.subscribeActivityWake(() => { void read(); });
        return () => {
            unsubscribe();
            lease?.release();
            lease = null;
        };
    }, [arrived, lifetime, onArrival]);
}
