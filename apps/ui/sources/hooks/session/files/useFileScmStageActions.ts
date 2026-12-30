import * as React from 'react';

import {
    sessionScmChangeInclude,
    sessionScmChangeExclude,
} from '@/sync/ops';
import { storage } from '@/sync/domains/state/storageStore';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { Modal } from '@/modal';
import { t } from '@/text';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { buildPatchFromSelectedDiffLines } from '@/scm/scmPatchSelection';
import { evaluateScmOperationPreflight } from '@/scm/core/operationPolicy';
import { isAtomicCommitStrategy, type ScmCommitStrategy } from '@/scm/settings/commitStrategy';
import { getScmUserFacingError } from '@/scm/operations/userFacingErrors';
import { withSessionProjectScmOperationLock } from '@/scm/operations/withOperationLock';
import { reportSessionScmOperation, trackBlockedScmOperation } from '@/scm/operations/reporting';
import { tracking } from '@/track';
import { applyFileStageAction } from '@/scm/operations/applyFileStageAction';
import { alertScmOperationFailure, tryShowDaemonUnavailableAlertForScmOperationFailure } from '@/scm/operations/scmDaemonUnavailableAlert';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { isScmActionNotRun, readUiScmActionFailure } from '@/sync/ops/scm/scmActionInvocation';

type DiffMode = 'included' | 'pending' | 'both';

