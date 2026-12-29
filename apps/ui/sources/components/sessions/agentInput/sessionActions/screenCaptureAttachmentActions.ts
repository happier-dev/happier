import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ScreenCaptureStartInputSchema } from '@happier-dev/protocol/actions/actionSpecs';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { desktopHostKind } from '@/utils/platform/desktopHost';

type CaptureStart = ReturnType<typeof ScreenCaptureStartInputSchema.parse>;
type SessionTarget = NonNullable<CaptureStart['targetSession']>;
export type ScreenCaptureAttachmentAction = Readonly<{
    id: 'capture-screen' | 'record-screen' | 'attach-recent-capture';
    run: () => void | Promise<unknown>;
}>;

/** The Attach presenter supplies its mounted Action executor and the existing recent picker. */
export function createScreenCaptureAttachmentActions(input: Readonly<{
    targetSession: SessionTarget;
    execute: (actionId: 'screenCapture.start', input: CaptureStart) => Promise<ActionExecuteResult>;
    openRecent: (targetSession: SessionTarget) => void | Promise<unknown>;
}>): readonly ScreenCaptureAttachmentAction[] {
    if (desktopHostKind() !== 'tauri') return [];
    const start = async (mode: CaptureStart['mode']) => {
        const result = await input.execute('screenCapture.start', { mode, targetSession: input.targetSession });
        if (!result.ok && result.errorCode === 'cancelled') return;
        presentActionExecutionResult(result, 'screenCapture.start');
    };
    return [
        { id: 'capture-screen', run: () => start('screenshot') },
        { id: 'record-screen', run: () => start('recording') },
        { id: 'attach-recent-capture', run: () => input.openRecent(input.targetSession) },
    ];
}
