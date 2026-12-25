import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

/**
 * Some Agents, such as Claude and Codex, say only that their turn was cancelled. Whether somebody asked for it is known
 * by the host that passed the request on, for a Session and for a Run alike.
 */
export function nameTurnStoppedByPerson<Event extends Pick<AgentSessionRuntimeEvent, 'kind'>>(
    event: Event,
    stoppedByPerson: boolean,
): Event {
    return event.kind === 'turn-cancelled' && stoppedByPerson ? { ...event, cause: 'user' as const } : event;
}
