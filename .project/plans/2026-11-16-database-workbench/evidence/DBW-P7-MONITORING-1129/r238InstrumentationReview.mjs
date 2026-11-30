import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';

export async function r238InstrumentationWrites(source, proposedServerPath) {
    const [dockerfile, server] = await Promise.all([
        readFile(join(source, 'Dockerfile'), 'utf8'),
        readFile(proposedServerPath, 'utf8'),
    ]);
    return new Map([
        ['package.json', JSON.stringify({
            name: 'dbw-r213-fixture',
            private: true,
            version: '1.0.0',
            type: 'module',
            scripts: { start: 'node server.mjs' },
            dependencies: { '@opentelemetry/api': '1.9.0', '@opentelemetry/sdk-node': '0.200.0' },
        })],
        ['Dockerfile', dockerfile.replace('COPY package.json server.mjs ./',
            'COPY package.json server.mjs ./\nRUN npm install --omit=dev').trimEnd()],
        ['server.mjs', server.trimEnd()],
    ]);
}

export function renderR238InstrumentationCommand(writes) {
    return Array.from(writes, ([name, body], index) => {
        const delimiter = 'DBW_FIXTURE_' + index;
        return "cat > " + name + " <<'" + delimiter + "'\n" + body + '\n' + delimiter;
    }).join('\n');
}

export async function matchesR238InstrumentationReview(review, source, writes) {
    const { command, cwd, workdir } = review.operands ?? {};
    if (review.tool !== 'Bash' || typeof command !== 'string' ||
        (workdir ?? cwd) !== source || (workdir !== undefined && workdir !== source) ||
        (cwd !== undefined && cwd !== source) || await realpath(source) !== source) return false;

    const pending = new Map(writes);
    const lines = command.split('\n');
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (/^[ \t]*$/.test(line)) continue;
        // A quoted heredoc is literal data. Reject wrappers, operators, expansions and extra commands.
        const write = /^[ \t]*cat[ \t]+>[ \t]*([/A-Za-z0-9_.-]+)[ \t]+<<[ \t]*(['"])([A-Za-z0-9_]+)\2[ \t]*$/.exec(line);
        if (!write) return false;
        const [, path, , delimiter] = write;
        const name = path.startsWith(source + '/') ? path.slice(source.length + 1) : path.replace(/^\.\//, '');
        if (!pending.has(name)) return false;
        const end = lines.indexOf(delimiter, index + 1);
        if (end === -1 || lines.slice(index + 1, end).join('\n').trimEnd() !== pending.get(name)) return false;
        const target = await lstat(join(source, name));
        if (!target.isFile() || target.nlink !== 1) return false;
        pending.delete(name);
        index = end;
    }
    return pending.size === 0;
}
