import type { JsonValue, PluginCancellationOptions } from '@happier-dev/plugin-sdk';

import {
    TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1,
    TriageUnlinkEntryFromSessionActionResultV1Schema,
    type TriageUnlinkEntryFromSessionActionResultV1,
    type TriageUnlinkEntryFromSessionActionInputV1,
} from '../../actions/entrySessionProtocol.js';

/**
 * The cockpit's path to the canonical link remover.
 *
 * The Account Action owns per-kind source/corpus selection even when source
 * admission changes after a row was rendered. The UI carries the exact target,
 * without a direct corpus write or a second ownership decision.
 *
 * It owns no state: there is no local removed set and no optimistic commitment,
 * because a link is durable Account state with no upstream owner to reconstruct
 * it from — the only honest thing to show is what the Account says after the
 * pager re-reads.
 *
 * The entry reference and optional source qualification pass through exactly
 * as the relation reader or selected detail supplied them. This transport
 * neither reshapes the address nor selects a configured source.
 */

/**
 * What an unlink needs from a mount: the ability to invoke this plugin's own
 * Action. Deliberately the narrowest capability rather than a whole Host API.
 */
export type TriageUnlinkHostV1 = Readonly<{
    executeAction(
        action: string,
        input: JsonValue,
        options?: PluginCancellationOptions,
    ): Promise<unknown>;
}>;

/**
 * The exact relationship a removal names, including its source qualification
 * when supplied by the relation reader or the selected detail instance.
 *
 * Entry and Session identify the relationship; source qualification identifies
 * the configured source to which the canonical owner dispatches its removal.
 */
export type TriageUnlinkLinkedEntryV1 = Readonly<Pick<TriageUnlinkEntryFromSessionActionInputV1,
    'sessionId' | 'entryRef' | 'sourceInstanceId'>>;

/**
 * The one removal a mounted surface performs, independent of how it reaches the
 * owner. The row holds one of these and never branches on transport.
 */
export type TriageUnlinkTransportV1 = Readonly<{
    /** Null is a declined policy decision; no Account mutation ran. */
    unlink(
        target: TriageUnlinkLinkedEntryV1,
        options?: PluginCancellationOptions,
    ): Promise<TriageUnlinkEntryFromSessionActionResultV1 | null>;
}>;

/** The composed relation owner reached through its portable Account Action. */
export function createActionTriageUnlinkTransport(
    host: TriageUnlinkHostV1,
): TriageUnlinkTransportV1 {
    return Object.freeze({
        unlink: async (target, options) => (
            await submitTriageUnlinkLinkedEntry(host, target, options)
        ),
    });
}

export async function submitTriageUnlinkLinkedEntry(
    host: TriageUnlinkHostV1,
    target: TriageUnlinkLinkedEntryV1,
    options?: PluginCancellationOptions,
): Promise<TriageUnlinkEntryFromSessionActionResultV1> {
    const result = await host.executeAction(
        TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1,
        { v: 1, sessionId: target.sessionId, entryRef: target.entryRef,
            ...(target.sourceInstanceId === undefined ? {} : { sourceInstanceId: target.sourceInstanceId }) },
        options,
    );
    // The Action crosses a JSON transport, so its own published result schema —
    // not a cast — is what admits the value a row's state is taken from.
    return TriageUnlinkEntryFromSessionActionResultV1Schema.parse(result);
}
