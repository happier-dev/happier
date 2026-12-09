import { createRequire } from 'node:module';

import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

type ActionSpecsVoiceModule = Readonly<{
  isVoicePromptHotPathSpec: (spec: Pick<ActionSpec, 'prompting'>) => boolean;
  listVoiceActionBlockSpecs: () => readonly ActionSpec[];
  listVoiceSdkSafeToolActionSpecs: () => readonly ActionSpec[];
  listVoiceToolActionSpecs: () => readonly ActionSpec[];
}>;

type VoiceActionsModule = Readonly<{
  VOICE_ACTION_FUNCTION_NAME: string;
}>;

let cachedRequire: NodeRequire | undefined;
let cachedActionSpecsModule: ActionSpecsVoiceModule | undefined;
let cachedVoiceActionsModule: VoiceActionsModule | undefined;

function getRequire(): NodeRequire {
  return cachedRequire ??= createRequire(import.meta.url);
}

function loadActionSpecsModule(): ActionSpecsVoiceModule {
  return cachedActionSpecsModule ??= getRequire()('@happier-dev/protocol/actions/actionSpecs') as ActionSpecsVoiceModule;
}

function loadVoiceActionsModule(): VoiceActionsModule {
  return cachedVoiceActionsModule ??= getRequire()('@happier-dev/protocol/voice/actions') as VoiceActionsModule;
}

export function isVoicePromptHotPathSpec(spec: Pick<ActionSpec, 'prompting'>): boolean {
  return loadActionSpecsModule().isVoicePromptHotPathSpec(spec);
}

export function listVoiceActionBlockSpecs(): readonly ActionSpec[] {
  return loadActionSpecsModule().listVoiceActionBlockSpecs();
}

export function listVoiceSdkSafeToolActionSpecs(): readonly ActionSpec[] {
  return loadActionSpecsModule().listVoiceSdkSafeToolActionSpecs();
}

export function listVoiceToolActionSpecs(): readonly ActionSpec[] {
  return loadActionSpecsModule().listVoiceToolActionSpecs();
}

export function getVoiceActionFunctionName(): string {
  return loadVoiceActionsModule().VOICE_ACTION_FUNCTION_NAME;
}
