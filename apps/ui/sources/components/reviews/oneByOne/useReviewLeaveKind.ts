import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import * as React from 'react';

import type { ProjectReviewInstructionSaveResult, ProjectReviewInstructions } from '@/components/projects/context/projectReviewInstructions';
import { useProjectContext } from '@/components/projects/context/useProjectContext';
import { resolveProjectRoutePathForSurface } from '@/components/workspaceCockpit/project/projectCockpitState';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { usePreferredLanguage } from '@/text';

import { proposeLeaveKind } from './proposeLeaveKind';
import type { ReviewWalkFinding } from './reviewWalk';

type Refusal = Extract<ProjectReviewInstructionSaveResult, { kind: 'refused' }>;
type Layer = ProjectReviewInstructions['layer'];
type Audience = Readonly<{ layer: Layer; teamName: string | null }>;
type ContextHref = ReturnType<typeof resolveProjectRoutePathForSurface>;
type Edit = Readonly<{
    key: string;
    draft: string;
    result?: ProjectReviewInstructionSaveResult | { kind: 'saving' };
}>;

export type ReviewLeaveKind =
    | Readonly<{ status: 'unavailable'; offered: false }>
    | Readonly<{ status: 'loading'; offered: false }>
    | (Audience & Readonly<{ status: 'refused'; offered: false; refusal: Refusal;
        /** Only when Project Context is where the person can change it. */
        contextHref?: ContextHref }>)
    | (Audience & Readonly<{ offered: true; proposedSentence: string; draft: string; contextHref: ContextHref }> & (
        | Readonly<{ status: 'saved' }>
        | Readonly<{ status: 'saving' }>
        | (Readonly<{ setDraft: (draft: string) => void; save: () => Promise<ProjectReviewInstructionSaveResult> }>
            & (Readonly<{ status: 'ready' }> | Readonly<{ status: 'refused'; refusal: Refusal }>))
    ));

/** The last card passes the rejected finding and its resolved Project, when there is one. */
export function useReviewLeaveKind(options: Readonly<{
    workspaceRef: WorkspaceRefV1 | null;
    row: Pick<ReviewWalkFinding, 'rowId' | 'finding' | 'decision' | 'fixed'> | null;
    personName?: string;
}>): ReviewLeaveKind {
    const { row, workspaceRef, personName } = options;
    const finding = row?.decision === 'reject' && !row.fixed && workspaceRef ? row.finding : null;
    const language = usePreferredLanguage(finding !== null);
    const proposedSentence = React.useMemo(() => finding ? proposeLeaveKind(finding, personName) : null, [finding, language, personName]);
    const { reviewInstructions, teamName } = useProjectContext(proposedSentence ? workspaceRef : null, {
        reviewInstructions: true, reviewIntentId: row?.rowId,
    });
    const [edit, setEdit] = React.useState<Edit | null>(null);
    const saveRequest = React.useRef<{ key: string; promise: Promise<ProjectReviewInstructionSaveResult> } | null>(null);

    if (!reviewInstructions || !workspaceRef || !row || !proposedSentence) return { status: 'unavailable', offered: false };
    if (reviewInstructions.status === 'loading') return { status: 'loading', offered: false };
    const { layer } = reviewInstructions;
    const audience = { layer, teamName };
    const contextHref = resolveProjectRoutePathForSurface({ workspaceRefId: workspaceRef.id, serverId: workspaceRef.serverId, surface: 'context' });
    if (reviewInstructions.status === 'refused') {
        const { refusal } = reviewInstructions;
        const changeable = refusal.errorCode === 'review_instructions_source_audience_unavailable' || refusal.errorCode === 'review_instructions_off';
        return { status: 'refused', offered: false, ...audience, refusal, contextHref: changeable ? contextHref : undefined };
    }

    const { projectKey } = projectWorkspaceRefV1(workspaceRef);
    const key = JSON.stringify([reviewInstructions.scopeKey, projectKey, layer, row.rowId]);
    const current = edit?.key === key ? edit : null;
    const draft = current?.draft ?? proposedSentence;
    const view = { ...audience, proposedSentence, draft, contextHref, offered: true as const };
    if (current?.result?.kind === 'saving') return { ...view, status: 'saving' };
    if (current?.result?.kind === 'saved') return { ...view, status: 'saved' };

    const setDraft = (value: string) => {
        if (saveRequest.current?.key === key) return;
        setEdit({ key, draft: value });
    };
    const save = () => {
        if (saveRequest.current?.key === key) return saveRequest.current.promise;
        const pending = { key, draft, result: { kind: 'saving' } } as const;
        setEdit(pending);
        const promise = reviewInstructions.append(draft).then(result => {
            setEdit(previous => previous === pending ? { key, draft, result } : previous);
            if (saveRequest.current?.promise === promise && result.kind === 'refused') saveRequest.current = null;
            return result;
        });
        saveRequest.current = { key, promise };
        return promise;
    };
    return current?.result?.kind === 'refused'
        ? { ...view, status: 'refused', refusal: current.result, setDraft, save }
        : { ...view, status: 'ready', setDraft, save };
}
