export const SESSION_HOLDER_STREAM_PROCESS_TAG = Symbol.for('happier.sessionHolder.streamProcess');
export const SESSION_HOLDER_CHILD_TAG = Symbol.for('happier.sessionHolder.child');

export interface TaggedSessionHolderStreamProcess {
  readonly [SESSION_HOLDER_STREAM_PROCESS_TAG]: true;
  terminateTree(graceMs?: number): Promise<void>;
}

export interface TaggedSessionHolderChild {
  readonly [SESSION_HOLDER_CHILD_TAG]: true;
  readonly pid: number | undefined;
  readonly attached: Promise<void>;
  readonly target: unknown;
  readonly windowsJob?: unknown;
  terminateGroup(options?: Readonly<{ graceMs?: number; firstSignal?: 'SIGHUP' | 'SIGINT' | 'SIGTERM' | 'SIGKILL' }>): Promise<void>;
}

export function isSessionHolderStreamProcess(value: unknown): value is TaggedSessionHolderStreamProcess {
  return Boolean(value && typeof value === 'object' && SESSION_HOLDER_STREAM_PROCESS_TAG in value);
}

export function isSessionHolderChild(value: unknown): value is TaggedSessionHolderChild {
  return Boolean(value && typeof value === 'object' && SESSION_HOLDER_CHILD_TAG in value);
}
