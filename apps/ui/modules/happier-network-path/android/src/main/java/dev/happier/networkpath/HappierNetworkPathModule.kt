package dev.happier.networkpath

import android.net.ConnectivityManager
import android.net.Network
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class HappierNetworkPathModule : Module() {
  private var registration: Pair<ConnectivityManager, ConnectivityManager.NetworkCallback>? = null

  override fun definition() = ModuleDefinition {
    Name("HappierNetworkPath")
    Events("defaultPathChanged")

    OnStartObserving("defaultPathChanged") { startObserving() }
    OnStopObserving("defaultPathChanged") { stopObserving() }
    OnDestroy { stopObserving() }
  }

  @Synchronized
  private fun startObserving() {
    if (registration != null) return
    val connectivity = appContext.reactContext?.getSystemService(ConnectivityManager::class.java) ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      private var defaultNetwork = connectivity.activeNetwork

      override fun onAvailable(network: Network) {
        if (network == defaultNetwork) return
        defaultNetwork = network
        synchronized(this@HappierNetworkPathModule) {
          if (registration?.second === this) sendEvent("defaultPathChanged")
        }
      }

      override fun onLost(network: Network) {
        if (defaultNetwork == network) defaultNetwork = null
      }
    }
    connectivity.registerDefaultNetworkCallback(callback)
    registration = connectivity to callback
  }

  @Synchronized
  private fun stopObserving() {
    val (connectivity, callback) = registration ?: return
    registration = null
    connectivity.unregisterNetworkCallback(callback)
  }
}
