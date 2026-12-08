import { describe, expect, it, vi } from 'vitest';

import { SecretBoxEncryption } from './encryptor';
import { EncryptionCache } from './encryptionCache';
import { MachineEncryption } from './machineEncryption';
import { SessionEncryption } from './sessionEncryption';

/**
 * The versioned caches serve one current entry per Machine or Session. Lane 12 F24 saw a
 * 665-Machine fleet hit 0% on every pass: a 500-entry LRU scanned in order evicts each
 * Machine just before it is read again.
 */
describe('EncryptionCache subject entries', () => {
    const fleet = 665;

    it('serves a second pass over a 665-Machine fleet without decrypting again', async () => {
        const crypto = new SecretBoxEncryption(new Uint8Array(32).fill(3));
        const cache = new EncryptionCache();
        const machines = Array.from({ length: fleet }, (_, index) => new MachineEncryption(`machine-${index}`, crypto, cache));
        const metadata = await Promise.all(machines.map((machine, index) => machine.encryptMetadata({
            host: `host-${index}`, platform: 'linux', happyCliVersion: '1.0.0', homeDir: '/home/me', happyHomeDir: '/home/me/.happier',
        } as never)));
        const daemon = await Promise.all(machines.map(machine => machine.encryptDaemonState({ status: 'running' } as never)));
        const decrypt = vi.spyOn(crypto, 'decrypt');
        for (let pass = 0; pass < 2; pass += 1) {
            for (const [index, machine] of machines.entries()) {
                await machine.decryptMetadata(1, metadata[index]!);
                await machine.decryptDaemonState(1, daemon[index]!);
            }
        }
        // One decrypt per Machine document on the cold pass, none on the warm pass.
        expect(decrypt).toHaveBeenCalledTimes(fleet * 2);
    });

    it('keeps one entry per subject however many versions a writer mints, and never lets an older version displace a newer one', async () => {
        const crypto = new SecretBoxEncryption(new Uint8Array(32).fill(4));
        const cache = new EncryptionCache();
        const machine = new MachineEncryption('machine-busy', crypto, cache);
        const encrypted = await machine.encryptMetadata({
            host: 'busy', platform: 'linux', happyCliVersion: '1.0.0', homeDir: '/home/me', happyHomeDir: '/home/me/.happier',
        } as never);
        for (let version = 1; version <= 2_000; version += 1) await machine.decryptMetadata(version, encrypted);
        expect(cache.getStats().machineMetadata).toBe(1);
        const decrypt = vi.spyOn(crypto, 'decrypt');
        await machine.decryptMetadata(1_999, encrypted);
        await machine.decryptMetadata(2_000, encrypted);
        // The stale read decrypts once; the current version is still served from the cache.
        expect(decrypt).toHaveBeenCalledTimes(1);
    });

    it('serves layout-v1 metadata payloads from the cache on an exact Session, version and ciphertext match', async () => {
        const crypto = new SecretBoxEncryption(new Uint8Array(32).fill(5));
        const cache = new EncryptionCache();
        const sessions = Array.from({ length: 1_500 }, (_, index) => new SessionEncryption(`session-${index}`, crypto, cache));
        const payloads = await Promise.all(sessions.map((session, index) => session.encryptRaw({ v: 1, title: `Session ${index}` })));
        const decrypt = vi.spyOn(crypto, 'decrypt');
        for (let pass = 0; pass < 2; pass += 1) {
            for (const [index, session] of sessions.entries()) {
                await expect(session.decryptMetadataPayload(7, payloads[index]!)).resolves.toEqual({ v: 1, title: `Session ${index}` });
            }
        }
        expect(decrypt).toHaveBeenCalledTimes(sessions.length);
        // Another ciphertext under the same version is opened, never answered from the cache.
        const replaced = await sessions[0]!.encryptRaw({ v: 1, title: 'Replaced' });
        await expect(sessions[0]!.decryptMetadataPayload(7, replaced)).resolves.toEqual({ v: 1, title: 'Replaced' });
        expect(decrypt).toHaveBeenCalledTimes(sessions.length + 1);
    });
});
