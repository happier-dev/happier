import type {
  AgentAcpProviderTurnSource,
  AgentAcpProviderTurnSourceFactory,
  AgentAcpProviderTurnSink,
  AgentAcpCompletionEvidenceOutcome,
  AgentAcpProviderTurnSourceHost,
  AgentTranscriptFileFollowHandle,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { AcpProviderJournalFollower } from '@/plugins/runtime/context/transcripts/acpProviderJournal';
import { AcpReplayCapture } from '../history/acpReplayCapture';

export type AcpProviderTurnLifecycle = Readonly<{
  registerContinuation(input: Readonly<{ id: string; parentToolCallId: string }>): boolean;
  beginContinuation(input: Parameters<AgentAcpProviderTurnSourceHost['beginContinuation']>[0]): boolean;
  releaseToolCalls(toolCallIds: readonly string[]): void;
  /** Whether work the source cannot attribute was admitted under the same authority as the active turn. */
  sharesUnattributedPolicy?(): boolean;
  foregroundActive?(): boolean;
  flush?(): Promise<void>;
  dispose(): void;
}>;

export type AcpProviderTurnDriver = Readonly<{
  sessionId(): string | null;
  cwd: string;
  env(): AgentAcpProviderTurnSourceHost['env'];
  agentVersion(): string | undefined;
  followJournal?: AcpProviderJournalFollower;
  isDisposed(): boolean;
  foregroundActive(): boolean;
  canBegin(): boolean;
  begin(): void;
  update(update: Readonly<Record<string, unknown>>): Promise<void>;
  releaseClaimedUpdates: AgentAcpProviderTurnSourceHost['releaseClaimedUpdates'];
  settleRetainedChild: NonNullable<AgentAcpProviderTurnSourceHost['settleRetainedChild']>;
  finish: AgentAcpProviderTurnSink['finish'];
  fail(error: Error): void;
}>;

/** Owns the live source lifetime. Public turn custody remains with the composer. */
export class AcpProviderTurns {
  private source: AgentAcpProviderTurnSource | null = null;
  private lifetime: AbortController | null = null;
  private active: object | null = null;
  private journal: AgentTranscriptFileFollowHandle | null = null;

  constructor(
    private readonly factory: AgentAcpProviderTurnSourceFactory,
    private readonly lifecycle: AcpProviderTurnLifecycle,
    private readonly driver: AcpProviderTurnDriver,
  ) {}

  isActive(): boolean { return this.active !== null; }
  isOpen(): boolean { return this.source !== null; }

  foregroundUpdatesEndAtPromptResponse(): boolean {
    return this.source?.foregroundUpdatesEndAtPromptResponse === true;
  }

  claimLiveUpdate(update: Readonly<Record<string, unknown>>, tool?: Readonly<{ toolName: string; rawInput?: unknown }>): boolean | Promise<boolean> {
    return this.source?.claimLiveUpdate?.(update, {
      foregroundActive: this.driver.foregroundActive(),
      ...(tool ? { tool: { name: tool.toolName, input: tool.rawInput } } : {}),
    }) ?? false;
  }

  hasUnattributedWork(): boolean { return this.source?.hasUnattributedWork?.() === true; }

  capturePromptRefusalRecovery() { return this.source?.capturePromptRefusalRecovery?.(); }

  readExecutedModelId(): string | null { return this.source?.readExecutedModelId?.() ?? null; }

  createRetainedChildReplayReader(child: Parameters<NonNullable<AgentAcpProviderTurnSource['readRetainedChildUpdates']>>[0]) {
    const source = this.source;
    // A continuation can already be waiting for the composer to publish its update.
    // Its child retains the ordinary ACP preview without draining that same journal.
    if (this.active || !source?.readRetainedChildUpdates) return null;
    const read = source.readRetainedChildUpdates;
    return async () => {
      if (this.source !== source) return [];
      const capture = new AcpReplayCapture();
      await read(child, update => capture.handleUpdate(update));
      return this.source === source ? capture.finalize() : [];
    };
  }

  onForegroundTurnFinished(outcome: AgentAcpCompletionEvidenceOutcome): readonly string[] | undefined {
    return this.source?.onForegroundTurnFinished?.(outcome);
  }

  /** Revoke admission first and attempt every observer cleanup even if another one throws. */
  async stop(): Promise<void> {
    const source = this.source;
    this.source = null;
    this.lifetime?.abort();
    this.lifetime = null;
    this.active = null;
    const journal = this.journal;
    this.journal = null;
    await Promise.all([
      Promise.resolve().then(() => this.lifecycle.dispose()),
      Promise.resolve().then(() => source?.dispose()),
      Promise.resolve().then(() => journal?.close({ finalDrain: false })),
    ]);
  }

  /** Flush native evidence and composer publication before admission, rejecting if the captured source retires during either wait. */
  async catchUp(permissionToolCallId?: string, allowUnattributedPermission?: true): Promise<void | 'unattributed'> {
    const source = this.source;
    const lifetime = this.lifetime;
    const assertCurrent = () => {
      if (source && (this.source !== source || this.lifetime !== lifetime || lifetime?.signal.aborted)) {
        throw new Error('ACP journal source stopped during request admission');
      }
    };
    if (source?.claimLiveUpdate) {
      await this.lifecycle.flush?.();
      assertCurrent();
    }
    const foregroundActive = this.driver.foregroundActive()
      || (!source?.claimLiveUpdate && !this.isActive() && this.lifecycle.foregroundActive?.() === true);
    const ownership = await source?.catchUp({
      ...(permissionToolCallId ? { permissionToolCallId } : {}),
      ...(allowUnattributedPermission ? { allowUnattributedPermission } : {}),
      foregroundActive,
      signal: lifetime?.signal,
    });
    assertCurrent();
    await this.lifecycle.flush?.();
    assertCurrent();
    return ownership;
  }

  /** Attach one source to the current native session; all callbacks and serialized updates lose authority when its lifetime ends. */
  async start(): Promise<void> {
    await this.stop();
    const sessionId = this.driver.sessionId();
    if (!sessionId) return;
    const lifetime = new AbortController();
    this.lifetime = lifetime;
    const current = () => !this.driver.isDisposed() && !lifetime.signal.aborted
      && this.lifetime === lifetime && this.driver.sessionId() === sessionId;
    let followed = false;
    let source: AgentAcpProviderTurnSource;
    try {
      source = await this.factory({
        sessionId, cwd: this.driver.cwd, env: this.driver.env(), agentVersion: this.driver.agentVersion(), signal: lifetime.signal,
        followJournal: async input => {
          if (!current() || followed || !this.driver.followJournal) throw new Error('ACP journal source is unavailable');
          followed = true;
          const journal = await this.driver.followJournal({ providerSessionId: sessionId, signal: lifetime.signal }, input);
          if (!current()) { await journal.close({ finalDrain: false }); throw new Error('ACP journal source stopped'); }
          this.journal = journal;
          return journal;
        },
        registerContinuation: input => current() && this.lifecycle.registerContinuation(input),
        releaseToolCalls: ids => { if (current()) this.lifecycle.releaseToolCalls(ids); },
        releaseClaimedUpdates: async updates => {
          if (current() && this.driver.foregroundActive()) await this.driver.releaseClaimedUpdates(updates);
        },
        settleRetainedChild: (toolCallId, status) => {
          if (current()) this.driver.settleRetainedChild(toolCallId, status);
        },
        beginContinuation: input => {
          if (!current() || this.active || !this.driver.canBegin()
            || !this.lifecycle.beginContinuation(input)) return null;
          this.driver.begin();
          const active = {};
          this.active = active;
          let tail = Promise.resolve();
          let finishing = false;
          const ownsTurn = () => current() && this.active === active;
          const enqueue = (operation: () => Promise<void>) => {
            const next = tail.then(async () => { if (ownsTurn()) await operation(); });
            tail = next.catch(error => { if (ownsTurn()) this.driver.fail(error instanceof Error ? error : new Error('Provider continuation failed')); });
            return next;
          };
          return {
            update: update => finishing ? Promise.resolve() : enqueue(async () => {
              await this.driver.update(update);
              await this.lifecycle.flush?.();
            }),
            finish: (outcome, options) => {
              if (finishing) return tail;
              finishing = true;
              return enqueue(async () => {
                await this.driver.finish(outcome, options);
                if (this.active === active) this.active = null;
              });
            },
          } satisfies AgentAcpProviderTurnSink;
        },
        fail: error => { if (current()) this.driver.fail(error); },
      });
    } catch (error) {
      await this.stop();
      throw error;
    }
    if (!current()) { await source.dispose(); return; }
    this.source = source;
  }
}
