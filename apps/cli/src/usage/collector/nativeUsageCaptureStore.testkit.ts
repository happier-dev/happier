import { writeProtectedLocalStateFileAtomic } from '@/utils/fs/protectedLocalState';
import { createNativeUsageCaptureStore, type LegacyNativeUsageCaptureState, type NativeUsageThreadLink } from './nativeUsageCaptureState';
import { createNativeUsageAccountingIdentityCache, nativeUsageLinkCandidates } from './nativeUsageAccountingIdentity';

/** Fixtures enter through v1 migration and inspect durable observations through the paging reader. */
export function createNativeUsageCaptureStoreFixture(input: Parameters<typeof createNativeUsageCaptureStore>[0]) {
    const store = createNativeUsageCaptureStore(input);
    return {
        ...store,
        async seed(state: LegacyNativeUsageCaptureState): Promise<void> {
            await writeProtectedLocalStateFileAtomic(input.path,
                input.storage.sealJson({ purpose: 'usage_accounting_capture', value: state }));
            await store.load();
        },
        /** What this store's daemon would leave behind if it ended now. */
        async read(): Promise<LegacyNativeUsageCaptureState> {
            await store.saveReadPositions(true);
            const state = await store.load();
            const sources: LegacyNativeUsageCaptureState['sources'] = [];
            const identity = createNativeUsageAccountingIdentityCache(input);
            for (const { pendingCount, ...source } of state.sources) {
                const pending: LegacyNativeUsageCaptureState['sources'][number]['pending'] = [];
                const links = new Map<string, NativeUsageThreadLink>();
                let after = 0;
                while (pending.length < pendingCount) {
                    const page = await store.readPendingPage(source.sourceId, after);
                    if (!page.length) throw new Error('Pending page is missing fixture rows');
                    const keys = new Set<string>();
                    for (const { row } of page) {
                        pending.push(row);
                        const sessionKey = identity.nativeSessionKey(source.agent, source.sourceKey, row.nativeSessionId);
                        if (sessionKey) for (const [key] of nativeUsageLinkCandidates(sessionKey, row)) keys.add(key);
                    }
                    for (const [key, link] of await store.findLinks(source.sourceId, keys)) links.set(key, link);
                    after = page.at(-1)!.ordinal;
                }
                sources.push({ ...source, pending, ...(links.size ? { threadLinks: Object.fromEntries(links) } : {}) });
            }
            return { ...state, sources };
        },
    };
}
