type TakeoverSourceRefusalCode = 'source_unavailable' | 'source_changed' | 'read_failed' | 'required_items_failed';

export class ExternalSessionPersistedTakeoverPreflightError extends Error {
  constructor(
    readonly actionCode:
      | TakeoverSourceRefusalCode
      | 'not_allowed'
      | 'reconciliation_required',
    message: string,
  ) {
    super(message);
    this.name = 'ExternalSessionPersistedTakeoverPreflightError';
  }
}

export function readTakeoverSourceRefusal(error: unknown): Readonly<{
  code: TakeoverSourceRefusalCode;
  message: string;
}> | undefined {
  if (!(error instanceof ExternalSessionPersistedTakeoverPreflightError)) return undefined;
  const { actionCode: code, message } = error;
  if (code === 'not_allowed' || code === 'reconciliation_required') return undefined;
  return { code, message };
}
