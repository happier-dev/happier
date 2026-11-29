import type { ActionId } from './actionIds.js';
import {
  ACTION_SPEC_FAMILY_ASYNC_IDS,
  ACTION_SPEC_FAMILY_LOADERS,
  getActionSpecFamilyById,
} from './actionSpecFamiliesAsync.generated.js';
import {
  cacheActionSpecDeclarations,
  getCachedActionSpecDeclaration,
  materializeActionSpec,
  readCachedActionSpec,
  resolveActionExecutionPlacementForInput,
} from './actionSpecNormalization.js';
import type { ActionSpec, PreNormalizedActionSpec } from './specs/definition.js';

export {
  ACTION_SPEC_FAMILY_ASYNC_IDS,
  ACTION_SPEC_FAMILY_LOADERS,
  getActionSpecFamilyById,
  resolveActionExecutionPlacementForInput,
};

const LOADED_ASYNC_ACTION_SPEC_FAMILIES = new Set<number>();
const LOADING_ASYNC_ACTION_SPEC_FAMILIES = new Map<number, Promise<void>>();

async function ensureActionSpecFamilyLoaded(familyIndex: number): Promise<void> {
  if (LOADED_ASYNC_ACTION_SPEC_FAMILIES.has(familyIndex)) return;
  let pending = LOADING_ASYNC_ACTION_SPEC_FAMILIES.get(familyIndex);
  if (!pending) {
    const loader = ACTION_SPEC_FAMILY_LOADERS[familyIndex];
    if (!loader) return;
    pending = loader()
      .then((rows) => {
        cacheActionSpecDeclarations(rows as readonly PreNormalizedActionSpec[]);
        LOADED_ASYNC_ACTION_SPEC_FAMILIES.add(familyIndex);
      })
      .finally(() => {
        LOADING_ASYNC_ACTION_SPEC_FAMILIES.delete(familyIndex);
      });
    LOADING_ASYNC_ACTION_SPEC_FAMILIES.set(familyIndex, pending);
  }
  await pending;
}

/**
 * Loads one ActionSpec by dynamically importing only its declaring family.
 *
 * Uses the same canonical normalization and completion cache as `getActionSpec`
 * without statically importing the monolithic Action catalog.
 */
export async function loadActionSpecAsync(actionId: string): Promise<ActionSpec | undefined> {
  const cached = readCachedActionSpec(actionId as ActionId);
  if (cached) return cached;

  const familyIndex = getActionSpecFamilyById(actionId);
  if (familyIndex === undefined) return undefined;

  if (!getCachedActionSpecDeclaration(actionId)) {
    await ensureActionSpecFamilyLoaded(familyIndex);
  }
  const declaration = getCachedActionSpecDeclaration(actionId);
  return declaration ? materializeActionSpec(declaration) : undefined;
}
