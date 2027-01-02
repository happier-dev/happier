import * as React from 'react';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { useSessionUseAgain, type SessionSetupKind } from '@/components/sessions/work/useSessionUseAgain';
import type { PopoverAnchor } from '@/components/ui/popover';
import { resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useSaveRunAsSkill } from '@/components/workflows/run/useSaveRunAsSkill';
import { useSaveResultRunAsWorkflow } from '@/components/workflows/run/useSaveRunAsWorkflow';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { Session } from '@/sync/domains/state/storageTypes';
import { getSessionName, isUntitledSessionName } from '@/utils/sessions/sessionUtils';
import { showSaveSetupSheet } from './SaveSetupSheet';

/** The kinds in the order the window shows them. */
const KINDS: readonly SessionSetupKind[] = ['template', 'workflow', 'skill'];
const openNothing = () => {};
/** The Account that reads it says itself when it is no longer signed in. */
const always = () => true;

/**
 * "Save the setup…" of a result: what its conversation or its Run can be kept as, the window that takes the name and the kind,
 * and the editors that save it. Render `panel` beside the menu, so it stays when the menu closes.
 */
export function useResultSetup(input: Readonly<{
    row: ReturnedResultRow;
    sessionId: string;
    /** Null while nothing of it is asked for. */
    session: Session | null;
    detail: WorkflowRunGetResultV1 | undefined;
    /** The signed-in Account at the result's Home; null for another Home. */
    accountLifetime: ServerAccountScopeLifetime | null;
    iconColor: string;
}>): Readonly<{ offered: boolean; open: (anchor?: PopoverAnchor) => void; panel: React.ReactNode }> {
    const { row, sessionId, session, detail, accountLifetime, iconColor } = input;
    const shownName = session ? getSessionName(session, row.serverId, { fallbackToWorkspace: false }) : '';
    const chatName = isUntitledSessionName(shownName) ? null : shownName;
    const runName = detail ? resolveWorkflowRunDisplayName(undefined, detail.acceptedContext) : null;
    const name = runName?.kind === 'name' ? runName.value : chatName;
    const ofSession = useSessionUseAgain({
        sessionId, serverId: row.serverId, session, accountScope: accountLifetime?.scope ?? null, accountLifetime, iconColor, openWork: openNothing,
    });
    const ofRun = useSaveRunAsSkill({
        runId: detail?.run.id ?? null, finished: detail?.run.state === 'succeeded', ownerAccountId: detail?.run.ownerAccountId, title: name ?? '',
        definition: detail ? detail.authoredDefinition ?? detail.definition : null, acceptedContext: detail?.acceptedContext ?? null, accountLifetime,
    });
    const ofRunWorkflow = useSaveResultRunAsWorkflow({ accountLifetime, isCurrent: always });
    const runSkill = ofRun.readResultSetup(row);
    const runWorkflow = ofRunWorkflow.readResultSetup(row, detail ?? null);
    const offered: readonly SessionSetupKind[] = runSkill || runWorkflow
        ? [...(runWorkflow ? [runWorkflow.kind] : []), ...(runSkill ? [runSkill.kind] : [])] : ofSession.readSetupKinds(row);
    const kinds = KINDS.filter(kind => offered.includes(kind));
    const proceed = useEventCallback((kind: SessionSetupKind, chosenName: string | null, anchor?: PopoverAnchor): boolean =>
        kind === runWorkflow?.kind ? runWorkflow.open(chosenName ?? undefined)
            : kind === runSkill?.kind ? runSkill.open(anchor, chosenName ?? undefined) : ofSession.openSetup(row, kind, anchor, chosenName ?? undefined));
    return {
        offered: kinds.length > 0,
        open: (anchor) => {
            // A template is named in its own panel: alone it leaves nothing to decide here.
            if (kinds.length === 1 && kinds[0] === 'template') proceed('template', null, anchor);
            else if (kinds.length > 0) showSaveSetupSheet({ row, sessionId, kinds, name: name ?? '', onContinue: (kind, chosenName) => proceed(kind, chosenName, anchor) });
        },
        panel: <>{ofSession.panel}{ofRun.panel}</>,
    };
}
