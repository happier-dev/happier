import type { ToolCall } from '@happier-dev/session-core/messages';
import type { CurrentUiContextSnapshotV1 } from '@happier-dev/protocol/plugins/ui';
import { CURRENT_UI_CONTEXT_READ_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';

import { readCurrentUiContextLabel } from '@/components/appShell/currentUiContext/currentUiContextLabel';
import { isRecord, readHappierActionCallId, readHappierActionToolResultCandidates } from '../references/happierActionToolResult';

/** A screen an agent read: what a person calls it, and the open record's reference when its page publishes one. */
export type TranscriptScreenRead = Readonly<{
    label: string;
    reference: NonNullable<CurrentUiContextSnapshotV1['entity']>['reference'];
}>;

/** A call to the screen-read Action, answered or not. */
export function isScreenReadCall(tool: ToolCall): boolean {
    return readHappierActionCallId(tool.name, tool.input) === CURRENT_UI_CONTEXT_READ_ACTION_ID;
}

const screens = new WeakMap<ToolCall, TranscriptScreenRead | null>();

/** The screen a completed current-context read answered for; null for any other call and for a refused read. */
export function readTranscriptScreen(tool: ToolCall): TranscriptScreenRead | null {
    if (tool.state !== 'completed') return null;
    const known = screens.get(tool);
    if (known !== undefined) return known;
    let screen: TranscriptScreenRead | null = null;
    if (isScreenReadCall(tool)) {
        for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
            const output = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
            const snapshot = CurrentUiContextSnapshotV1Schema.safeParse(output);
            if (!snapshot.success) continue;
            const label = readCurrentUiContextLabel(snapshot.data);
            if (label !== null) screen = { label, reference: snapshot.data.entity?.reference };
            break;
        }
    }
    screens.set(tool, screen);
    return screen;
}
