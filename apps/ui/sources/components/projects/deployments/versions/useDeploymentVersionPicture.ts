import * as React from 'react';
import type { View } from 'react-native';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useOnScreen } from '@/components/ui/presentation/useOnScreen';

import type { DeploymentVersionChoiceView, DeploymentVersionView } from './deploymentVersionViews';
import { deploymentPagePicture } from './useDeploymentPagePictures';
import { pictureBinding, type VersionPictureBinding } from './versionPictureBinding';

type PictureRecord = Pick<DeploymentVersionView, 'environmentId' | 'key' | 'revision' | 'pageAddress' | 'pageEditor'>;
export type VersionPictureChoices = (record: PictureRecord, choices: readonly DeploymentVersionChoiceView[]) => readonly DeploymentVersionChoiceView[];
/** Outside a screen that takes pictures, versions stay as they were read. */
export const VersionPictureChoicesContext = React.createContext<VersionPictureChoices>((_record, choices) => choices);
const subscribeEmpty = () => () => {};
const readEmpty = () => undefined;

/** The picture that was taken so far, without asking for one. */
export function useTakenVersionPicture(choice: VersionPictureBinding) {
    const binding = choice[pictureBinding];
    const taken = React.useSyncExternalStore(binding?.subscribe ?? subscribeEmpty, binding?.read ?? readEmpty, readEmpty);
    return React.useMemo(() => ({ picture: deploymentPagePicture(taken), coming: binding?.expected === true && taken === undefined }), [binding, taken]);
}

/** Asks for the picture while the version is on screen, also when a sheet shows the same choice. */
export function useDeploymentVersionPicture(choice: VersionPictureBinding, target: React.RefObject<View | null>) {
    const binding = choice[pictureBinding];
    const visible = useOnScreen(target);
    const presented = useLayoutPresentationActive();
    React.useEffect(() => {
        if (binding && visible && presented) return binding.observe();
    }, [binding, presented, visible]);
    return useTakenVersionPicture(choice);
}

/** Ties the versions of a change to the screen's queue. */
export function useVersionPictureChoices(): VersionPictureChoices {
    return React.useContext(VersionPictureChoicesContext);
}
