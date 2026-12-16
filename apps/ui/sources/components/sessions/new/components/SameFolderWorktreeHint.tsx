import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { isFirstPartyGitScmBackendId } from '@/scm/registry/firstPartyScmBackendIdentity';
import { useProjectSessionDefaults, useProjectSessionDefaultsEditor } from '@/hooks/projects/useProjectSessionDefaults';
import { useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { useStorage } from '@/sync/domains/state/storage';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { pathsAreSameWorktree } from '@/components/sessions/new/modules/worktreePathComparison';
import { hasWorkingSessionInSameFolder } from '@/components/sessions/new/hooks/screenModel/sameFolderWorkingSessions';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { NewSessionCheckoutCreationDraft } from '@/sync/domains/state/newSessionCheckoutDraft';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';

const SAME_FOLDER_WORKTREE_SCOPE = Object.freeze({ isDataReady: true, sessions: true });

const styles = StyleSheet.create(theme => ({
    row: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8 },
    action: { color: theme.colors.text.link },
}));

export function SameFolderWorktreeHint(props: Readonly<{
    serverId: string;
    machineId: string;
    path: string;
    machineHomeDir: string | null;
    machinePlatform: string | null;
    snapshot: ScmWorkingSnapshot | null;
    composerProjectDefaults?: ReturnType<typeof useProjectSessionDefaults>;
    checkoutCreationDraft: NewSessionCheckoutCreationDraft | null;
    quickCreateWorktreeRef: React.MutableRefObject<(() => void) | null>;
    sameFolderSelectedRef: React.MutableRefObject<(() => void) | null>;
}>) {
    // Select only the primitive working boolean under the explicit ready+sessions scope so
    // getSessionStatus cannot transitively capture sessionMessages during live streaming, and
    // unrelated session updates never re-render this component or allocate Object.values().
    const selectWorking = React.useCallback((state: { isDataReady: boolean; sessions: Record<string, import("@/sync/domains/state/storageTypes").Session> }) => (
        state.isDataReady && hasWorkingSessionInSameFolder({
            sessions: state.sessions, serverId: props.serverId, machineId: props.machineId,
            path: props.path, machineHomeDir: props.machineHomeDir, machinePlatform: props.machinePlatform,
        })
    ), [props.serverId, props.machineId, props.path, props.machineHomeDir, props.machinePlatform]);
    const working = useStorage(selectWorking, SAME_FOLDER_WORKTREE_SCOPE);
    const refs = useProjectAccountWorkspaceRefs(working);
    const projectRef = React.useMemo(() => {
        const matching = (refs ?? []).filter(ref => !isManagedWorkspaceRefV2(ref)
            && ref.serverId === props.serverId && ref.machineId === props.machineId
            && pathsAreSameWorktree(ref.rootPath, props.path, props.machineHomeDir, props.machinePlatform));
        if (matching.length !== 1) return undefined;
        const project = projectWorkspaceRefV1(matching[0]!);
        return project ? { serverId: project.serverId, projectKey: project.projectKey } : undefined;
    }, [refs, props.serverId, props.machineId, props.path, props.machineHomeDir, props.machinePlatform]);
    const read = useProjectSessionDefaults({ ...(projectRef ? { projectRef } : {}), demanded: working && Boolean(projectRef),
        reusePersonalProjectRead: props.composerProjectDefaults });
    const editor = useProjectSessionDefaultsEditor({ read, scope: 'personal-project' });
    const key = JSON.stringify([props.serverId, props.machineId, props.path, projectRef]);
    const appliedRef = React.useRef<string | null>(null);
    const available = working && props.snapshot?.repo.isRepo === true
        && isFirstPartyGitScmBackendId(props.snapshot.repo.backendId)
        && Boolean(props.snapshot.branch.head);
    const chooseOwn = React.useCallback(() => {
        if (!available || !props.quickCreateWorktreeRef.current) return;
        appliedRef.current = key;
        props.quickCreateWorktreeRef.current();
        if (editor.access.editable) void editor.save({ ...editor.defaults, preferredLocalCheckout: 'own_worktree' })
            .catch(error => Modal.alert(t('common.error'), getErrorMessage(error)));
    }, [available, editor, key, props.quickCreateWorktreeRef]);
    React.useEffect(() => {
        props.sameFolderSelectedRef.current = () => {
            appliedRef.current = key;
            if (editor.access.editable) void editor.save({ ...editor.defaults, preferredLocalCheckout: 'same_folder' })
                .catch(error => Modal.alert(t('common.error'), getErrorMessage(error)));
        };
        return () => { props.sameFolderSelectedRef.current = null; };
    }, [editor, key, props.sameFolderSelectedRef]);
    React.useEffect(() => {
        if (!available || props.checkoutCreationDraft || editor.defaults.preferredLocalCheckout !== 'own_worktree'
            || appliedRef.current === key || !props.quickCreateWorktreeRef.current) return;
        appliedRef.current = key;
        props.quickCreateWorktreeRef.current();
    }, [available, editor.defaults.preferredLocalCheckout, key, props.checkoutCreationDraft, props.quickCreateWorktreeRef]);
    if (!available || props.checkoutCreationDraft) return null;
    return <View style={styles.row}><Text>{t('newSession.checkout.otherSessionWorkingHere')} · </Text>
        <Pressable accessibilityRole="button" testID="same-folder-own-worktree"
        onPress={chooseOwn}><Text style={styles.action}>{t('newSession.checkout.useOwnWorktree')}</Text></Pressable></View>;
}
