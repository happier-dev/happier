import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../../../../../', import.meta.url);
const vitest = fileURLToPath(new URL('node_modules/vitest/vitest.mjs', root));
const suites = [
    {
        cwd: root,
        files: [
            ...[
                'accountMlDsa65',
                'base64',
                'boxBundle',
                'contentByteCodec',
                'cryptoGoldenVectors',
                'ed25519',
                'encryptedDataKeyEnvelopeV1',
                'pqcKeyTree',
                'sessionDataKeyBundleV0',
                'xWingDraft11',
            ].map(name => `packages/protocol/src/crypto/${name}.test.ts`),
            'packages/protocol/tests/cryptoCoreParity.test.ts',
        ],
    },
    {
        cwd: new URL('apps/ui/', root),
        files: [
            'sources/auth/password/passwordEnvelope.test.ts',
            'sources/sync/encryption/cryptoGoldenVectors.test.ts',
            'sources/sync/encryption/sessionEncryption.contentCodec.test.ts',
        ],
    },
];

let failed = false;
for (const { cwd, files } of suites) {
    const result = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.config.ts', ...files], {
        cwd: fileURLToPath(cwd),
        stdio: 'inherit',
    });
    if (result.error) console.error(result.error.message);
    failed ||= result.status !== 0;
}
process.exitCode = Number(failed);
