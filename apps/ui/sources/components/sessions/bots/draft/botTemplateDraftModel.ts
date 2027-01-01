import type { ActionInputHints } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { ExecutionRunError } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { MachineRecipeReferenceV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { SessionPendingPreparedFirstResendRequiredV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';

/**
 * What the person types before a need can be given: a program's own settings, a connection's address. A key isn't typed
 * here; its own window asks for it.
 */
export type BotDraftNeedInputs = Readonly<{
  hints: ActionInputHints;
  /** What it holds now, or its declared defaults. */
  value: Readonly<Record<string, unknown>>;
  isComplete: (value: Readonly<Record<string, unknown>>) => boolean;
}>;

/** One thing a template says its Bot needs, as it stands on the draft's chosen computer. */
export type BotDraftNeed = Readonly<{
  key: string;
  kind: 'software' | 'account' | 'mcp' | 'channel';
  name: string;
  /** The Connected Account service, for its mark. */
  serviceId?: string;
  /** The template's own sentence about it. */
  purpose?: string;
  requirement: 'required' | 'optional';
  /** `needsInput`: it is there, and still lacks what the person has to type. */
  state: 'checking' | 'missing' | 'needsInput' | 'ready' | 'unknown' | 'working' | 'failed';
  /** The selected computer's readable catalog is missing this exact plugin recipe. */
  missingRecipe?: MachineRecipeReferenceV1;
  canRepair: boolean;
  /** Absent when there is nothing to type. A ready need that keeps them can be changed until Send. */
  inputs?: BotDraftNeedInputs;
  /** The Account has one already, so it is given rather than connected. */
  alreadyConnected?: true;
  /** The account it uses, by its own name. */
  connectedAs?: string;
  onRemove?: () => void;
}>;

/** What a Bot draft shows about the template it was opened from. Its owner decides every state; the screen only draws it. */
export type BotTemplateDraftModel = Readonly<{
  status: 'loading' | 'ready' | 'unavailable';
  /** The owner's typed reason in words, when the template can't be read. */
  refusal?: Readonly<{ reason: string; retry?: () => void }>;
  name: string;
  version: string;
  authorName?: string;
  /** The template changed since this draft was opened; the draft already carries the new version. */
  changed: boolean;
  acknowledgeChange: () => void;
  pet?: Readonly<{
    name: string;
    included: boolean;
    disabled?: true;
    disabledReason?: string;
    onChange: (included: boolean) => void;
  }>;
  /** The template brings the weekly memory upkeep: it follows the Account's setting, or starts off on a shared computer. */
  upkeep?: 'followsSetting' | 'startsOff';
  computer: Readonly<{ state: 'checking' | 'ready' | 'offline'; name?: string }>;
  needs: readonly BotDraftNeed[];
  /** `value` is what the person typed into the need's `inputs`. */
  repair: (key: string, value?: Readonly<Record<string, unknown>>) => void;
  /** The first unfinished required need while Send is held. */
  askedAtSend: string | null;
  repairAndSend: (value?: Readonly<Record<string, unknown>>) => void;
  sendAnyway: () => void;
}>;

/** Where a Bot draft starts, when that needs saying: its computer is off, the sent message waits for it, or it refused the start. */
export type BotDraftStartModel = Readonly<{
  computerName: string;
  offline?: true;
  /** The Home holds the first message and starts the Bot by itself once the computer is on. */
  startsWhenOn?: true;
  /** Send can ask the Home to prepare this offline Bot’s first message. */
  canAttemptOfflinePreparation?: true;
  /** The first message is sent and the Home holds it for this computer. `withdraw` takes it back into the draft. */
  waiting?: Readonly<{ machineId: string; withdraw: () => void }>;
  /** The Home ended the wait. Take back the retained message before sending again. */
  resendRequired?: Readonly<{ reason: SessionPendingPreparedFirstResendRequiredV1; withdraw: () => void }>;
  /** Why the last start was refused, in words. The draft and its first message are still there. */
  refusal?: Readonly<{
    reason: string;
    showDetails?: () => void;
    /** Retry on the chosen computer using the draft's existing launch attempt. */
    retry?: () => void;
  }>;
  /** Other computers that were checked and can do it. `use` chooses one: a waiting message moves there, any other the person sends. */
  computers: readonly Readonly<{ key: string; name: string; use: () => void }>[];
}>;

/** The weekly memory upkeep the Account gives every new Bot, as a choice for this one. Absent when it wouldn't get it. */
export type BotDraftUpkeepModel = Readonly<{ skipped: boolean; onChange: (skipped: boolean) => void }>;

/** One question to a template before it is the person's: one question, one answer. */
export type BotTemplateTryModel = Readonly<{
  agentName: string;
  state:
    | Readonly<{ kind: 'idle' }>
    | Readonly<{ kind: 'asking'; question: string }>
    | Readonly<{ kind: 'answered'; question: string; answer: string }>
    | Readonly<{ kind: 'failed'; question: string; error: ExecutionRunError }>
    /** Asked before the App or the computer went away; nobody answers it any more. */
    | Readonly<{ kind: 'interrupted'; question: string; reason: 'app_closed' | 'computer_stopped' }>;
  ask: (question: string) => void;
}>;

/** The Bot's own instructions, written beside its first message. */
export type BotDraftInstructions = Readonly<{ value: string; onChange: (value: string) => void }>;
