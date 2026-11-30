import type { HomeWidgetPendingAction } from '@/activity/actions/homeWidgetActionOffer';
import { homeWidgetKinds, parseHomeWidgetConfigurations, projectHomeWidgetEntity, projectHomeWidgetSnapshot,
    projectMissingHomeWidgetSnapshot, readHomeWidgetQuietUntil,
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
        observePins?: (placements: readonly HomeWidgetPlacement[]) => void,
        pendingActions?: ReadonlyMap<string, HomeWidgetPendingAction>) {
        const subjectsByKind = new Map(homeWidgetKinds.map(kind => [kind, new Map<string, HomeWidgetSubject>()]));
        for (const subject of subjects) subjectsByKind.get(subject.kind)?.set(subject.id, subject);
        const placements = (subjects.length > 0 || observePins || pendingActions?.size)
            ? parseHomeWidgetConfigurations(await storage.read('placements.json')) ?? []
            : [];
        observePins?.(placements);
        const reload = new Set<HomeWidgetKind>();
        const pins = placements.flatMap(placement => {
            const subject = subjectsByKind.get(placement.kind)?.get(placement.entityId);
            const failure = pendingActions?.get(placement.entityId);
            const pendingAction = failure?.tap.widgetKind === placement.kind ? failure : undefined;
            return subject || pendingAction
                ? [{ placement, subject, pendingAction, name: `snapshot-${placement.kind}-${placement.id}.json` }]
                : [];
        });
        const retained = new Set(pins.map(pin => pin.name));
        const now = Date.now();
        const quietBySubject = new Map(await Promise.all([...new Set(pins.map(pin => pin.placement.entityId))]
            .map(async subject => [subject, readHomeWidgetQuietUntil(await storage.read(`quiet-${subject}.json`), subject, now)] as const)));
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
                const entities = [...entries.values()].map(subject => projectHomeWidgetEntity(subject, quietBySubject.get(subject.id)))
                    .sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || b.recency - a.recency || a.id.localeCompare(b.id));
                await replace(`entities-${kind}.json`, JSON.stringify({ v: 1, entities }));
            }
            for (const { placement, subject, pendingAction, name } of pins) {
                const snapshot = subject
                    ? { ...projectHomeWidgetSnapshot(subject, placement.showSensitive, quietBySubject.get(subject.id),
                        pendingAction), showSensitive: placement.showSensitive }
                    : { ...projectMissingHomeWidgetSnapshot(pendingAction!, placement.showSensitive), asOf: undefined };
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
        publish(subjects: readonly HomeWidgetSubject[], periodic = false, observePins?: (placements: readonly HomeWidgetPlacement[]) => void,
            pendingActions?: ReadonlyMap<string, HomeWidgetPendingAction>) {
            const work = pending.then(() => reconcile(subjects, periodic, observePins, pendingActions));
            pending = work.catch(() => {});
            return work;
        },
    };
}
