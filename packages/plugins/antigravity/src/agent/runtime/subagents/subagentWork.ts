import {
  createAntigravityInboxReader,
  createAntigravitySwarmBoardReader,
  createAntigravityTranscriptModelReader,
  listAntigravitySubagentIds,
  readAntigravityInboxChangedAtMs,
  readAntigravitySubagentRecord,
  readAntigravitySwarmMembers,
  type AntigravityInboxMessage,
  type AntigravitySwarmBoardPost,
  type AntigravitySwarmMember,
} from './brainRecords.js';

/**
 * agy titles its generic tool calls `Run <tool name>`. `invoke_subagent` starts one child
 * conversation; the native `swarm` tool starts workers with `action: "add"`.
 */
const INVOKE_SUBAGENT_TITLE = 'Run invoke_subagent';
const SWARM_TITLE = 'Run swarm';
/** The parent's call that gives a child more work, which wakes a child that already reported. */
const SEND_MESSAGE_TITLE = 'Run send_message';
/** The swarm coordinator's board post; mentioning a worker (`@name`, `@all`) wakes it. */
const POST_MESSAGE_TITLE = 'Run post_message';
const LAUNCH_TOOL_NAMES = new Set(['invoke_subagent', 'swarm']);
/** Parent tools whose message in a child's own inbox hands it work; that message carries the call id. */
const DELIVERING_TOOL_NAMES = new Set([...LAUNCH_TOOL_NAMES, 'send_message']);
/** The roster and board name of the swarm coordinator, which is the parent conversation itself. */
const SWARM_COORDINATOR = 'coordinator';
const SWARM_EVERYONE = 'all';
/** The notice agy writes to every parent when a user cancel or a restart stops all of its children. */
const ALL_CHILDREN_STOPPED_NOTICE = 'All your subagents and background tasks have been stopped';

/** Filesystems record coarse modification times; records written just after a launch must not be skipped as older. */
const MTIME_RESOLUTION_MS = 2_000;

/** One ACP `session/update` payload. */
export type AntigravitySessionUpdate = Readonly<Record<string, unknown>>;

type ChildOutcome = 'completed' | 'failed' | 'cancelled';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** The names a board post calls on: `@name` handles, lower-cased. */
function readMentions(text: string): Set<string> {
  return new Set([...text.matchAll(/(?:^|[^\w@])@([\w-]+)/g)].map((match) => match[1]!.toLowerCase()));
}

/**
 * agy's swarm skill has a worker start its final post with `[done]` after the `@mention`, so the board
 * tells finished work from interim updates (`[progress]`, questions). Only that post ends the work.
 */
function isWorkerCompletionPost(text: string): boolean {
  return /^\s*(?:@[\w-]+[\s,:]*)*\[done\]/i.test(text);
}

function mentionsWorker(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  for (const name of readMentions(text)) if (name !== SWARM_COORDINATOR) return true;
  return false;
}

/**
 * Whether a tool call (its ACP `title` and `rawInput`) starts agy child conversations. One owner for
 * the question, read both on raw ACP updates and on normalized tool input (`input._acp`).
 */
export function isAntigravitySubagentLaunch(call: Readonly<{ title?: unknown; rawInput?: unknown }>): boolean {
  const title = readString(call.title);
  if (title === INVOKE_SUBAGENT_TITLE) return true;
  return title === SWARM_TITLE && readString(asRecord(call.rawInput)?.action)?.toLowerCase() === 'add';
}

/**
 * Whether a tool call hands child conversations work: a launch, a `send_message` to a child, or a
 * coordinator board post that calls on a worker. Each such call is the sub-agent card of that piece of
 * work, the way each resumed Codex agent turn is a card of its own.
 */
export function isAntigravitySubagentWork(call: Readonly<{ title?: unknown; rawInput?: unknown }>): boolean {
  if (isAntigravitySubagentLaunch(call)) return true;
  const title = readString(call.title);
  if (title === SEND_MESSAGE_TITLE) return true;
  return title === POST_MESSAGE_TITLE && mentionsWorker(asRecord(call.rawInput)?.text);
}

