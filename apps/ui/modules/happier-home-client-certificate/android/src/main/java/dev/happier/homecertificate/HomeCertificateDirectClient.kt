package dev.happier.homecertificate

import com.facebook.react.modules.network.OkHttpClientProvider
import java.io.IOException
import java.net.Socket
import java.security.KeyStore
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509ExtendedKeyManager
import javax.net.ssl.X509TrustManager
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.ConnectionSpec
import okhttp3.CookieJar
import okhttp3.Dispatcher
import okhttp3.EventListener
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/** One Android HTTPS origin and KeyChain identity, shared across the three native transports. */
internal class HomeCertificateDirectClient(
  private val origin: HttpUrl,
  private val identity: KeyChainIdentity,
) : OkHttpClientProvider.HomeCertificateDirectRoute {
  @Volatile private var open = true
  private val calls = mutableSetOf<Call>()
  private val sockets = mutableSetOf<WebSocket>()
  private val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
    init(null as KeyStore?)
  }.trustManagers.filterIsInstance<X509TrustManager>().single()
  private val tls = SSLContext.getInstance("TLS").apply {
    init(arrayOf(SelectedIdentity(identity) { open && identity.status == "available" }), arrayOf(trust), null)
  }
  private val pool = ConnectionPool()
  private val dispatcher = Dispatcher()

  private val callLifecycle = object : EventListener() {
    override fun callStart(call: Call) {
      // A call can start after configure() and race with retirement.
      val admitted = synchronized(this@HomeCertificateDirectClient) { canIssue() && calls.add(call) }
      if (!admitted) call.cancel()
    }

    override fun callEnd(call: Call) = forgetCall(call)

    override fun callFailed(call: Call, ioe: IOException) = forgetCall(call)
  }

  @Synchronized private fun forgetCall(call: Call) {
    calls.remove(call)
  }

  private fun ownsDestination(url: HttpUrl): Boolean =
    url.scheme == "https" && url.host == origin.host && url.port == origin.port &&
      url.encodedUsername.isEmpty() && url.encodedPassword.isEmpty() && url.fragment == null

  override fun configure(builder: OkHttpClient.Builder, url: HttpUrl) {
    if (!ownsDestination(url) || !canIssue()) throw IOException("Home certificate is unavailable")
    // Preserve the caller's platform proxy policy and server hostname verification.
    builder.sslSocketFactory(tls.socketFactory, trust)
      .connectionSpecs(listOf(ConnectionSpec.RESTRICTED_TLS))
      .connectionPool(pool)
      .dispatcher(dispatcher)
      .eventListener(callLifecycle)
      .followRedirects(false)
      .followSslRedirects(false)
      .cookieJar(CookieJar.NO_COOKIES)
      .cache(null)
      .addInterceptor { chain ->
        val request = chain.request()
        if (!canIssue() || !ownsDestination(request.url)) throw IOException("Home certificate is unavailable")
        chain.proceed(request).newBuilder().removeHeader("Set-Cookie").build()
      }
  }

  override fun canIssue(): Boolean = open && identity.status == "available"

  @Synchronized override fun openSocket(
    client: OkHttpClient,
    request: Request,
    listener: WebSocketListener,
  ) {
    if (!canIssue() || !ownsDestination(request.url)) throw IOException("Home certificate is unavailable")
    // OkHttp WebSocket handshakes do not call the HTTP EventListener.
    sockets.add(client.newWebSocket(request, listener))
  }

  @Synchronized override fun closed(socket: WebSocket) {
    sockets.remove(socket)
  }

  fun retireIdleConnections() {
    pool.evictAll()
  }

  fun stop() {
    val (inFlight, upgradingOrUpgraded) = synchronized(this) {
      open = false
      val pending = calls.toList() to sockets.toList()
      calls.clear()
      sockets.clear()
      pending
    }
    inFlight.forEach { it.cancel() }
    upgradingOrUpgraded.forEach { it.cancel() }
    pool.evictAll()
  }
}

private class SelectedIdentity(
  private val identity: KeyChainIdentity,
  private val available: () -> Boolean,
) : X509ExtendedKeyManager() {
  private val alias = "home-client"

  override fun getClientAliases(keyType: String, issuers: Array<out Principal>?): Array<String>? =
    if (canPresent(keyType, issuers)) arrayOf(alias) else null

  override fun chooseClientAlias(
    keyTypes: Array<out String>, issuers: Array<out Principal>?, socket: Socket?,
  ): String? = keyTypes.firstOrNull { canPresent(it, issuers) }?.let { alias }

  override fun chooseEngineClientAlias(
    keyTypes: Array<out String>, issuers: Array<out Principal>?, engine: SSLEngine?,
  ): String? = chooseClientAlias(keyTypes, issuers, null)

  override fun getCertificateChain(alias: String): Array<X509Certificate>? =
    identity.chain.clone().takeIf { alias == this.alias }

  override fun getPrivateKey(alias: String): PrivateKey? = identity.key.takeIf { alias == this.alias && available() }

  override fun getServerAliases(keyType: String, issuers: Array<out Principal>?): Array<String>? = null

  override fun chooseServerAlias(keyType: String, issuers: Array<out Principal>?, socket: Socket?): String? = null

  private fun canPresent(keyType: String, issuers: Array<out Principal>?): Boolean =
    available() && keyType.substringBefore('_').equals(identity.chain.first().publicKey.algorithm, ignoreCase = true) &&
      (issuers.isNullOrEmpty() || identity.chain.any { it.issuerX500Principal in issuers })
}
