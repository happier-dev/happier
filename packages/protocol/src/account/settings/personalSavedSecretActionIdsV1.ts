import type { SharedSavedSecretHomeActionIdV1 } from './savedSecretResourceActionIdsV1.js';
/** Action identity leaf: schema modules and the registry share these constants. */
export const VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1 = 'secrets.sources.verify' as const;
const READ_ACTION_IDS = ['secrets.list', 'secrets.usedBy', VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1] as const;
export const PERSONAL_SAVED_SECRET_ACTION_IDS_V1 = [...READ_ACTION_IDS, 'secrets.create', 'secrets.update', 'secrets.delete', 'secrets.link', 'secrets.export'] as const;

export function isPersonalSavedSecretReadActionIdV1(value: string): boolean {
  return (READ_ACTION_IDS as readonly string[]).includes(value);
}

/** Resource effects used by the private Saved Secret writer, never audience management. */
const PERSONAL_SAVED_SECRET_RESOURCE_MUTATIONS_V1 = {
  'secrets.create': 'secrets.shared.create',
  'secrets.update': 'secrets.shared.update',
  'secrets.delete': 'secrets.shared.delete',
  'secrets.link': 'secrets.shared.promote',
  'secrets.export': 'secrets.shared.update',
} as const satisfies Record<Exclude<typeof PERSONAL_SAVED_SECRET_ACTION_IDS_V1[number], typeof READ_ACTION_IDS[number]>, SharedSavedSecretHomeActionIdV1>;

type PersonalSavedSecretResourceMutationActionIdV1 =
  typeof PERSONAL_SAVED_SECRET_RESOURCE_MUTATIONS_V1[keyof typeof PERSONAL_SAVED_SECRET_RESOURCE_MUTATIONS_V1];

/** Content access follows the underlying resource effect. Delete uses the reference census. */
const SAVED_SECRET_RESOURCE_MUTATION_REQUIRES_ACCOUNT_CONTENT = {
  'secrets.shared.create': true,
  'secrets.shared.update': true,
  'secrets.shared.delete': false,
  'secrets.shared.promote': true,
} satisfies Record<PersonalSavedSecretResourceMutationActionIdV1, boolean>;

export function personalSavedSecretResourceMutationActionIdV1(actionId: string): PersonalSavedSecretResourceMutationActionIdV1 | undefined {
  return Object.hasOwn(PERSONAL_SAVED_SECRET_RESOURCE_MUTATIONS_V1, actionId)
    ? PERSONAL_SAVED_SECRET_RESOURCE_MUTATIONS_V1[actionId as keyof typeof PERSONAL_SAVED_SECRET_RESOURCE_MUTATIONS_V1]
    : undefined;
}

export function personalSavedSecretMutationRequiresAccountContentV1(actionId: string): boolean {
  const mutation = personalSavedSecretResourceMutationActionIdV1(actionId);
  return mutation !== undefined && SAVED_SECRET_RESOURCE_MUTATION_REQUIRES_ACCOUNT_CONTENT[mutation];
}
