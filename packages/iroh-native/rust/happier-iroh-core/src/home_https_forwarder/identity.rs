use std::fmt;
use std::sync::Arc;

use rustls::pki_types::CertificateDer;
use rustls::sign::{CertifiedKey, Signer, SigningKey, SingleCertAndKey};
use rustls::{ClientConfig, Error, SignatureAlgorithm, SignatureScheme};
use rustls_platform_verifier::BuilderVerifierExt;

/// Calls the operating system signer on the dedicated certificate worker.
/// Only the handshake transcript and signature cross this native boundary.
pub type SignWithPlatform = dyn Fn(SignatureScheme, &[u8]) -> Option<Vec<u8>> + Send + Sync;

pub fn client_config(
    chain: Vec<CertificateDer<'static>>,
    available: &[u16],
    sign: Arc<SignWithPlatform>,
) -> Result<ClientConfig, Error> {
    let schemes: Vec<_> = available.iter().copied().map(SignatureScheme::from).collect();
    let algorithm = match schemes.first().copied().and_then(supported_algorithm) {
        Some(algorithm @ (SignatureAlgorithm::RSA | SignatureAlgorithm::ECDSA))
            if schemes.iter().copied().all(|scheme| supported_algorithm(scheme) == Some(algorithm)) => algorithm,
        _ => return Err(Error::General("client_certificate_unsupported".into())),
    };
    if chain.is_empty() {
        return Err(Error::General("client_certificate_unavailable".into()));
    }
    let key = PlatformKey { algorithm, schemes, sign };
    let certificate = CertifiedKey::new(chain, Arc::new(key));
    #[cfg(target_os = "ios")]
    let provider = rustls::crypto::ring::default_provider();
    #[cfg(not(target_os = "ios"))]
    let provider = rustls::crypto::aws_lc_rs::default_provider();
    let mut config = ClientConfig::builder_with_provider(Arc::new(provider))
        .with_safe_default_protocol_versions()?
        .with_platform_verifier()?
        .with_client_cert_resolver(Arc::new(SingleCertAndKey::from(certificate)));
    // A new connection must prove the current OS grant, even if a prior connection did.
    config.resumption = rustls::client::Resumption::disabled();
    Ok(config)
}

struct PlatformKey {
    algorithm: SignatureAlgorithm,
    schemes: Vec<SignatureScheme>,
    sign: Arc<SignWithPlatform>,
}

impl fmt::Debug for PlatformKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("PlatformKey").finish_non_exhaustive()
    }
}

impl SigningKey for PlatformKey {
    fn choose_scheme(&self, offered: &[SignatureScheme]) -> Option<Box<dyn Signer>> {
        let scheme = offered.iter().copied().find(|scheme| self.schemes.contains(scheme))?;
        Some(Box::new(PlatformSigner { sign: self.sign.clone(), scheme }))
    }

    fn algorithm(&self) -> SignatureAlgorithm { self.algorithm }
}

struct PlatformSigner {
    sign: Arc<SignWithPlatform>,
    scheme: SignatureScheme,
}

impl fmt::Debug for PlatformSigner {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("PlatformSigner").finish_non_exhaustive()
    }
}

impl Signer for PlatformSigner {
    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, Error> {
        (self.sign)(self.scheme, message).ok_or_else(|| Error::General("client_certificate_unavailable".into()))
    }

    fn scheme(&self) -> SignatureScheme { self.scheme }
}

fn supported_algorithm(scheme: SignatureScheme) -> Option<SignatureAlgorithm> {
    use SignatureScheme::*;
    match scheme {
        RSA_PKCS1_SHA256 | RSA_PKCS1_SHA384 | RSA_PKCS1_SHA512 |
        RSA_PSS_SHA256 | RSA_PSS_SHA384 | RSA_PSS_SHA512 => Some(SignatureAlgorithm::RSA),
        ECDSA_NISTP256_SHA256 | ECDSA_NISTP384_SHA384 | ECDSA_NISTP521_SHA512 => Some(SignatureAlgorithm::ECDSA),
        _ => None,
    }
}
