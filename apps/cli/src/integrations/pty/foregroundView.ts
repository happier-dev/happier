import { StringDecoder } from 'node:string_decoder';

import { logger } from '@/ui/logger';

import type { Disposable } from './ptyProvider';

type TerminalInput = Pick<NodeJS.ReadStream, 'isTTY' | 'isRaw'> & {
  setRawMode(enabled: boolean): void;
  on(event: 'data', listener: (bytes: Buffer | string) => void): void;
  off(event: 'data', listener: (bytes: Buffer | string) => void): void;
  pause(): void;
  resume(): void;
};
type TerminalOutput = Pick<NodeJS.WriteStream, 'isTTY' | 'columns' | 'rows'> & {
  on(event: 'resize', listener: () => void): void;
  off(event: 'resize', listener: () => void): void;
  write(text: string): void;
};

export type PtyForegroundViewOptions = Readonly<{
  input: TerminalInput;
  output: TerminalOutput;
  job?: Readonly<{
    isForeground: () => Promise<boolean>;
    suspend: () => void;
  }>;
}>;

export function attachPtyForegroundView(params: PtyForegroundViewOptions & Readonly<{
  writeInput: (text: string) => boolean;
  resize: (cols: number, rows: number) => void;
  displayModes: () => ReadonlyMap<string, boolean>;
  subscribeOutput: (listener: (text: string) => void) => Disposable;
}>): Disposable {
  const { input, output, job } = params;
  if (!input.isTTY || !output.isTTY) throw new Error('Viewing a PTY in the current terminal requires an interactive TTY');

  const size = () => ({ cols: Math.max(2, output.columns || 80), rows: Math.max(2, output.rows || 24) });
  let decoder = new StringDecoder('utf8');
  let attached = false;
  let disposed = false;
  let restoreRawMode = input.isRaw;
  const onResize = () => {
    try {
      const { cols, rows } = size();
      params.resize(cols, rows);
    } catch (error) {
      logger.warn('[terminal] Could not resize the private terminal', { error });
    }
  };
  const detach = () => {
    if (!attached) return;
    attached = false;
    input.off('data', onInput);
    output.off('resize', onResize);
    input.pause();
    input.setRawMode(restoreRawMode);
    const restore = [...params.displayModes()].filter(([mode, enabled]) => enabled !== (mode === '25'));
    output.write(restore.map(([mode]) => `\u001b[?${mode}${mode === '25' ? 'h' : 'l'}`).join('') + '\u001b[0m');
  };
  const suspend = () => {
    if (!job) return;
    detach();
    job.suspend();
  };
  const onInput = (bytes: Buffer | string) => {
    const chunk = typeof bytes === 'string' ? Buffer.from(bytes) : bytes;
    if (job && chunk.length === 1 && chunk[0] === 0x1a) {
      try { suspend(); } catch (error) {
        logger.warn('[terminal] Could not suspend the current terminal job', { error });
        attach();
      }
      return;
    }
    const text = decoder.write(chunk);
    if (text && !params.writeInput(text)) {
      logger.warn('[terminal] The private terminal no longer accepts local input');
      dispose();
    }
  };
  const attach = () => {
    if (disposed || attached) return;
    restoreRawMode = input.isRaw;
    decoder = new StringDecoder('utf8');
    input.setRawMode(true);
    attached = true;
    output.on('resize', onResize);
    input.on('data', onInput);
    input.resume();
  };
  const onContinue = async () => {
    if (!job || disposed || attached) return;
    if (!await job.isForeground()) {
      if (!disposed) job.suspend();
      return;
    }
    if (disposed) return;
    attach();
    output.write([...params.displayModes()].map(([mode, enabled]) => `\u001b[?${mode}${enabled ? 'h' : 'l'}`).join(''));
    // A resumed terminal may contain shell output. Ask the application to redraw its viewport.
    const { cols, rows } = size();
    params.resize(cols, rows > 2 ? rows - 1 : rows + 1);
    params.resize(cols, rows);
  };
  const handleContinue = () => {
    void onContinue().catch((error: unknown) => logger.warn('[terminal] Could not resume the current terminal viewer', { error }));
  };
  const subscription = params.subscribeOutput(text => {
    if (attached) output.write(text);
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    process.off('SIGCONT', handleContinue);
    subscription.dispose();
    detach();
  };
  try {
    attach();
    const { cols, rows } = size();
    params.resize(cols, rows);
    if (job) process.on('SIGCONT', handleContinue);
    return { dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
