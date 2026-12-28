import * as React from 'react';
import { CloudCheckPackDetail, resolveCloudCheckUsage, type AlwaysOnOffer } from '@happier-dev/plugin-ui/components';

import type { HealthCheckSubjectV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { canBuyAlwaysOnHere, resolveNewHomeCheckBilling } from '@/sync/ops/plans/alwaysOnLookAfter';
import { t } from '@/text';

/**
 * What one more check on this Home needs before it can run there: nothing, the plan, or one more pack of checks. The
 * press names the purchase it makes; `blocked` when this app cannot make it here (App Store 3.1.1(a)).
 */
export function describeHomeCheckRoom(offer: Exclude<AlwaysOnOffer, { kind: 'unavailable' }>, subject?: HealthCheckSubjectV1) {
  const hosted = offer.kind === 'hosted' ? offer : null;
  const usage = resolveCloudCheckUsage(offer);
  const billing = resolveNewHomeCheckBilling(offer, subject);
  const startsPlan = billing === 'plan';
  const needsPack = billing === 'addOn';
  const pack = needsPack && hosted && canBuyAlwaysOnHere(offer, 'addOn') ? hosted.checkPack : null;
  const waitsForPlan = startsPlan && !canBuyAlwaysOnHere(offer, 'plan');
  const price = hosted?.price?.amount;
  return {
    startsPlan,
    usage: usage ? t('alwaysOnLookAfter.cloudChecksUsed', { count: usage.used, capacity: usage.capacity }) : null,
    blocked: waitsForPlan || (needsPack && !pack),
    notice: waitsForPlan ? t('alwaysOnLookAfter.needsAlwaysOn', { home: offer.homeName }) : null,
    /** The purchase the press makes first; null when it only saves. */
    chargeTitle: pack ? t('alwaysOnLookAfter.addChecks', { count: pack.checks, price: pack.price.amount })
      : startsPlan ? price ? t('alwaysOnLookAfter.start', { price }) : t('alwaysOnLookAfter.startNoPrice') : null,
    packDetail: needsPack && hosted
      ? <CloudCheckPackDetail includedServerMonitors={hosted.includedServerMonitors} pack={pack} /> : undefined,
  };
}
