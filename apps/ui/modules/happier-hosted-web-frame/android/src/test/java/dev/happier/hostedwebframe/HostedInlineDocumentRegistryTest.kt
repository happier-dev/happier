package dev.happier.hostedwebframe

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class HostedInlineDocumentRegistryTest {
  private val token = "hpa_" + "a".repeat(64)
  private val origin = "https://$token.plugins.happier.dev"
  private val html = "<!doctype html><main>Preview</main>"
  private val policy = "sandbox allow-scripts"

  @Before
  fun registerDocument() {
    assertTrue(HostedInlineDocumentRegistry.register(mapOf(
      "token" to token, "html" to html, "contentSecurityPolicy" to policy
    )))
  }

  @After
  fun unregisterDocument() {
    HostedInlineDocumentRegistry.unregister(token)
  }

  @Test
  fun servesRootAfterAssetLoaderStripsTheRegisteredPrefix() {
    // The AssetLoader registered at "/" dispatches the remaining path.
    assertRootResponse("")
  }

  @Test
  fun servesTheLiteralRootPath() {
    assertRootResponse("/")
  }

  @Test
  fun refusesOtherPathsIncludingDecodedHandlerPaths() {
    for (path in listOf("other", "/other", "//", "/%2f", "?replacement")) {
      HostedInlineDocumentRegistry.withResolved(token, path) { response ->
        assertTrue(path, response.status == 400 || response.status == 404)
      }
    }
    for (url in listOf(origin, "$origin//", "$origin/other", "$origin/?replacement")) {
      assertFalse(url, HostedInlineDocumentRegistry.isCurrentDocumentUrl(token, url))
    }
  }

  @Test
  fun refusesOtherOriginsEvenAtTheRoot() {
    assertTrue(HostedInlineDocumentRegistry.isCurrentDocumentUrl(token, "$origin/"))
    for (url in listOf("https://other.test/", "http://$token.plugins.happier.dev/", "$origin:444/")) {
      assertFalse(url, HostedInlineDocumentRegistry.isCurrentDocumentUrl(token, url))
    }
  }

  private fun assertRootResponse(path: String) {
    HostedInlineDocumentRegistry.withResolved(token, path) { response ->
      assertEquals(200, response.status)
      assertArrayEquals(html.toByteArray(), response.bytes)
      assertEquals(policy, response.headers["Content-Security-Policy"])
    }
  }
}
