import { describe, expect, it } from 'vitest';
import { deriveKey as deriveProtocolKey } from '@happier-dev/protocol/crypto/keyDerivation';
import * as app from '../../../ui/sources/encryption/deriveKey';
import * as cli from './deriveKey';
import { encodeHex } from './hex';
import { encodeUTF8 } from './text';

// cli-v0.2.27 and ui-web-v0.2.28. Independently reproduced with Python HMAC-SHA512.
const seed = encodeUTF8('test seed');
const usage = 'test usage';
const path = ['child1', 'child2'];
const released = [
    {
        key: 'E6E55652456F9FE47D6FF46CA3614E85B499F77E7B340FBBB1553307CEDC1E74',
        chainCode: '81ECFD529E8EF95DD5C06CFE169158CF02B7C09A33746C527B4BD4D740B9CC5A',
    },
    {
        key: 'D5EAE039FB9143E9433BB1ADC104C2FF5D7FA6751E680B4B1CBC7ADF1AF65BF3',
        chainCode: '8AA339189BAB38B51DD8770B1498682BCB03E42240E273041ACC7E3DF62FE868',
    },
    {
        key: '1011C097D2105D27362B987A631496BBF68B836124D1D072E9D1613C6028CF75',
        chainCode: 'BE98EF894B1C62B8253B480DD415B6EB707028362F2FCECF2CB3871DB8B007F1',
    },
];

describe('released key tree', () => {
    it('reproduces each key and chain code across the App, CLI and synchronous Protocol derivation', async () => {
        let appState = await app.deriveSecretKeyTreeRoot(seed, usage);
        let cliState = await cli.deriveSecretKeyTreeRoot(seed, usage);
        for (const [depth, expected] of released.entries()) {
            if (depth > 0) {
                const child = path[depth - 1]!;
                appState = await app.deriveSecretKeyTreeChild(appState.chainCode, child);
                cliState = await cli.deriveSecretKeyTreeChild(cliState.chainCode, child);
            }
            for (const state of [appState, cliState]) {
                expect(encodeHex(state.key)).toBe(expected.key);
                expect(encodeHex(state.chainCode)).toBe(expected.chainCode);
            }
            // Native crypto validates the backing buffers. Node can retain two views of one digest.
            expect(appState.key.buffer.byteLength).toBe(32);
            expect(appState.chainCode.buffer.byteLength).toBe(32);
            expect(cliState.key.buffer).toBe(cliState.chainCode.buffer);
            const prefix = path.slice(0, depth);
            expect(encodeHex(deriveProtocolKey(seed, usage, prefix))).toBe(expected.key);
            expect(encodeHex(await app.deriveKey(seed, usage, prefix))).toBe(expected.key);
            expect(encodeHex(await cli.deriveKey(seed, usage, prefix))).toBe(expected.key);
        }
    });
});
