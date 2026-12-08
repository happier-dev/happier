import { createDeploymentProjectionV1 } from '../projection/deploymentStore.js';
import { projectDeploymentReceiptRetainedHistoryV1 } from '../projection/deploymentReceiptFacts.js';
import { isDeploymentReadDemandActiveV1 } from './deploymentObservationDemand.js';
import type { DeploymentHistoryPageV1, DeploymentReadDemandV1, DeploymentReadLeaseV1,
    DeploymentReadSnapshotV1, DeploymentRetainedHistoryContextV1, DeploymentRetainedHistoryFactsV1,
    DeploymentRetainedHistoryLeaseV1 } from './deploymentReadControllerTypes.js';

type HistoryRead = DeploymentReadLeaseV1<DeploymentHistoryPageV1>;

/** A receipt borrows a newest-first prefix. The ordinary history pages still own reads and cursors. */
export function createDeploymentRetainedHistoryLease(input: Readonly<{
    acquire(cursor: string | undefined, demand: DeploymentReadDemandV1): HistoryRead;
    nextCursor(cursor: string | undefined): string | null;
    demand: DeploymentReadDemandV1;
}>): DeploymentRetainedHistoryLeaseV1 {
    const projection = createDeploymentProjectionV1();
    const pages: { cursor: string | undefined; read: HistoryRead; unsubscribe(): void }[] = [];
    let demand = input.demand;
    let context: DeploymentRetainedHistoryContextV1 | null = null;
    const getSnapshot = () => projection.getSnapshot() as DeploymentReadSnapshotV1<DeploymentRetainedHistoryFactsV1>;

    function discardFrom(index: number) {
        for (const page of pages.splice(index)) {
            page.unsubscribe();
            page.read.release();
        }
    }

    function projectPrefix(): DeploymentReadSnapshotV1<DeploymentHistoryPageV1> {
        const head = pages[0]!.read.getSnapshot();
        if (head.status !== 'ready' || !head.value || pages.length === 1) return head;
        const items = [...head.value.items];
        let coverage = head.value.coverage;
        let hasNextPage = head.value.hasNextPage;
        for (let index = 1; index < pages.length; index++) {
            const page = pages[index]!;
            if (page.cursor !== input.nextCursor(pages[index - 1]!.cursor)) {
                discardFrom(index);
                break;
            }
            const snapshot = page.read.getSnapshot();
            if (snapshot.status === 'unavailable') return { ...snapshot, value: null };
            if (snapshot.status !== 'ready' || !snapshot.value) break;
            items.push(...snapshot.value.items);
            if (snapshot.value.coverage === 'partial') coverage = 'partial';
            hasNextPage = snapshot.value.hasNextPage;
        }
        return { ...head, value: { ...head.value, items, ...(coverage ? { coverage } : {}), hasNextPage } };
    }

    function publish() {
        while (pages.length) {
            const snapshot = projectPrefix();
            if (snapshot.status !== 'ready' || !snapshot.value || !context) {
                projection.publish({ ...snapshot, value: null });
                return;
            }
            const page = snapshot.value;
            const selection = projectDeploymentReceiptRetainedHistoryV1({ ...context, items: page.items,
                complete: !page.hasNextPage && page.coverage !== 'partial' });
            projection.publish({ ...snapshot, value: selection.facts });
            if (!page.hasNextPage || !selection.needsOlderPages || !isDeploymentReadDemandActiveV1(demand)) return;
            const last = pages.at(-1);
            if (!last || last.read.getSnapshot().status !== 'ready') return;
            const cursor = input.nextCursor(last.cursor);
            if (cursor === null) return;
            append(cursor);
        }
    }
    function append(cursor: string | undefined) {
        const read = input.acquire(cursor, demand);
        pages.push({ cursor, read, unsubscribe: read.subscribe(publish) });
    }
    append(undefined);
    publish();
    return {
        getSnapshot,
        subscribe: projection.subscribe,
        setContext(next) { context = next; publish(); },
        async refresh(options) {
            await Promise.all(pages.map(page => page.read.refresh(options)));
        },
        setDemand(next) {
            demand = next;
            for (const page of pages) page.read.setDemand(next);
            if (isDeploymentReadDemandActiveV1(next)) publish();
        },
        release() {
            discardFrom(0);
            projection.clear();
        },
    };
}
