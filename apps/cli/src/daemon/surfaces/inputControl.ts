export type SurfaceInputCompletion = 'known' | 'unknown';
export type SurfaceInputRequester = 'agent' | 'human';
export type SurfaceInputAdmissionFailure = 'busy' | 'closed' | 'human_interrupted' | 'observation_required' | 'observation_held' | 'uncertain';

type SurfaceInputInterruption = 'view_closed' | 'owner_disconnected' | 'human_interrupted' | 'user_canceled';
type SurfaceReadResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; reason: SurfaceInputInterruption }>;

export type SurfaceInputExecutionResult<T> =
  | Readonly<{ ok: false; errorCode: SurfaceInputAdmissionFailure }>
  | Readonly<{ ok: true; value: T; interrupted: boolean; completion: SurfaceInputCompletion; reason?: string }>;

export type SurfaceInputControl = Readonly<{
  getStatus(): Readonly<{ controller: SurfaceInputRequester | 'idle'; controlEpoch: number; stopping: boolean; uncertain: boolean }>;
  getAdmissionFailure(requestedBy: SurfaceInputRequester): SurfaceInputAdmissionFailure | undefined;
  getObservationFailure(requestedBy: SurfaceInputRequester): 'closed' | 'observation_held' | undefined;
  isClosed(): boolean;
  captureObservationValidity(): () => boolean;
  observe(controlEpoch: number): boolean;
  invalidateObservation(): void;
  isObservationHeld(): boolean;
  hasPendingObservations(): boolean;
  hasConfidentialityHold(): boolean;
  beginConfidentialityHold(): Promise<void>;
  /** Only the source owner may clear this after proving the confidential target is safe. */
  clearConfidentialityHold(): boolean;
  /** Retain a non-input operation through confidentiality drain without changing the controller. */
  drainWhile<T>(effect: () => Promise<T>): Promise<T>;
  /** Settle the caller while the physical read stays in its observation drain. */
  readUntilInterrupted<T>(read: (signal: AbortSignal) => Promise<T>, options: Readonly<{
    signal?: AbortSignal;
    interruptOnTakeOver: boolean;
  }>): Promise<SurfaceReadResult<T>>;
  observeWhile<T>(read: () => Promise<T>, classifyCompletion?: (value: T) => SurfaceInputCompletion): Promise<T | undefined>;
  registerConfidentialityDrain(drain: () => Promise<void>, onClose?: () => Promise<void>): () => void;
  execute<T>(input: Readonly<{
    requestedBy: SurfaceInputRequester;
    /** An effect may check its reviewed inputs before delivery, within the admitted input slot. */
    requiresObservation?: boolean | 'during_effect';
    signal?: AbortSignal;
    effect(signal: AbortSignal): Promise<T>;
    classifyCompletion(value: T, signal: AbortSignal): SurfaceInputCompletion;
  }>): Promise<SurfaceInputExecutionResult<T>>;
  takeOver(reason?: SurfaceInputInterruption): Promise<Readonly<{ active: boolean; completion: SurfaceInputCompletion }>>;
  handBack(): boolean;
  close(reason?: string): Promise<SurfaceInputCompletion>;
}>;

type ActiveInput = Readonly<{
  requestedBy: SurfaceInputRequester;
  abort: AbortController;
  drained: Promise<SurfaceInputCompletion>;
}>;

