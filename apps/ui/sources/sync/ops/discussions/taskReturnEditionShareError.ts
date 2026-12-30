import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

/** Somebody the Home doesn't give a copy to. `person`: an Account, not a Team or Group. */
export type RefusedReader = Readonly<{ name: string | null; person: boolean }>;

export class TaskReturnEditionShareError extends Error {
    constructor(readonly title: string, readonly failure: ActionExecuteFailure, /** Some of the people can open the copy already. */ readonly opened: boolean,
        /** Whom the Home doesn't give it to, where it names them here. */ readonly reader: RefusedReader | null = null) {
        super(failure.error, { cause: failure });
    }
}

/** Nothing was made: these people hold no key, so what an encrypted Account shares would stay closed to them. */
export class EditionReadersWithoutKeyError extends Error {
    readonly failure: ActionExecuteFailure = { ok: false, errorCode: 'recipient_key_unavailable', error: 'recipient_key_unavailable', effectAttempted: false };
    constructor(/** Null for somebody the Home names to nobody here. */ readonly names: readonly (string | null)[]) {
        super('recipient_key_unavailable');
    }
}
