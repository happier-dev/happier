import * as React from 'react';
import { projectChangedFilesAttribution } from '@happier-dev/protocol/sessions/changes/mergeTurnChangeSets';
import type { CheckpointOverlapObservation, FileChangeEvidence, RepositoryCheckpointTurnMetadata, SessionChangeAttribution, SessionChangeSet, SessionChangeSetFile, TurnChangeSet } from '@happier-dev/protocol/sessions/changes/types';

import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { SessionAttributedFile } from '@/scm/scmAttribution';
import { selectScmChangedFiles, snapshotToScmStatusFiles, type ScmFileStatus, type ScmStatusFiles } from '@/scm/scmStatusFiles';
import { deriveSessionWorkingTreeProjection } from '@/sync/domains/session/changes/derivation/deriveSessionWorkingTreeProjection';
import { buildScmFileStatusFromChangeEvidence } from '@/scm/scmEvidenceFileStatus';


type UseChangedFilesDataInput = {
    sessionId: string;
    scmSnapshot: ScmWorkingSnapshot | null;
    searchQuery: string;
    showAllRepositoryFiles: boolean;
    /** Canonical Session lifecycle identity, even when no Diff row was published. */
    latestTurnId?: string | null;
    latestTurnChangeSet?: SessionChangeSet | null;
    latestTurnEvidence?: TurnChangeSet | null;
    sessionChangeSet?: SessionChangeSet | null;
    /**
     * Optional performance knob for repository-only surfaces (e.g. SCM sidebar commit list)
     * that never need session attribution. When false, skip attribution work entirely.
     *
     * Defaults to true to preserve existing behavior.
     */
    computeAttribution?: boolean;
};

export type UseChangedFilesDataResult = {
    sessionAttribution: SessionChangeAttribution;
    sessionCheckpointOverlap: CheckpointOverlapObservation;
    showTurnViewToggle: boolean;
    showTurnAgentReportedViewToggle: boolean;
    showTurnCheckpointViewToggle: boolean;
    turnCheckpointMetadata: RepositoryCheckpointTurnMetadata | null;
    showSessionViewToggle: boolean;
    scmStatusFiles: ScmStatusFiles | null;
    changedFilesCount: number;
    shouldShowAllFiles: boolean;
    allRepositoryChangedFiles: ScmFileStatus[];
    turnAttributedFiles: SessionAttributedFile[];
    turnAgentReportedFiles: SessionAttributedFile[];
    turnCheckpointFiles: SessionAttributedFile[];
    turnRepositoryOnlyFiles: ScmFileStatus[];
    sessionAttributedFiles: SessionAttributedFile[];
    repositoryOnlyFiles: ScmFileStatus[];
};

type ScopedProjectionResult = Readonly<{
    attributedFiles: SessionAttributedFile[];
    repositoryOnlyFiles: ScmFileStatus[];
}>;

const UNAVAILABLE_SESSION_ATTRIBUTION: SessionChangeAttribution = Object.freeze({
    confidence: 'unknown',
    reason: 'unavailable',
});

const EMPTY_SCOPE_RESULT = (allRepositoryChangedFiles: ScmFileStatus[]): ScopedProjectionResult => ({
    attributedFiles: [],
    repositoryOnlyFiles: allRepositoryChangedFiles,
});

