package dev.happier.homecertificate

import com.facebook.react.modules.network.OkHttpClientProvider
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import okhttp3.HttpUrl.Companion.toHttpUrl

internal object AndroidHomeCertificateTransport {
  private val active = ConcurrentHashMap<String, HomeCertificateDirectClient>()

  // An older prebuilt React Android artifact does not expose scoped network entry points.
  val supportsScopedTransport: Boolean by lazy {
    try {
      OkHttpClientProvider.setHomeCertificateDirectResolver { token -> active[token] }
      true
    } catch (_: LinkageError) {
      false
    }
  }

  class Handle(
    val id: String,
    val port: Int,
    private val capability: String,
    private val client: HomeCertificateDirectClient,
  ) {
    fun response() = mapOf("handle" to id, "port" to port, "capability" to capability, "direct" to true)

    fun isAvailable(): Boolean = client.canIssue()

    fun stop() {
      active.remove(capability)?.stop()
    }

    fun retireIdleConnections() = client.retireIdleConnections()
  }

  fun start(origin: String, identity: KeyChainIdentity): Handle {
    val endpoint = origin.toHttpUrl()
    val client = HomeCertificateDirectClient(endpoint, identity)
    val capability = UUID.randomUUID().toString()
    active[capability] = client
    return Handle(UUID.randomUUID().toString(), endpoint.port, capability, client)
  }
}
