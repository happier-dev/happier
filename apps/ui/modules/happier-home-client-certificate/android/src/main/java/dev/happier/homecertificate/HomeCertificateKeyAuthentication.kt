package dev.happier.homecertificate

import android.security.keystore.UserNotAuthenticatedException
import java.security.AlgorithmParameters
import java.security.GeneralSecurityException
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.interfaces.RSAPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec

/** Check Android key access at admission. Platform TLS still owns the handshake and signing. */
internal fun KeyChainIdentity.requiresUserAuthentication(): Boolean {
  val algorithms = when (val publicKey = chain.first().publicKey) {
    is RSAPublicKey -> listOf(
      "SHA256withRSA/PSS", "SHA384withRSA/PSS", "SHA512withRSA/PSS",
      "SHA256withRSA", "SHA384withRSA", "SHA512withRSA",
    )
    is ECPublicKey -> when {
      isNamedCurve(publicKey.params, "secp256r1") -> listOf("SHA256withECDSA")
      isNamedCurve(publicKey.params, "secp384r1") -> listOf("SHA384withECDSA")
      isNamedCurve(publicKey.params, "secp521r1") -> listOf("SHA512withECDSA")
      else -> emptyList()
    }
    else -> emptyList()
  }
  var requiresAuthentication = false
  for (algorithm in algorithms) {
    try {
      Signature.getInstance(algorithm).initSign(key)
      return false
    } catch (_: UserNotAuthenticatedException) {
      requiresAuthentication = true
    } catch (_: GeneralSecurityException) {
      // A provider can refuse one algorithm while permitting another.
    }
  }
  return requiresAuthentication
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