function buildAttributedScope(params: Readonly<{
    allRepositoryChangedFiles: readonly ScmFileStatus[];
    filesByPath: ReadonlyMap<string, ScmFileStatus>;
    projection: NonNullable<ReturnType<typeof deriveSessionWorkingTreeProjection>>;
    includeUnmatchedEvidence?: boolean;
    evidenceByFilePath: ReadonlyMap<string, readonly FileChangeEvidence[]>;
}>): ScopedProjectionResult {
    const qualify = (change: SessionChangeSetFile): Omit<SessionAttributedFile, 'file'> => ({
        turns: change.turns,
        content: { source: change.source, confidence: change.confidence },
        attribution: change.attribution,
        checkpointOverlap: change.checkpointOverlap,
        evidence: params.evidenceByFilePath.get(change.filePath) ?? [],
    });
    const { filesByPath } = params;
    const matchedAttributedFiles = params.projection.matchedFiles
        .map((match) => {
            const file = filesByPath.get(match.repositoryPath);
            if (!file) return null;
            return { file, ...qualify(match.sessionChange) };
        })
        .filter((entry): entry is SessionAttributedFile => entry !== null);
    const matchedPaths = new Set(matchedAttributedFiles.map((entry) => entry.file.fullPath));
    const unmatchedAttributedFiles = params.includeUnmatchedEvidence === true
        ? params.projection.unmatchedSessionFiles
            .map((file) => ({
                file: buildScmFileStatusFromChangeEvidence(file),
                ...qualify(file),
            }))
            .filter((entry) => !matchedPaths.has(entry.file.fullPath))
        : [];
    const attributedFiles = [...matchedAttributedFiles, ...unmatchedAttributedFiles];
    const attributedPaths = new Set(attributedFiles.map((entry) => entry.file.fullPath));
    return {
        attributedFiles,
        repositoryOnlyFiles: params.allRepositoryChangedFiles.filter((file) => !attributedPaths.has(file.fullPath)),
    };
}

