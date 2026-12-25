/**
 * Calls back once when the person presses Enter while something else is waiting in this terminal.
 * The terminal keeps its line mode, so Ctrl-C stays the usual interrupt. Returns the stop function, which
 * leaves the input to whatever reads it next.
 */
export function onTerminalEnter(callback: () => void): () => void {
    const stdin = process.stdin;
    if (!stdin.isTTY) return () => {};
    const stop = (): void => {
        stdin.off('data', onData);
        stdin.pause();
    };
    const onData = (): void => {
        stop();
        callback();
    };
    stdin.on('data', onData);
    stdin.resume();
    return stop;
}
