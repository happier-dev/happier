import * as React from 'react';

import type { KeptOfficeFileSelection } from '@/components/workspaces/files/file/openKeptOfficeFileOnComputer';

/** What a file body can do beyond reading it: open it full screen once its viewer is ready, and download it. */
export type ArtifactBodyActions = Readonly<{
  /** What the file is, its size and its pages, said once: in the document's own facts. */
  facts?: string;
  openFullScreen: (() => void) | null;
  /** `null`: the body has no download of its own (a page is saved from the row). */
  download: (() => void) | null;
  downloading: boolean;
  previousPictureMayRemain?: true;
  /** Somebody types in the viewer, or what they typed still waits there. */
  editing?: true;
  /** What the person points at in the file right now, asked when it is given to another computer. */
  readSelection?: () => KeptOfficeFileSelection | null;
}>;

type Publish = (actions: ArtifactBodyActions | null) => void;
const ArtifactBodyActionsContext = React.createContext<Publish | null>(null);

/**
 * The Artifact view's action row hosts its body's operations (View full screen, Download) beside Share.
 * Returns what the body published and the provider value for the body's subtree.
 */
export function useArtifactBodyActionsHost(): readonly [
  ArtifactBodyActions | null,
  Publish,
] {
  const [actions, setActions] = React.useState<ArtifactBodyActions | null>(
    null,
  );
  return [actions, setActions] as const;
}

export const ArtifactBodyActionsProvider = ArtifactBodyActionsContext.Provider;

/**
 * A body publishes its operations to the hosting action row while mounted. Returns whether a row hosts
 * them; a body shown without one (a History version) keeps its own buttons.
 */
export function usePublishArtifactBodyActions(
  actions: ArtifactBodyActions | null,
): boolean {
  const publish = React.useContext(ArtifactBodyActionsContext);
  React.useEffect(() => {
    if (!publish) return;
    publish(actions);
    return () => publish(null);
  }, [publish, actions]);
  return publish !== null;
}
