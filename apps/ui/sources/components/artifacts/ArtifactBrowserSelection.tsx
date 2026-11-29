import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { useListMultiSelectionStoreSnapshot, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { useListSelectionBarPresence } from '@happier-dev/plugin-ui/advanced';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { SessionBoundActionToolContext } from '@happier-dev/protocol/actions/actionToolContext';

import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { openCatalogAction } from '@/components/sessions/actions/openCatalogAction';
import { SelectionActionBar } from '@/components/ui/selection/SelectionActionBar';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import { useArtifactFolderCommands } from './ArtifactFolderTree';
import { presentArtifactActionFailure } from './artifactActionFailure';
import { readArtifactActionFailure } from './artifactActionsClient';
import { useArtifactOperations } from './useArtifactOperations';

function artifactContext(artifact: DecryptedArtifact): SessionBoundActionToolContext {
    return { defaultArtifactId: artifact.id, ...(artifact.bodyVersion === undefined ? {} : {
        defaultArtifactRevision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
    }) };
}

/** All presentations consume one selection; the existing catalog runner and domain owners perform its effects. */
export function ArtifactBrowserSelection(props: Readonly<{
    store: ListMultiSelectionStore;
    artifacts: readonly DecryptedArtifact[];
    onDeleted: (artifactId: string) => void;
}>) {
    const scope = useActiveServerAccountScope();
    const selection = useListMultiSelectionStoreSnapshot(props.store);
    // This bar is the Collection's way out of the selection, so the Collection draws none of its own.
    useListSelectionBarPresence(props.store);
    const scopeKey = JSON.stringify([scope?.serverId, scope?.accountId]);
    React.useEffect(() => {
        const current = props.store.getSnapshot();
        props.store.updateScope({ scopeKey, visibleOrderedKeys: current.visibleOrderedKeys, eligibleKeys: current.eligibleKeys });
    }, [props.store, scopeKey]);
    const selected = React.useMemo(() => props.artifacts.filter(artifact => selection.selectedKeys.has(artifact.id)),
        [props.artifacts, selection.selectedKeys]);
    const enrichment = React.useMemo(() => scope && selection.scopeKey === scopeKey && selected.length ? {
        selectedActionTargets: selected.map(artifact => ({ kind: 'artifact' as const, id: artifact.id, serverId: scope.serverId,
            label: artifact.title || t('artifacts.untitled'), ...(artifact.bodyVersion === undefined ? {} : {
                artifactRevision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
            }) })),
    } : null, [scope, scopeKey, selected, selection.scopeKey]);
    usePublishCurrentUiContext(enrichment);
    const [running, setRunning] = React.useState(false);
    const forget = (id: string) => {
        const current = props.store.getSnapshot();
        if (current.scopeKey !== selection.scopeKey) return;
        props.store.setSelectedKeys([...current.selectedKeys].filter(key => key !== id));
    };
    const operations = useArtifactOperations(null, id => { forget(id); props.onDeleted(id); });
    const folders = useArtifactFolderCommands();
    const remove = async () => {
        const manageable = selected.filter(artifact => artifact.isDecrypted !== false && readArtifactAccessCapabilities(artifact.access).canManage);
        if (running || !manageable.length) return;
        setRunning(true);
        try {
            // Header-only inventory resolves its first draft through the same content owner as ordinary deletion.
            const first = await operations.prepareRemoval(manageable[0]!);
            if (!first || first.bodyVersion === undefined) throw new Error('artifact_content_unavailable');
            await openCatalogAction({ spec: getActionSpec('artifact.delete'), context: artifactContext(first),
                execute: () => operations.removeArtifact(first, false),
                targets: manageable.map(artifact => ({ context: artifactContext(artifact.id === first.id ? first : artifact),
                    label: artifact.title || t('artifacts.untitled'),
                    execute: () => operations.removeArtifact(artifact.id === first.id ? first : artifact, false) })) });
        } catch (error) {
            alertActionFailure(presentArtifactActionFailure(readArtifactActionFailure(error), t('artifacts.deleteError')));
        } finally { setRunning(false); }
    };
    const move = async () => {
        if (running || !folders.canWrite || !selected.length) return;
        const execute = async (artifact: DecryptedArtifact, input: unknown) => {
            const result = await folders.execute('artifact.folder.set', input as Readonly<Record<string, unknown>>);
            forget(artifact.id);
            return { ok: true as const, result };
        };
        await openCatalogAction({ spec: getActionSpec('artifact.folder.set'), context: artifactContext(selected[0]!),
            initialInput: { expectedRevision: folders.catalog.revision },
            execute: input => execute(selected[0]!, input),
            targets: selected.map(artifact => ({ context: artifactContext(artifact), label: artifact.title || t('artifacts.untitled'),
                execute: input => execute(artifact, input) })) });
    };
    return <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.artifacts} testID="artifacts:selection" placement="pinned" visible={selection.count > 0}
        label={t('sessionsList.selectionSelectedCount', { count: selection.count })} count={selection.count}
        actions={[
            { id: 'move', label: t('artifacts.browser.folders.moveTo'), testID: 'artifacts:selection:move', disabled: running || !folders.canWrite,
                renderIcon: (color: string, size: number) => <Icon name="folder-open" size={size} color={color} />,
                onPress: () => fireAndForget(move(), { tag: 'ArtifactBrowserSelection.move' }) },
            { id: 'delete', label: t('artifacts.delete'), testID: 'artifacts:selection:delete', emphasis: 'destructive',
                renderIcon: (color: string, size: number) => <Icon name="trash" size={size} color={color} />,
                disabled: running || !selected.some(artifact => readArtifactAccessCapabilities(artifact.access).canManage), busy: running,
                onPress: () => fireAndForget(remove(), { tag: 'ArtifactBrowserSelection.delete' }) },
        ]}
        dismiss={{ label: t('common.cancel'), testID: 'artifacts:selection:dismiss', disabled: running, onPress: () => props.store.exit() }} />;
}
