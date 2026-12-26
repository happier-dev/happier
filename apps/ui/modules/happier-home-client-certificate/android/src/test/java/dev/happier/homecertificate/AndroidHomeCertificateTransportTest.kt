package dev.happier.homecertificate

import com.facebook.react.modules.network.OkHttpClientProvider
import java.io.IOException
import java.net.InetAddress
import java.net.Socket
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit.SECONDS
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AndroidHomeCertificateTransportTest {
  @get:Rule val temporaryFolder = TemporaryFolder()

  @Test fun retirementDrainsAnAdmittedBodyAndTerminatesTheScopedSocket() {
    val (keys, password) = loopbackKeys()
    witnessRetirement(keys, password)
  }

  @Test fun anUnsupportedSigningKeyIsDistinguishableFromAUsableKey() {
    val (keys, password) = loopbackKeys()
    val identity = loopbackIdentity(keys, password)
    val unsupported = identity.copy(key = object : PrivateKey {
      override fun getAlgorithm() = "EC"
      override fun getFormat(): String? = null
      override fun getEncoded(): ByteArray? = null
    })
    assertEquals(null, identity.signingFailure())
    assertEquals("client_certificate_unsupported", unsupported.signingFailure())
  }

  @Test fun anUnprobedSigningKeyIsLeftToPlatformTls() {
    val (keys, password) = loopbackKeys("Ed25519")
    assertEquals(null, loopbackIdentity(keys, password).signingFailure())
  }

  private fun loopbackKeys(keyAlgorithm: String = "EC"): Pair<KeyStore, CharArray> {
    val password = "fixture-only"
    val keyStoreFile = temporaryFolder.root.resolve("loopback.p12")
    val keytool = ProcessBuilder(
      "${System.getProperty("java.home")}/bin/keytool",
      "-genkeypair", "-alias", "loopback", "-keyalg", keyAlgorithm, "-dname", "CN=localhost",
      "-ext", "SAN=ip:127.0.0.1", "-storetype", "PKCS12",
      "-keystore", keyStoreFile.path, "-storepass", password, "-validity", "1",
    ).redirectErrorStream(true).start()
    val keytoolOutput = keytool.inputStream.bufferedReader().use { it.readText() }
    assertEquals(keytoolOutput, 0, keytool.waitFor())
    val keys = KeyStore.getInstance("PKCS12").apply {
      keyStoreFile.inputStream().use { load(it, password.toCharArray()) }
    }

    return keys to password.toCharArray()
  }
}

private fun loopbackIdentity(keys: KeyStore, password: CharArray): KeyChainIdentity = KeyChainIdentity(
  keys.getKey("loopback", password) as PrivateKey,
  arrayOf(keys.getCertificate("loopback") as X509Certificate),
  "fixture",
)

internal fun witnessRetirement(keys: KeyStore, password: CharArray) {
  val identity = loopbackIdentity(keys, password)
  val certificate = identity.chain.single()
  val trustStore = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
    load(null, null)
    setCertificateEntry("loopback", certificate)
  }
  val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
    init(trustStore)
  }.trustManagers.filterIsInstance<X509TrustManager>().single()
  val keyManagers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply {
    init(keys, password)
  }.keyManagers
  val tls = SSLContext.getInstance("TLS").apply {
    init(keyManagers, arrayOf(trust), null)
  }

  val finishBody = CountDownLatch(1)
  val socketOpened = CountDownLatch(1)
  val socketTerminated = CountDownLatch(1)
  val workers = Executors.newSingleThreadExecutor()
  val loopback = InetAddress.getByName("127.0.0.1")
  val gateway = tls.serverSocketFactory.createServerSocket(0, 2, loopback) as SSLServerSocket
  try {
    gateway.soTimeout = 10_000
    gateway.needClientAuth = true
    val closedBodyConnection = workers.submit<Int> {
      gateway.accept().use { finite ->
        finite.soTimeout = 10_000
        readRequestHeaders(finite)
        finite.writeResponse("HTTP/1.1 200 OK\r\nContent-Length: 8\r\n\r\npart")
        gateway.accept().use { stream ->
          stream.soTimeout = 10_000
          val socketKey = readRequestHeaders(stream).single {
            it.substringBefore(':').equals("Sec-WebSocket-Key", ignoreCase = true)
          }.substringAfter(':').trim()
          val accept = MessageDigest.getInstance("SHA-1")
            .digest("${socketKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11".toByteArray(Charsets.US_ASCII))
          stream.writeResponse(
            "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
              "Sec-WebSocket-Accept: ${Base64.getEncoder().encodeToString(accept)}\r\n\r\n",
          )
          assertEquals(-1, stream.getInputStream().read())
          assertTrue(finishBody.await(10, SECONDS))
          finite.writeResponse("done")
          finite.getInputStream().read()
        }
      }
    }
    val origin = "https://127.0.0.1:${gateway.localPort}"
    val handle = AndroidHomeCertificateTransport.start(origin, identity)
    try {
      assertTrue(AndroidHomeCertificateTransport.supportsScopedTransport)
      val capability = handle.response().getValue("capability") as String
      val request = Request.Builder().url("$origin/finite").build()
      val builder = OkHttpClient.Builder().protocols(listOf(Protocol.HTTP_1_1))
      val route = checkNotNull(OkHttpClientProvider.useHomeCertificateDirect(builder, request.url, capability))
      // The loopback gateway uses ephemeral TLS material instead of the device system trust store.
      val client = builder.sslSocketFactory(tls.socketFactory, trust).build()
      client.newCall(request).execute().use { response ->
        assertEquals(200, response.code)
        val source = checkNotNull(response.body).source()
        assertEquals("part", source.readUtf8(4))
        route.openSocket(client, Request.Builder().url("$origin/stream").build(), object : WebSocketListener() {
          override fun onOpen(webSocket: WebSocket, response: Response) {
            socketOpened.countDown()
          }

          override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            route.closed(webSocket)
            socketTerminated.countDown()
          }
        })
        assertTrue("Scoped socket should upgrade before retirement", socketOpened.await(10, SECONDS))

        handle.stop()

        assertThrows(IOException::class.java) {
          OkHttpClientProvider.useHomeCertificateDirect(OkHttpClient.Builder(), request.url, capability)
        }
        val staleCall = client.newCall(request)
        assertThrows(IOException::class.java) { staleCall.execute().close() }
        assertTrue("The stale configured client should cancel the call at start", staleCall.isCanceled())
        assertTrue("Retirement should terminate the upgraded socket", socketTerminated.await(10, SECONDS))
        finishBody.countDown()
        assertEquals("done", source.readUtf8())
        assertEquals(-1, closedBodyConnection.get(10, SECONDS))
      }
    } finally {
      handle.stop()
    }
  } finally {
    finishBody.countDown()
    gateway.close()
    workers.shutdownNow()
  }
}

private fun readRequestHeaders(socket: Socket): List<String> {
  val input = socket.getInputStream().bufferedReader(Charsets.US_ASCII)
  return generateSequence { input.readLine()?.takeUnless(String::isEmpty) }.toList()
}

private fun Socket.writeResponse(response: String) {
  getOutputStream().apply {
    write(response.toByteArray(Charsets.US_ASCII))
    flush()
  }
}
