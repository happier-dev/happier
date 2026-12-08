import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = path => import(pathToFileURL(resolve(path)).href);
const [{ getSessionTranscript }, { readStoredCredentials }] = await Promise.all([
    source('apps/cli/src/session/services/getSessionTranscript.ts'),
    source('apps/cli/src/persistence.ts'),
]);

if (process.argv[2] === '--self-check') {
    console.log(JSON.stringify({ readerLoaded: typeof getSessionTranscript === 'function' }));
} else {
    try {
        const [sessionId, expectationsFile] = process.argv.slice(2);
        if (!sessionId || !expectationsFile || !process.env.HAPPIER_HOME_DIR || !process.env.HAPPIER_SERVER_URL) {
            throw new Error('fixture_identity_required');
        }
        const expectations = JSON.parse(await readFile(expectationsFile, 'utf8'));
        if (!Array.isArray(expectations) || expectations.length === 0) throw new Error('expectations_required');
        const credentials = await readStoredCredentials();
        if (!credentials) throw new Error('fixture_credentials_missing');

        for (const [index, expectation] of expectations.entries()) {
            const { messageId, path, value } = expectation;
            if (typeof messageId !== 'string' || !Array.isArray(path) || path.length === 0 || !Object.hasOwn(expectation, 'value')) {
                throw new Error('malformed_expectation');
            }
            const result = await getSessionTranscript({
                credentials, idOrPrefix: sessionId, messageId, includeTools: true, includeStructuredPayload: true,
            });
            const item = result.ok && result.sessionId === sessionId && result.items.find(row => row.id === messageId);
            const actual = path.reduce((current, key) =>
                current && typeof current === 'object' && Object.hasOwn(current, key) ? current[key] : undefined,
            item?.raw);
            const matched = item?.semanticRole === 'tool' && item.kind === 'tool_result' && actual === value;
            console.log(JSON.stringify({ index, matched, code: result.ok ? undefined : result.errorCode }));
            if (!matched) process.exitCode = 1;
        }
    } catch (error) {
        const fixtureErrors = ['fixture_identity_required', 'expectations_required', 'fixture_credentials_missing', 'malformed_expectation'];
        console.log(JSON.stringify({ verified: false, code: fixtureErrors.includes(error.message) ? error.message : 'transcript_verification_failed' }));
        process.exitCode = 1;
    }
}
