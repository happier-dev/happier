package dev.happier.homecertificate

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class ManagedKeyChainBindingsTest {
  private val origin = "https://home.example.test"
  private val alternate = "https://home.example.test:8443"
  private val changes = mutableListOf<Pair<String, String?>>()
  private val watchChanges = mutableListOf<Boolean>()
  private val bindings = ManagedKeyChainBindings(
    changed = { changedOrigin, retiredId, _ -> changes.add(changedOrigin to retiredId) },
    watchGrants = {
      watchChanges.add(true)
      val stop: () -> Unit = { watchChanges.add(false) }
      stop
    },
  )
  private val homeScope = ManagedKeyChainBindings.Scope(origin, "home")
  private val alternateScope = ManagedKeyChainBindings.Scope(alternate, "home")
  private val reference = "work-profile-identity"

  @Test
  fun onlyAdmittedManagedGrantUseObservesKeyChainChangesUntilPolicyClears() {
    assertEquals(emptyList<Boolean>(), watchChanges)
    bindings.clear()
    assertEquals(emptyList<Boolean>(), watchChanges)

    bindings.observeGrantChanges()
    bindings.observe(homeScope, reference, null, "client_certificate_unavailable", grantAbsent = true)
    bindings.observeGrantChanges()
    assertEquals(listOf(true), watchChanges)
    assertEquals(mapOf(homeScope to reference), bindings.references(null))

    bindings.clear()
    bindings.clear()
    assertEquals(listOf(true, false), watchChanges)
    assertEquals(emptyMap<ManagedKeyChainBindings.Scope, String>(), bindings.references(null))

    bindings.observeGrantChanges()
    bindings.observe(alternateScope, reference, "first", null)
    assertEquals(listOf(true, false, true), watchChanges)
  }

  @Test
  fun clearingManagedPolicyPreservesGrantObservationForAnOpenPersonalListener() {
    bindings.observeGrantChanges()
    val managed = bindings.observe(homeScope, reference, "first", null).id

    bindings.clear(keepWatchingGrants = true)
    assertEquals(listOf(origin to managed), changes)
    assertEquals(listOf(true), watchChanges)
    assertEquals(emptyMap<ManagedKeyChainBindings.Scope, String>(), bindings.references(null))

    bindings.stopObservingGrantChangesIfUnused(hasListeners = true)
    assertEquals(listOf(true), watchChanges)
    bindings.stopObservingGrantChangesIfUnused(hasListeners = false)
    assertEquals(listOf(true, false), watchChanges)
  }

  @Test
  fun revocationAndSameAliasRenewalRetireOnlyThePreviouslyAdmittedEndpoint() {
    val old = bindings.observe(homeScope, reference, "first", null).id
    val other = bindings.observe(alternateScope, reference, "first", null).id
    assertNotNull(old)
    assertNotNull(other)
    assertNull(bindings.find(alternate, checkNotNull(old)))
    assertEquals(old, bindings.observe(homeScope, reference, "first", null).id)
    assertEquals(emptyList<Pair<String, String?>>(), changes)

    val renewed = bindings.observe(homeScope, reference, "renewed", null).id
    assertNotNull(renewed)
    assertNotEquals(old, renewed)
    assertNull(bindings.find(origin, old))
    assertEquals(other, bindings.find(alternate, checkNotNull(other))?.second?.id)
    assertEquals(listOf(origin to old), changes)

    val withdrawn = bindings.observe(homeScope, reference, null, "client_certificate_unavailable", grantAbsent = true)
    assertEquals("client_certificate_revoked", withdrawn.failure)
    assertNull(withdrawn.id)
    assertNull(bindings.find(origin, checkNotNull(renewed)))
    assertEquals(listOf(origin to old, origin to renewed), changes)
  }

  @Test
  fun homeAndAccountServiceAtTheSameOriginKeepTheirOwnGrants() {
    val directoryScope = ManagedKeyChainBindings.Scope(origin, "accountService")
    val home = checkNotNull(bindings.observe(homeScope, reference, "home", null).id)
    val account = checkNotNull(bindings.observe(directoryScope, "directory-identity", "account", null).id)
    assertNotEquals(home, account)
    assertEquals(homeScope, bindings.find(origin, home)?.first)
    assertEquals(directoryScope, bindings.find(origin, account)?.first)
    assertEquals(emptyList<Pair<String, String?>>(), changes)
  }

  @Test
  fun personalOverrideWithdrawsTheOldHomeAdmissionAndReadmitsWithAFreshId() {
    val serviceScope = ManagedKeyChainBindings.Scope(origin, "accountService")
    val previous = checkNotNull(bindings.observe(homeScope, reference, "home", null).id)
    val service = checkNotNull(bindings.observe(serviceScope, "directory-identity", "service", null).id)
    val other = checkNotNull(bindings.observe(alternateScope, reference, "home", null).id)

    assertEquals(previous, bindings.takeBindingId(homeScope))
    assertNull(bindings.find(origin, previous))
    val readmitted = bindings.observe(homeScope, reference, "home", null).id
    assertNotNull(readmitted)
    assertNotEquals(previous, readmitted)
    assertEquals(serviceScope, bindings.find(origin, service)?.first)
    assertEquals(alternateScope, bindings.find(alternate, other)?.first)
  }

  @Test
  fun inaccessibleFirstGrantAndLockedGrantStayDistinctAndCanRecover() {
    assertEquals("client_certificate_unavailable",
      bindings.observe(homeScope, reference, null, "client_certificate_unavailable", grantAbsent = true).failure)
    assertEquals("client_certificate_locked",
      bindings.observe(homeScope, reference, null, "client_certificate_locked").failure)
    assertNotNull(bindings.observe(homeScope, reference, "first", null).id)
    assertEquals(listOf(origin to null, origin to null), changes)
  }
}
