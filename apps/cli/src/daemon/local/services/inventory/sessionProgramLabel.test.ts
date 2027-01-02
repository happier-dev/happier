import { describe, expect, it } from 'vitest';
import { describeSessionProgram } from './sessionProgramLabel';

const SECRET = 'abc123';

/** The same command as Codex starts it, and as Claude wraps it: after its saved environment, inside `eval`. */
function namesOf(command: string): string[] {
    const evaluated = command.replaceAll("'", `'"'"'`);
    return [
        ['bash', '-lc', command],
        ['/bin/bash', '-c', `source /home/me/snapshot.sh 2>/dev/null || true && eval '${evaluated}' < /dev/null && pwd -P >| /tmp/cwd`],
    ].map(argv => describeSessionProgram({ command: 'bash', argv }));
}

describe('describeSessionProgram', () => {
    it.each([
        [`TOKEN=${SECRET} curl https://host/x`, 'TOKEN=… curl https://host/x'],
        [`curl -H "Authorization: Bearer ${SECRET}" https://host/x`, 'curl -H … https://host/x'],
        [`mysql -p${SECRET} shop`, 'mysql -p…'],
        [`git clone https://user:${SECRET}@host/x`, 'git clone https://[REDACTED]@host/x'],
        [`echo ${SECRET} | docker login --password-stdin`, 'echo … | docker login --password-stdin'],
        ['cd /repo && pnpm exec vitest run src/a.test.ts 2>&1 | tail -5', 'cd /repo && pnpm exec vitest run src/a.test.ts 2>&1 | tail -5'],
        ['(cd app && pnpm dev)', 'cd app && pnpm dev'],
        ['cd app && TOKEN=$(cat token) pnpm dev', 'cd app && …'],
        ['node server.js --port 3000; pnpm --filter web dev', 'node server.js --port …; pnpm --filter … dev'],
    ])('names %s without its values', (command, name) => {
        expect(namesOf(command)).toEqual([name, name]);
    });

    it('always names a program, also when everything after it is hidden', () => {
        expect(describeSessionProgram({ command: 'bash -lc "$(cat run)"', argv: ['bash', '-lc', '$(cat run)'] })).toBe('bash -l…');
        const argv = ['/Applications/My App/server', '--fast'];
        expect(describeSessionProgram({ command: '"/Applications/My App/server" --fast', argv })).toContain('My');
    });
});
