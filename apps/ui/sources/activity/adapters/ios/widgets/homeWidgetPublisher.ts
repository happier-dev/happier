import { homeWidgetKinds, parseHomeWidgetConfigurations, projectHomeWidgetEntity, projectHomeWidgetSnapshot,
    type HomeWidgetKind, type HomeWidgetPlacement, type HomeWidgetSubject } from './homeWidgetData';

export const homeWidgetRefreshIntervalMs = 30 * 60 * 1000;

/** Native I/O boundary. Only the extension owns placements.json. */
export type HomeWidgetStorage = Readonly<{
    read: (name: string) => Promise<string | null>;
    list: () => readonly string[];
    replace: (name: string, contents: string) => Promise<void>;
    remove: (name: string) => void;
    reload: (kinds: ReadonlySet<HomeWidgetKind>) => void;
}>;

export function createHomeWidgetPublisher(storage: HomeWidgetStorage) {
    const written = new Map<string, string>();
    const fingerprints = new Map<string, string>();
    let pending = Promise.resolve();

    async function replace(name: string, json: string) {
        if (written.get(name) === json) return;
        await storage.replace(name, json);
        written.set(name, json);
    }

    async function reconcile(subjects: readonly HomeWidgetSubject[], periodic: boolean,
        observePins?: (placements: readonly HomeWidgetPlacement[]) => void) {
        const subjectsByKind = new Map(homeWidgetKinds.map(kind => [kind, new Map<string, HomeWidgetSubject>()]));
        for (const subject of subjects) subjectsByKind.get(subject.kind)?.set(subject.id, subject);
        const placements = (subjects.length > 0 || observePins)
            ? parseHomeWidgetConfigurations(await storage.read('placements.json')) ?? []
            : [];
        observePins?.(placements);
        const reload = new Set<HomeWidgetKind>();
        const pins = placements.flatMap(placement => {
            const subject = subjectsByKind.get(placement.kind)?.get(placement.entityId);
            return subject ? [{ placement, subject, name: `snapshot-${placement.kind}-${placement.id}.json` }] : [];
        });
        const retained = new Set(pins.map(pin => pin.name));
        try {
            for (const name of storage.list()) {
                const kind = homeWidgetKinds.find(kind => name.startsWith(`snapshot-${kind}-`) && name.endsWith('.json'));
                if (!kind || retained.has(name)) continue;
                storage.remove(name);
                written.delete(name);
                fingerprints.delete(name);
                reload.add(kind);
            }
            for (const [kind, entries] of subjectsByKind) {
                const entities = [...entries.values()].map(projectHomeWidgetEntity)
                    .sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || b.recency - a.recency || a.id.localeCompare(b.id));
                await replace(`entities-${kind}.json`, JSON.stringify({ v: 1, entities }));
            }
            for (const { placement, subject, name } of pins) {
                const snapshot = { ...projectHomeWidgetSnapshot(subject, placement.showSensitive), showSensitive: placement.showSensitive };
                const { asOf: _asOf, ...material } = snapshot;
                const fingerprint = JSON.stringify(material);
                const changed = fingerprints.get(name) !== fingerprint;
                if (changed || periodic) {
                    await replace(name, JSON.stringify(snapshot));
                    fingerprints.set(name, fingerprint);
                    reload.add(placement.kind);
                }
            }
        } finally {
            if (reload.size > 0) storage.reload(reload);
        }
    }

    return {
        publish(subjects: readonly HomeWidgetSubject[], periodic = false, observePins?: (placements: readonly HomeWidgetPlacement[]) => void) {
            const work = pending.then(() => reconcile(subjects, periodic, observePins));
            pending = work.catch(() => {});
            return work;
        },
    };
}
