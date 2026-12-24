type Row = Readonly<{ value: unknown; version: number }>;

/** One JSON document in the Account's own `workspace:` storage, whose sealing follows the Account mode. */
export type ShareRecordTransportV1 = Readonly<{
  read(): Promise<Row>;
  compareAndSet(value: unknown, version: number): Promise<Readonly<{ success: true; version: number }> | (Row & Readonly<{ success: false }>)>;
}>;

/**
 * Edits a person's own share record and rebases on another device's write, so neither is lost.
 * `change` returns the next document, or its answer when nothing has to be written.
 */
export async function editShareRecordV1<T extends object>(transport: ShareRecordTransportV1, parse: (value: unknown) => T,
  change: (current: T) => T | boolean): Promise<boolean> {
  let row = await transport.read();
  // Every conflict means another device's write landed.
  for (;;) {
    const next = change(parse(row.value));
    if (typeof next === 'boolean') return next;
    const result = await transport.compareAndSet(next, row.version);
    if (result.success) return true;
    row = result;
  }
}
