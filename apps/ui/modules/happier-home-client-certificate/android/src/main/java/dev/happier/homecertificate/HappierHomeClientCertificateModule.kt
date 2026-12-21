package dev.happier.homecertificate

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.RestrictionsManager
import android.os.Build
import android.os.UserManager
import android.security.KeyChain
import android.security.KeyChainException
import android.security.keystore.UserNotAuthenticatedException
import android.util.AtomicFile
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileNotFoundException
import java.lang.ref.WeakReference
import java.net.URI
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import org.json.JSONObject

class HappierHomeClientCertificateModule : Module() {
  private val worker = Executors.newSingleThreadExecutor()
  private var picker: Picker? = null // Main thread only.
  private val trials = mutableMapOf<String, Binding>() // Worker only.
  private val listeners = mutableMapOf<String, Listener>() // Worker only.
  private var managedPolicy: Result<String?>? = null // Worker only.
  private var managedPolicyReceiverContext: Context? = null // Worker only.
  private val managedBindings = ManagedKeyChainBindings(::retireManagedBinding, ::watchManagedGrants)
  private val managedPolicyReceiver = managedBroadcastReceiver { context, _ ->
    if (managedPolicyReceiverContext != null) refreshManagedPolicy(context)
  }

  override fun definition() = ModuleDefinition {
    Name("HappierHomeClientCertificate")
    Events("bindingChanged", "endpointClosed", "managedOrganizationPolicyChanged")

    AsyncFunction("readManagedOrganizationPolicy") { promise: Promise ->
      worker.execute {
        try {
          if (managedPolicyReceiverContext == null) {
            val context = requireContext()
            registerManagedReceiver(context, managedPolicyReceiver, IntentFilter(Intent.ACTION_APPLICATION_RESTRICTIONS_CHANGED))
            managedPolicyReceiverContext = context
            refreshManagedPolicy(context, publish = false)
          }
          promise.resolve(managedPolicy?.getOrThrow())
        } catch (_: RuntimeException) {
          promise.reject("client_certificate_unavailable", "Could not read the Android managed configuration", null)
        }
      }
    }

    AsyncFunction("readManagedBinding") {
        origin: String, reference: String, locked: Boolean, policy: String, purpose: String, promise: Promise ->
      io(promise) {
        val scope = managedScope(origin, policy, purpose) ?: return@io failure("client_certificate_unavailable")
        val (binding, identity) = observeManagedGrant(requireContext(), scope, reference)
        if (identity == null) return@io failure(binding.failure ?: "client_certificate_unavailable")
        val certificate = identity.chain.first()
        mapOf(
          "status" to identity.status,
          "label" to certificate.subjectX500Principal.name,
          "issuer" to certificate.issuerX500Principal.name,
          "expiresAt" to certificate.notAfter.time,
          "managed" to true,
          "locked" to locked,
        )
      }
    }
    AsyncFunction("prepareManagedBinding") {
        origin: String, reference: String, _: Boolean, policy: String, purpose: String, promise: Promise ->
      io(promise) {
        val scope = managedScope(origin, policy, purpose) ?: return@io failure("client_certificate_unavailable")
        val (binding) = observeManagedGrant(requireContext(), scope, reference)
        if (binding.id == null) return@io failure(binding.failure ?: "client_certificate_unavailable")
        mapOf("status" to "ready", "bindingId" to binding.id)
      }
    }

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
          val context = requireContext()
          val managed = managedBindings.find(origin, bindingId)
          val identity = if (managed != null) {
            val (scope, selected) = managed
            val (current, grant) = observeManagedGrant(context, scope, selected.reference)
            if (grant == null || current.id != bindingId) {
              return@io failure(current.failure ?: "client_certificate_unavailable")
            }
            grant
          } else {
            val binding = loadBinding(origin)?.takeIf { it.id == bindingId }
              ?: trials.values.firstOrNull { it.origin == origin && it.id == bindingId }
              ?: return@io failure("client_certificate_unavailable")
            readIdentity(context, binding.alias)?.takeIf { it.fingerprint == binding.fingerprint }
              ?: return@io failure("client_certificate_unavailable")
          }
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
        managedBindings.stopObservingGrantChanges()
        managedPolicyReceiverContext?.unregisterReceiver(managedPolicyReceiver)
        managedPolicyReceiverContext = null
        listeners.keys.forEach { HomeCertificateForwarder.stop(it) }
        listeners.clear()
        trials.clear()
      }
      worker.shutdown()
    }
  }

  private fun managedBroadcastReceiver(receive: (Context, Intent) -> Unit) = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      try {
        worker.execute { receive(context, intent) }
      } catch (_: RejectedExecutionException) {
        // The Expo module can be destroyed with a system broadcast already queued.
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun registerManagedReceiver(context: Context, receiver: BroadcastReceiver, filter: IntentFilter) {
    // Framework-protected broadcasts include KeyChain events from a privileged package.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
    } else {
      context.registerReceiver(receiver, filter)
    }
  }

  @Suppress("DEPRECATION")
  private fun watchManagedGrants(): () -> Unit {
    val context = requireContext()
    var active = true // Worker only. Ignore broadcasts already queued when the policy changes.
    val receiver = managedBroadcastReceiver { broadcastContext, intent ->
      if (!active) return@managedBroadcastReceiver
      when (intent.action) {
        KeyChain.ACTION_KEY_ACCESS_CHANGED -> {
          val alias = intent.getStringExtra(KeyChain.EXTRA_KEY_ALIAS)
          val revoked = alias != null && !intent.getBooleanExtra(KeyChain.EXTRA_KEY_ACCESSIBLE, true)
          refreshManagedGrants(broadcastContext, alias, revoked)
        }
        KeyChain.ACTION_KEYCHAIN_CHANGED, KeyChain.ACTION_STORAGE_CHANGED,
        Intent.ACTION_USER_PRESENT, Intent.ACTION_USER_UNLOCKED -> refreshManagedGrants(broadcastContext, null)
      }
    }
    val filter = IntentFilter(Intent.ACTION_USER_PRESENT).apply {
      addAction(Intent.ACTION_USER_UNLOCKED)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        addAction(KeyChain.ACTION_KEY_ACCESS_CHANGED)
        addAction(KeyChain.ACTION_KEYCHAIN_CHANGED)
      } else {
        addAction(KeyChain.ACTION_STORAGE_CHANGED)
      }
    }
    registerManagedReceiver(context, receiver, filter)
    return {
      active = false
      context.unregisterReceiver(receiver)
    }
  }

  private fun refreshManagedPolicy(context: Context, publish: Boolean = true) {
    val next: Result<String?> = try {
      val restrictions = context.getSystemService(RestrictionsManager::class.java)?.applicationRestrictions
      val raw = restrictions?.getString("organizationPolicyJson")
      if (raw == null && (restrictions?.containsKey("organizationPolicyJson") == true
          || restrictions?.getBoolean(UserManager.KEY_RESTRICTIONS_PENDING) == true)) {
        Result.failure(IllegalStateException("Android managed configuration unavailable"))
      } else {
        Result.success(raw)
      }
    } catch (error: RuntimeException) {
      Result.failure(error)
    }
    val previous = managedPolicy
    if (previous != null && previous.isSuccess == next.isSuccess && previous.getOrNull() == next.getOrNull()) return
    managedPolicy = next
    managedBindings.clear()
    if (publish) sendEvent("managedOrganizationPolicyChanged", emptyMap<String, Any>())
  }

  // The shared strict V4 reader maps the grant to the selected origin. Bind its
  // result to the same snapshot so an obsolete selection cannot start a listener.
  private fun managedScope(origin: String, policy: String, purpose: String): ManagedKeyChainBindings.Scope? =
    if (parseOrigin(origin) != null && managedPolicy?.getOrNull() == policy
      && (purpose == "home" || purpose == "accountService")) {
      ManagedKeyChainBindings.Scope(origin, purpose)
    } else {
      null
    }

  private fun refreshManagedGrants(context: Context, reference: String?, revoked: Boolean = false) {
    val grants = mutableMapOf<String, ManagedKeyChainAccess>()
    managedBindings.references(reference).forEach { (scope, alias) ->
      val access = grants.getOrPut(alias) { readManagedKeyChainGrant(context, alias) }
      observeManagedGrant(scope, alias, access, revoked)
    }
  }

  private fun observeManagedGrant(
    context: Context,
    scope: ManagedKeyChainBindings.Scope,
    reference: String,
  ): Pair<ManagedKeyChainBindings.Binding, KeyChainIdentity?> {
    // Watch before the first read so a grant or unlock arriving during that read can be recovered.
    managedBindings.observeGrantChanges()
    return observeManagedGrant(scope, reference, readManagedKeyChainGrant(context, reference))
  }

  private fun observeManagedGrant(
    scope: ManagedKeyChainBindings.Scope,
    reference: String,
    access: ManagedKeyChainAccess,
    revoked: Boolean = false,
  ): Pair<ManagedKeyChainBindings.Binding, KeyChainIdentity?> {
    val failure = if (revoked && access.identity == null) "client_certificate_revoked" else access.failure
    val observed = managedBindings.observe(scope, reference, access.identity?.fingerprint, failure, access.absent)
    return observed to access.identity
  }

  private fun retireManagedBinding(origin: String, bindingId: String?) {
    if (bindingId != null) {
      val retiredHandles = listeners.filterValues { it.origin == origin && it.bindingId == bindingId }.keys
      for (handle in retiredHandles) {
        if (HomeCertificateForwarder.stop(handle)) {
          listeners.remove(handle)
        } else {
          Log.w("HappierHomeCertificate", "Could not stop the managed certificate endpoint")
        }
        sendEvent("endpointClosed", mapOf("leaseId" to handle))
      }
    }
    sendEvent("bindingChanged", mapOf("origin" to origin))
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

private fun readGrantedIdentity(context: Context, alias: String): KeyChainIdentity? {
  val key = KeyChain.getPrivateKey(context, alias)
    ?: return null
  val chain = KeyChain.getCertificateChain(context, alias)
  if (chain.isNullOrEmpty()) return null
  val digest = MessageDigest.getInstance("SHA-256").digest(chain.first().encoded)
  val fingerprint = android.util.Base64.encodeToString(digest, android.util.Base64.NO_WRAP)
  return KeyChainIdentity(key, chain, fingerprint)
}

private fun readIdentity(context: Context, alias: String): KeyChainIdentity? = try {
  readGrantedIdentity(context, alias)
} catch (_: KeyChainException) {
  null
} catch (_: InterruptedException) {
  Thread.currentThread().interrupt()
  null
}

private data class ManagedKeyChainAccess(
  val identity: KeyChainIdentity? = null,
  val failure: String? = null,
  val absent: Boolean = false,
)

private fun readManagedKeyChainGrant(context: Context, alias: String): ManagedKeyChainAccess {
  val unavailable = ManagedKeyChainAccess(failure = "client_certificate_unavailable")
  val locked = ManagedKeyChainAccess(failure = "client_certificate_locked")
  if (context.getSystemService(UserManager::class.java)?.isUserUnlocked == false) return locked
  val identity = try {
    readGrantedIdentity(context, alias)
  } catch (error: KeyChainException) {
    if (error.cause is UserNotAuthenticatedException) return locked
    if (context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true) return locked
    return unavailable.copy(absent = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && error.cause is IllegalStateException)
  } catch (_: InterruptedException) {
    Thread.currentThread().interrupt()
    return unavailable
  } catch (_: GeneralSecurityException) {
    return unavailable
  } catch (_: SecurityException) {
    return unavailable
  }
  if (identity == null) {
    if (context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true) return locked
    return unavailable.copy(absent = true)
  }
  return when (identity.status) {
    "available" -> ManagedKeyChainAccess(identity)
    "expired" -> ManagedKeyChainAccess(identity, "client_certificate_expired")
    else -> unavailable.copy(identity = identity)
  }
}

private fun parseOrigin(origin: String): URI? = runCatching { URI(origin) }.getOrNull()?.takeIf {
  it.scheme == "https" && it.host != null && it.rawUserInfo == null && it.rawPath.isNullOrEmpty()
    && it.rawQuery == null && it.rawFragment == null && it.port in -1..65535
}

private fun failure(code: String) = mapOf("status" to "failed", "code" to code)