export function useFileScmStageActions(input: {
    sessionId: string;
    serverId?: string;
    sessionPath: string | null;
    filePath: string;
    scmSnapshot: ScmWorkingSnapshot | null;
    scmWriteEnabled: boolean;
    scmCommitStrategy: ScmCommitStrategy;
    includeExcludeEnabled: boolean;
    diffMode: DiffMode;
    diffContent: string | null;
    lineSelectionEnabled: boolean;
    selectedLineKeys: Set<string>;
    refreshAll: () => Promise<void>;
    setSelectedLineKeys: React.Dispatch<React.SetStateAction<Set<string>>>;
}) {
    const {
        sessionId,
        serverId,
        sessionPath,
        filePath,
        scmSnapshot,
        scmWriteEnabled,
        scmCommitStrategy,
        includeExcludeEnabled,
        diffMode,
        diffContent,
        lineSelectionEnabled,
        selectedLineKeys,
        refreshAll,
        setSelectedLineKeys,
    } = input;

    const [isApplyingStage, setIsApplyingStage] = React.useState(false);
    const mountedRef = useMountedRef();

    const setIsApplyingStageSafe = React.useCallback((value: boolean) => {
        if (!mountedRef.current) return;
        setIsApplyingStage(value);
    }, [mountedRef]);

    const handleStage = React.useCallback(async (stage: boolean) => {
        if (!sessionId) return;
        if (isAtomicCommitStrategy(scmCommitStrategy)) {
            await applyFileStageAction({
                sessionId,
                serverId,
                sessionPath,
                filePath,
                snapshot: scmSnapshot,
                scmWriteEnabled,
                commitStrategy: scmCommitStrategy,
                stage,
                surface: 'file',
                shouldContinue: () => mountedRef.current,
            });
            return;
        }

        setIsApplyingStageSafe(true);
        try {
            await applyFileStageAction({
                sessionId,
                serverId,
                sessionPath,
                filePath,
                snapshot: scmSnapshot,
                scmWriteEnabled,
                commitStrategy: scmCommitStrategy,
                stage,
                surface: 'file',
                refreshAll: async () => {
                    if (!mountedRef.current) return;
                    await refreshAll();
                },
                shouldContinue: () => mountedRef.current,
            });
        } finally {
            setIsApplyingStageSafe(false);
        }
    }, [filePath, scmCommitStrategy, scmSnapshot, scmWriteEnabled, refreshAll, serverId, sessionId, sessionPath, mountedRef, setIsApplyingStageSafe]);

    const applySelectedLines = React.useCallback(async (): Promise<boolean> => {
        if (!sessionId || !sessionPath || !diffContent) return false;
        if (selectedLineKeys.size === 0) return false;
        if (!lineSelectionEnabled) return false;
        const atomicVirtualLineSelectionEnabled = isAtomicCommitStrategy(scmCommitStrategy)
            && scmSnapshot?.capabilities?.writeCommitLineSelection === true;
        if (!includeExcludeEnabled && !atomicVirtualLineSelectionEnabled) return false;

        const stageSelected = diffMode !== 'included';
        if (atomicVirtualLineSelectionEnabled && diffMode !== 'pending') {
            Modal.alert(t('common.error'), t('files.stageActions.selectPendingDiffMode'));
            return false;
        }

        const patch = buildPatchFromSelectedDiffLines(diffContent, selectedLineKeys, {
            mode: stageSelected ? 'stage' : 'unstage',
        });
        if (!patch) {
            Modal.alert(t('common.error'), t('files.stageActions.unableToBuildPatchFromSelection'));
            return false;
        }

        if (atomicVirtualLineSelectionEnabled) {
            try {
                storage.getState().unmarkSessionProjectScmCommitSelectionPaths(sessionId, [filePath], serverId);
                storage.getState().upsertSessionProjectScmCommitSelectionPatch(sessionId, {
                    path: filePath,
                    patch,
                }, serverId);
                reportSessionScmOperation({
                    state: storage.getState(),
                    sessionId,
                    ...(serverId ? { serverId } : {}),
                    operation: 'stage',
                    status: 'success',
                    path: filePath,
                    detail: `${filePath} (${selectedLineKeys.size} selected lines)`,
                    surface: 'file',
                    tracking,
                });
                setSelectedLineKeys(new Set());
                return true;
            } catch (error) {
                const message = error instanceof Error ? error.message : t('files.stageActions.diffChangedRefreshAndReselect');
                Modal.alert(t('common.error'), message);
                return false;
            }
        }

        const preflight = evaluateScmOperationPreflight({
            intent: stageSelected ? 'stage' : 'unstage',
            scmWriteEnabled,
            sessionPath,
            snapshot: scmSnapshot,
            commitStrategy: scmCommitStrategy,
        });
        if (!preflight.allowed) {
            trackBlockedScmOperation({
                operation: stageSelected ? 'stage' : 'unstage',
                reason: 'preflight',
                message: preflight.message,
                surface: 'file',
                tracking,
            });
            Modal.alert(t('common.error'), preflight.message);
            return false;
        }

        let applied = false;
        const lockResult = await withSessionProjectScmOperationLock({
            state: storage.getState(),
            sessionId,
            ...(serverId ? { serverId } : {}),
            operation: stageSelected ? 'stage' : 'unstage',
            run: async () => {
                setIsApplyingStageSafe(true);
                try {
                    const response = stageSelected
                        ? await sessionScmChangeInclude(sessionId, { patch }, serverId)
                        : await sessionScmChangeExclude(sessionId, { patch }, serverId);

                    // Declined, or waiting on an approval: nothing ran and nothing failed.
                    if (isScmActionNotRun(response)) return;

                    if (!response.success) {
                        const errorMessage = getScmUserFacingError({
                            ...response,
                            errorCode: response.errorCode,
                            error: response.error,
                            fallback: response.error || t('files.stageActions.diffChangedRefreshAndReselect'),
                        });
                        reportSessionScmOperation({
                            failure: readUiScmActionFailure(response) ?? undefined,
                            state: storage.getState(),
                            sessionId,
                            ...(serverId ? { serverId } : {}),
                            operation: stageSelected ? 'stage' : 'unstage',
                            status: 'failed',
                            path: filePath,
                            detail: errorMessage,
                            errorCode: response.errorCode,
                            surface: 'file',
                            tracking,
                        });
                        const shownDaemonUnavailable = tryShowDaemonUnavailableAlertForScmOperationFailure({
                            failure: readUiScmActionFailure(response),
                            errorCode: response.errorCode,
                            onRetry: () => {
                                void applySelectedLines();
                            },
                            shouldContinue: () => mountedRef.current,
                        });
                        if (!shownDaemonUnavailable) {
                            alertScmOperationFailure({ failure: readUiScmActionFailure(response), message: errorMessage });
                        }
                        return;
                    }

                    reportSessionScmOperation({
                        state: storage.getState(),
                        sessionId,
                        ...(serverId ? { serverId } : {}),
                        operation: stageSelected ? 'stage' : 'unstage',
                        status: 'success',
                        path: filePath,
                        detail: `${filePath} (${selectedLineKeys.size} selected lines)`,
                        surface: 'file',
                        tracking,
                    });
                    if (mountedRef.current) {
                        setSelectedLineKeys(new Set());
                    }
                    applied = true;
                    await scmStatusSync.invalidateFromMutationAndAwait(sessionId, serverId);
                    if (mountedRef.current) {
                        await refreshAll();
                    }
                } finally {
                    setIsApplyingStageSafe(false);
                }
            },
        });
        if (!lockResult.started) {
            trackBlockedScmOperation({
                operation: stageSelected ? 'stage' : 'unstage',
                reason: 'lock',
                message: lockResult.message,
                surface: 'file',
                tracking,
            });
            Modal.alert(t('common.error'), lockResult.message);
            return false;
        }
        return applied;
    }, [
        diffContent,
        diffMode,
        filePath,
        scmSnapshot,
        scmWriteEnabled,
        scmCommitStrategy,
        lineSelectionEnabled,
        includeExcludeEnabled,
        refreshAll,
        selectedLineKeys,
        serverId,
        sessionId,
        sessionPath,
        setSelectedLineKeys,
        mountedRef,
        setIsApplyingStageSafe,
    ]);

    return {
        isApplyingStage,
        handleStage,
        applySelectedLines,
    };
}
