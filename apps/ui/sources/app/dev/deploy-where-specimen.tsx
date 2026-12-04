import * as React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { FLOW_CARD_DIMENSIONS } from '@/modal/components/card/commandSurfaceCard';
import type { CustomModalInjectedProps } from '@/modal/types';
import { parseDeployFlowScene, type DeployFlowSceneId } from '@/components/dev/deployments/DeployFlowSceneSpecimen';

const DeployFlowSceneModal = retryableLazy(async () => ({
  default: (await import('@/components/dev/deployments/DeployFlowSceneSpecimen')).DeployFlowSceneModal,
}));

/**
 * Dev-only real-owner specimen for the Deploy an app wizard inside `ModalCardFrame` (`kind: 'card'`,
 * `header: 'question'`, `phonePresentation: 'sheet'`, `scrollHost: 'bounded'`, `WizardStepDots` + footer).
 * `?scene=f-c1|f-d1|f-e1|f-e3|f-e6|f-e7|f-e9|f-e12|f-e14|f-e15|f-e16` auto-opens that scene on mount.
 */
export default function DeployWhereSpecimenDevScreen() {
  const { scene: rawScene } = useLocalSearchParams<{ scene?: string }>();
  const scene = parseDeployFlowScene(rawScene);
  const autoOpen = rawScene !== undefined;

  const open = React.useCallback(() => {
    Modal.show({
      component: DeployFlowSceneSheet,
      webPlacement: 'top',
      chrome: {
        kind: 'card',
        header: 'question',
        phonePresentation: 'sheet',
        scrollHost: 'bounded',
        bodyScroll: 'auto',
        dimensions: FLOW_CARD_DIMENSIONS,
        testID: `deploy-scene-${scene}`,
      },
      props: { scene },
    });
  }, [scene]);

  React.useEffect(() => {
    if (isDevRouteEnabled() && autoOpen) open();
  }, [autoOpen, open]);

  if (!isDevRouteEnabled()) return null;
  return (
    <View style={{ padding: 24, alignItems: 'flex-start' }}>
      <RoundButton title="Deploy an app" onPress={open} />
    </View>
  );
}

function DeployFlowSceneSheet(
  props: CustomModalInjectedProps & Readonly<{ scene: DeployFlowSceneId }>,
) {
  return (
    <React.Suspense fallback={null}>
      <DeployFlowSceneModal {...props} />
    </React.Suspense>
  );
}
