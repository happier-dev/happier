import * as React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { FLOW_CARD_DIMENSIONS } from '@/modal/components/card/commandSurfaceCard';
import type { CustomModalInjectedProps } from '@/modal/types';
import {
  DeployFlowSceneModal,
  parseDeployFlowScene,
  useSetupSceneBoundary,
  type DeployFlowSceneId,
} from '@/components/dev/deployments/DeployFlowSceneSpecimen';

/**
 * Dev-only real-owner specimen for the Deploy an app wizard inside `ModalCardFrame` (`kind: 'card'`,
 * `header: 'question'`, `phonePresentation: 'sheet'`, `scrollHost: 'bounded'`, `WizardStepDots` + footer).
 * `?scene=f-c1|f-d1|f-e1|f-e3|f-e6|f-e7|f-e9|f-e12|f-e14|f-e15|f-e16` auto-opens that scene on mount.
 */
export default function DeployWhereSpecimenDevScreen() {
  const { scene: rawScene } = useLocalSearchParams<{ scene?: string }>();
  const scene = parseDeployFlowScene(rawScene);
  const autoOpen = rawScene !== undefined;
  // Install the f-d1 read boundary synchronously before Modal.show fires so POST /v1/machines/managed/actions/list never escapes.
  useSetupSceneBoundary(isDevRouteEnabled() && scene === 'f-d1');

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

  // The route's effects run before the modal provider above it registers, so a linked scene opens one commit later.
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => { setMounted(true); }, []);
  React.useEffect(() => {
    if (isDevRouteEnabled() && autoOpen && mounted) open();
  }, [autoOpen, mounted, open]);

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
  return <DeployFlowSceneModal {...props} />;
}