function readNormalizedCall(input: unknown): Readonly<{ title?: unknown; rawInput?: unknown }> | null {
  const acp = asRecord(asRecord(input)?._acp);
  return acp ? { title: acp.title, rawInput: acp.rawInput ?? asRecord(input) } : null;
}

/** `isAntigravitySubagentLaunch` for a normalized tool input, which carries the ACP call under `_acp`. */
export function isAntigravitySubagentLaunchInput(input: unknown): boolean {
  const call = readNormalizedCall(input);
  return call !== null && isAntigravitySubagentLaunch(call);
}

/** `isAntigravitySubagentWork` for a normalized tool input. */
export function isAntigravitySubagentWorkInput(input: unknown): boolean {
  const call = readNormalizedCall(input);
  return call !== null && isAntigravitySubagentWork(call);
}

/** The parent call that delivered an inbox message to a child, when the message hands the child work. */
export function readAntigravityDeliveringCall(message: AntigravityInboxMessage, parentId: string): AntigravityInboxMessage['toolCall'] {
  return message.sender === parentId && message.toolCall && DELIVERING_TOOL_NAMES.has(message.toolCall.name) ? message.toolCall : null;
}

/** How a runtime notice about one child ends its work, if it does. */
function classifyChildNotice(content: string): Readonly<{ outcome: ChildOutcome; text: string | null }> | null {
  if (content.includes('has gone idle')) {
    const marker = 'most recent response:';
    const index = content.indexOf(marker);
    return { outcome: 'completed', text: index >= 0 ? content.slice(index + marker.length).trim() || null : null };
  }
  if (content.includes('encountered an error')) return { outcome: 'failed', text: content.trim() };
  if (content.includes('canceled by the user') || content.includes('cancelled by the user')) return { outcome: 'cancelled', text: null };
  return null;
}

type ChildReport = Readonly<{ atMs: number; outcome: ChildOutcome; text: string | null }>;

type Child = {
  readonly id: string;
  readonly inbox: ReturnType<typeof createAntigravityInboxReader>;
  role: string | null;
  /** The child's latest report to the parent's inbox, or the runtime's latest notice ending its work. */
  report: ChildReport | null;
};

/** The work one card handed a child, from when it was handed. */
type Assignment = Readonly<{
  /** When the work was handed, on agy's clock; reports and notices before it concern earlier work. */
  sinceMs: number;
  /** The last board post before the work was handed; a swarm worker reports with a later post. */
  boardSeq: number;
}>;

/** One sub-agent card: the parent call that handed children work, open until they all stop. */
type Card = {
  readonly callId: string;
  readonly restored: boolean;
  readonly startedAtMs: number;
  readonly boardSeqAtStart: number;
  readonly post: boolean;
  /** For a board post: the last post once the call finished, which bounds the posts it made. */
  boardSeqAtFinish: number | null;
  readonly children: Map<string, Assignment>;
  /** The provider reported the call itself finished; its children may still work. */
  launchCompleted: boolean;
  settled: boolean;
};

export type AntigravitySubagentWork = Readonly<{
  /** Bind to the parent conversation the ACP session runs, in the profile agy records it in. */
  attach(parentConversationId: string, profileDir: string): void;
  /**
   * Record a live call that hands children work. Only live calls are followed: a replayed call belongs
   * to work whose end this process never witnessed, and keeps the state agy reported.
   */
  observeLiveUpdate(update: AntigravitySessionUpdate): void;
  /**
   * agy finishes such a call as soon as its message is delivered, then the children work on their own.
   * The call stays open, so every client draws the sub-agent card as running, until they stop.
   */
  reviseToolUpdate<T extends object>(update: T): T;
  /** Whether a card is held open for children that still work. */
  hasWorkingSubagents(scope?: 'foreground' | 'continuation'): boolean;
  /** Read agy's records and return the terminal updates of cards whose children all stopped. */
  reconcile(scope?: 'foreground' | 'continuation'): AntigravitySessionUpdate[];
  /**
   * After attaching in a new process: reopen the cards of children agy's records show still at work,
   * which an earlier process held open. Each returned update carries the call's identity, since this
   * process never saw the call. Children agy stopped later close through `reconcile` as usual.
   */
  resumeRecordedWork(): AntigravitySessionUpdate[];
  /** These calls can be shown and retained, but this process never witnessed their admission. */
  isRestored(callId: string): boolean;
  retainedRestoredCallIds(): readonly string[];
  /** Stop following cards whose calls the host abandoned (a cancelled prompt). */
  release(callIds: readonly string[]): void;
}>;

