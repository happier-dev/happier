import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { resolveClaudeProjectId } from '../../../surfaces/sessions/handoff/path.js';

// Match Claude's default successful foreground Bash inline ceiling. A byte
// budget also bounds UTF-8 reads and stays within the character ceiling.
// https://code.claude.com/docs/en/tools-reference#output-limits
const FOREGROUND_BASH_OUTPUT_MAX_BYTES = 30_000;
const TRUNCATED_OUTPUT_NOTICE = '[Beginning of command output truncated]\n';

/** Read stdout only from a live Claude task's native output file. */
export async function readClaudeBackgroundBashOutput(
    outputFile: unknown,
    directory: string,
    sessionId: string,
    taskId: string,
): Promise<string | undefined> {
    if (typeof outputFile !== 'string' || !/^[a-z0-9-]+$/i.test(sessionId) || !/^[a-z0-9-]+$/i.test(taskId)) return;
    const uid = process.getuid?.();
    const relativePath = join(uid === undefined ? 'claude' : `claude-${uid}`,
        resolveClaudeProjectId(directory), sessionId, 'tasks', `${taskId}.output`);
    try {
        const temp = resolve(tmpdir());
        const realTemp = await realpath(temp);
        const expected = join(realTemp, relativePath);
        const requested = resolve(outputFile);
        if (requested !== expected && requested !== join(temp, relativePath)) return;
        if (await realpath(requested) !== expected) return;
        const taskFile = await open(expected, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
            const info = await taskFile.stat();
            if (!info.isFile() || (uid !== undefined && info.uid !== uid) || info.size === 0) return;
            const truncated = info.size > FOREGROUND_BASH_OUTPUT_MAX_BYTES;
            const prefix = truncated ? TRUNCATED_OUTPUT_NOTICE : '';
            const output = Buffer.alloc(truncated
                ? FOREGROUND_BASH_OUTPUT_MAX_BYTES - Buffer.byteLength(prefix)
                : info.size);
            const start = info.size - output.length;
            let offset = 0;
            while (offset < output.length) {
                const { bytesRead } = await taskFile.read(output, offset, output.length - offset, start + offset);
                if (bytesRead === 0) break;
                offset += bytesRead;
            }
            if (offset === 0) return;
            let first = 0;
            // A positional read can start in the middle of a UTF-8 character.
            while (truncated && first < 3 && first < offset && (output[first]! & 0xc0) === 0x80) first += 1;
            return prefix + output.toString('utf8', first, offset);
        } finally {
            await taskFile.close().catch(() => undefined);
        }
    } catch {
        // Claude can remove the task file. The native status and summary still settle the call.
        return undefined;
    }
}
