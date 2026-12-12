export type NativeAgentInputOccurrence = Readonly<{
  inputId: string;
  turnId: string;
  deliveryKind: 'newTurn' | 'followUp' | 'steer';
}>;

type NativeInputEvidence = Readonly<{
  inputIds: readonly string[];
  delivery?: Readonly<{ kind: NativeAgentInputOccurrence['deliveryKind']; turnId: string }>;
}>;

export function matchesNativeAgentInput(occurrence: NativeAgentInputOccurrence, evidence: NativeInputEvidence): boolean {
  return evidence.inputIds.length === 1 && evidence.inputIds[0] === occurrence.inputId
    && (evidence.delivery === undefined || (evidence.delivery.kind === occurrence.deliveryKind
      && evidence.delivery.turnId === occurrence.turnId));
}

export function createNativeAgentInputRequest<Input, Authority>(
  occurrence: Pick<NativeAgentInputOccurrence, 'inputId'>,
  input: Input,
  delivery: { kind: 'newTurn'; turnId: string } | { kind: 'steer'; turnId: string } | { kind: 'followUp'; turnId: string; afterTurnId: string },
  causalPermissionAuthority?: Authority,
) {
  return {
    inputIds: [occurrence.inputId] as [string],
    input,
    delivery,
    ...(causalPermissionAuthority === undefined ? {} : { causalPermissionAuthority }),
  };
}

type NativeTurnEvidence = Readonly<{
  kind: string;
  inputIds?: readonly string[];
  delivery?: NativeInputEvidence['delivery'];
  turnId?: string;
}>;

type NativeTurnTerminalKind = 'turn-complete' | 'turn-failed' | 'turn-cancelled';

export function isNativeAgentTurnTerminal<Event extends { kind: string }>(
  event: Event,
): event is Event & { kind: NativeTurnTerminalKind } {
  return event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled';
}

/** Correlates a provider conversation that can dispatch one host-authored turn at a time. */
export function createNativeAgentTurnInteraction(runId: string) {
  let ordinal = 0;
  let active: NativeAgentInputOccurrence | null = null;

  function retire(occurrence = active): void {
    if (occurrence === active) active = null;
  }

  return {
    begin(inputId?: string): NativeAgentInputOccurrence {
      ordinal += 1;
      active = { inputId: inputId ?? `${runId}-input-${ordinal}`, turnId: `${runId}-turn-${ordinal}`, deliveryKind: 'newTurn' };
      return active;
    },
    read: () => active,
    retire,
    observe(event: NativeTurnEvidence): NativeAgentInputOccurrence | null {
      const occurrence = active;
      if (!occurrence) return null;
      if (event.kind === 'runtime-ended') {
        retire(occurrence);
        return occurrence;
      }
      if (event.inputIds) {
        if (!matchesNativeAgentInput(occurrence, { inputIds: event.inputIds, delivery: event.delivery })) return null;
        if (event.kind === 'input-rejected' || event.kind === 'input-custody-unknown' || event.kind === 'input-delivery-failed') {
          retire(occurrence);
        }
        return occurrence;
      }
      if (event.turnId !== occurrence.turnId) return null;
      if (isNativeAgentTurnTerminal(event)) retire(occurrence);
      return occurrence;
    },
    async send<Result extends Readonly<{ status: string }>>(
      occurrence: NativeAgentInputOccurrence,
      dispatch: () => Promise<Result>,
    ): Promise<Result> {
      try {
        const result = await dispatch();
        if (result.status !== 'admitted') retire(occurrence);
        return result;
      } catch (error) {
        retire(occurrence);
        throw error;
      }
    },
    async cancel<Result>(
      dispatch: (turnId: string) => Promise<Result>,
      inputIds?: readonly string[],
    ): Promise<Result | null> {
      const occurrence = active;
      // The cancellation response acknowledges the request. The terminal
      // event (or runtime exit) still owns completion of the active turn.
      if (!occurrence || (inputIds && !matchesNativeAgentInput(occurrence, { inputIds }))) return null;
      return await dispatch(occurrence.turnId);
    },
  };
}
