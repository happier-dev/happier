import { extractShellCommand, stripShellCommandPreludeForDisplay } from '@happier-dev/protocol/activity/shellCommand';
import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { ToolCall } from "@happier-dev/session-core/messages";
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { CommandView } from '@/components/sessions/transcript/CommandView';
import { LIVE_TOOL_OUTPUT_MAX_CHARS } from '@happier-dev/protocol/activity/liveToolOutput';
import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { isRecord } from '@happier-dev/protocol/actions/happierActionToolResult';
import { extractStdStreams, tailTextWithEllipsis } from "@happier-dev/session-core/tools";
import { CodeView } from '@/components/ui/media/CodeView';
import { t } from '@/text';
import type { ToolViewProps } from '../core/_registry';
import { toolTextBlock, type ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { ToolFindText, useToolFindState } from '../core/ToolFindText';
import { parseToolUseError } from '@/utils/errors/toolErrorParser';
import { resolveToolErrorSummary } from '../../shell/presentation/resolveToolErrorSummary';
import { readHatchPetProgressPresentation } from '@/components/sessions/transcript/references/transcriptHatchPetProgress';
import { HatchPetProgressCard } from './HatchPetProgressCard';

function getBashDisplay(tool: ToolCall, full: boolean) {
    const { input, result, state } = tool;
    const rawCommand = extractShellCommand(input) ?? '';
    const rawCommandTrimmed = typeof rawCommand === 'string' ? rawCommand.trim() : String(rawCommand ?? '');
    // While a person is asked, they read exactly what will run: a variable set before a command can change what it does.
    const command = tool.permission?.status === 'pending' ? rawCommandTrimmed : stripShellCommandPreludeForDisplay(rawCommandTrimmed);
    const didStripPrelude = rawCommandTrimmed.length > 0 && command !== rawCommandTrimmed;
    const cwd = input?.cwd;

    // A running command shows what it has printed so far; its result replaces that.
    const detached = tool.toolOutputAvailability !== undefined;
    const parsedStreams = state === 'unavailable' || tool.toolOutputAvailability?.status === 'expired' ? null
        : extractStdStreams(result) ?? (state === 'running' ? extractStdStreams(input?._acp) : null);
    const storedOutput = !detached && state !== 'running' && isRecord(result) && typeof result.output === 'string'
        ? result.output : null;
    let unparsedOutput: string | null = null;
    let error: string | null = null;
    
    if (result && state === 'completed' && !detached && !storedOutput) {
        const parsedMaybe = maybeParseJson(result);
        if (typeof parsedMaybe === 'string') {
            unparsedOutput = parsedMaybe;
        } else if (!parsedStreams) {
            // When providers return a structured "bash result" envelope with empty stdout/stderr,
            // don't dump the entire object into the transcript.
            const obj = parsedMaybe && typeof parsedMaybe === 'object' && !Array.isArray(parsedMaybe) ? (parsedMaybe as Record<string, unknown>) : null;
            const hasStdEnvelope =
                !!obj &&
                ('stdout' in obj || 'stderr' in obj || 'aggregated_output' in obj || 'formatted_output' in obj);
            if (!hasStdEnvelope && full) {
                unparsedOutput = JSON.stringify(parsedMaybe);
            }
        }
    } else if (state === 'error') {
        const inlineError = detached ? null : typeof result === 'string' ? result : parseToolUseError(result).errorMessage;
        error = inlineError?.trim() ? inlineError : resolveToolErrorSummary(tool) ?? t('common.error');
    }

    const streamStdout = parsedStreams?.stdout;
    const stdout = storedOutput && streamStdout && !storedOutput.includes(streamStdout)
        ? storedOutput + '\n' + streamStdout
        : storedOutput || streamStdout || unparsedOutput;
    const stderr = parsedStreams?.stderr || null;
    const trimmedError = error?.trim();
    const distinctStdout = stdout?.trim() && stdout.trim() !== trimmedError ? stdout : null;
    const distinctStderr = stderr?.trim() && stderr.trim() !== trimmedError ? stderr : null;
    const tailCompletedOutput = state !== 'running' && !full;
    const maxCompletedChars = 6000;
    const visibleStdout = tailCompletedOutput && distinctStdout && (storedOutput || streamStdout)
        ? tailTextWithEllipsis(distinctStdout, maxCompletedChars) : distinctStdout;
    const visibleStderr = tailCompletedOutput && distinctStderr
        ? tailTextWithEllipsis(distinctStderr, maxCompletedChars) : distinctStderr;
    // The failure belongs in the command body. Its visible output can already start with the reason.
    const outputStatesError = trimmedError && [visibleStdout, visibleStderr].some((stream) => {
        const firstLine = stream?.trimStart().split(/\r?\n/, 1)[0]?.trimEnd();
        return firstLine === trimmedError || firstLine === `Error: ${trimmedError}`;
    });
    return {
        command, rawCommandTrimmed, didStripPrelude,
        workingDirectory: typeof cwd === 'string' && cwd.trim() ? t('tools.bashView.cwd', { cwd }) : null,
        stdout: visibleStdout,
        stderr: visibleStderr,
        error: outputStatesError ? null : error,
    };
}

export const projectBashDisplayText: ToolDisplayTextProjector = (tool) => {
    const display = getBashDisplay(tool, true);
    return [
        ...toolTextBlock('tool-command', display.command),
        ...toolTextBlock('tool-command-cwd', display.workingDirectory),
        ...toolTextBlock('tool-stdout', display.stdout),
        ...toolTextBlock('tool-stderr', display.stderr),
        ...toolTextBlock('tool-error', display.error),
        ...toolTextBlock('tool-command-raw', display.didStripPrelude ? display.rawCommandTrimmed : null),
        ...toolTextBlock('tool-command-raw-title', display.didStripPrelude ? t('tools.bashView.commandDiffTitle') : null),
        ...toolTextBlock('tool-command-raw-hint', display.didStripPrelude ? t('tools.bashView.commandDiffHint') : null),
    ];
};

export const BashView = React.memo<ToolViewProps>((props) => {
    const find = useToolFindState(props.messageId);
    const { state } = props.tool;
    const isFullView = props.detailLevel === 'full' || find.active;
    // A Hatch pet phase draws the skill's own checklist instead of its command (one block; older snapshots step aside).
    const hatchProgress = React.useMemo(() => isFullView ? null : readHatchPetProgressPresentation({ tool: props.tool, messages: props.messages }),
        [isFullView, props.tool, props.messages]);
    const display = getBashDisplay(props.tool, isFullView);
    // What a person read while the command ran stays after its end for as long as this row stays open.
    // The call still carries that text; its complete output is stored apart and opens in the details.
    const [readWhileRunningId, setReadWhileRunningId] = React.useState<string | undefined>(undefined);
    if (state === 'running' && readWhileRunningId !== props.tool.id) setReadWhileRunningId(props.tool.id);
    const readStreams = state !== 'running' && readWhileRunningId !== undefined && readWhileRunningId === props.tool.id && !display.stdout && !display.stderr
        && props.tool.toolOutputAvailability?.status === 'available' ? extractStdStreams(props.tool.input?._acp) : null;
    const { command, rawCommandTrimmed, didStripPrelude, workingDirectory, error } = display;
    const maxStreamingChars = isFullView ? LIVE_TOOL_OUTPUT_MAX_CHARS : 2000;
    const liveStdout = readStreams?.stdout?.trim() ? readStreams.stdout : display.stdout;
    const liveStderr = readStreams?.stderr?.trim() ? readStreams.stderr : display.stderr;
    const streamingStdout = liveStdout ? (find.active ? liveStdout : tailTextWithEllipsis(liveStdout, maxStreamingChars)) : null;
    const streamingStderr = liveStderr ? (find.active ? liveStderr : tailTextWithEllipsis(liveStderr, maxStreamingChars)) : null;

    if (hatchProgress) return hatchProgress.visible ? <HatchPetProgressCard plan={hatchProgress.plan} /> : null;
    return (
        <>
            <ToolSectionView>
                <CommandView 
                    command={command}
                    stdout={state === 'running' || readStreams ? streamingStdout : display.stdout}
                    stderr={state === 'running' || readStreams ? streamingStderr : display.stderr}
                    error={error}
                    commandFindRanges={find.ranges('tool-command')}
                    stdoutFindRanges={find.ranges('tool-stdout')}
                    stderrFindRanges={find.ranges('tool-stderr')}
                    errorFindRanges={find.ranges('tool-error')}
                    hideEmptyOutput
                    fullWidth={isFullView}
                />
                {workingDirectory ? (
                    <ToolFindText selectable style={styles.workingDirectory} text={workingDirectory} blockId="tool-command-cwd" messageId={props.messageId} />
                ) : null}
            </ToolSectionView>
            {isFullView && didStripPrelude ? (
                <ToolSectionView title={t('tools.bashView.commandDiffTitle')} titleFindRanges={find.ranges('tool-command-raw-title')} fullWidth>
                    <ToolFindText style={styles.commandDiffHint} numberOfLines={3}
                        text={t('tools.bashView.commandDiffHint')} blockId="tool-command-raw-hint" messageId={props.messageId} />
                    <CodeView code={rawCommandTrimmed} findRanges={find.ranges('tool-command-raw')} />
                </ToolSectionView>
            ) : null}
        </>
    );
});

const styles = StyleSheet.create((theme) => ({
    workingDirectory: {
        marginTop: theme.space.s8,
        marginHorizontal: theme.space.s12,
        color: theme.colors.text.secondary,
    },
    commandDiffHint: {
        marginHorizontal: theme.space.s12,
        marginBottom: theme.space.s8,
        color: theme.colors.text.secondary,
    },
}));
