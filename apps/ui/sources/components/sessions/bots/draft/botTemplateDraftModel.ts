import type { ActionInputHints } from '@happier-dev/protocol/actions/actionInputHintsRuntime';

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
  canRepair: boolean;
  /** Absent when there is nothing to type. A ready need that keeps them can be changed until Send. */
  inputs?: BotDraftNeedInputs;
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

/** The Bot's own instructions, written beside its first message. */
export type BotDraftInstructions = Readonly<{ value: string; onChange: (value: string) => void }>;
