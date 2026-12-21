package dev.happier.homecertificate

import android.content.Context
import org.json.JSONObject

internal object HomeCertificateForwarder {
  private val loaded by lazy { runCatching { System.loadLibrary("happier_iroh_native") }.isSuccess }

  // The React Android artifact can predate our source build. Only its patched
  // networking clients can receive a local admission capability.
  val supportsScopedTransport: Boolean by lazy {
    try {
      val provider = Class.forName(
        "com.facebook.react.modules.network.OkHttpClientProvider",
        false,
        HomeCertificateForwarder::class.java.classLoader,
      )
      provider.declaredMethods.any { it.name == "configureHomeCertificateLoopback" }
    } catch (_: ClassNotFoundException) {
      false
    }
  }

  data class Handle(val handle: String, val port: Int, val capability: String) {
    fun response() = mapOf("handle" to handle, "port" to port, "capability" to capability)
  }

  fun start(
    context: Context,
    origin: String,
    identity: KeyChainIdentity,
    onClosed: (String) -> Unit,
  ): Handle {
    if (!supportsScopedTransport) throw ForwarderFailure("client_certificate_unsupported")
    if (!loaded || !initializeNative(context)) throw ForwarderFailure("client_certificate_unavailable")
    val signer = HomeCertificateSigner(identity.key, identity.chain.first().publicKey, onClosed)
    val schemes = signer.schemes()
    if (schemes.isEmpty() && signer.requiresUserAuthentication) throw ForwarderFailure("client_certificate_locked")
    val raw = startNative(
      origin, identity.chain.map { it.encoded }.toTypedArray(), schemes, identity.chain.first().notAfter.time, signer,
    ) ?: throw ForwarderFailure("client_certificate_unavailable")
    val result = JSONObject(raw)
    if (result.optString("status") == "failed") throw ForwarderFailure(result.getString("code"))
    return Handle(result.getString("handle"), result.getInt("port"), result.getString("capability"))
  }

  fun stop(handle: String): Boolean = loaded && stopNative(handle)
  fun isListening(handle: String): Boolean = loaded && isListeningNative(handle)
  fun retireIdleConnections(handle: String): Boolean = loaded && retireIdleConnectionsNative(handle)

  @JvmStatic private external fun initializeNative(context: Context): Boolean
  @JvmStatic private external fun startNative(
    origin: String, chain: Array<ByteArray>, schemes: IntArray, expiresAtMs: Long, signer: HomeCertificateSigner,
  ): String?
  @JvmStatic private external fun stopNative(handle: String): Boolean
  @JvmStatic private external fun isListeningNative(handle: String): Boolean
  @JvmStatic private external fun retireIdleConnectionsNative(handle: String): Boolean
}

internal class ForwarderFailure(val code: String) : Exception()
