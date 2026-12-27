/**
 * One shared value per content digest, held only while somebody else uses it.
 * A new entry is the rare path: it also drops keys whose values were collected.
 */
export function createWeakContentMap<T extends object>() {
  const contents = new Map<string, WeakRef<T>>();
  const cleanup = typeof FinalizationRegistry === 'function'
    ? new FinalizationRegistry<Readonly<{ digest: string; ref: WeakRef<T> }>>(({ digest, ref }) => {
      if (contents.get(digest) === ref) contents.delete(digest);
    })
    : null;
  return {
    get: (digest: string): T | undefined => contents.get(digest)?.deref(),
    set: (digest: string, value: T): void => {
      for (const [key, ref] of contents) if (!ref.deref()) contents.delete(key);
      const ref = new WeakRef(value);
      contents.set(digest, ref);
      cleanup?.register(value, { digest, ref });
    },
  };
}
