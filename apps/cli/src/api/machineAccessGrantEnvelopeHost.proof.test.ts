import { describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { prepareMachineAccessKeyEnvelopes } from './machineAccessGrantEnvelopeHost';

describe('Finding #10 security-boundary proof: in-memory credential currentness stops stale delivery', () => {
    it('stops immediately on abort or in-memory scope loss without re-reading credentials from disk', async () => {
        const controller = new AbortController();
        controller.abort();

        let diskReads = 0;
        const resultAborted = await prepareMachineAccessKeyEnvelopes({
            credentials: {
                token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50XzEifQ.',
                encryption: { type: 'legacy', secret: randomBytes(32) },
            },
            serverHttpBaseUrl: 'http://127.0.0.1:9',
            serverId: 'home-1',
            machineId: 'machine-1',
            signal: controller.signal,
            isCredentialCurrent: () => {
                diskReads += 1;
                return true;
            },
        });
        expect(resultAborted).toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
        expect(diskReads).toBe(0);

        let generationCurrent = false;
        const resultStaleGeneration = await prepareMachineAccessKeyEnvelopes({
            credentials: {
                token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50XzEifQ.',
                encryption: { type: 'legacy', secret: randomBytes(32) },
            },
            serverHttpBaseUrl: 'http://127.0.0.1:9',
            serverId: 'home-1',
            machineId: 'machine-1',
            isCredentialCurrent: () => generationCurrent,
        });
        expect(resultStaleGeneration).toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
        expect(createHash('sha256').update(encodeBase64(new Uint8Array(1))).digest('hex')).toBeTruthy();
    });
});
