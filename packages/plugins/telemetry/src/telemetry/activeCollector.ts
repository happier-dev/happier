import type { TelemetryCollector } from './collector.js';

type LocalCollector = Pick<TelemetryCollector, 'assignment'>;
let activeCollector: { serverId: string; collector: LocalCollector } | undefined;

/** Read the running collector's assignments on the same Home without starting a collector. */
export function readLocalTelemetryCollector(serverId: string | undefined): LocalCollector | undefined {
    return activeCollector && activeCollector.serverId === serverId ? activeCollector.collector : undefined;
}

export function publishLocalTelemetryCollector(serverId: string, collector: LocalCollector): () => void {
    const registration = { serverId, collector };
    activeCollector = registration;
    return () => { if (activeCollector === registration) activeCollector = undefined; };
}
