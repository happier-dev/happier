import * as React from 'react';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { projectPickerOptions, type ProjectPickerOption } from '@/components/projects/useProjectPickerOptions';
import { ProjectPicker } from '@/components/projects/ProjectPicker';
import type { PopoverAnchor } from '@/components/ui/popover';
import { SELECTION_LIST_MODAL_MAX_HEIGHT, resolveSelectionListModalHeightBehavior } from '@/components/ui/selectionList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { peekScopedAccountEncryptionMode, readScopedAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { Modal } from '@/modal';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionAcceptedWorkspaceContext } from '@/sync/domains/session/sessionAcceptedWorkspace';
import type { Session } from '@/sync/domains/state/storageTypes';
import { projectGroupIdentityKey, readProjectTitle } from '@/sync/domains/workspaces/projectGroupDisplay';
import { withAddressedProjectCheckoutRows } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { readSessionProjectSelection, setSessionProjectSelection } from '@/sync/ops/connectedAccounts/sessionProjectSelection';
import { isProjectAccountRowsCensusComplete } from '@/sync/store/domains/projectAccountRows';
import { t } from '@/text';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

const PICKER_ID = 'session-project-picker';
const NO_PROJECTS: readonly ProjectPickerOption[] = [];

type ProjectPickerRequest = Readonly<{
    session: Session;
    lifetime: ServerAccountScopeLifetime;
    signal?: AbortSignal;
    anchor?: PopoverAnchor;
}>;

function pickerChrome(anchor: PopoverAnchor | undefined, subtitle?: string) {
    return createAnchoredPickerChrome({ title: t('session.actionMenu.changeProject'), subtitle, testID: PICKER_ID, anchor });
}

export function presentSessionProjectPicker(request: ProjectPickerRequest) {
    if (request.signal?.aborted) return;
    Modal.show({
        component: SessionProjectPicker,
        props: request,
        chrome: pickerChrome(request.anchor),
    });
}

async function readPicker(input: Pick<ProjectPickerRequest, 'session' | 'lifetime'>, signal: AbortSignal) {
    const { session, lifetime } = input;
    const { scope } = lifetime;
    if (session.encryptionMode === 'plain'
        && (peekScopedAccountEncryptionMode(scope) ?? await readScopedAccountEncryptionMode(scope, signal)) === 'e2ee') {
        return { status: 'legacy_plain_session' } as const;
    }
    const [selection, rows] = await Promise.all([
        readSessionProjectSelection({ sessionId: session.id, scope, signal }),
        withAddressedProjectCheckoutRows(lifetime, (rows, signal) => rows.read(signal), signal),
    ]);
    if (!selection || !rows || !isProjectAccountRowsCensusComplete(rows)) return null;

    let currentProject: QualifiedProjectKeyV1 | undefined;
    if (selection.workspaceRef) {
        const { id, serverId } = selection.workspaceRef;
        const checkout = resolveWorkspaceRefById(rows.workspaceRefs, id, serverId);
        if (checkout.kind === 'resolved' && checkout.ref) currentProject = projectWorkspaceRefV1(checkout.ref);
    } else if (selection.hasProject) {
        currentProject = readSessionAcceptedWorkspaceContext(session, scope, rows).projectKey;
    }
    const { workspaceRefs, organizations } = rows;
    const { machineId, installationId, hasProject } = selection;
    const projects = projectPickerOptions({ serverId: scope.serverId, workspaceRefs, organizations, machineId });
    const currentProjectId = currentProject ? projectGroupIdentityKey(currentProject) : undefined;
    const listedProject = projects.find(project => projectGroupIdentityKey(project) === currentProjectId);
    const currentName = hasProject
        ? listedProject?.label ?? (currentProject ? readProjectTitle(rows, currentProject) : null) ?? t('common.unavailable')
        : undefined;
    return { status: 'ready' as const, projects, currentProject: listedProject ?? currentProject, currentName, hasProject,
        placement: { machineId, installationId } };
}

function SessionProjectPicker({ session, lifetime, signal, anchor, onClose, setChrome }: ProjectPickerRequest & CustomModalInjectedProps) {
    const [result, setResult] = React.useState<Awaited<ReturnType<typeof readPicker>>>();
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [writeFailed, setWriteFailed] = React.useState(false);
    const activeRequest = React.useRef<AbortSignal | null>(null);
    React.useEffect(() => {
        const abort = new AbortController();
        const request = mergeAbortSignals([signal, abort.signal]);
        activeRequest.current = request.signal;
        const settle = (next: Awaited<ReturnType<typeof readPicker>>) => {
            if (!request.signal.aborted) setResult(next);
        };
        const close = () => onClose();
        if (signal?.aborted) close();
        else {
            signal?.addEventListener('abort', close, { once: true });
            setResult(undefined);
            void readPicker({ session, lifetime }, request.signal).then(settle, () => settle(null));
        }
        return () => {
            abort.abort();
            request.dispose();
            signal?.removeEventListener('abort', close);
            activeRequest.current = null;
        };
    }, [attempt, lifetime, onClose, session, signal]);

    const selection = result?.status === 'ready' ? result : null;
    const [saving, save] = useHappyAction(async (project: QualifiedProjectKeyV1 | null) => {
        const signal = activeRequest.current;
        if (!selection || !signal || signal.aborted) return;
        setWriteFailed(false);
        try {
            const saved = await setSessionProjectSelection({
                scope: lifetime.scope, sessionId: session.id, project, placement: selection.placement, signal,
            });
            if (signal.aborted) return;
            if (saved) onClose();
            else setWriteFailed(true);
        } catch (error) {
            if (signal.aborted) return;
            setWriteFailed(true);
            throw error;
        }
    });

    useModalCardChrome(setChrome, pickerChrome(anchor, selection?.currentName
        ? t('session.actionMenu.currentProject', { name: selection.currentName }) : undefined));
    const retryRead = () => {
        setWriteFailed(false);
        setResult(undefined);
        retry();
    };
    return <ProjectPicker
        projects={selection?.projects ?? NO_PROJECTS}
        project={selection?.currentProject ?? null}
        pending={saving}
        testID={PICKER_ID + '.list'}
        listAccessibilityLabel={t('session.actionMenu.changeProject')}
        currentUiContextCommandScope={PICKER_ID}
        currentUiContextForegroundOverlay
        stepId={PICKER_ID}
        searchPlaceholder={t('projects.searchPlaceholder')}
        clearOption={selection?.hasProject ? { id: 'remove', label: t('session.actionMenu.removeFromProject'), placement: 'last' } : undefined}
        maxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
        heightBehavior={resolveSelectionListModalHeightBehavior()}
        onRequestClose={onClose}
        contentState={result === undefined
            ? <SurfaceStateCard size="line" kind="loading" title={t('projects.identity.rowsLoadingTitle')} />
            : result === null
                ? <SurfaceStateCard size="line" kind="unavailable" title={t('projects.identity.rowsUnavailableTitle')}
                    action={{ label: t('common.retry'), onPress: retryRead }} />
                : result.status === 'legacy_plain_session'
                    ? <SurfaceStateCard size="line" kind="unavailable" title={t('session.actionMenu.projectRequiresEncryptedSession')} />
                    : result.projects.length === 0 && !result.hasProject
                        ? <SurfaceStateCard size="line" kind="empty" title={t('projects.emptyTitle')} />
                        : undefined}
        bodyHeader={writeFailed ? <SurfaceStateCard size="line" kind="error" title={t('common.saveError')}
            action={{ label: t('common.retry'), onPress: retryRead }} /> : undefined}
        onSelect={save}
    />;
}