/** One instance belongs to one actual input target. The transport owns target lookup and authority. */
export function createSurfaceInputControl({ previousControl, ...options }: Readonly<{
  requireObservation?: boolean;
  onStatusChange?: () => void;
  /** Observation activity includes accepted observations and settlement of drained reads. */
  onObservation?: () => void;
  /** Replacing a drained source is not Hand back. Only its human hold survives. */
  previousControl?: SurfaceInputControl;
}> = {}): SurfaceInputControl {
  let controlEpoch = 0;
  let humanHeld = previousControl?.getStatus().controller === 'human';
  const lifetime = new AbortController();
  const closed = lifetime.signal;
  let uncertain = false;
  let observationRequirement: 'required' | 'hand_back' | null = options.requireObservation ? 'required' : null;
  let active: ActiveInput | null = null;
  let confidentialityHeld = false;
  let confidentialityDrain: Promise<void> | null = null;
  let confidentialityDrained = false;
  const observations = new Set<Promise<unknown>>();
  const interruptibleReads = new Set<(reason: SurfaceInputInterruption) => void>();
  const captureDrains = new Map<() => Promise<void>, (() => Promise<void>) | undefined>();
  const isObservationCurrent = (epoch: number) => !getObservationFailure('agent') && epoch === controlEpoch;

  function getObservationFailure(requestedBy: SurfaceInputRequester): 'closed' | 'observation_held' | undefined {
    if (closed.aborted) return 'closed';
    return requestedBy === 'agent' && confidentialityHeld ? 'observation_held' : undefined;
  }

  function getAdmissionFailure(requestedBy: SurfaceInputRequester, requiresObservation: boolean | 'during_effect' = true): SurfaceInputAdmissionFailure | undefined {
    if (active) return 'busy';
    const observationFailure = getObservationFailure(requestedBy);
    if (observationFailure) return observationFailure;
    if (uncertain && (requestedBy === 'human' || observationRequirement !== 'hand_back')) return 'uncertain';
    if (requestedBy === 'agent' && humanHeld) return 'human_interrupted';
    if (requestedBy === 'agent' && observationRequirement
      && (requiresObservation === 'during_effect' ? uncertain : requiresObservation || observationRequirement === 'hand_back')) return 'observation_required';
    return undefined;
  }

  async function drainWhile<T>(effect: () => Promise<T>): Promise<T> {
    const pending = effect();
    observations.add(pending);
    try { return await pending; }
    finally {
      observations.delete(pending);
      options.onObservation?.();
    }
  }

  return {
    getStatus: () => ({
      controller: humanHeld ? 'human' : active?.requestedBy ?? 'idle',
      controlEpoch,
      stopping: active?.abort.signal.aborted ?? false,
      uncertain,
    }),
    getAdmissionFailure,
    getObservationFailure,
    captureObservationValidity() {
      const epoch = controlEpoch;
      return () => isObservationCurrent(epoch);
    },
    isClosed: () => closed.aborted,
    isObservationHeld: () => confidentialityHeld || closed.aborted,
    hasConfidentialityHold: () => confidentialityHeld,
    beginConfidentialityHold() {
      if (confidentialityDrain) return confidentialityDrain;
      confidentialityHeld = true;
      confidentialityDrained = false;
      controlEpoch += 1;
      observationRequirement = 'required';
      const current = active;
      if (current?.requestedBy === 'agent') current.abort.abort('confidential_input');
      options.onStatusChange?.();
      confidentialityDrain = (async () => {
        await Promise.all([
          ...[...observations].map(read => read.then(() => undefined, () => undefined)),
          ...(current?.requestedBy === 'agent' ? [current.drained] : []),
        ]);
        await Promise.all([...captureDrains.keys()].map(drain => drain()));
        confidentialityDrained = true;
      })();
      return confidentialityDrain;
    },
    clearConfidentialityHold() {
      if (active || closed.aborted || !confidentialityHeld || !confidentialityDrained) return false;
      confidentialityHeld = false;
      confidentialityDrain = null;
      observationRequirement = 'required';
      options.onStatusChange?.();
      return true;
    },
    drainWhile,
    hasPendingObservations: () => observations.size !== 0,
    async readUntilInterrupted<T>(read: (signal: AbortSignal) => Promise<T>, {
      signal: callerSignal, interruptOnTakeOver,
    }: Readonly<{ signal?: AbortSignal; interruptOnTakeOver: boolean }>): Promise<SurfaceReadResult<T>> {
      if (closed.aborted) return { ok: false, reason: 'view_closed' };
      if (interruptOnTakeOver && humanHeld) return { ok: false, reason: 'human_interrupted' };

      const retirement = Promise.withResolvers<SurfaceReadResult<T>>();
      const abort = interruptOnTakeOver ? new AbortController() : null;
      const interrupt = (reason: SurfaceInputInterruption) => {
        retirement.resolve({ ok: false, reason });
        abort?.abort(reason);
      };
      const retire = () => interrupt('view_closed');
      closed.addEventListener('abort', retire, { once: true });
      if (abort) interruptibleReads.add(interrupt);
      try {
        const signals = [closed];
        if (callerSignal) signals.push(callerSignal);
        if (abort) signals.push(abort.signal);
        const signal = signals.length === 1 ? closed : AbortSignal.any(signals);
        return await Promise.race([read(signal).then(value => ({ ok: true as const, value })), retirement.promise]);
      } finally {
        if (abort) interruptibleReads.delete(interrupt);
        closed.removeEventListener('abort', retire);
      }
    },
    async observeWhile<T>(read: () => Promise<T>, classifyCompletion?: (value: T) => SurfaceInputCompletion): Promise<T | undefined> {
      if (getObservationFailure('agent')) return undefined;
      const epoch = controlEpoch;
      try {
        const result = await drainWhile(read);
        // A read may dismiss a dialog. Settle that physical effect even if its observation
        // became private or stale while awaiting the boundary acknowledgement.
        if (classifyCompletion?.(result) === 'unknown') {
          uncertain = true;
          options.onStatusChange?.();
        }
        return isObservationCurrent(epoch) ? result : undefined;
      } catch (error) {
        if (!isObservationCurrent(epoch)) return undefined;
        throw error;
      }
    },
    registerConfidentialityDrain(drain, onClose) {
      captureDrains.set(drain, onClose);
      return () => { captureDrains.delete(drain); };
    },
    observe(epoch) {
      if (confidentialityHeld || closed.aborted || active || epoch !== controlEpoch || (uncertain && !humanHeld && observationRequirement !== 'hand_back')) return false;
      const statusChanged = uncertain;
      uncertain = false;
      observationRequirement = null;
      options.onObservation?.();
      if (statusChanged) options.onStatusChange?.();
      return true;
    },
    invalidateObservation() { observationRequirement ??= 'required'; },
    async execute<T>(input: Readonly<{
      requestedBy: SurfaceInputRequester;
      requiresObservation?: boolean | 'during_effect';
      signal?: AbortSignal;
      effect(signal: AbortSignal): Promise<T>;
      classifyCompletion(value: T, signal: AbortSignal): SurfaceInputCompletion;
    }>): Promise<SurfaceInputExecutionResult<T>> {
      const errorCode = getAdmissionFailure(input.requestedBy, input.requiresObservation);
      if (errorCode) return { ok: false, errorCode };

      const abort = new AbortController();
      let resolveDrained: (completion: SurfaceInputCompletion) => void = () => undefined;
      const drained = new Promise<SurfaceInputCompletion>((resolve) => { resolveDrained = resolve; });
      active = { requestedBy: input.requestedBy, abort, drained };
      options.onStatusChange?.();
      const cancelFromCaller = () => { observationRequirement = 'required'; abort.abort('user_canceled'); options.onStatusChange?.(); };
      if (input.signal?.aborted) cancelFromCaller();
      else input.signal?.addEventListener('abort', cancelFromCaller, { once: true });

      let completion: SurfaceInputCompletion = 'unknown';
      try {
        // Await the real train, including boundary-owned held-input cleanup. Racing abort would
        // release admission while the previous action can still send input.
        const value = await input.effect(abort.signal);
        completion = input.classifyCompletion(value, abort.signal);
        return { ok: true, value, interrupted: abort.signal.aborted, completion,
          ...(abort.signal.aborted ? { reason: String(abort.signal.reason) } : {}) };
      } finally {
        input.signal?.removeEventListener('abort', cancelFromCaller);
        if (completion === 'unknown') uncertain = true;
        active = null;
        resolveDrained(completion);
        options.onStatusChange?.();
      }
    },
    async takeOver(reason = 'human_interrupted') {
      const statusChanged = !humanHeld || Boolean(active && !active.abort.signal.aborted);
      if (!humanHeld) controlEpoch += 1;
      humanHeld = true;
      observationRequirement = 'required';
      const current = active;
      current?.abort.abort(reason);
      const hadInterruptibleReads = interruptibleReads.size > 0;
      for (const interrupt of interruptibleReads) interrupt(reason);
      interruptibleReads.clear();
      if (statusChanged) options.onStatusChange?.();
      return { active: current !== null || hadInterruptibleReads, completion: current ? await current.drained : uncertain ? 'unknown' : 'known' };
    },
    handBack() {
      if (active || closed.aborted) return false;
      const statusChanged = humanHeld;
      if (humanHeld) controlEpoch += 1;
      humanHeld = false;
      // Hand back changes admission, not the unsettled-effect fact. A fresh agent
      // observation must clear that fact before its next mutation.
      observationRequirement = 'hand_back';
      if (statusChanged) options.onStatusChange?.();
      return true;
    },
    async close(reason = 'closed') {
      lifetime.abort(reason);
      const current = active;
      current?.abort.abort(reason);
      options.onStatusChange?.();
      const retiring = await Promise.allSettled([...captureDrains.values()].flatMap(onClose => onClose ? [onClose()] : []));
      const completion = current ? await current.drained : uncertain ? 'unknown' : 'known';
      return retiring.some(result => result.status === 'rejected') ? 'unknown' : completion;
    },
  };
}
