import * as React from 'react';
import { readPromptDocInLibrary, type PromptLibraryListItem } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { PublicActionResultById } from '@happier-dev/protocol/actions/actionSpecs';
import type { PromptInvocationEntryV1 } from '@happier-dev/protocol/prompts/library/promptInvocationsV1';
import type { PromptFoldersV1 } from '@happier-dev/protocol/prompts/library/promptFoldersV1';
import { PromptDocReadResultV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiPromptLibraryArtifactStore, withUiPromptLibraryArtifactReader } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import { observePromptLibraryCatalog, readPromptLibraryCatalogInCapturedAccount } from '@/sync/engine/settings/promptLibraryCatalogEngine';

type Inventory = Readonly<{
    serverId: string | null;
    documents: readonly PromptLibraryListItem[];
    invocations: readonly PromptInvocationEntryV1[];
    folders: readonly PromptFoldersV1['folders'][number][];
    coverage: 'complete' | 'partial' | 'unavailable';
}>;
const EMPTY: Inventory = { serverId: null, documents: [], invocations: [], folders: [], coverage: 'unavailable' };

/** Mounted only while the picker is open; all work shares this exact Account lifetime. */
export function usePromptPickerLibrary(serverId: string) {
    const [inventory, setInventory] = React.useState<Inventory>(EMPTY);
    const [isLoading, setLoading] = React.useState(true);
    const [error, setError] = React.useState(false);
    const [refresh, setRefresh] = React.useState(0);
    const resource = React.useRef<{
        serverId: string;
        account: () => Promise<LazyActionAccountContext>;
        signal: AbortSignal;
        reads: Map<string, Promise<string>>;
        adoptionsDuringLoad: Map<string, PromptLibraryListItem> | null;
    } | null>(null);

    React.useEffect(() => {
        const controller = new AbortController();
        let account: Promise<LazyActionAccountContext> | undefined;
        const current: NonNullable<typeof resource.current> = {
            serverId,
            account: () => account ??= captureLazyActionAccountContext(serverId, controller.signal),
            signal: controller.signal,
            reads: new Map(),
            adoptionsDuringLoad: new Map(),
        };
        let retireSubscription: Readonly<{ dispose: () => void }> | undefined;
        let releaseCatalog: (() => void) | undefined;
        resource.current = current;
        setLoading(true);
        setError(false);
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, signal: controller.signal };
        const publish = (library: PublicActionResultById['prompts.library.list'],
            invocations: Inventory['invocations'], folders: Inventory['folders']) => {
            if (resource.current === current && !controller.signal.aborted) {
                let documents: Inventory['documents'] = library.items;
                if (current.adoptionsDuringLoad?.size) {
                    const listed = new Set(library.items.map(item => item.artifactId));
                    const missing = [...current.adoptionsDuringLoad.values()].filter(item => !listed.has(item.artifactId));
                    documents = [...missing.reverse(), ...library.items];
                }
                setInventory({ serverId, documents, invocations, folders, coverage: library.coverage });
            }
        };
        const load = async () => {
            const { executeBeforeDefaultActionCapture, executeDefaultActionInCapturedAccount } = await import('@/sync/ops/actions/defaultActionExecutor');
            await executeBeforeDefaultActionCapture('prompts.library.list', {}, context, result => {
                if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
                publish(result.result as PublicActionResultById['prompts.library.list'], [], []);
            }, async () => {
                const captured = await current.account();
                if (controller.signal.aborted || resource.current !== current) return;
                releaseCatalog = observePromptLibraryCatalog({ serverId: captured.serverId, accountId: captured.accountId });
                retireSubscription = captured.accountLifetime.onRetire(() => {
                    if (resource.current !== current) return;
                    setInventory(EMPTY);
                    setError(true);
                    setLoading(false);
                    controller.abort();
                });
                const result = await executeDefaultActionInCapturedAccount(captured, 'prompts.library.list', {}, {
                    surface: 'ui', authority: 'present_user', serverId, expectedAccountId: captured.accountId, signal: controller.signal,
                });
                if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
                const library = result.result as PublicActionResultById['prompts.library.list'];
                // The admitted Action already acquired the catalog through this engine.
                // Consume that projection rather than launching a parallel organization read.
                const projection = await readPromptLibraryCatalogInCapturedAccount(captured, controller.signal);
                captured.assertCurrent();
                const invocations = readPromptLibraryCatalogRecordV1({ ...projection, key: 'invocations' });
                const folders = readPromptLibraryCatalogRecordV1({ ...projection, key: 'folders' });
                if (invocations.status !== 'ready' || invocations.record.key !== 'invocations'
                    || folders.status !== 'ready' || folders.record.key !== 'folders') throw new Error('prompt_picker_catalog_unavailable');
                publish(library, invocations.record.value.entries, folders.record.value.folders);
            });
        };
        void load().catch(() => {
            if (!controller.signal.aborted && resource.current === current) setError(true);
        }).finally(() => {
            current.adoptionsDuringLoad = null;
            if (!controller.signal.aborted && resource.current === current) setLoading(false);
        });
        return () => {
            retireSubscription?.dispose();
            releaseCatalog?.();
            controller.abort();
            if (resource.current === current) resource.current = null;
            void account?.then((captured) => captured.dispose(), () => {});
        };
    }, [serverId, refresh]);

    const read = React.useCallback((artifactId: string, targetServerId?: string | null): Promise<string> => {
        const current = resource.current;
        if (!current || current.signal.aborted) return Promise.reject(new Error('prompt_picker_closed'));
        const ref = { kind: 'doc' as const, artifactId, ...(targetServerId ? { serverId: targetServerId } : {}) };
        const key = JSON.stringify([ref.serverId ?? null, artifactId]);
        const existing = current.reads.get(key);
        if (existing) return existing;
        const pending = import('@/sync/ops/actions/defaultActionExecutor').then(({ executeBeforeDefaultActionCapture }) =>
            executeBeforeDefaultActionCapture('prompt_doc.get', { artifactId }, {
                surface: 'ui', serverId: targetServerId ?? serverId, signal: current.signal,
            }, result => {
                if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
                return PromptDocReadResultV1Schema.parse(result.result).markdown;
            }, async () => {
                const account = await current.account();
                account.assertCurrent();
                const result = await withUiPromptLibraryArtifactReader((reader) => readPromptDocInLibrary({
                    store: { ...createUiPromptLibraryArtifactStore(account.workflowArtifacts), read: () => reader.readArtifact(ref) },
                    artifactId, signal: current.signal,
                }), { accountContext: account, signal: current.signal });
                account.assertCurrent();
                if (!result.ok) throw new Error(result.errorCode);
                return result.markdown;
            }));
        current.reads.set(key, pending);
        void pending.finally(() => {
            if (current.reads.get(key) === pending) current.reads.delete(key);
        }).catch(() => {});
        return pending;
    }, [serverId]);

    const setFavorite = React.useCallback(async (artifactId: string, favorite: boolean) => {
        const current = resource.current;
        if (!current || current.signal.aborted) throw new Error('prompt_picker_closed');
        const { executeBeforeDefaultActionCapture, executeDefaultActionInCapturedAccount } = await import('@/sync/ops/actions/defaultActionExecutor');
        const input = { artifactId, favorite };
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, signal: current.signal };
        const result = await executeBeforeDefaultActionCapture('prompt_doc.favorite.set', input, context, outcome => outcome, async () => {
            const account = await current.account();
            account.assertCurrent();
            const execution = await executeDefaultActionInCapturedAccount(account, 'prompt_doc.favorite.set', input, {
                ...context, serverId: account.serverId, expectedAccountId: account.accountId,
            });
            account.assertCurrent();
            return execution;
        });
        if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
        if (resource.current === current) {
            const adopted = current.adoptionsDuringLoad?.get(artifactId);
            if (adopted) current.adoptionsDuringLoad?.set(artifactId, { ...adopted, favorite });
            setInventory((previous) => ({ ...previous, documents: previous.documents.map((doc) => doc.artifactId === artifactId ? { ...doc, favorite } : doc) }));
        }
    }, [serverId]);

    // A prompt this picker just created (Save in place) joins the listing at once; the next open re-lists.
    const adopt = React.useCallback((item: PromptLibraryListItem) => {
        const current = resource.current;
        if (!current || current.signal.aborted || current.serverId !== serverId) return;
        current.adoptionsDuringLoad?.set(item.artifactId, item);
        setInventory((previous) => {
            const inventory = previous.serverId === serverId ? previous : EMPTY;
            return { ...inventory, serverId, documents: [item, ...inventory.documents.filter(doc => doc.artifactId !== item.artifactId)] };
        });
    }, [serverId]);

    return { ...(inventory.serverId === serverId ? inventory : EMPTY), isLoading, error, read, setFavorite, adopt, retry: () => setRefresh((value) => value + 1) };
}
