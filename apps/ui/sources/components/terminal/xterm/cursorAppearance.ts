import type { ITerminalOptions, Terminal } from '@xterm/xterm';

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';

type XtermCursorAppearance = Readonly<{
    options: Pick<ITerminalOptions, 'cursorBlink' | 'cursorStyle' | 'cursorInactiveStyle' | 'disableStdin'>;
    color: string;
}>;

export function resolveXtermCursorAppearance(readOnly: boolean, cursorColor: string): XtermCursorAppearance {
    return {
        options: {
            cursorBlink: !readOnly,
            cursorStyle: readOnly ? 'bar' : 'block',
            cursorInactiveStyle: readOnly ? 'none' : 'outline',
            disableStdin: readOnly,
        },
        color: readOnly ? '#00000000' : cursorColor,
    };
}

export function applyXtermCursorInputPolicy(
    terminal: Pick<Terminal, 'options' | 'write'>,
    options: XtermCursorAppearance['options'],
): void {
    if (terminal.options.disableStdin === options.disableStdin) return;
    Object.assign(terminal.options, options);
    // Both renderers honor DECTCEM. xterm blends even a transparent cursor color into an opaque one.
    // Clear the program's DECSCUSR style on exit so a restarted shell starts with the normal cursor.
    terminal.write(options.disableStdin ? `\x1b[0 q${HIDE_CURSOR}` : SHOW_CURSOR);
}

export function registerXtermReadOnlyCursorPolicy(terminal: Pick<Terminal, 'parser' | 'write'>, isReadOnly: () => boolean): Readonly<{ dispose: () => void }> {
    const hideAfterCommand = () => {
        if (isReadOnly()) terminal.write(HIDE_CURSOR);
        return false;
    };
    // Replay can include cursor style/color commands. Consume only those commands while the
    // host hides the cursor; writable terminals retain xterm's own cursor command handling.
    const handlers = [
        terminal.parser.registerCsiHandler({ intermediates: ' ', final: 'q' }, (params) => isReadOnly() && params[0] !== 0),
        terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
            if (!isReadOnly() || !params.includes(25)) return false;
            if (params.length === 1) return true;
            // Let xterm apply the other modes in order, then restore hidden cursor state.
            return hideAfterCommand();
        }),
        // DECSTR resets cursor visibility along with unrelated modes that must still be reset.
        terminal.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, hideAfterCommand),
        terminal.parser.registerOscHandler(12, isReadOnly),
        terminal.parser.registerOscHandler(112, isReadOnly),
    ];
    if (isReadOnly()) terminal.write(HIDE_CURSOR);
    return { dispose: () => { for (const handler of handlers) handler.dispose(); } };
}
