import { randomUUID } from 'node:crypto';

/** What a real CLI wrote when a turn ended in a way nobody had expected, without ids of its own. */
export type VendorRecording = Readonly<{
  /** The CLI version it comes from. */
  cli: string;
  madeWith: string;
  /** `personReads`: what the reason has to tell the person at least, as a pattern. */
  cases: Readonly<Record<string, Readonly<{ personReads: string; frames: readonly unknown[] }>>>;
}>;

/** The recorded frames with the ids of the running conversation in place of `$names`. */
export const fillRecording = <Frame>(frames: readonly unknown[], ids: Readonly<Record<string, string>>): readonly Frame[] =>
  JSON.parse(JSON.stringify(frames), (_key, value: unknown) => value === '$id' ? randomUUID()
    : value === '$inTwoHours' ? Math.floor(Date.now() / 1000) + 7_200
    : typeof value === 'string' && value.startsWith('$') ? ids[value.slice(1)] ?? value : value) as readonly Frame[];
