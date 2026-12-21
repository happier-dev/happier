package dev.happier.homecertificate

import android.content.Context
import android.security.KeyChain
import android.security.KeyChainException
import android.util.AtomicFile
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileNotFoundException
import java.lang.ref.WeakReference
import java.net.URI
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONObject

class HappierHomeClientCertificateModule : Module() {
  private val worker = Executors.newSingleThreadExecutor()
  private var picker: Picker? = null // Main thread only.
  private val trials = mutableMapOf<String, Binding>() // Worker only.
  private val listeners = mutableMapOf<String, Listener>() // Worker only.

  override fun definition() = ModuleDefinition {
    Name("HappierHomeClientCertificate")
    Events("bindingChanged", "endpointClosed")

    AsyncFunction("choose") { origin: String, attempt: String, promise: Promise ->
      val activity = appContext.currentActivity
      val target = parseOrigin(origin)
      if (activity == null || target == null || picker != null) {
        promise.resolve(failure("client_certificate_unavailable"))
        return@AsyncFunction
      }
      val selection = Picker(origin, attempt, promise)
      picker = selection
      try {
        KeyChain.choosePrivateKeyAlias(
          activity,
          { alias -> activity.runOnUiThread { acceptPicker(selection, alias) } },
          arrayOf("EC", "RSA"),
          null,
          target.host.removeSurrounding("[", "]"),
          if (target.port < 0) 443 else target.port,
          null,
        )
      } catch (_: RuntimeException) {
        picker = null
        promise.resolve(failure("client_certificate_unavailable"))
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancel") { origin: String, attempt: String, promise: Promise ->
      val active = picker
      if (active?.origin == origin && active.attempt == attempt) active.cancel()
      io(promise) {
        if (trials[attempt]?.origin == origin) trials.remove(attempt)
        null
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("readBinding") { origin: String, promise: Promise ->
      io(promise) {
        val binding = loadBinding(origin) ?: return@io null
        val identity = readIdentity(requireContext(), binding.alias)
        binding.display(identity?.takeIf { it.fingerprint == binding.fingerprint }?.status ?: "unavailable")
      }
    }
    AsyncFunction("prepareBinding") { origin: String, attempt: String?, promise: Promise ->
      io(promise) {
        if (parseOrigin(origin) == null) return@io failure("client_certificate_unavailable")
        val binding = if (attempt == null) loadBinding(origin)
          ?: return@io mapOf("status" to "unbound")
        else trials[attempt]?.takeIf { it.origin == origin }
          ?: return@io failure("client_certificate_unavailable")
        val identity = readIdentity(requireContext(), binding.alias)
        if (identity == null || identity.fingerprint != binding.fingerprint) return@io failure("client_certificate_unavailable")
        when (identity.status) {
          "available" -> mapOf("status" to "ready", "bindingId" to binding.id)
          "expired" -> failure("client_certificate_expired")
          else -> failure("client_certificate_unavailable")
        }
      }
    }

    if (HomeCertificateForwarder.supportsScopedTransport) {
      AsyncFunction("startEndpoint") { origin: String, bindingId: String, promise: Promise ->
        io(promise) {
          if (parseOrigin(origin) == null) return@io failure("client_certificate_unavailable")
          val binding = loadBinding(origin)?.takeIf { it.id == bindingId }
            ?: trials.values.firstOrNull { it.origin == origin && it.id == bindingId }
            ?: return@io failure("client_certificate_unavailable")
          val context = requireContext()
          val identity = readIdentity(context, binding.alias)
          if (identity == null || identity.fingerprint != binding.fingerprint) return@io failure("client_certificate_unavailable")
          if (identity.status == "expired") return@io failure("client_certificate_expired")
          if (identity.status != "available") return@io failure("client_certificate_unavailable")
          val listener = try {
            val module = WeakReference(this@HappierHomeClientCertificateModule)
            HomeCertificateForwarder.start(context, origin, identity) { handle ->
              module.get()?.sendEvent("endpointClosed", mapOf("leaseId" to handle))
            }
          } catch (failure: ForwarderFailure) {
            return@io failure(failure.code)
          }
          listeners[listener.handle] = Listener(origin, bindingId, listener.port)
          listener.response()
        }
      }
    }

    AsyncFunction("stopEndpoint") { handle: String, promise: Promise ->
      worker.execute {
        if (HomeCertificateForwarder.stop(handle)) {
          listeners.remove(handle)
          promise.resolve(null)
        } else {
          promise.reject("client_certificate_unavailable", "Could not stop the Home certificate endpoint", null)
        }
      }
    }

    AsyncFunction("isEndpointListening") { origin: String, bindingId: String, port: Int, promise: Promise ->
      io(promise) {
        val entry = listeners.entries.firstOrNull { it.value == Listener(origin, bindingId, port) }
        entry != null && HomeCertificateForwarder.isListening(entry.key)
      }
    }

    AsyncFunction("retireUpstreamConnections") { handles: List<String>, promise: Promise ->
      worker.execute {
        var success = true
        for (handle in handles) {
          if (handle in listeners && !HomeCertificateForwarder.retireIdleConnections(handle)) success = false
        }
        if (success) promise.resolve(null)
        else promise.reject("client_certificate_unavailable", "Could not retire idle Home certificate connections", null)
      }
    }

    AsyncFunction("commitTrial") { origin: String, attempt: String, promise: Promise ->
      io(promise) {
        val binding = trials[attempt]?.takeIf { it.origin == origin }
          ?: return@io failure("client_certificate_unavailable")
        val key = readIdentity(requireContext(), binding.alias)
        if (key == null || key.fingerprint != binding.fingerprint) return@io failure("client_certificate_unavailable")
        if (key.status == "expired") return@io failure("client_certificate_expired")
        if (key.status != "available") return@io failure("client_certificate_unavailable")
        val store = readStore()
        val saved = store.optJSONObject(origin)
        if (binding.requiresUnboundOrigin && saved != null) return@io failure("client_certificate_unavailable")
        if (saved != null && saved.optString("alias") == binding.alias && saved.optString("fingerprint") == binding.fingerprint) {
          trials.remove(attempt)
          return@io mapOf("status" to "committed", "binding" to binding.display("available"), "previousBindingId" to null)
        }
        val previous = saved?.optString("id")
        store.put(origin, binding.json())
        writeStore(store)
        trials.remove(attempt)
        sendEvent("bindingChanged", mapOf("origin" to origin))
        mapOf("status" to "committed", "binding" to binding.display("available"), "previousBindingId" to previous)
      }
    }
    AsyncFunction("stageReuse") { sourceOrigin: String, sourceBindingId: String, targetOrigin: String, attempt: String, promise: Promise ->
      io(promise) {
        if (parseOrigin(sourceOrigin) == null || parseOrigin(targetOrigin) == null || sourceOrigin == targetOrigin
          || trials.containsKey(attempt) || loadBinding(targetOrigin) != null) {
          return@io failure("client_certificate_unavailable")
        }
        val source = trials.values.firstOrNull { it.origin == sourceOrigin && it.id == sourceBindingId }
          ?: loadBinding(sourceOrigin)?.takeIf { it.id == sourceBindingId }
          ?: return@io failure("client_certificate_unavailable")
        val identity = readIdentity(requireContext(), source.alias)
        if (identity == null || identity.fingerprint != source.fingerprint) return@io failure("client_certificate_unavailable")
        if (identity.status == "expired") return@io failure("client_certificate_expired")
        if (identity.status != "available") return@io failure("client_certificate_unavailable")
        val candidate = source.copy(origin = targetOrigin, id = UUID.randomUUID().toString(), requiresUnboundOrigin = true)
        trials[attempt] = candidate
        mapOf("status" to "selected", "binding" to candidate.display("available"))
      }
    }

    AsyncFunction("removeBinding") { origin: String, promise: Promise ->
      io(promise) {
        val store = readStore()
        val previous = (store.remove(origin) as? JSONObject)?.optString("id")
        if (previous != null) {
          writeStore(store)
          sendEvent("bindingChanged", mapOf("origin" to origin))
        }
        // The association is app owned. The KeyChain entry belongs to Android.
        mapOf("status" to "removed", "previousBindingId" to previous)
      }
    }
    OnDestroy {
      worker.execute {
        listeners.keys.forEach { HomeCertificateForwarder.stop(it) }
        listeners.clear()
        trials.clear()
      }
      worker.shutdown()
    }
  }

  private fun acceptPicker(selection: Picker, alias: String?) {
    if (picker !== selection) return
    picker = null
    if (selection.cancelled) return
    if (alias == null) {
      selection.promise.resolve(mapOf("status" to "cancelled"))
      return
    }
    io(selection.promise) {
      val identity = readIdentity(requireContext(), alias) ?: return@io failure("client_certificate_unavailable")
      if (identity.status == "expired") return@io failure("client_certificate_expired")
      if (identity.status != "available") return@io failure("client_certificate_unavailable")
      val binding = Binding(
        selection.origin, UUID.randomUUID().toString(), alias, identity.fingerprint,
        identity.chain.first().subjectX500Principal.name, identity.chain.first().issuerX500Principal.name,
        identity.chain.first().notAfter.time,
      )
      trials[selection.attempt] = binding
      mapOf("status" to "selected", "binding" to binding.display("available"))
    }
  }

  private fun io(promise: Promise, run: () -> Any?) {
    worker.execute {
      try {
        promise.resolve(run())
      } catch (_: Exception) {
        promise.resolve(failure("client_certificate_unavailable"))
      }
    }
  }

  private fun requireContext(): Context = checkNotNull(appContext.reactContext).applicationContext
  private fun file(): AtomicFile = AtomicFile(File(requireContext().noBackupFilesDir, "home-client-certificate-bindings.json"))

  private fun readStore(): JSONObject = try {
    JSONObject(file().readFully().toString(Charsets.UTF_8))
  } catch (_: FileNotFoundException) {
    JSONObject()
  }

  private fun writeStore(value: JSONObject) {
    val file = file()
    val stream = file.startWrite()
    try {
      stream.write(value.toString().toByteArray(Charsets.UTF_8))
      file.finishWrite(stream)
    } catch (error: Exception) {
      file.failWrite(stream)
      throw error
    }
  }

  private fun loadBinding(origin: String): Binding? {
    if (parseOrigin(origin) == null) return null
    val binding = readStore().optJSONObject(origin) ?: return null
    return Binding(
      origin, binding.getString("id"), binding.getString("alias"), binding.getString("fingerprint"),
      binding.getString("label"), binding.getString("issuer"), binding.getLong("expiresAt"),
    )
  }

  private data class Listener(val origin: String, val bindingId: String, val port: Int)

  private class Picker(val origin: String, val attempt: String, val promise: Promise) {
    var cancelled = false
      private set

    fun cancel() {
      if (cancelled) return
      cancelled = true
      promise.resolve(mapOf("status" to "cancelled"))
    }
  }

  private data class Binding(
    val origin: String, val id: String, val alias: String, val fingerprint: String, val label: String,
    val issuer: String, val expiresAt: Long, val requiresUnboundOrigin: Boolean = false,
  ) {
    fun json() = JSONObject().put("id", id).put("alias", alias).put("fingerprint", fingerprint)
      .put("label", label).put("issuer", issuer).put("expiresAt", expiresAt)

    fun display(status: String) = mapOf(
      "status" to status, "label" to label, "issuer" to issuer, "expiresAt" to expiresAt,
      "managed" to false, "locked" to false,
    )
  }
}

internal data class KeyChainIdentity(val key: PrivateKey, val chain: Array<X509Certificate>, val fingerprint: String) {
  val status: String
    get() = when {
      chain.first().notAfter.time <= System.currentTimeMillis() -> "expired"
      chain.first().notBefore.time > System.currentTimeMillis() -> "unavailable"
      else -> "available"
    }
}

private fun readIdentity(context: Context, alias: String): KeyChainIdentity? = try {
  val key = KeyChain.getPrivateKey(context, alias)
  val chain = KeyChain.getCertificateChain(context, alias)
  if (key == null || chain.isNullOrEmpty()) null else {
    val digest = MessageDigest.getInstance("SHA-256").digest(chain.first().encoded)
    val fingerprint = android.util.Base64.encodeToString(digest, android.util.Base64.NO_WRAP)
    KeyChainIdentity(key, chain, fingerprint)
  }
} catch (_: KeyChainException) {
  null
} catch (_: InterruptedException) {
  Thread.currentThread().interrupt()
  null
}

private fun parseOrigin(origin: String): URI? = runCatching { URI(origin) }.getOrNull()?.takeIf {
  it.scheme == "https" && it.host != null && it.rawUserInfo == null && it.rawPath.isNullOrEmpty()
    && it.rawQuery == null && it.rawFragment == null && it.port in -1..65535
}

private fun failure(code: String) = mapOf("status" to "failed", "code" to code)
