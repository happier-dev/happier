import type { Socket } from 'node:net';

/** What the typed command hands to the warm process that runs it. Read once, over the lender's private socket. */
export type TerminalSize = Readonly<{ columns: number; rows: number }>;

export type LentCommand = Readonly<{
  /** The command line after the program name. */
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  cwd: string;
  /** The typed command reads its exit code from this file once the connection has closed. */
  exitCodeFile: string;
}> & (
  | Readonly<{ tty: string; umask: number }>
  | Readonly<{ tty: null; terminal: TerminalSize & Readonly<{ colorDepth: number }> }>
);

export type LentProgram = Readonly<{
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  cwd?: string;
  windowsHide?: boolean;
  windowsVerbatimArguments?: boolean;
}>;

export type LentProgramFrame =
  | Readonly<{ type: 'program_started'; id: number; pid: number }>
  | Readonly<{ type: 'program_failed'; id: number; code?: string; message: string }>
  | Readonly<{ type: 'program_exited'; id: number; exitCode: number | null; signal: NodeJS.Signals | null }>;

/** From the typed command (the lender) to the warm process (the borrower). */
export type LenderFrame = LentProgramFrame
  | Readonly<{ type: 'command'; command: LentCommand }>
  | Readonly<{ type: 'resize'; size?: TerminalSize }>
  | Readonly<{ type: 'input'; bytes: string }>
  | Readonly<{ type: 'interrupt' }>;

/** From the borrower to the lender. */
export type BorrowerFrame =
  | Readonly<{ type: 'accepted'; pid: number }>
  | Readonly<{ type: 'start_program'; id: number; program: LentProgram }>
  | Readonly<{ type: 'output'; stream: 'stdout' | 'stderr'; bytes: string }>
  | Readonly<{ type: 'input_mode'; reading: boolean; raw: boolean }>;

export function sendFrame<Frame extends LenderFrame | BorrowerFrame>(socket: Socket, frame: Frame): void {
  if (!socket.destroyed) socket.write(`${JSON.stringify(frame)}\n`);
}

/** One JSON value per line. Both ends run the same installed version, so a frame is trusted as written. */
export function onFrame<Frame extends LenderFrame | BorrowerFrame>(socket: Socket, receive: (frame: Frame) => void): void {
  let pending: Buffer[] = [];
  socket.on('data', (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      const line = Buffer.concat([...pending, chunk.subarray(start, end)]);
      pending = [];
      start = end + 1;
      receive(JSON.parse(line.toString('utf8')) as Frame);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  });
}
