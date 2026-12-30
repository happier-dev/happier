import type { CompiledActionCliCommand } from '@/cli/actions/compileSingleCommand';
import { resolveAdmittedActionCliCommand } from '@/cli/commandRegistry';
import { type ActionCliExecutionDeps, reportActionCliInputFailure, runCompiledActionCliCommand } from '@/cli/actions/executeCommand';
import { ACTION_CLI_HELP_FLAGS, ACTION_CLI_JSON_OUTPUT_FLAG } from '@/cli/actions/parseCommandInput';

import { readTeamLogoSourceFromFile, type TeamLogoFileDeps } from './teamLogoFile';
import { IMAGE_FILE_FLAG, IMAGE_JSON_FLAG, TEAM_LOGO_SET_PATH } from './teamLogoCliOptions';

async function requireTeamLogoSetCommand(): Promise<CompiledActionCliCommand> {
    const command = await resolveAdmittedActionCliCommand(TEAM_LOGO_SET_PATH);
    if (!command || command.path.join(' ') !== TEAM_LOGO_SET_PATH.join(' ')) {
        throw new Error(`Missing canonical Action command: ${TEAM_LOGO_SET_PATH.join(' ')}`);
    }
    return command;
}

/**
 * `happier teams logo set --image-file <path>`.
 *
 * The compiled Action command owns the whole invocation — authorization,
 * targeting, validation, approval and output. This adapter owns exactly one
 * thing the terminal has and the app does not: a path. It turns that path into
 * the canonical `image` input and hands the unchanged command the argv it
 * already understands, so there is no second Team-logo writer, presenter or
 * flag grammar.
 */
export async function tryHandleTeamLogoFileCliCommand(params: Readonly<{
    argv: readonly string[];
    signal?: AbortSignal;
    deps?: Partial<TeamLogoFileDeps>;
    actionExecutionDeps?: Partial<ActionCliExecutionDeps>;
}>): Promise<boolean> {
    const { argv } = params;
    if (!TEAM_LOGO_SET_PATH.every((segment, index) => argv[index] === segment)) return false;

    const rest = argv.slice(TEAM_LOGO_SET_PATH.length);
    let filePath: string | null = null;
    let helpRequested = false;
    let jsonOutput = false;
    const forwarded: string[] = [];
    for (let index = 0; index < rest.length; index += 1) {
        const token = rest[index] ?? '';
        if (token === '--') {
            forwarded.push(...rest.slice(index));
            break;
        }
        const name = token.includes('=') ? token.slice(0, token.indexOf('=')) : token;
        if ((ACTION_CLI_HELP_FLAGS as readonly string[]).includes(name)) helpRequested = true;
        if (name === ACTION_CLI_JSON_OUTPUT_FLAG) jsonOutput = true;
        if (name !== IMAGE_FILE_FLAG) {
            forwarded.push(token);
            continue;
        }
        let value: string | null;
        if (token.includes('=')) {
            value = token.slice(IMAGE_FILE_FLAG.length + 1) || null;
        } else {
            const next = rest[index + 1];
            value = typeof next === 'string' && !next.startsWith('--') ? next : null;
            if (value !== null) index += 1;
        }
        if (value === null) {
            throw Object.assign(new Error(`Option ${IMAGE_FILE_FLAG} requires a path.`), { code: 'invalid_arguments' });
        }
        if (filePath !== null) {
            throw Object.assign(new Error(`Provide ${IMAGE_FILE_FLAG} once.`), { code: 'invalid_arguments' });
        }
        filePath = value;
    }
    if (helpRequested) {
        const { printPublishedActionCliHelp } = await import('@/cli/actions/publishedHelp');
        return printPublishedActionCliHelp([...TEAM_LOGO_SET_PATH, ...(jsonOutput ? [ACTION_CLI_JSON_OUTPUT_FLAG] : [])], { exactOnly: true });
    }
    // Without the file flag this is an ordinary compiled command; the dispatcher
    // runs it exactly as it always did.
    if (filePath === null) return false;
    if (forwarded.some((token) => token === IMAGE_JSON_FLAG || token.startsWith(`${IMAGE_JSON_FLAG}=`))) {
        throw Object.assign(
            new Error(`Provide the image either with ${IMAGE_FILE_FLAG} or with ${IMAGE_JSON_FLAG}, not both.`),
            { code: 'invalid_arguments' },
        );
    }

    const command = await requireTeamLogoSetCommand();
    let image;
    try {
        image = await readTeamLogoSourceFromFile(filePath, params.deps ?? {});
    } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'invalid_arguments') throw error;
        await reportActionCliInputFailure({ command, json: jsonOutput, code: error.code, message: error.message, help: null });
        return true;
    }
    await runCompiledActionCliCommand({
        command,
        argv: [...TEAM_LOGO_SET_PATH, IMAGE_JSON_FLAG, JSON.stringify(image), ...forwarded],
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.actionExecutionDeps ? { deps: params.actionExecutionDeps } : {}),
    });
    return true;
}
