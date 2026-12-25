import type {
    HostTerminalOrchestration,
    HostTerminalProcessService,
    HostTerminalProjectionService,
    HostTerminalTranscriptFollowService,
} from './contract';

import { createTerminalRuntimeInputTriggerService } from './inputTrigger';
import { createTerminalRuntimeProcessService } from './launchProcess';
import { createTerminalRuntimeSwitchHandlerService } from './switchHandler';
import type { HostAgentNativeLaunchAuthority } from '@/plugins/runtime/invocation/services/exec';

type TerminalHostMessageQueue = Parameters<typeof createTerminalRuntimeInputTriggerService>[0]['messageQueue'];
type TerminalHostSession = Readonly<{
    rpcHandlerManager?: Readonly<{
        registerHandler(method: 'switch', handler: (request: unknown) => Promise<boolean>): void;
    }>;
    wakePendingMaterialization?(): void;
}>;

export function createTerminalRuntimeHostOrchestration(params: Readonly<{
    messageQueue?: TerminalHostMessageQueue | null;
    session: TerminalHostSession;
    process?: HostTerminalProcessService;
    projection?: HostTerminalProjectionService;
    transcriptFollow?: HostTerminalTranscriptFollowService;
    readNativeLaunchAuthority?(): HostAgentNativeLaunchAuthority | null;
}>): HostTerminalOrchestration | null {
    const registerHandler = params.session.rpcHandlerManager?.registerHandler?.bind(params.session.rpcHandlerManager);
    if (!params.messageQueue || !registerHandler) {
        return null;
    }
    const process = params.process
        ?? createTerminalRuntimeProcessService({ readNativeLaunchAuthority: params.readNativeLaunchAuthority });
    if (!params.projection) {
        return null;
    }

    return Object.freeze({
        input: createTerminalRuntimeInputTriggerService({ messageQueue: params.messageQueue }),
        switching: createTerminalRuntimeSwitchHandlerService({ registerHandler,
            // A message that waited while the terminal was starting can be handed over now.
            onRegistered: () => params.session.wakePendingMaterialization?.() }),
        process,
        projection: params.projection,
        ...(params.transcriptFollow
            ? { transcriptFollow: params.transcriptFollow }
            : {}),
    });
}
