import type { SessionTerminalTargetV1 } from '@happier-dev/protocol/terminal/workspace';

/** The target says whether typing is allowed (a service's own terminal, or this session's); the presenting surface never decides. */
export function isTerminalTargetReadOnly(target: SessionTerminalTargetV1 | undefined): boolean {
    return target?.kind === 'terminal_view' && target.interactive !== true;
}
