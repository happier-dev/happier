import ActivityKit
import ExpoModulesCore
import ExpoWidgets
import Foundation

public final class HappierLiveActivityAuthorizationModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HappierLiveActivityAuthorization")

    Function("readLiveActivitySessionTarget") { (activityName: String) -> String? in
      guard #available(iOS 16.2, *) else { return nil }
      let activities = Activity<LiveActivityAttributes>.activities
      guard activities.count == 1, let activity = activities.first else { return nil }
      let state = activity.content.state
      guard state.name == activityName else { return nil }
      guard let props = state.props else { return nil }
      return (try? JSONDecoder().decode(LiveActivitySessionTarget.self, from: Data(props.utf8)))?.sessionTarget
    }

    AsyncFunction("getLiveActivityAuthorizationDiagnostics") { () -> [String: Bool] in
      if #available(iOS 16.2, *) {
        let authorizationInfo = ActivityAuthorizationInfo()
        return [
          "areActivitiesEnabled": authorizationInfo.areActivitiesEnabled,
          "frequentPushesEnabled": authorizationInfo.frequentPushesEnabled,
        ]
      }

      return [
        "areActivitiesEnabled": false,
        "frequentPushesEnabled": false,
      ]
    }
  }
}

private struct LiveActivitySessionTarget: Decodable {
  let sessionTarget: String
}
