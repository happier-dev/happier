package dev.happier.homecertificate

import android.security.keystore.UserNotAuthenticatedException
import java.net.Proxy
import java.net.ProxySelector
import java.net.URI
import java.security.AlgorithmParameters
import java.security.GeneralSecurityException
import java.security.PrivateKey
import java.security.PublicKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.interfaces.RSAPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec

/** Native-only signer. The Android KeyChain retains the private key. */
internal class HomeCertificateSigner(
  private val key: PrivateKey,
  publicKey: PublicKey,
  private val onClosed: (String) -> Unit,
) {
  var requiresUserAuthentication = false
    private set

  private val algorithms: Map<Int, String> = when (publicKey) {
    is RSAPublicKey -> mapOf(
      0x0804 to "SHA256withRSA/PSS",
      0x0805 to "SHA384withRSA/PSS",
      0x0806 to "SHA512withRSA/PSS",
      0x0401 to "SHA256withRSA",
      0x0501 to "SHA384withRSA",
      0x0601 to "SHA512withRSA",
    )
    is ECPublicKey -> when {
      isNamedCurve(publicKey.params, "secp256r1") -> mapOf(0x0403 to "SHA256withECDSA")
      isNamedCurve(publicKey.params, "secp384r1") -> mapOf(0x0503 to "SHA384withECDSA")
      isNamedCurve(publicKey.params, "secp521r1") -> mapOf(0x0603 to "SHA512withECDSA")
      else -> emptyMap()
    }
    else -> emptyMap()
  }.filterValues { algorithm ->
    try {
      Signature.getInstance(algorithm).initSign(key)
      true
    } catch (_: UserNotAuthenticatedException) {
      requiresUserAuthentication = true
      false
    } catch (_: GeneralSecurityException) {
      false
    }
  }

  fun schemes(): IntArray = algorithms.keys.toIntArray()

  fun endpointClosed(handle: String) = onClosed(handle)

  fun isDirect(url: String): Boolean =
    ProxySelector.getDefault()?.select(URI(url))?.firstOrNull()?.type() == Proxy.Type.DIRECT

  fun sign(message: ByteArray, scheme: Int): ByteArray? {
    val algorithm = algorithms[scheme] ?: return null
    return try {
      val signer = Signature.getInstance(algorithm)
      signer.initSign(key)
      signer.update(message)
      signer.sign()
    } catch (_: GeneralSecurityException) {
      null
    }
  }
}

private fun isNamedCurve(actual: ECParameterSpec, name: String): Boolean {
  val target = try {
    AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec(name)) }
      .getParameterSpec(ECParameterSpec::class.java)
  } catch (_: GeneralSecurityException) {
    return false
  }
  return actual.curve == target.curve && actual.generator == target.generator
    && actual.order == target.order && actual.cofactor == target.cofactor
}
