import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';

type ManagedDaemonConnectivityResource = Readonly<{
  name: string;
  pause: () => void | Promise<void>;
  resume: () => void | Promise<void>;
}>;

type DaemonConnectivityCoordinator = Readonly<{
  applyState: (state: ManagedConnectionState) => Promise<void>;
  pause: () => Promise<void>;
  registerResource: (resource: ManagedDaemonConnectivityResource) => Promise<void>;
}>;

function shouldBePaused(phase: ManagedConnectionState['phase']): boolean {
  return phase !== 'online';
}

export function createDaemonConnectivityCoordinator(params: Readonly<{
  resources: ReadonlyArray<ManagedDaemonConnectivityResource>;
  onTransitionError?: (resourceName: string, error: unknown) => void;
}>): DaemonConnectivityCoordinator {
  const resources = [...params.resources];
  let transition: Readonly<{ paused: boolean; done: Promise<void> }> | undefined;

  async function applyTransition(nextPaused: boolean): Promise<void> {
    await Promise.all(resources.map(async resource => {
      try {
        await (nextPaused ? resource.pause() : resource.resume());
      } catch (error) {
        if (!params.onTransitionError) throw error;
        params.onTransitionError(resource.name, error);
      }
    }));
  }

  function setPaused(paused: boolean): Promise<void> {
    if (transition?.paused === paused) return transition.done;
    const done = applyTransition(paused);
    transition = { paused, done };
    return done;
  }

  return {
    applyState: state => setPaused(shouldBePaused(state.phase)),
    pause: () => setPaused(true),
    async registerResource(resource: ManagedDaemonConnectivityResource): Promise<void> {
      resources.push(resource);
      if (!transition) {
        return;
      }
      if (transition.paused) {
        await resource.pause();
        return;
      }
      await resource.resume();
    },
  };
}
