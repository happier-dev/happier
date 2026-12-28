import type { VoiceMachineErrorKind } from './voiceConversationRuntimeTypes';

/** Carries a failure's typed identity from its producer to the lifecycle owner. */
export class VoiceMachineFailure extends Error {
    constructor(
        readonly kind: VoiceMachineErrorKind,
        readonly code: string,
        cause: unknown,
    ) {
        super(code, { cause });
    }
}
