import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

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

function unwrapShell(command) {
    const wrapper = /^(?:(?:\/usr)?\/bin\/)?(?:ba)?sh[ \t]+-(?:c|lc|cl)[ \t]+/;
    let prefix;
    while ((prefix = wrapper.exec(command.trimStart()))) {
        const word = command.trimStart().slice(prefix[0].length).trimEnd();
        // Decode a single literal shell argument. Expanding words, extra arguments
        // and redirects on the wrapper are outside the fixture's write grammar.
        const parts = /'[^']*'|"(?:[^"\\$`]|\\["\\$`])*"|\\'/gy;
        let decoded = '';
        let end = 0;
        for (const [part] of word.matchAll(parts)) {
            end += part.length;
            decoded += part === "\\'" ? "'" : part[0] === '"'
                ? part.slice(1, -1).replace(/\\(["\\$`])/g, '$1')
                : part.slice(1, -1);
        }
        if (!end || end !== word.length) return '';
        command = decoded;
    }
    return command;
}

export async function matchesR238InstrumentationReview(review, source, writes) {
    const { command, cwd, workdir } = review.operands ?? {};
    if (review.tool !== 'Bash' || typeof command !== 'string' || command.includes('\0') ||
        (workdir === undefined && cwd === undefined) || await realpath(source).catch(() => null) !== source) return false;
    for (const directory of [workdir, cwd]) {
        if (directory === undefined) continue;
        if (typeof directory !== 'string' || !isAbsolute(directory) || directory.split('/').includes('..') ||
            await realpath(directory).catch(() => null) !== source) return false;
    }

    const allowed = new Set(Array.from(writes.keys(), name => resolve(source, name)));
    const lines = unwrapShell(command).split('\n');
    let hasWrite = false;
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (/^[ \t]*$/.test(line)) continue;
        // A quoted heredoc treats its entire body as data. Only a single
        // literal output redirect is permitted on each cat command.
        const outputFirst = /^[ \t]*cat[ \t]+>[ \t]*([/A-Za-z0-9_.-]+)[ \t]+<<[ \t]*(['"])([A-Za-z0-9_]+)\2[ \t]*$/.exec(line);
        const inputFirst = /^[ \t]*cat[ \t]+<<[ \t]*(['"])([A-Za-z0-9_]+)\1[ \t]+>[ \t]*([/A-Za-z0-9_.-]+)[ \t]*$/.exec(line);
        const path = outputFirst?.[1] ?? inputFirst?.[3];
        const delimiter = outputFirst?.[3] ?? inputFirst?.[2];
        if (!path || path.endsWith('/') || path.split('/').includes('..') || !delimiter) return false;
        const targetPath = resolve(source, path);
        if (!allowed.has(targetPath)) return false;
        const end = lines.indexOf(delimiter, index + 1);
        if (end === -1) return false;
        const target = await lstat(targetPath).catch(() => null);
        if (!target?.isFile() || target.nlink !== 1) return false;
        hasWrite = true;
        index = end;
    }
    return hasWrite;
}
