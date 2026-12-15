import { describe, expect, it } from 'vitest';

import {
    buildExternalPetTrayItem,
    buildExternalPetTrayItems,
    mapExternalPresentationToTrayStatus,
    mergeUnifiedPetCompanionActivityModel,
    normalizePetSourceColor,
} from './unifiedPetCompanionActivityModel';
import type { PetCompanionTrayItem } from './petCompanionActivityTypes';

function managedItem(partial: Partial<PetCompanionTrayItem> = {}): PetCompanionTrayItem {
    return {
        id: 'running:managed-1:live',
        dismissKey: 'running:managed-1:live',
        sessionId: 'managed-1',
        status: 'running',
        priority: 3,
        title: 'A task',
        subtitle: null,
        activityAtMs: null,
        expiresAtMs: null,
        actions: { open: true, dismiss: true, quickReply: true },
        ...partial,
    };
}

const externalBase = {
    machineId: 'machine-a',
    sourceId: 'codex',
    sourceName: 'Codex',
    sourceColor: '#68a879',
    sessionId: 'native-1',
    runId: 'run-1',
    sequence: 1,
    updatedAtMs: 1_000,
    presentation: 'waiting' as const,
    title: 'External task',
};

describe('unifiedPetCompanionActivityModel', () => {
    it('maps external presentation kinds and drops ended/archived sessions', () => {
        expect(mapExternalPresentationToTrayStatus('started')).toBe('running');
        expect(mapExternalPresentationToTrayStatus('resumed')).toBe('running');
        expect(mapExternalPresentationToTrayStatus('waiting')).toBe('waiting');
        expect(mapExternalPresentationToTrayStatus('unconfirmed')).toBe('waiting');
        expect(mapExternalPresentationToTrayStatus('completed')).toBe('review');
        expect(mapExternalPresentationToTrayStatus('failed')).toBe('failed');
        expect(mapExternalPresentationToTrayStatus('cancelled')).toBe('failed');
        expect(mapExternalPresentationToTrayStatus('tracking-ended')).toBeNull();

        const waiting = buildExternalPetTrayItem({
            ...externalBase,
            unread: true,
        });
        expect(waiting).toMatchObject({
            sessionId: 'native-1',
            status: 'waiting',
            origin: 'external',
            sourceId: 'codex',
            sourceName: 'Codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            sourceColor: '#68a879',
            unread: true,
            waiting: true,
            actions: { open: true, dismiss: true, quickReply: false },
        });
        expect(buildExternalPetTrayItem({ ...externalBase, archived: true })).toBeNull();
        expect(buildExternalPetTrayItem({ ...externalBase, presentation: 'tracking-ended' })).toBeNull();
        expect(buildExternalPetTrayItems([
            externalBase,
            { ...externalBase, sessionId: 'native-2', sourceColor: '#123456', presentation: 'completed' as const },
        ]).map((item) => item.status)).toEqual(['waiting', 'review']);
    });

    it('validates source colors and rejects malformed values', () => {
        expect(normalizePetSourceColor('#A1B2C3')).toBe('#A1B2C3');
        expect(normalizePetSourceColor('red')).toBeNull();
        expect(normalizePetSourceColor('#12345')).toBeNull();
        expect(normalizePetSourceColor(null)).toBeNull();
    });

    it('deduplicates hook and client reports for the same source session and run, preferring managed execution', () => {
        const external = buildExternalPetTrayItem({ ...externalBase, sourceId: 'codex', sessionId: 'native-1' })!;
        const managed = managedItem({
            sessionId: 'native-1',
            origin: 'managed',
            machineId: 'machine-a',
            sourceId: 'codex',
            nativeSessionId: 'native-1',
            runId: 'run-1',
            status: 'running',
            priority: 3,
        });
        const model = mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [external],
        });
        expect(model.trayItems).toHaveLength(1);
        expect(model.trayItems[0]?.origin).toBe('managed');
        expect(model.state).toBe('running');
    });

    it('does not merge different sessions by title, and keeps different runs separate', () => {
        const a = buildExternalPetTrayItem({ ...externalBase, sessionId: 'native-a', runId: 'run-1', title: 'Same title' })!;
        const b = buildExternalPetTrayItem({ ...externalBase, sessionId: 'native-b', runId: 'run-1', title: 'Same title' })!;
        const c = buildExternalPetTrayItem({ ...externalBase, sessionId: 'native-a', runId: 'run-2', title: 'Same title' })!;
        const model = mergeUnifiedPetCompanionActivityModel({
            managedItems: [],
            externalItems: [a, b, c],
        });
        expect(model.trayItems).toHaveLength(3);
        expect(new Set(model.trayItems.map((item) => item.runId))).toEqual(new Set(['run-1', 'run-2']));
    });

    it('keeps managed and external items from different machines separate while preserving source colors and filters', () => {
        const machineA = buildExternalPetTrayItem({ ...externalBase, machineId: 'machine-a', sourceColor: '#112233' })!;
        const machineB = buildExternalPetTrayItem({ ...externalBase, machineId: 'machine-b', sourceColor: '#445566' })!;
        const managed = managedItem({ origin: 'managed', sessionId: 'managed-1' });
        const model = mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [machineA, machineB],
            dismissedTrayItemKeys: [managed.dismissKey],
            fallbackSessionId: 'fallback',
        });
        expect(model.trayItems).toHaveLength(2);
        expect(model.trayItems.map((item) => item.sourceColor).sort()).toEqual(['#112233', '#445566']);
        expect(model.trayItems.every((item) => item.origin === 'external')).toBe(true);
        expect(mergeUnifiedPetCompanionActivityModel({
            managedItems: [managed],
            externalItems: [],
            dismissedTrayItemKeys: [managed.dismissKey],
            fallbackSessionId: 'fallback',
        })).toEqual({
            state: 'idle',
            reason: 'idle',
            sessionId: 'fallback',
            trayItems: [],
        });
    });
});