/**
 * The one owner of agy child-conversation state for an ACP session: which parent call handed which child
 * work, whether that work goes on, and the outcome each card reports. ACP never says when a child stops;
 * agy records it in the parent's inbox (a child report, or a runtime notice that the child went idle,
 * failed, was cancelled, or that every child was stopped), in the child's record (killed), and for a
 * swarm on its board (a worker's post after its task) and roster (killed). A child's record stays alive
 * after it reports, so the record alone never says it still works.
 */
export function createAntigravitySubagentWork(options: Readonly<{ now?: () => number }> = {}): AntigravitySubagentWork {
  const now = options.now ?? Date.now;
  let profileDir = '';
  const cards = new Map<string, Card>();
  const children = new Map<string, Child>();
  let parentId: string | null = null;
  let parentInbox: ReturnType<typeof createAntigravityInboxReader> | null = null;
  let board: ReturnType<typeof createAntigravitySwarmBoardReader> | null = null;
  /** When agy last stopped every child of the parent. */
  let allStoppedAtMs: number | null = null;

  const childOf = (childId: string): Child => {
    let child = children.get(childId);
    if (!child) {
      child = { id: childId, inbox: createAntigravityInboxReader(profileDir, childId), role: null, report: null };
      children.set(childId, child);
    }
    return child;
  };

  const lastBoardSeq = (posts: readonly AntigravitySwarmBoardPost[] = board?.read() ?? []): number => posts.at(-1)?.seq ?? 0;

  /** The oldest instant whose records can still change what this session shows, or null when nothing is followed. */
  const followedSinceMs = () => {
    let earliest: number | null = null;
    for (const card of cards.values()) {
      if (card.settled) continue;
      for (const at of [card.startedAtMs, ...[...card.children.values()].map((assignment) => assignment.sinceMs)]) {
        if (earliest === null || at < earliest) earliest = at;
      }
    }
    return earliest;
  };

  const workerPostsSince = (member: AntigravitySwarmMember | undefined, assignment: Assignment, posts: readonly AntigravitySwarmBoardPost[]) => (
    member ? posts.filter((post) => post.agent.toLowerCase() === member.name.toLowerCase() && post.seq > assignment.boardSeq) : []
  );

  const reportSince = (child: Child, assignment: Assignment): ChildReport | null => (
    child.report && child.report.atMs >= assignment.sinceMs ? child.report : null
  );

  const isWorking = (child: Child, assignment: Assignment, swarm: ReadonlyMap<string, AntigravitySwarmMember>, posts: readonly AntigravitySwarmBoardPost[], killed: boolean): boolean => {
    const member = swarm.get(child.id);
    if (killed || member?.stopped) return false;
    if (allStoppedAtMs !== null && allStoppedAtMs >= assignment.sinceMs) return false;
    if (reportSince(child, assignment)) return false;
    return !workerPostsSince(member, assignment, posts).some((post) => isWorkerCompletionPost(post.text));
  };

  const outcomeOf = (child: Child, assignment: Assignment, swarm: ReadonlyMap<string, AntigravitySwarmMember>, posts: readonly AntigravitySwarmBoardPost[], killed: boolean): Readonly<{ outcome: ChildOutcome; text: string | null }> => {
    const member = swarm.get(child.id);
    if (killed || member?.killed) return { outcome: 'cancelled', text: null };
    const workerPosts = workerPostsSince(member, assignment, posts);
    if (workerPosts.some((post) => isWorkerCompletionPost(post.text))) return { outcome: 'completed', text: workerPosts.map((post) => post.text.trim()).filter(Boolean).join('\n\n') || null };
    const report = reportSince(child, assignment);
    if (report && (allStoppedAtMs === null || report.atMs >= allStoppedAtMs)) return report;
    if ((allStoppedAtMs !== null && allStoppedAtMs >= assignment.sinceMs) || member?.stopped) return { outcome: 'cancelled', text: null };
    return { outcome: report?.outcome ?? 'completed', text: report?.text ?? null };
  };

  /** Attribute children to cards: by the call id on the message in a child's own inbox, or a board post's mentions. */
  const linkChildren = (parent: string, notBeforeMs: number, swarm: ReadonlyMap<string, AntigravitySwarmMember>, posts: readonly AntigravitySwarmBoardPost[]) => {
    // Children recorded before the oldest followed card belong to earlier work and are never read.
    const candidates = new Set([...listAntigravitySubagentIds(profileDir, parent, notBeforeMs), ...swarm.keys(), ...children.keys()]);
    for (const childId of candidates) {
      const child = childOf(childId);
      for (const message of child.inbox.readNew(notBeforeMs)) {
        const call = readAntigravityDeliveringCall(message, parent);
        const card = call ? cards.get(call.id) : undefined;
        if (card && !card.settled) card.children.set(childId, { sinceMs: message.timestampMs ?? card.startedAtMs, boardSeq: card.boardSeqAtStart });
      }
    }
    for (const card of cards.values()) {
      if (!card.post || card.settled || card.boardSeqAtFinish === null) continue;
      for (const post of posts) {
        if (post.agent.toLowerCase() !== SWARM_COORDINATOR || post.seq <= card.boardSeqAtStart || post.seq > card.boardSeqAtFinish) continue;
        const called = readMentions(post.text);
        for (const [childId, member] of swarm) {
          if (called.has(SWARM_EVERYONE) || called.has(member.name.toLowerCase())) {
            childOf(childId);
            card.children.set(childId, { sinceMs: card.startedAtMs, boardSeq: post.seq });
          }
        }
      }
    }
  };

  const applyParentMessage = (message: AntigravityInboxMessage) => {
    const atMs = message.timestampMs ?? now();
    if (message.sender === 'system') {
      if (message.content.includes(ALL_CHILDREN_STOPPED_NOTICE)) {
        allStoppedAtMs = Math.max(allStoppedAtMs ?? 0, atMs);
        return;
      }
      const child = message.aboutConversationId ? children.get(message.aboutConversationId) : undefined;
      const notice = classifyChildNotice(message.content);
      if (child && notice && (!child.report || atMs >= child.report.atMs)) child.report = { atMs, ...notice };
      return;
    }
    const child = message.sender ? children.get(message.sender) : undefined;
    if (child && (!child.report || atMs >= child.report.atMs)) {
      child.report = { atMs, outcome: 'completed', text: message.content.trim() || null };
    }
  };

  const settle = (card: Card, parent: string, swarm: ReadonlyMap<string, AntigravitySwarmMember>, posts: readonly AntigravitySwarmBoardPost[]): AntigravitySessionUpdate => {
    card.settled = true;
    const outcomes: ChildOutcome[] = [];
    const reports: string[] = [];
    const models = new Set<string>();
    for (const [childId, assignment] of card.children) {
      const child = childOf(childId);
      const record = readAntigravitySubagentRecord(profileDir, parent, childId);
      child.role = record?.role ?? child.role;
      const { outcome, text } = outcomeOf(child, assignment, swarm, posts, record?.killed === true);
      outcomes.push(outcome);
      if (text) reports.push(card.children.size > 1 && child.role ? `**${child.role}**\n\n${text}` : text);
      const model = createAntigravityTranscriptModelReader(profileDir, childId).read();
      if (model) models.add(model);
    }
    const outcome: ChildOutcome = outcomes.includes('failed') ? 'failed'
      : outcomes.every((value) => value === 'cancelled') ? 'cancelled' : 'completed';
    const text = reports.join('\n\n') || null;
    const model = models.size === 1 ? [...models][0]! : null;
    const conversationIds = [...card.children.keys()];
    if (outcome === 'failed') {
      return {
        sessionUpdate: 'tool_call_update', toolCallId: card.callId, status: 'failed',
        rawOutput: { status: 'failed', error: text ?? 'The subagent stopped with an error', conversationIds },
      };
    }
    return {
      sessionUpdate: 'tool_call_update', toolCallId: card.callId, status: 'completed',
      ...(text ? { content: [{ type: 'content', content: { type: 'text', text } }] } : {}),
      rawOutput: { status: outcome, ...(text ? { content: text } : {}), ...(model ? { model } : {}), conversationIds },
    };
  };

  const hasWorkingSubagents = (scope: 'foreground' | 'continuation' = 'foreground'): boolean => {
    for (const card of cards.values()) {
      if (card.launchCompleted && !card.settled && (scope === 'foreground' || !card.restored)) return true;
    }
    return false;
  };

  const anyWorking = (card: Card, parent: string, swarm: ReadonlyMap<string, AntigravitySwarmMember>, posts: readonly AntigravitySwarmBoardPost[]) => (
    [...card.children].some(([childId, assignment]) => (
      isWorking(childOf(childId), assignment, swarm, posts, readAntigravitySubagentRecord(profileDir, parent, childId)?.killed === true)
    ))
  );

  return {
    attach(conversationId, conversationProfileDir) {
      if (conversationId === parentId && conversationProfileDir === profileDir) return;
      parentId = conversationId;
      profileDir = conversationProfileDir;
      parentInbox = createAntigravityInboxReader(profileDir, conversationId);
      board = createAntigravitySwarmBoardReader(profileDir, conversationId);
      cards.clear();
      children.clear();
      allStoppedAtMs = null;
    },
    observeLiveUpdate(update) {
      if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return;
      const callId = readString(update.toolCallId);
      if (!callId || cards.has(callId) || !isAntigravitySubagentWork(update)) return;
      cards.set(callId, {
        callId, restored: false, startedAtMs: now(), boardSeqAtStart: lastBoardSeq(), post: readString(update.title) === POST_MESSAGE_TITLE,
        boardSeqAtFinish: null, children: new Map(), launchCompleted: false, settled: false,
      });
    },
    reviseToolUpdate(revised) {
      const update = revised as Readonly<Record<string, unknown>>;
      const callId = readString(update.toolCallId);
      const card = callId ? cards.get(callId) : undefined;
      if (!card || card.settled) return revised;
      if (update.status === 'failed' || update.status === 'cancelled') {
        card.settled = true;
        return revised;
      }
      if (update.status !== 'completed') return revised;
      if (!card.launchCompleted && card.post) card.boardSeqAtFinish = lastBoardSeq();
      card.launchCompleted = true;
      // The delivery acknowledgement is not the children's result: drop it and keep the call open.
      const { content: _content, rawOutput: _rawOutput, ...open } = update;
      return { ...open, status: 'in_progress' } as unknown as typeof revised;
    },
    hasWorkingSubagents,
    isRestored: callId => cards.get(callId)?.restored === true,
    retainedRestoredCallIds() {
      return Array.from(cards.values()).filter(card => card.restored && !card.settled).map(card => card.callId);
    },
    release(callIds) {
      for (const callId of callIds) {
        const card = cards.get(callId);
        if (card) card.settled = true;
      }
    },
    reconcile(scope = 'foreground') {
      const parent = parentId;
      const earliest = followedSinceMs();
      if (!parent || earliest === null) return [];
      const notBeforeMs = earliest - MTIME_RESOLUTION_MS;
      const swarm = readAntigravitySwarmMembers(profileDir, parent);
      const posts = board?.read() ?? [];
      linkChildren(parent, notBeforeMs, swarm, posts);
      for (const message of parentInbox?.readNew(notBeforeMs) ?? []) applyParentMessage(message);
      const settled: AntigravitySessionUpdate[] = [];
      for (const card of cards.values()) {
        if (card.settled || !card.launchCompleted || (scope === 'continuation' && card.restored)) continue;
        // A card whose children cannot be found in agy's records cannot be followed: release it as agy reported it.
        if (card.children.size === 0) {
          card.settled = true;
          settled.push({ sessionUpdate: 'tool_call_update', toolCallId: card.callId, status: 'completed', rawOutput: { status: 'completed' } });
          continue;
        }
        if (!anyWorking(card, parent, swarm, posts)) settled.push(settle(card, parent, swarm, posts));
      }
      return settled;
    },
    resumeRecordedWork() {
      const parent = parentId;
      if (!parent) return [];
      const swarm = readAntigravitySwarmMembers(profileDir, parent);
      for (const childId of new Set([...listAntigravitySubagentIds(profileDir, parent), ...swarm.keys()])) childOf(childId);
      for (const message of parentInbox?.readNew(0) ?? []) applyParentMessage(message);
      const posts = board?.read() ?? [];
      const resumed = new Map<string, Readonly<{ name: string; rawInput: unknown }>>();
      for (const child of children.values()) {
        const killed = readAntigravitySubagentRecord(profileDir, parent, child.id)?.killed === true;
        if (killed || swarm.get(child.id)?.stopped) continue;
        // Work handed after the child last stopped must have changed its inbox since; skip inboxes that did not.
        const stoppedAtMs = Math.max(child.report?.atMs ?? 0, allStoppedAtMs ?? 0);
        const changedAtMs = readAntigravityInboxChangedAtMs(profileDir, child.id);
        if (changedAtMs === null || changedAtMs < stoppedAtMs - MTIME_RESOLUTION_MS) continue;
        let latest: Readonly<{ call: NonNullable<AntigravityInboxMessage['toolCall']>; atMs: number }> | null = null;
        for (const message of child.inbox.readNew(0)) {
          const call = readAntigravityDeliveringCall(message, parent);
          const atMs = message.timestampMs ?? 0;
          if (call && (!latest || atMs >= latest.atMs)) latest = { call, atMs };
        }
        if (!latest) continue;
        const member = swarm.get(child.id);
        const handedSeq = member
          ? posts.filter((post) => post.agent.toLowerCase() === SWARM_COORDINATOR && (readMentions(post.text).has(member.name.toLowerCase()) || readMentions(post.text).has(SWARM_EVERYONE))).at(-1)?.seq ?? 0
          : 0;
        const assignment: Assignment = { sinceMs: latest.atMs, boardSeq: Math.max(0, handedSeq) };
        if (!isWorking(child, assignment, swarm, posts, killed)) continue;
        let card = cards.get(latest.call.id);
        if (!card) {
          card = {
            callId: latest.call.id, restored: true, startedAtMs: latest.atMs, boardSeqAtStart: assignment.boardSeq, post: false,
            boardSeqAtFinish: null, children: new Map(), launchCompleted: true, settled: false,
          };
          cards.set(card.callId, card);
          let rawInput: unknown = {};
          try {
            rawInput = latest.call.argumentsJson ? JSON.parse(latest.call.argumentsJson) : {};
          } catch {
            rawInput = {};
          }
          resumed.set(card.callId, { name: latest.call.name, rawInput: asRecord(rawInput) ?? {} });
        }
        card.children.set(child.id, assignment);
      }
      return [...resumed].map(([toolCallId, call]) => ({
        sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress', kind: 'other', title: `Run ${call.name}`, rawInput: call.rawInput,
      }));
    },
  };
}
