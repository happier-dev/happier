import type { ActionInputFieldHint } from '../actionInputHints.js';

/** The one description of who gets a newly created item, for every create Action that takes an owner. */
export const ARTIFACT_OWNER_INPUT_HINT = { path: 'owner', title: 'Owner', widget: 'json',
  description: 'Omit to create it in your Account. Use {"kind":"team","teamId":"..."} to create it for that Team. The Home decides whether you may; a refusal creates nothing.',
} as const satisfies ActionInputFieldHint;
