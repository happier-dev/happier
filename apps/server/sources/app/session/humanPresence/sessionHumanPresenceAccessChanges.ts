import { log } from "@/utils/logging/log";
import type { HumanPresenceLocation } from "./sessionHumanPresenceRooms";

export const SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT = "session-human-presence:access-changed:v1";

type AccessChangeListener = Readonly<{
    locationChanged(location: HumanPresenceLocation): void;
    publishLocationChanged?(location: HumanPresenceLocation): void;
}>;
const listeners = new Set<AccessChangeListener>();

export function subscribeHumanPresenceAccessChanges(listener: AccessChangeListener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export interface SessionHumanPresenceClusterPublisher {
    serverSideEmit(eventName: string, payload: unknown): unknown;
}

export function publishSessionHumanPresenceAccessChanged(
    publisher: SessionHumanPresenceClusterPublisher,
    location: HumanPresenceLocation,
): void {
    publisher.serverSideEmit(SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT, { v: 1, ...location });
}

/** Workers without a Socket.IO server publish the same committed transition. */
export function registerSessionHumanPresenceAccessChangePublisher(publisher: SessionHumanPresenceClusterPublisher): () => void {
    return subscribeHumanPresenceAccessChanges({
        locationChanged: () => {},
        publishLocationChanged: location => publishSessionHumanPresenceAccessChanged(publisher, location),
    });
}

/** Resource owners supply the exact location after commit. The live room owner decides which sockets retain access. */
export function notifyHumanPresenceAccessChanged(location: HumanPresenceLocation): void {
    let publishedAcrossCluster = false;
    for (const listener of listeners) {
        try {
            listener.locationChanged(location);
            if (!publishedAcrossCluster && listener.publishLocationChanged) {
                listener.publishLocationChanged(location);
                publishedAcrossCluster = true;
            }
        } catch (error) {
            log({ module: "session-human-presence", error }, "Human presence access cleanup unavailable");
        }
    }
}
