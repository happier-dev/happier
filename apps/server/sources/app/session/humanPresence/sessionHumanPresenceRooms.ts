import type { SessionHumanPresenceLocationV1 } from "@happier-dev/protocol/sessions";

const PREFIX = "session-human-presence:";
const DISCUSSION_PREFIX = "session-human-presence-discussion:";
const ARTIFACT_PREFIX = "session-human-presence-artifact:";

export type HumanPresenceLocation = Readonly<
    { sessionId: string; discussionId?: never; artifactId?: never }
    | { sessionId?: never; discussionId: string; artifactId?: never }
    | { sessionId?: never; discussionId?: never; artifactId: string }
>;

export function sessionHumanPresenceRoom(sessionId: string): string {
    return `${PREFIX}${sessionId}`;
}

export function discussionHumanPresenceRoom(location: SessionHumanPresenceLocationV1): string {
    return `${DISCUSSION_PREFIX}${encodeURIComponent(location.discussionId)}`;
}

export function sessionHumanPresenceLocationRoom(location: HumanPresenceLocation): string {
    if (location.artifactId !== undefined) return `${ARTIFACT_PREFIX}${encodeURIComponent(location.artifactId)}`;
    return location.discussionId === undefined
        ? sessionHumanPresenceRoom(location.sessionId)
        : discussionHumanPresenceRoom({ discussionId: location.discussionId });
}

export function sessionHumanPresenceLocationFromRoom(room: string): HumanPresenceLocation | null {
    if (room.startsWith(ARTIFACT_PREFIX)) {
        try {
            const artifactId = decodeURIComponent(room.slice(ARTIFACT_PREFIX.length));
            return artifactId ? { artifactId } : null;
        } catch { return null; }
    }
    if (room.startsWith(DISCUSSION_PREFIX)) {
        try {
            const discussionId = decodeURIComponent(room.slice(DISCUSSION_PREFIX.length));
            return discussionId ? { discussionId } : null;
        } catch {
            return null;
        }
    }
    return room.startsWith(PREFIX) ? { sessionId: room.slice(PREFIX.length) } : null;
}

export function sessionHumanPresenceLocationsFromRooms(rooms: Iterable<string>): HumanPresenceLocation[] {
    return [...rooms].map(sessionHumanPresenceLocationFromRoom)
        .filter((location): location is HumanPresenceLocation => location !== null)
        .sort((left, right) => sessionHumanPresenceLocationRoom(left).localeCompare(sessionHumanPresenceLocationRoom(right)));
}

export function sessionIdsFromHumanPresenceRooms(rooms: Iterable<string>): string[] {
    return sessionHumanPresenceLocationsFromRooms(rooms)
        .flatMap(location => location.sessionId === undefined ? [] : [location.sessionId]);
}
