package dev.happier.hostedwebframe

import org.junit.Assert.assertEquals
import org.junit.Test

class HostedArtifactLoadAddressTest {
  private val origin = "https://hpa_${"a".repeat(64)}.plugins.happier.dev"
  private val query = "?happierBridgeNonce=abc123&happierInstanceId=def456&happierHostOrigin=https%3A%2F%2Fapp.happier.dev"
  private val issuedUrl = "$origin/$query"

  @Test fun initialLoadEndAcceptsTheExactIssuedAddressWithItsQuery() {
    val load = HostedArtifactLoadAddress(issuedUrl)
    assertEquals(HostedArtifactLoadEnd.ACCEPT, load.finish(issuedUrl, issuedUrl))
  }

  @Test fun initialLoadEndRejectsAChangedPathOrQuery() {
    for (url in listOf("$origin/", "$origin/$query&extra=1", "$origin/other$query")) {
      val load = HostedArtifactLoadAddress(issuedUrl)
      assertEquals(url, HostedArtifactLoadEnd.FAIL, load.finish(url, url))
    }
  }

  @Test fun initialLoadEndRejectsAnotherOriginSchemeOrPort() {
    for (url in listOf(
      "https://hpa_${"b".repeat(64)}.plugins.happier.dev/$query",
      issuedUrl.replace("https:", "http:"),
      "$origin:8443/$query"
    )) {
      val load = HostedArtifactLoadAddress(issuedUrl)
      assertEquals(url, HostedArtifactLoadEnd.FAIL, load.finish(url, url))
    }
  }

  @Test fun staleFinishDoesNotSettleTheCurrentInitialLoad() {
    val load = HostedArtifactLoadAddress(issuedUrl)
    assertEquals(HostedArtifactLoadEnd.IGNORE, load.finish("$origin/old$query", issuedUrl))
    assertEquals(HostedArtifactLoadEnd.ACCEPT, load.finish(issuedUrl, issuedUrl))
  }

  @Test fun anIssuedAddressFromAnEarlierNavigationCannotFinishTheCurrentDocument() {
    val load = HostedArtifactLoadAddress(issuedUrl)
    val redirectedUrl = "$origin/other$query"
    assertEquals(HostedArtifactLoadEnd.IGNORE, load.finish(issuedUrl, redirectedUrl))
    assertEquals(HostedArtifactLoadEnd.FAIL, load.finish(redirectedUrl, redirectedUrl))
  }

  @Test fun laterSameOriginNavigationNeedNotKeepTheInitialAddress() {
    val load = HostedArtifactLoadAddress(issuedUrl)
    assertEquals(HostedArtifactLoadEnd.ACCEPT, load.finish(issuedUrl, issuedUrl))
    val historyUrl = "$origin/history?tab=2#details"
    assertEquals(HostedArtifactLoadEnd.ACCEPT, load.finish(historyUrl, historyUrl))
  }
}
