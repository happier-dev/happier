import type { RoleLeftOutV1 } from './roleLeftOutV1.js';

// An unreadable Role has no name to show: it couldn't be read either.
const UNREADABLE_COPY = "The Role you chose can't be read from your Account. Choose another Role, or create this one again.";
const REASON_COPY = {
  library_document: "uses a document from your library, which that Machine can't read. Write its instructions as text, then start a new Session or Workflow.",
  plugin: "comes from one of your plugins, which that Machine can't use. Choose another Role.",
  provider_connection: "uses one of your own Provider connections, which that Machine can't use. Give it another model, then start a new Session or Workflow.",
} as const satisfies Record<Exclude<RoleLeftOutV1['reason'], 'unreadable'>, string>;

export function describeRoleLeftOutV1(details: Pick<RoleLeftOutV1, 'name' | 'reason'>): string {
  if (details.reason === 'unreadable') return UNREADABLE_COPY;
  return `The Role “${details.name}” ${REASON_COPY[details.reason]}`;
}

export const ACCOUNT_ROLE_SETTINGS_START_REFUSAL_COPY_V1 = {
  'review-withheld': "Reviews on someone else's Machine aren't available yet with an encrypted Account. Run this one on your own Machine.",
  'read-failed': 'Happier could not read your Account role settings.',
} as const;
