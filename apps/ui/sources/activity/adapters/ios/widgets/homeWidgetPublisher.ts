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

type PublishedEntityEntry = Readonly<{
    subject: HomeWidgetSubject;
    quietUntil: number | undefined;
}>;

type PublishedPinInput = Readonly<{
    subject: HomeWidgetSubject | undefined;
    showSensitive: boolean;
    quietUntil: number | undefined;
    pendingAction: HomeWidgetPendingAction | undefined;
}>;

function arePublishedEntityEntriesEqual(
    previous: readonly PublishedEntityEntry[] | undefined,
    entries: ReadonlyMap<string, HomeWidgetSubject>,
    quietBySubject: ReadonlyMap<string, number | undefined>,
): boolean {
    if (!previous || previous.length !== entries.size) return false;
    let index = 0;
    for (const subject of entries.values()) {
        const entry = previous[index]!;
        if (entry.subject !== subject || entry.quietUntil !== quietBySubject.get(subject.id)) {
            return false;
        }
        index += 1;
    }
    return true;
}

export function createHomeWidgetPublisher(storage: HomeWidgetStorage) {
    const written = new Map<string, string>();
    const fingerprints = new Map<string, string>();
    const publishedEntitiesByKind = new Map<HomeWidgetKind, readonly PublishedEntityEntry[]>();
    const publishedPinInputs = new Map<string, PublishedPinInput>();
    let hasCachedPlacements = false;
    let lastPlacementsRaw: string | null = null;
    let lastPlacementsParsed: readonly HomeWidgetPlacement[] = [];
    let pending = Promise.resolve();

    async function replace(name: string, json: string) {
        if (written.get(name) === json) return;
        await storage.replace(name, json);
        written.set(name, json);
    }

    async function readPlacements(shouldRead: boolean): Promise<readonly HomeWidgetPlacement[]> {
        if (!shouldRead) return [];
        const raw = await storage.read('placements.json');
        if (hasCachedPlacements && raw === lastPlacementsRaw) {
            return lastPlacementsParsed;
        }
        const parsed = parseHomeWidgetConfigurations(raw) ?? [];
        hasCachedPlacements = true;
        lastPlacementsRaw = raw;
        lastPlacementsParsed = parsed;
        return parsed;
    }

    async function reconcile(subjects: readonly HomeWidgetSubject[], periodic: boolean,
        observePins?: (placements: readonly HomeWidgetPlacement[]) => void,
        pendingActions?: ReadonlyMap<string, HomeWidgetPendingAction>) {
        const subjectsByKind = new Map(homeWidgetKinds.map(kind => [kind, new Map<string, HomeWidgetSubject>()]));
        for (const subject of subjects) subjectsByKind.get(subject.kind)?.set(subject.id, subject);
        const placements = await readPlacements(Boolean(subjects.length > 0 || observePins || pendingActions?.size));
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
        const uniquePinEntityIds = [...new Set(pins.map(pin => pin.placement.entityId))];
        const quietBySubject = uniquePinEntityIds.length > 0
            ? new Map(await Promise.all(uniquePinEntityIds
                .map(async subject => [subject, readHomeWidgetQuietUntil(await storage.read(`quiet-${subject}.json`), subject, now)] as const)))
            : new Map<string, number | undefined>();
        try {
            for (const name of storage.list()) {
                const kind = homeWidgetKinds.find(kind => name.startsWith(`snapshot-${kind}-`) && name.endsWith('.json'));
                if (!kind || retained.has(name)) continue;
                storage.remove(name);
                written.delete(name);
                fingerprints.delete(name);
                publishedPinInputs.delete(name);
                reload.add(kind);
            }
            const writeTasks: Array<Promise<void>> = [];
            for (const [kind, entries] of subjectsByKind) {
                if (arePublishedEntityEntriesEqual(publishedEntitiesByKind.get(kind), entries, quietBySubject)) {
                    continue;
                }
                const nextSnapshot: PublishedEntityEntry[] = [];
                const projected = [];
                for (const subject of entries.values()) {
                    const quietUntil = quietBySubject.get(subject.id);
                    nextSnapshot.push({ subject, quietUntil });
                    projected.push(projectHomeWidgetEntity(subject, quietUntil));
                }
                projected.sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || b.recency - a.recency || a.id.localeCompare(b.id));
                const payload = JSON.stringify({ v: 1, entities: projected });
                writeTasks.push(
                    replace(`entities-${kind}.json`, payload).then(() => {
                        publishedEntitiesByKind.set(kind, nextSnapshot);
                    }),
                );
            }
            for (const { placement, subject, pendingAction, name } of pins) {
                const quietUntil = subject ? quietBySubject.get(subject.id) : undefined;
                const previousPin = publishedPinInputs.get(name);
                if (
                    !periodic
                    && previousPin
                    && previousPin.subject === subject
                    && previousPin.showSensitive === placement.showSensitive
                    && previousPin.quietUntil === quietUntil
                    && previousPin.pendingAction === pendingAction
                ) {
                    continue;
                }
                const snapshot = subject
                    ? { ...projectHomeWidgetSnapshot(subject, placement.showSensitive, quietUntil,
                        pendingAction), showSensitive: placement.showSensitive }
                    : { ...projectMissingHomeWidgetSnapshot(pendingAction!, placement.showSensitive), asOf: undefined };
                const { asOf: _asOf, ...material } = snapshot;
                const fingerprint = JSON.stringify(material);
                const changed = fingerprints.get(name) !== fingerprint;
                const nextPinInput: PublishedPinInput = {
                    subject,
                    showSensitive: placement.showSensitive,
                    quietUntil,
                    pendingAction,
                };
                if (changed || periodic) {
                    const payload = JSON.stringify(snapshot);
                    writeTasks.push(
                        replace(name, payload).then(() => {
                            fingerprints.set(name, fingerprint);
                            reload.add(placement.kind);
                            publishedPinInputs.set(name, nextPinInput);
                        }),
                    );
                } else {
                    publishedPinInputs.set(name, nextPinInput);
                }
            }
            if (writeTasks.length > 0) {
                await Promise.all(writeTasks);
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
