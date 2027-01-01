import type { deploymentPagePicture } from './useDeploymentPagePictures';
import type { DeploymentVersionChoiceView } from './deploymentVersionViews';

/** As the computer gave it: null when it could not be taken, missing while it is on its way. */
export type TakenPicture = Parameters<typeof deploymentPagePicture>[0];

export const pictureBinding = Symbol('versionPicture');

/** Ties a version to the screen's one capture queue, also where a window over the screen shows the same version. */
export type VersionPictureBinding = Readonly<{ [pictureBinding]?: Readonly<{
    /** A computer can take it, so its place stands before it comes. */
    expected: boolean;
    observe: () => () => void;
    subscribe: (listener: () => void) => () => void;
    read: () => TakenPicture;
}> }>;

/** The version is shown by a picture of its page: one that is there, or one that will come. */
export function hasPicturePlace(choice: Pick<DeploymentVersionChoiceView, 'picture'> & VersionPictureBinding): boolean {
    return choice.picture !== null || choice[pictureBinding]?.expected === true;
}
