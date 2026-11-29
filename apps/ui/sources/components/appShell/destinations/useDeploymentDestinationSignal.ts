import * as React from 'react';
import type { DeploymentActivityV1, DeploymentReadLeaseV1 } from '@happier-dev/deployments';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { readDeploymentProjectOwner } from '@/components/projects/deployments/useDeploymentProject';

/** Borrow the Account's activity only for the initial answer and subsequent activity wakes. */
export function useDeploymentDestinationSignal(onArrival: () => void): void {
    const lifetime = useActiveServerAccountScopeLifetime();
    React.useEffect(() => {
        if (!lifetime) return;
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
        void read();
        return () => {
            unsubscribe();
            lease?.release();
            lease = null;
        };
    }, [lifetime, onArrival]);
}
