import { listRestrictedStartProviderSessionGrantsV1, type RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { ScopedSessionRequester } from './scopedSessionLaunch';

/** Retire only the prior Provider's exact picks. Other launch inputs keep their own references. */
export function projectScopedSessionRequesterProvider(requester: ScopedSessionRequester,
  provider: RestrictedSessionStartValuesV1['provider']): ScopedSessionRequester {
  const { picks, startValues } = requester;
  if (!provider && !startValues?.provider) return requester;
  const overlay = picks?.secretReferenceOverlay;
  if (!overlay) return { ...requester, startValues: { ...startValues, provider } };
  const bindings = { ...overlay.bindings };
  for (const { name, ref } of listRestrictedStartProviderSessionGrantsV1(startValues?.provider)) {
    if (bindings[name]?.ref === ref) delete bindings[name];
  }
  return { ...requester, startValues: { ...startValues, provider }, picks: { ...picks,
    secretReferenceOverlay: Object.keys(bindings).length ? { ...overlay, bindings } : undefined } };
}
