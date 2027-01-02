package dev.happier.hostedwebframe

internal enum class HostedArtifactLoadEnd { ACCEPT, IGNORE, FAIL }

/** Initial readiness belongs to the address issued for this WebView. */
internal class HostedArtifactLoadAddress(private val initialUrl: String) {
  private var initialLoadPending = true

  // The caller has already checked the view, registered token and both origins.
  fun finish(callbackUrl: String, currentUrl: String): HostedArtifactLoadEnd {
    if (!initialLoadPending) return HostedArtifactLoadEnd.ACCEPT
    // A finish from an earlier navigation can't settle the current load.
    if (callbackUrl != currentUrl) return HostedArtifactLoadEnd.IGNORE
    if (callbackUrl != initialUrl) return HostedArtifactLoadEnd.FAIL
    initialLoadPending = false
    return HostedArtifactLoadEnd.ACCEPT
  }
}
