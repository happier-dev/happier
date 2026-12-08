import { AlwaysOnOfferV1Schema, type AlwaysOnOfferV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

/** Read the focused Home's published offer through its existing Account Plan action. */
export async function readAlwaysOnOffer(
  host: Pick<PluginUiHostApi, 'executeAction'>,
  signal?: AbortSignal,
): Promise<AlwaysOnOfferV1 | null> {
  const plan = await host.executeAction('account.plan.get', {}, signal ? { signal } : undefined);
  if (!plan || typeof plan !== 'object' || !('offers' in plan)) return null;
  const offers = plan.offers;
  if (!offers || typeof offers !== 'object' || !('alwaysOn' in offers)) return null;
  return AlwaysOnOfferV1Schema.parse(offers.alwaysOn);
}

export type { AlwaysOnOfferV1 };
