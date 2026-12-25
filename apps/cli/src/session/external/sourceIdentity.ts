import type {
    AgentExternalSessionSource,
} from '@happier-dev/plugin-sdk/sessions/external';

import { deepEqual } from '@/utils/deterministicJson';

/**
 * Agent source resolution may add canonical identity fields, but it must not
 * remove or rewrite identity that an earlier admission already established.
 */
export function preservesExternalSessionSourceIdentity(
    admittedSource: AgentExternalSessionSource,
    resolvedSource: AgentExternalSessionSource,
): boolean {
    return Object.entries(admittedSource).every(([key, value]) => (
        Object.prototype.hasOwnProperty.call(resolvedSource, key)
        && deepEqual(value, resolvedSource[key])
    ));
}

/**
 * A linked conversation and the Agent continuing it can each know something the other does not,
 * such as the file it opened. They name one source as long as nothing both of them name differs.
 */
export function externalSessionSourcesAgree(
    left: AgentExternalSessionSource,
    right: AgentExternalSessionSource,
): boolean {
    return Object.entries(left).every(([key, value]) => (
        !Object.prototype.hasOwnProperty.call(right, key) || deepEqual(value, right[key])
    ));
}