export function useChangedFilesData(input: UseChangedFilesDataInput): UseChangedFilesDataResult {
    const {
        sessionId,
        scmSnapshot,
        searchQuery,
        showAllRepositoryFiles,
        latestTurnId = null,
        latestTurnChangeSet = null,
        latestTurnEvidence = null,
        sessionChangeSet = null,
        computeAttribution = true,
    } = input;

    const scmStatusFiles = React.useMemo(() => {
        if (!scmSnapshot?.repo.isRepo) {
            return null;
        }
        return snapshotToScmStatusFiles(scmSnapshot);
    }, [scmSnapshot]);

    // The one changed-file list (and so the one count) every surface shows.
    const allRepositoryChangedFiles = React.useMemo<ScmFileStatus[]>(
        () => (scmStatusFiles && scmSnapshot ? [...selectScmChangedFiles(scmSnapshot)] : []),
        [scmSnapshot, scmStatusFiles]
    );
    const changedFilesCount = allRepositoryChangedFiles.length;
    const shouldShowAllFiles = Boolean(searchQuery) || showAllRepositoryFiles || changedFilesCount === 0;

    const repoRootPath = scmSnapshot?.repo.rootPath;
    const filesByPath = React.useMemo(() => {
        if (!computeAttribution || allRepositoryChangedFiles.length === 0) return new Map<string, ScmFileStatus>();
        const map = new Map<string, ScmFileStatus>();
        for (let i = 0; i < allRepositoryChangedFiles.length; i += 1) {
            const file = allRepositoryChangedFiles[i]!;
            map.set(file.fullPath, file);
        }
        return map;
    }, [allRepositoryChangedFiles, computeAttribution]);

    const latestTurnAttribution = React.useMemo(() => {
        if (!computeAttribution) return null;
        return projectChangedFilesAttribution({
            sessionId,
            turns: latestTurnEvidence ? [latestTurnEvidence] : [],
            canonicalChangeSet: latestTurnChangeSet,
            repoRootPath,
        });
    }, [computeAttribution, latestTurnChangeSet, latestTurnEvidence, repoRootPath, sessionId]);
    const latestTurnEvidenceChangeSet = latestTurnAttribution?.changeSet ?? null;

    const latestTurnProjection = React.useMemo(() => {
        if (!computeAttribution) return null;
        return deriveSessionWorkingTreeProjection({
            sessionChangeSet: latestTurnEvidenceChangeSet && latestTurnEvidenceChangeSet.files.length > 0 ? latestTurnEvidenceChangeSet : null,
            snapshot: scmSnapshot,
        });
    }, [computeAttribution, latestTurnEvidenceChangeSet, scmSnapshot]);

    const latestTurnAgentReportedAttribution = React.useMemo(() => {
        if (!computeAttribution || !latestTurnEvidence) return null;
        return projectChangedFilesAttribution({
            sessionId,
            turns: [latestTurnEvidence],
            evidenceScope: 'agent_reported',
            repoRootPath,
        });
    }, [computeAttribution, latestTurnEvidence, repoRootPath, sessionId]);
    const latestTurnAgentReportedChangeSet = latestTurnAgentReportedAttribution?.changeSet ?? null;

    const latestTurnCheckpointAttribution = React.useMemo(() => {
        if (!computeAttribution || !latestTurnEvidence) return null;
        return projectChangedFilesAttribution({
            sessionId,
            turns: [latestTurnEvidence],
            evidenceScope: 'checkpoint',
            repoRootPath,
        });
    }, [computeAttribution, latestTurnEvidence, repoRootPath, sessionId]);
    const latestTurnCheckpointChangeSet = latestTurnCheckpointAttribution?.changeSet ?? null;

    const latestTurnAgentReportedProjection = React.useMemo(() => {
        if (!computeAttribution) return null;
        return deriveSessionWorkingTreeProjection({
            sessionChangeSet: latestTurnAgentReportedChangeSet,
            snapshot: scmSnapshot,
        });
    }, [computeAttribution, latestTurnAgentReportedChangeSet, scmSnapshot]);

    const latestTurnCheckpointProjection = React.useMemo(() => {
        if (!computeAttribution) return null;
        return deriveSessionWorkingTreeProjection({
            sessionChangeSet: latestTurnCheckpointChangeSet,
            snapshot: scmSnapshot,
        });
    }, [computeAttribution, latestTurnCheckpointChangeSet, scmSnapshot]);

    const sessionAttributionProjection = React.useMemo(() => {
        if (!computeAttribution) return null;
        return projectChangedFilesAttribution({
            sessionId,
            canonicalChangeSet: sessionChangeSet,
            repoRootPath,
        });
    }, [computeAttribution, repoRootPath, sessionChangeSet, sessionId]);
    const sessionAttributionChangeSet = sessionAttributionProjection?.changeSet ?? null;

    const sessionProjection = React.useMemo(() => {
        if (!computeAttribution) return null;
        return deriveSessionWorkingTreeProjection({
            sessionChangeSet: sessionAttributionChangeSet && sessionAttributionChangeSet.files.length > 0 ? sessionAttributionChangeSet : null,
            snapshot: scmSnapshot,
        });
    }, [computeAttribution, scmSnapshot, sessionAttributionChangeSet]);

    const turnScope = React.useMemo<ScopedProjectionResult>(() => {
        if (!computeAttribution) {
            return EMPTY_SCOPE_RESULT(allRepositoryChangedFiles);
        }

        if (latestTurnProjection && latestTurnAttribution) {
            return buildAttributedScope({
                allRepositoryChangedFiles,
                filesByPath,
                projection: latestTurnProjection,
                evidenceByFilePath: latestTurnAttribution.evidenceByFilePath,
                includeUnmatchedEvidence: latestTurnEvidence !== null,
            });
        }

        return EMPTY_SCOPE_RESULT(allRepositoryChangedFiles);
    }, [allRepositoryChangedFiles, computeAttribution, filesByPath, latestTurnEvidence, latestTurnAttribution, latestTurnProjection]);

    const turnAgentReportedScope = React.useMemo<ScopedProjectionResult>(() => {
        if (!computeAttribution) {
            return EMPTY_SCOPE_RESULT(allRepositoryChangedFiles);
        }

        if (latestTurnAgentReportedProjection && latestTurnAgentReportedAttribution) {
            return buildAttributedScope({
                allRepositoryChangedFiles,
                filesByPath,
                projection: latestTurnAgentReportedProjection,
                evidenceByFilePath: latestTurnAgentReportedAttribution.evidenceByFilePath,
                includeUnmatchedEvidence: true,
            });
        }

        return EMPTY_SCOPE_RESULT(allRepositoryChangedFiles);
    }, [allRepositoryChangedFiles, computeAttribution, filesByPath, latestTurnAgentReportedAttribution, latestTurnAgentReportedProjection]);

    const turnCheckpointScope = React.useMemo<ScopedProjectionResult>(() => {
        if (!computeAttribution) {
            return EMPTY_SCOPE_RESULT(allRepositoryChangedFiles);
        }

        if (latestTurnCheckpointProjection && latestTurnCheckpointAttribution) {
            return buildAttributedScope({
                allRepositoryChangedFiles,
                filesByPath,
                projection: latestTurnCheckpointProjection,
                evidenceByFilePath: latestTurnCheckpointAttribution.evidenceByFilePath,
                includeUnmatchedEvidence: true,
            });
        }

        return EMPTY_SCOPE_RESULT(allRepositoryChangedFiles);
    }, [allRepositoryChangedFiles, computeAttribution, filesByPath, latestTurnCheckpointAttribution, latestTurnCheckpointProjection]);

    const sessionScope = React.useMemo<ScopedProjectionResult>(() => {
        if (!computeAttribution) {
            return EMPTY_SCOPE_RESULT(allRepositoryChangedFiles);
        }

        if (sessionProjection && sessionAttributionProjection) {
            return buildAttributedScope({
                allRepositoryChangedFiles,
                filesByPath,
                projection: sessionProjection,
                evidenceByFilePath: sessionAttributionProjection.evidenceByFilePath,
                includeUnmatchedEvidence: true,
            });
        }

        return EMPTY_SCOPE_RESULT(allRepositoryChangedFiles);
    }, [allRepositoryChangedFiles, computeAttribution, filesByPath, sessionAttributionProjection, sessionProjection]);

    const showTurnViewToggle = React.useMemo(() => {
        if (!computeAttribution) return false;
        // A real latest-turn identity is useful even when the turn produced no
        // file evidence: the Turn view must be able to explain that empty result.
        if (typeof latestTurnId === 'string' && latestTurnId.trim().length > 0) return true;
        if (latestTurnEvidence) return true;
        return turnScope.attributedFiles.length > 0;
    }, [computeAttribution, latestTurnEvidence, latestTurnId, turnScope.attributedFiles.length]);

    const showTurnAgentReportedViewToggle = React.useMemo(() => {
        if (!computeAttribution) return false;
        if (latestTurnAgentReportedChangeSet?.files.length) return true;
        return turnAgentReportedScope.attributedFiles.length > 0;
    }, [computeAttribution, latestTurnAgentReportedChangeSet?.files.length, turnAgentReportedScope.attributedFiles.length]);

    const showTurnCheckpointViewToggle = React.useMemo(() => {
        if (!computeAttribution) return false;
        return Boolean(latestTurnEvidence?.repositoryCheckpoint)
            || Boolean(latestTurnCheckpointChangeSet?.files.length)
            || turnCheckpointScope.attributedFiles.length > 0;
    }, [
        computeAttribution,
        latestTurnCheckpointChangeSet?.files.length,
        latestTurnEvidence?.repositoryCheckpoint,
        turnCheckpointScope.attributedFiles.length,
    ]);

    const showSessionViewToggle = computeAttribution && sessionScope.attributedFiles.length > 0;
    const sessionAttribution = sessionAttributionChangeSet?.confidenceSummary.attribution
        ?? (sessionChangeSet && sessionChangeSet.files.length > 0 ? sessionChangeSet.confidenceSummary.attribution : UNAVAILABLE_SESSION_ATTRIBUTION);
    const sessionCheckpointOverlap = sessionAttributionChangeSet?.confidenceSummary.checkpointOverlap
        ?? (sessionChangeSet && sessionChangeSet.files.length > 0 ? sessionChangeSet.confidenceSummary.checkpointOverlap : 'unknown');

    return {
        sessionAttribution,
        sessionCheckpointOverlap,
        showTurnViewToggle,
        showTurnAgentReportedViewToggle,
        showTurnCheckpointViewToggle,
        turnCheckpointMetadata: latestTurnEvidence?.repositoryCheckpoint ?? null,
        showSessionViewToggle,
        scmStatusFiles,
        changedFilesCount,
        shouldShowAllFiles,
        allRepositoryChangedFiles,
        turnAttributedFiles: turnScope.attributedFiles,
        turnAgentReportedFiles: turnAgentReportedScope.attributedFiles,
        turnCheckpointFiles: turnCheckpointScope.attributedFiles,
        turnRepositoryOnlyFiles: turnScope.repositoryOnlyFiles,
        sessionAttributedFiles: sessionScope.attributedFiles,
        repositoryOnlyFiles: sessionScope.repositoryOnlyFiles,
    };
}
