import * as React from 'react';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { useDeviceType } from '@/utils/platform/responsive';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { FLOW_CARD_DIMENSIONS } from '@/modal/components/card/commandSurfaceCard';

const DeployWhereSpecimen = retryableLazy(async () => ({
  default: (await import('@/components/dev/deployments/DeployWhereSpecimen')).DeployWhereSpecimen,
}));

export default function DeployWhereSpecimenDevScreen() {
  const phone = useDeviceType() === 'phone';
  if (!isDevRouteEnabled()) return null;
  return <RoundButton title="Deploy an app" onPress={() => Modal.show({
    component: WhereSheet, webPlacement: 'top', chrome: {
      kind: 'card', title: 'Where should it run?', phonePresentation: 'sheet',
      scrollHost: 'bounded', dimensions: FLOW_CARD_DIMENSIONS, testID: 'where-sheet',
    }, props: { phone },
  })} />;
}

function WhereSheet(props: Readonly<{ phone: boolean }>) {
  return <React.Suspense fallback={null}><DeployWhereSpecimen phone={props.phone} lead /></React.Suspense>;
}
