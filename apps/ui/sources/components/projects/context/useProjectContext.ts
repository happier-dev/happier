import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ProjectContextUpdateOutputV1Schema, type ProjectContextIntentV1 } from '@happier-dev/protocol/projects/projectContextV1';
import type { ProjectSourceAttachmentIntentV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import * as React from 'react';

import { canCreateTeamOwnedArtifact } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { retryServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { readCurrentProjectAccountRows, useProjectAccountRows, type ProjectAccountRowsSnapshot } from '@/sync/domains/workspaces/projectAccountRows';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';

import { readSourceTeamId } from '../sources/projectSourceGroups';
import { useProjectSources } from '../sources/useProjectSources';
import { findProjectReviewInstruction, projectReviewInstructionRefusal, useProjectReviewInstructions, type ProjectReviewInstructions, type ProjectReviewInstructionTarget } from './projectReviewInstructions';

const NO_ACCOUNT_SCOPE = { serverId: '', accountId: '' } as const;
const NO_ENTRIES: readonly PromptStackEntryV1[] = Object.freeze([]);
const selectProjectRows = (rows: ProjectAccountRowsSnapshot | null) => rows;

export type ProjectContextOutcome = 'applied' | 'pending' | 'conflict' | 'refused';
export type ProjectContextSharedStatus = 'none' | 'loading' | 'ready' | 'unavailable';

export type ProjectContextModel = Readonly<{
    serverId: string;
    reviewInstructions: ProjectReviewInstructions | null;
    /** The Team this Project's Source is shared with, when it has one and its name is known. */
    teamName: string | null;
    /** The Source layer: what every session anyone starts here reads. Absent for a Project with no Source. */
    shared: Readonly<{
        status: ProjectContextSharedStatus;
        entries: readonly PromptStackEntryV1[];
        /** This viewer may attach, detach, reorder and budget the Source's documents. */
        canManage: boolean;
        busy: boolean;
        update: (intent: ProjectSourceAttachmentIntentV1) => Promise<ProjectContextOutcome>;
        retry: () => void;
    }>;
    /** The viewer's own Project layer: only their sessions here read it. */
    personal: Readonly<{
        status: Exclude<ProjectContextSharedStatus, 'none'>;
        entries: readonly PromptStackEntryV1[];
        available: boolean;
        update: (intent: ProjectContextIntentV1) => Promise<ProjectContextOutcome>;
    }>;
}>;

function readPersonalOutcome(result: ActionExecuteResult): ProjectContextOutcome {
    if (!result.ok) return 'refused';
    if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) return 'pending';
    const output = ProjectContextUpdateOutputV1Schema.safeParse(result.result);
    if (!output.success) return 'refused';
    if (output.data.ok) return 'applied';
    return output.data.errorCode === 'project_context_conflict' ? 'conflict' : 'refused';
}

/**
 * The two Project layers of Context for one Project (plan 65 §2; lab `c-ctx` P/R), read from their
 * owners and written only through their Actions: the Source's `context` attachments
 * (`projects.sources.update`, for those who can manage the Source) and the viewer's own organization
 * row (`projects.context.update`). Session preparation uses the Source layer for a Source-backed
 * Project and otherwise the viewer's organization row, through `readUiSessionProjectPromptStack`.
 */
export function useProjectContext(
    workspaceRef: WorkspaceRefV1 | null,
    options?: Readonly<{ reviewInstructions?: boolean; reviewIntentId?: string }>,
): ProjectContextModel {
    const serverId = workspaceRef?.serverId ?? '';
    const scope = useActiveServerAccountScope(serverId, workspaceRef !== null);
    const project = React.useMemo(() => workspaceRef ? projectWorkspaceRefV1(workspaceRef) : null, [workspaceRef]);
    const rows = useProjectAccountRows(selectProjectRows, scope !== null);
    const organizations = rows?.organizations;
    const row = React.useMemo(
        () => organizations?.find((candidate) => candidate.key.serverId === project?.serverId && candidate.key.projectKey === project?.projectKey) ?? null,
        [organizations, project?.projectKey, project?.serverId],
    );
    const sourceId = workspaceRef?.source?.sourceId ?? null;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(sourceId ? serverId : null);
    const sources = useProjectSources(binding?.scope ?? NO_ACCOUNT_SCOPE, {
        enabled: sourceId !== null && binding !== null, lifetime: binding, catalog: false,
    });
    const controller = sources.controller;
    React.useEffect(() => {
        if (sourceId && binding?.isCurrent()) void controller.select(sourceId);
    }, [binding, controller, sourceId]);
    const state = sources.state;
    const source = binding?.isCurrent() && sourceId && state.current?.id === sourceId ? state.current : null;
    const teamId = source ? readSourceTeamId(source) : null;
    const teamServerIds = React.useMemo(() => [serverId], [serverId]);
    const teams = useTeamsDirectory({ serverIds: teamServerIds, enabled: teamId !== null });
    const team = teamId ? teams.rows.find((candidate) => candidate.team.id === teamId)?.team : undefined;
    const teamName = team?.name ?? null;
    const teamLoading = teams.kind === 'loading';

    const sharedEntries = React.useMemo(
        () => (source?.attachments ?? []).flatMap((attachment) => (attachment.purpose === 'context' ? [attachment.entry] : [])),
        [source?.attachments],
    );
    const updateShared = React.useCallback(async (intent: ProjectSourceAttachmentIntentV1): Promise<ProjectContextOutcome> => {
        const result = await controller.updateSource({ attachment: intent });
        if (!result) return 'refused';
        if (result.ok) return 'applied';
        return result.error === 'source_conflict' ? 'conflict' : 'refused';
    }, [controller]);
    const retryShared = React.useCallback(() => {
        if (binding?.isCurrent()) void controller.refresh({ detailOnly: true });
        else retryServerCredentialAccountScope(serverId);
    }, [binding, controller, serverId]);

    const accountId = scope?.accountId ?? null;
    const personalStatus = !scope ? 'unavailable'
        : rows?.status === 'error' || rows?.status === 'locked' || rows?.status === 'refused' ? 'unavailable'
            : rows?.status === 'ready' && (row !== null || rows.coverage === 'complete') ? 'ready' : 'loading';
    const executePersonal = React.useCallback(async (
        intent: ProjectContextIntentV1, expectedRevision: number | 'absent', account?: LazyActionAccountContext,
    ) => {
        if (!accountId || !project) return null;
        const { createDefaultActionExecutor, executeDefaultActionInCapturedAccount } = await import('@/sync/ops/actions/defaultActionExecutor');
        const input = { target: { serverId: project.serverId, projectKey: project.projectKey }, expectedRevision, intent };
        const context = { surface: 'ui', authority: 'present_user', serverId: project.serverId, expectedAccountId: accountId } as const;
        return account ? executeDefaultActionInCapturedAccount(account, 'projects.context.update', input, context)
            : createDefaultActionExecutor().execute('projects.context.update', input, context);
    }, [accountId, project]);
    const updatePersonal = React.useCallback(async (intent: ProjectContextIntentV1): Promise<ProjectContextOutcome> => {
        if (!project || personalStatus !== 'ready') return 'refused';
        // Read at the call: an Undo makes two changes in a row, and the second one starts from the first one's revision.
        const current = readCurrentProjectAccountRows(storage.getState())?.organizations
            .find(({ key }) => key.serverId === project.serverId && key.projectKey === project.projectKey);
        const result = await executePersonal(intent, current?.revision ?? 'absent');
        return result ? readPersonalOutcome(result) : 'refused';
    }, [executePersonal, personalStatus, project]);

    const sharedStatus: ProjectContextSharedStatus = !sourceId ? 'none'
        : source ? 'ready'
            : !binding ? resolution.kind === 'resolving' ? 'loading' : 'unavailable'
                : state.detailStatus === 'offline' || state.detailStatus === 'refused' ? 'unavailable' : 'loading';
    const personalEntries = row?.value.promptStack ?? NO_ENTRIES;
    const canManageSource = sharedStatus === 'ready' && state.canManage;
    const wantsReviewInstructions = options?.reviewInstructions === true;
    const reviewTarget = React.useMemo((): ProjectReviewInstructionTarget | null => {
        if (!wantsReviewInstructions || !project) return null;
        if (sourceId) {
            // Sessions read only Source Context for a Source-backed Project.
            if (!canManageSource || !source || !binding || state.detailStatus !== 'ready') return null;
            const target = { scope: binding.scope, layer: 'shared' as const };
            const existing = findProjectReviewInstruction(sharedEntries, target.scope);
            if (existing) return { ...target, ...existing };
            // Source attachments do not grant Artifact access. A Team owner covers its own
            // membership, but prompt_doc.create cannot grant the Source's additional audience.
            if (source.audience.length > 0 || (source.owner.kind === 'account' && source.owner.accountId !== binding.scope.accountId)) {
                return { ...target, ...projectReviewInstructionRefusal('review_instructions_source_audience_unavailable') };
            }
            if (source.owner.kind === 'team' && teamLoading) return null;
            if (source.owner.kind === 'team' && (!team || !canCreateTeamOwnedArtifact(team))) {
                return { ...target, ...projectReviewInstructionRefusal('review_instructions_artifact_create_unavailable') };
            }
            return { ...target, kind: 'create', ...(source.owner.kind === 'team' ? { owner: source.owner } : {}), attach: async (entry) => {
                if (!binding.isCurrent()) return projectReviewInstructionRefusal('action_account_scope_changed');
                const result = await controller.updateSource({ attachment: { kind: 'attach', attachment: { purpose: 'context', entry } } }, source);
                if (result?.ok) return { kind: 'saved' };
                const refusal = projectReviewInstructionRefusal(result?.error ?? controller.getSnapshot().issue ?? 'source_update_unavailable');
                if (binding.isCurrent()) await controller.refresh({ detailOnly: true });
                return refusal;
            } };
        }
        if (!scope || personalStatus !== 'ready') return null;
        if (!row && !rows?.workspaceRefs.some(ref => {
            const candidate = projectWorkspaceRefV1(ref);
            return candidate.serverId === project.serverId && candidate.projectKey === project.projectKey;
        })) return null;
        const target = { scope, layer: 'personal' as const };
        const existing = findProjectReviewInstruction(personalEntries, scope);
        if (existing) return { ...target, ...existing };
        return { ...target, kind: 'create', attach: async (entry, account) => {
            const result = await executePersonal({ kind: 'attach', entry }, row?.revision ?? 'absent', account);
            if (!result) return projectReviewInstructionRefusal('project_context_unavailable');
            if (!result.ok) return projectReviewInstructionRefusal(result.errorCode);
            if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) return projectReviewInstructionRefusal('approval_pending');
            const output = ProjectContextUpdateOutputV1Schema.safeParse(result.result);
            if (!output.success) return projectReviewInstructionRefusal('project_context_unavailable');
            if (output.data.ok) return { kind: 'saved' };
            return projectReviewInstructionRefusal(output.data.errorCode);
        } };
    }, [binding, canManageSource, controller, executePersonal, personalEntries, personalStatus, project, row, rows?.workspaceRefs,
        scope, sharedEntries, source, sourceId, state.detailStatus, team, teamLoading, wantsReviewInstructions]);
    const retryKey = wantsReviewInstructions && options?.reviewIntentId && binding && project && source
        ? JSON.stringify([binding.scope.serverId, binding.scope.accountId, project.projectKey, source.id, source.owner, options.reviewIntentId])
        : null;
    const reviewInstructions = useProjectReviewInstructions(reviewTarget, retryKey);
    return React.useMemo((): ProjectContextModel => ({
        serverId,
        reviewInstructions,
        teamName,
        shared: {
            status: sharedStatus,
            entries: sharedEntries,
            canManage: canManageSource,
            busy: state.mutation !== 'idle',
            update: updateShared,
            retry: retryShared,
        },
        personal: { status: personalStatus, entries: personalEntries, available: personalStatus === 'ready', update: updatePersonal },
    }), [canManageSource, personalStatus, personalEntries, retryShared, reviewInstructions, serverId, sharedEntries, sharedStatus, state.mutation, teamName, updatePersonal, updateShared]);
}
