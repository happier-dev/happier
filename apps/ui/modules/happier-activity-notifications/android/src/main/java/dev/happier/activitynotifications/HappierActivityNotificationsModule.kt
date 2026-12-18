package dev.happier.activitynotifications

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class HappierActivityNotificationsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HappierActivityNotifications")

    OnCreate {
      appContext.reactContext?.let { context ->
        ActivityPreparedContext.discardPredecessor(context)
        ActivityNotificationMainProcessHandoff.register(context)
      }
    }

    // The prepared projection is separate from Home access custody.
    Function("prepareStorage") {
      requireContext().filesDir.absolutePath
    }

    Function("prepareContext") { serializedContext: String ->
      ActivityPreparedContext.write(requireContext(), serializedContext)
    }

    Function("removeContext") { serverId: String, accountId: String?, registrationId: String? ->
      ActivityPreparedContext.remove(requireContext(), serverId, accountId, registrationId)
    }

    Function("clearContext") {
      ActivityPreparedContext.remove(requireContext())
    }

    Function("updateAndroidPreviewCredential") { serverId: String, accountId: String?, token: String? ->
      ActivityPreviewCredential.update(requireContext(), serverId, accountId, token)
    }

    Function("getCapabilities") {
      val context = requireContext()
      if (ActivityPreparedContext.load(context) == null || !ActivityNotificationConsumer.isInstalled(context)) null else mapOf(
        "v" to 1,
        "platform" to "android",
        "events" to ActivityRemoteAlert.SUPPORTED_EVENT_TYPES.toList(),
      )
    }

    OnDestroy {
      ActivityNotificationMainProcessHandoff.unregister()
    }
  }

  private fun requireContext(): Context =
    appContext.reactContext ?: throw IllegalStateException("Activity notifications require an Android context")
}
