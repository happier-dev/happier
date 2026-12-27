package dev.happier.homecertificate

import java.util.UUID

/** In-process admission state. Android owns the grants and all key material. */
internal class ManagedKeyChainBindings(
  private val changed: (origin: String, retiredId: String?, managedHomeGrantAvailable: Boolean) -> Unit,
  private val watchGrants: () -> (() -> Unit),
) {
  data class Scope(val origin: String, val purpose: String)

  data class Binding(
    val reference: String,
    val id: String?,
    val fingerprint: String?,
    val failure: String?,
    val hadGrant: Boolean,
  )

  private val bindings = mutableMapOf<Scope, Binding>()
  private var stopWatchingGrants: (() -> Unit)? = null

  fun observeGrantChanges() {
    if (stopWatchingGrants == null) stopWatchingGrants = watchGrants()
  }

  fun takeBindingId(scope: Scope): String? = bindings.remove(scope)?.id

  fun find(origin: String, id: String): Pair<Scope, Binding>? =
    bindings.entries.firstOrNull { (scope, binding) -> scope.origin == origin && binding.id == id }?.toPair()

  fun references(reference: String?): Map<Scope, String> =
    bindings.filterValues { reference == null || it.reference == reference }.mapValues { (_, binding) -> binding.reference }

  fun observe(
    scope: Scope,
    reference: String,
    fingerprint: String?,
    failure: String?,
    grantAbsent: Boolean = false,
  ): Binding {
    val previous = bindings[scope]
    val sameGrant = previous?.takeIf { it.reference == reference }
    val hadGrant = fingerprint != null || sameGrant?.hadGrant == true || failure == "client_certificate_revoked"
    val observation = if (failure == "client_certificate_unavailable" && grantAbsent && hadGrant) {
      "client_certificate_revoked"
    } else {
      failure
    }
    val id = if (observation == null && fingerprint != null) {
      sameGrant?.takeIf { it.fingerprint == fingerprint }?.id ?: UUID.randomUUID().toString()
    } else {
      null
    }
    val binding = Binding(reference, id, fingerprint, observation, hadGrant)
    if (previous != binding) {
      bindings[scope] = binding
      if (previous != null) {
        val recoveredHome = scope.purpose == "home" && sameGrant != null && sameGrant.id == null && id != null
        changed(scope.origin, previous.id?.takeUnless { it == id }, recoveredHome)
      }
    }
    return binding
  }

  fun stopObservingGrantChanges() {
    val stop = stopWatchingGrants
    stopWatchingGrants = null
    stop?.invoke()
  }

  fun stopObservingGrantChangesIfUnused(hasListeners: Boolean) {
    if (bindings.isEmpty() && !hasListeners) stopObservingGrantChanges()
  }

  fun clear(keepWatchingGrants: Boolean = false) {
    if (!keepWatchingGrants) stopObservingGrantChanges()
    val retired = bindings.toMap()
    bindings.clear()
    retired.forEach { (scope, binding) -> changed(scope.origin, binding.id, false) }
  }
}
