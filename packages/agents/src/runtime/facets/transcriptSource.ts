export type TranscriptSourcePage<TItem> = Readonly<{
  items: TItem[];
  nextCursor: string | null;
  tailCursor: string | null;
  hasMore: boolean;
  truncated: boolean;
}>;

export type TranscriptSourceReadAfter<TItem> = Readonly<{
  items: TItem[];
  nextCursor: string | null;
  truncated: boolean;
}>;

export type TranscriptSourceFollowUpdate<TItem> = Readonly<{
  items: TItem[];
  fromCursor?: string | null;
  nextCursor: string | null;
  truncated: boolean;
}>;

export type TranscriptSourceFollowLease<TItem> = Readonly<{
  release: () => Promise<void>;
  subscribeToTranscriptUpdates?: (
    listener: (update: TranscriptSourceFollowUpdate<TItem>) => void | Promise<void>,
  ) => () => void;
  getTailCursor?: () => string | null;
}>;

export type TranscriptSourceWindowState = Readonly<{
  olderCursor: string | null;
  hasMoreOlder: boolean;
  hasMoreNewer: boolean;
  tailCursor: string | null;
  truncated: boolean;
}>;

export type TranscriptSourceFiniteActionFollowState = Readonly<{
  tailCursor: string;
  stopped: 'inactive' | 'aborted';
}>;

/**
 * Follows a transcript through the finite `transcript.follow` Action contract.
 * The caller owns action invocation, session-status interpretation, output, and
 * poll cadence; this owner keeps the cursor and terminal-drain rules shared.
 */
export async function followTranscriptSourceWithFiniteActions<TItem>(params: Readonly<{
  initialCursor: string;
  leaseId: string;
  follow: (params: Readonly<{ cursor: string; leaseId: string; finalDrain: boolean }>) => Promise<TranscriptSourceReadAfter<TItem>>;
  release: (params: Readonly<{ leaseId: string }>) => Promise<void>;
  isSessionActive: () => Promise<boolean>;
  waitForNextPoll: () => Promise<void>;
  onItems?: (page: Readonly<{ items: TItem[]; nextCursor: string }>) => Promise<void> | void;
  shouldContinue?: () => boolean;
  /** Live observers keep their existing lease across inactivity; finite iterators retain terminal draining by default. */
  stopWhenInactive?: boolean;
}>): Promise<TranscriptSourceFiniteActionFollowState> {
  let cursor = params.initialCursor;
  let finalDrain = false;
  let failed = false;

  try {
    while (params.shouldContinue?.() ?? true) {
      const page = await params.follow({ cursor, leaseId: params.leaseId, finalDrain });
      const nextCursor = page.nextCursor ?? cursor;
      if (!(params.shouldContinue?.() ?? true)) {
        return { tailCursor: nextCursor, stopped: 'aborted' };
      }

      if (page.items.length > 0) {
        await params.onItems?.({ items: page.items, nextCursor });
        if (!(params.shouldContinue?.() ?? true)) {
          return { tailCursor: nextCursor, stopped: 'aborted' };
        }
      }
      cursor = nextCursor;

      if (page.truncated === true || page.items.length > 0) {
        continue;
      }
      if (finalDrain) {
        return { tailCursor: cursor, stopped: 'inactive' };
      }
      if (!await params.isSessionActive() && params.stopWhenInactive !== false) {
        finalDrain = true;
        continue;
      }

      await params.waitForNextPoll();
    }

    return { tailCursor: cursor, stopped: 'aborted' };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await params.release({ leaseId: params.leaseId });
    } catch (releaseError) {
      if (!failed) throw releaseError;
    }
  }
}

export async function readInitialTranscriptSourceWindow<TItem>(params: Readonly<{
  direction?: 'older' | 'newer';
  pageInitial: (params: Readonly<{ direction: 'older' | 'newer' }>) => Promise<TranscriptSourcePage<TItem>>;
  readAfter: (params: Readonly<{ cursor: string }>) => Promise<TranscriptSourceReadAfter<TItem>>;
  onPageItems?: (page: Readonly<{ items: TItem[]; nextCursor: string | null }>) => Promise<void> | void;
  onTailItems?: (page: Readonly<{ items: TItem[]; nextCursor: string | null }>) => Promise<void> | void;
  shouldContinue?: () => boolean;
}>): Promise<TranscriptSourceWindowState> {
  const direction = params.direction ?? 'older';
  const page = await params.pageInitial({ direction });
  if (params.shouldContinue && !params.shouldContinue()) {
    return {
      olderCursor: null,
      hasMoreOlder: false,
      hasMoreNewer: false,
      tailCursor: null,
      truncated: false,
    };
  }

  if (direction === 'newer') {
    // Page continuations are qualified to Page. The forward drain uses ReadAfter.
    const tailCursor = page.tailCursor;
    const truncated = page.truncated || (page.hasMore && tailCursor === null);
    if (!truncated) await params.onPageItems?.({ items: page.items, nextCursor: tailCursor });
    return { olderCursor: null, hasMoreOlder: false, hasMoreNewer: page.hasMore, tailCursor, truncated };
  }

  const initialPage = { items: page.items, nextCursor: page.tailCursor };

  if (page.truncated === true) {
    return {
      olderCursor: page.nextCursor,
      hasMoreOlder: page.hasMore === true,
      hasMoreNewer: false,
      tailCursor: page.tailCursor,
      truncated: true,
    };
  }

  if (typeof page.tailCursor === 'string' && page.tailCursor.trim().length > 0) {
    await params.onPageItems?.(initialPage);
    return {
      olderCursor: page.nextCursor,
      hasMoreOlder: page.hasMore === true,
      hasMoreNewer: false,
      tailCursor: page.tailCursor,
      truncated: false,
    };
  }

  const tail = await params.readAfter({ cursor: 'tail' });
  if (params.shouldContinue && !params.shouldContinue()) {
    return {
      olderCursor: page.nextCursor,
      hasMoreOlder: page.hasMore === true,
      hasMoreNewer: false,
      tailCursor: null,
      truncated: false,
    };
  }
  const truncated = tail.truncated === true;
  if (!truncated) {
    await params.onPageItems?.(initialPage);
    await params.onTailItems?.({ items: tail.items, nextCursor: tail.nextCursor });
  }

  return {
    olderCursor: page.nextCursor,
    hasMoreOlder: page.hasMore === true,
    hasMoreNewer: false,
    tailCursor: tail.nextCursor,
    truncated,
  };
}

export async function catchUpTranscriptSourceWindow<TItem>(params: Readonly<{
  cursor: string;
  readAfter: (params: Readonly<{ cursor: string }>) => Promise<TranscriptSourceReadAfter<TItem>>;
  onItems?: (page: Readonly<{ items: TItem[]; nextCursor: string | null }>) => Promise<void> | void;
  shouldContinue?: () => boolean;
}>): Promise<Readonly<{ tailCursor: string | null; truncated: boolean }>> {
  const tail = await params.readAfter({ cursor: params.cursor });
  if (params.shouldContinue && !params.shouldContinue()) {
    return {
      tailCursor: null,
      truncated: false,
    };
  }
  if (tail.truncated !== true) {
    await params.onItems?.({
      items: tail.items,
      nextCursor: tail.nextCursor,
    });
  }
  return {
    tailCursor: tail.nextCursor,
    truncated: tail.truncated === true,
  };
}
