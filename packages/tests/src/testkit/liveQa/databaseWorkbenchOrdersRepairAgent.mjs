import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { ORDERS_BATCH_REPAIR } from '../databaseWorkbenchOrdersCapture.ts';

const [sdkPath, root, appFile, repairRequest] = process.argv.slice(2);
const sdk = await import(pathToFileURL(sdkPath));
const fixture = sdk.agent({ name: 'dbw-orders-repair' });
const sessions = new Map();
let client;

fixture.onConnect(connection => { client = connection.client; })
    .onRequest('initialize', () => ({ protocolVersion: sdk.PROTOCOL_VERSION, agentCapabilities: {} }))
    .onRequest('session/new', ({ params }) => {
        const sessionId = randomUUID();
        sessions.set(sessionId, params.cwd);
        return { sessionId };
    })
    .onRequest('session/prompt', async ({ params }) => {
        const submitted = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\n');
        assert(submitted.includes(repairRequest));
        const evidence = submitted.match(/<happier_forge_evidence v="1">[\s\S]*?<\/happier_forge_evidence>/u)?.[0];
        assert(evidence?.includes('suspected_n_plus_one'));
        assert.equal(await realpath(sessions.get(params.sessionId)), await realpath(root));
        assert.equal(await realpath(appFile), join(await realpath(root), 'ship-capture', 'app.cjs'));
        let source = await readFile(appFile, 'utf8');
        for (const { from, to } of ORDERS_BATCH_REPAIR) {
            assert(source.includes(from));
            source = source.replaceAll(from, to);
        }
        const next = join(dirname(appFile), 'app.cjs.repair');
        await writeFile(next, source, { flag: 'wx', mode: 0o600 });
        await rename(next, appFile);
        await client.notify('session/update', { sessionId: params.sessionId, update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'DBW batched the three order reads in the selected fixture.' },
        } });
        return { stopReason: 'end_turn' };
    });

await fixture.connect(sdk.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))).closed;
