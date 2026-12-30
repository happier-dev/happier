import { describe, expect, it } from 'vitest';

import {
    selectManagedOwnedTreeEndpoint,
    type ManagedInventoryCandidate,
} from './managedOwnedTreeEndpoint';

function candidate(overrides: Partial<ManagedInventoryCandidate> = {}): ManagedInventoryCandidate {
    return {
        id: 'machine-a:tcp:127.0.0.1:5173',
        port: 5173,
        confidence: 'high',
        processOwnershipConfidence: 'medium',
        provenance: { process: { pid: 123, redacted: true, command: 'npm run dev' } },
        ...overrides,
    };
}

describe('selectManagedOwnedTreeEndpoint', () => {
    it('ignores a listener owned by an unrelated process', () => {
        expect(selectManagedOwnedTreeEndpoint({
            entries: [candidate({
                provenance: { process: { pid: 999, redacted: true, command: 'npm run dev' } },
            })],
            managedPid: 123,
            minimumConfidence: 'medium',
        })).toBeNull();
    });

    it('selects a listener whose process is the managed process itself', () => {
        const entry = candidate();
        expect(selectManagedOwnedTreeEndpoint({
            entries: [entry],
            managedPid: 123,
            minimumConfidence: 'medium',
        })).toBe(entry);
    });

    it('selects a listener owned by a direct child of the managed process', () => {
        const entry = candidate({
            provenance: { process: { pid: 400, ppid: 300, redacted: true, command: 'vite' } },
        });
        expect(selectManagedOwnedTreeEndpoint({
            entries: [entry],
            managedPid: 300,
            minimumConfidence: 'medium',
        })).toBe(entry);
    });

    it('selects a listener reachable through deeper process lineage', () => {
        const entry = candidate({
            provenance: {
                process: { pid: 500, ppid: 400, lineagePids: [500, 400, 300, 1], redacted: true, command: 'vite' },
            },
        });
        expect(selectManagedOwnedTreeEndpoint({
            entries: [entry],
            managedPid: 300,
            minimumConfidence: 'medium',
        })).toBe(entry);
    });

    it('treats an exact pid match as high confidence even when the scanner graded it low', () => {
        const entry = candidate({ processOwnershipConfidence: 'low' });
        expect(selectManagedOwnedTreeEndpoint({
            entries: [entry],
            managedPid: 123,
            minimumConfidence: 'high',
        })).toBe(entry);
    });

    it('rejects a lineage match that does not clear the minimum ownership confidence', () => {
        expect(selectManagedOwnedTreeEndpoint({
            entries: [candidate({
                processOwnershipConfidence: 'low',
                provenance: { process: { pid: 400, ppid: 300, redacted: true, command: 'vite' } },
            })],
            managedPid: 300,
            minimumConfidence: 'medium',
        })).toBeNull();
    });

    it('refuses to guess when two owned listeners both qualify', () => {
        expect(selectManagedOwnedTreeEndpoint({
            entries: [
                candidate({ id: 'a', port: 5173, provenance: { process: { pid: 400, ppid: 300, redacted: true, command: 'vite' } } }),
                candidate({ id: 'b', port: 5174, provenance: { process: { pid: 401, ppid: 300, redacted: true, command: 'vite' } } }),
            ],
            managedPid: 300,
            minimumConfidence: 'medium',
        })).toBeNull();
    });

    it('takes one port bound on both loopback families as one endpoint, over IPv4', () => {
        const owner = { process: { pid: 300, redacted: true as const, command: 'python3' } };
        expect(selectManagedOwnedTreeEndpoint({
            entries: [
                candidate({ id: 'v6', address: { family: 'ipv6' }, provenance: owner }),
                candidate({ id: 'v4', address: { family: 'ipv4' }, provenance: owner }),
            ],
            managedPid: 300,
            minimumConfidence: 'high',
        })?.id).toBe('v4');
    });

    it('lets the declared port decide between several owned ports', () => {
        const owner = { process: { pid: 300, redacted: true as const, command: 'node' } };
        expect(selectManagedOwnedTreeEndpoint({
            entries: [candidate({ id: 'inspector', port: 9229, provenance: owner }), candidate({ id: 'page', provenance: owner })],
            managedPid: 300,
            minimumConfidence: 'high',
            declaredPort: 5173,
        })?.id).toBe('page');
    });

    it('ignores a listener with no process provenance at all', () => {
        expect(selectManagedOwnedTreeEndpoint({
            entries: [candidate({ provenance: undefined })],
            managedPid: 123,
            minimumConfidence: 'low',
        })).toBeNull();
    });
});
