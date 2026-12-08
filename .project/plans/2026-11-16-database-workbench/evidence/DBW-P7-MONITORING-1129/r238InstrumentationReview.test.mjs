import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { matchesR238InstrumentationReview } from './r238InstrumentationReview.mjs';

test('reviews the in-root file writes of wrapped instrumentation proposals', async (t) => {
    const source = await realpath(await mkdtemp(join(tmpdir(), 'r238-review-')));
    t.after(() => rm(source, { recursive: true, force: true }));
    const writes = new Map([
        ['package.json', '{"dependencies":{}}'],
        ['Dockerfile', 'FROM node'],
        ['server.mjs', 'console.log("instrumented");'],
    ]);
    await Promise.all([...writes.keys()].map(name => writeFile(join(source, name), 'original')));
    const wrap = command => "bash -lc '" + command.replaceAll("'", "'\\''") + "'";
    const command = [
        "cat > ./package.json <<'PACKAGE'\n{\n  \"dependencies\": {}\n}\nPACKAGE",
        "cat <<'DOCKER' > Dockerfile\nFROM node\nRUN npm ci\nDOCKER",
        `cat > ${source}/server.mjs <<"SERVER"\nconsole.log('instrumented');\nSERVER`,
    ].join('\n');
    const review = (command, workdir = source) =>
        matchesR238InstrumentationReview({ tool: 'Bash', operands: { command, workdir } }, source, writes);

    assert.equal(await review(wrap(command), source + '/.'), true);
    assert.equal(await review(command), true);
    assert.equal(await review(wrap(command + "\ncat > extra.mjs <<'END'\nextra\nEND")), false);
    assert.equal(await review(wrap(command + "\ncat > ../server.mjs <<'END'\noutside\nEND")), false);
    assert.equal(await review(wrap(command), tmpdir()), false);
    assert.equal(await review(wrap(command + '\ncd ..')), false);
    assert.equal(await review(command.replace("<<'PACKAGE'", '<<PACKAGE')), false);
});
