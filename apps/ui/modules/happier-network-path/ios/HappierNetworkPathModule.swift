import ExpoModulesCore
import Network

public final class HappierNetworkPathModule: Module {
  private var monitor: NWPathMonitor?
  private var previousPath: NWPath?

  public func definition() -> ModuleDefinition {
    Name("HappierNetworkPath")
    Events("defaultPathChanged")

    OnStartObserving("defaultPathChanged") {
      DispatchQueue.main.async { self.startObserving() }
    }
    OnStopObserving("defaultPathChanged") {
      DispatchQueue.main.async { self.stopObserving() }
    }
    OnDestroy {
      DispatchQueue.main.async { self.stopObserving() }
    }
  }

  private func startObserving() {
    guard monitor == nil else { return }
    let monitor = NWPathMonitor()
    self.monitor = monitor
    monitor.pathUpdateHandler = { [weak self, weak monitor] path in
      guard let self, let monitor, self.monitor === monitor else { return }
      let previous = self.previousPath
      self.previousPath = path
      if let previous, path.status == .satisfied, path != previous {
        self.sendEvent("defaultPathChanged")
      }
    }
    monitor.start(queue: .main)
  }

  private func stopObserving() {
    monitor?.cancel()
    monitor = nil
    previousPath = nil
  }
}
