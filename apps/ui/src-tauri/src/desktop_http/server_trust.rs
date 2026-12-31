//! Which servers the App's requests trust: the built-in public authorities and the ones installed on this computer.

use std::sync::Arc;

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::WebPkiServerVerifier;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, ClientConfig, DigitallySignedStruct, Error, OtherError, RootCertStore, SignatureScheme};
use x509_parser::prelude::{FromDer, X509Certificate};

pub(super) fn client_config() -> Result<ClientConfig, Error> {
    let installed = rustls_native_certs::load_native_certs();
    for error in &installed.errors {
        log::warn!("Could not read a certificate authority of this computer: {error}");
    }
    // The same cryptography as a Home connection with a certificate; ServerTrust checks certificates with it too.
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let mut config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .dangerous() // How rustls names any verifier of one's own; this one adds only the issuer's name.
        .with_custom_certificate_verifier(Arc::new(ServerTrust::new(installed.certs)?))
        .with_no_client_auth();
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok(config)
}

/// The App's code for a server nobody on this computer vouches for, with the issuer's name behind it.
pub(super) fn untrusted_server_code(error: &(dyn std::error::Error + 'static)) -> Option<String> {
    let mut next = Some(error);
    while let Some(error) = next {
        if let Some(UntrustedIssuer(name)) = error.downcast_ref() {
            return Some(format!("server_certificate_untrusted:{}", utf8_percent_encode(name, NON_ALPHANUMERIC)));
        }
        next = match (error.downcast_ref::<std::io::Error>().and_then(std::io::Error::get_ref), error.downcast_ref()) {
            (Some(inner), _) => Some(inner),
            (_, Some(Error::InvalidCertificate(CertificateError::Other(OtherError(inner))))) => Some(&**inner),
            _ => error.source(),
        };
    }
    None
}

#[derive(Debug)]
struct UntrustedIssuer(String);

impl std::fmt::Display for UntrustedIssuer {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "no trusted authority named {}", self.0)
    }
}

impl std::error::Error for UntrustedIssuer {}

#[derive(Debug)]
struct ServerTrust(Arc<WebPkiServerVerifier>);

impl ServerTrust {
    fn new(installed: Vec<CertificateDer<'static>>) -> Result<Self, Error> {
        let mut roots = RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
        roots.add_parsable_certificates(installed);
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider)
            .build()
            .map(Self)
            .map_err(|error| Error::General(error.to_string()))
    }
}

impl ServerCertVerifier for ServerTrust {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        self.0.verify_server_cert(end_entity, intermediates, server_name, ocsp_response, now).map_err(|error| {
            match (&error, issuer(intermediates.last().unwrap_or(end_entity))) {
                (Error::InvalidCertificate(CertificateError::UnknownIssuer), Some(name)) => {
                    CertificateError::Other(OtherError(Arc::new(UntrustedIssuer(name)))).into()
                }
                _ => error,
            }
        })
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.0.verify_tls12_signature(message, certificate, signature)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.0.verify_tls13_signature(message, certificate, signature)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.supported_verify_schemes()
    }
}

/// The authority above the last certificate the server sent: the one that is missing here.
fn issuer(certificate: &CertificateDer<'_>) -> Option<String> {
    let (_, certificate) = X509Certificate::from_der(certificate).ok()?;
    let name = certificate.issuer();
    let text = name.iter_common_name().chain(name.iter_organization()).find_map(|part| part.as_str().ok());
    Some(displayable(&text.map_or_else(|| name.to_string(), str::to_owned)))
}

/// The server chose this name: it may not break or turn the message around it. 64 is X.509's own limit for a common name.
fn displayable(name: &str) -> String {
    let turns_or_breaks = |c: char| c.is_control()
        || matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    name.chars().take(64).map(|c| if turns_or_breaks(c) { ' ' } else { c }).collect()
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use rustls::pki_types::pem::PemObject;

    use super::*;

    // Public certificates only: a private authority, and a Home it issued for home.example.test.
    const ROOT: &[u8] = b"-----BEGIN CERTIFICATE-----
MIIBxTCCAWugAwIBAgIUUMQP5C9p9NrvwTHvaZpyzw+a6KwwCgYIKoZIzj0EAwIw
NzEYMBYGA1UECgwPRXhhbXBsZSBDb21wYW55MRswGQYDVQQDDBJFeGFtcGxlIELD
vHJvIFJvb3QwIBcNMjYxMjI0MjAxMjA2WhgPMjEyNjExMzAyMDEyMDZaMDcxGDAW
BgNVBAoMD0V4YW1wbGUgQ29tcGFueTEbMBkGA1UEAwwSRXhhbXBsZSBCw7xybyBS
b290MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAERfJymSMvvzeSkPnXjBrdJI5J
4E8AgSHVMvn9U2XDjhdk9NOjyQ59k97aQPiX8NMUf7rL9uulzRdD3eXFjG+kUaNT
MFEwHQYDVR0OBBYEFG6zZEygcp634KLiWj35kS8y3CO/MB8GA1UdIwQYMBaAFG6z
ZEygcp634KLiWj35kS8y3CO/MA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwID
SAAwRQIgKj8yEGc6y8/40s4tmgwHxMzIRIdfJK5c7OibFgPWDPUCIQCCyaNxerwE
z7VzbFn1bPyl3zI3MNLoMWAofPgbTblWJA==
-----END CERTIFICATE-----";
    const HOME: &[u8] = b"-----BEGIN CERTIFICATE-----
MIIBxTCCAWugAwIBAgIBBzAKBggqhkjOPQQDAjA3MRgwFgYDVQQKDA9FeGFtcGxl
IENvbXBhbnkxGzAZBgNVBAMMEkV4YW1wbGUgQsO8cm8gUm9vdDAgFw0yNjEyMjQy
MDEyMDZaGA8yMTI1MDcxODIwMTIwNlowHDEaMBgGA1UEAwwRaG9tZS5leGFtcGxl
LnRlc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAT0qUPCDRK04YSxqoHfIoT1
NDzruEEaCe5U31Cq278E/dIwojdakPSyRcvFzjarO0SC3R2jHwXrW3gk9Y8g09ye
o4GAMH4wHAYDVR0RBBUwE4IRaG9tZS5leGFtcGxlLnRlc3QwEwYDVR0lBAwwCgYI
KwYBBQUHAwEwCQYDVR0TBAIwADAdBgNVHQ4EFgQUVfsAh+mIshqReXsJ9WZiFyqs
UeowHwYDVR0jBBgwFoAUbrNkTKBynrfgouJaPfmRLzLcI78wCgYIKoZIzj0EAwID
SAAwRQIhAMS/h8g58dXYdHgqYBltNYn86jCoFiKt5ubZYjt5e2ncAiB6TkCxKAV2
LXmL7Wio4ASV7olALMljRUCvRWZGyh4H5w==
-----END CERTIFICATE-----";
    // The same pair with P-521 keys.
    const P521_ROOT: &[u8] = b"-----BEGIN CERTIFICATE-----
MIICTDCCAa6gAwIBAgIUA166fR7tILX20mk4OR6h2znfXIcwCgYIKoZIzj0EAwQw
NzEYMBYGA1UECgwPRXhhbXBsZSBDb21wYW55MRswGQYDVQQDDBJFeGFtcGxlIFAt
NTIxIFJvb3QwIBcNMjYxMjMxMTk0OTAyWhgPMjEyNjEyMDcxOTQ5MDJaMDcxGDAW
BgNVBAoMD0V4YW1wbGUgQ29tcGFueTEbMBkGA1UEAwwSRXhhbXBsZSBQLTUyMSBS
b290MIGbMBAGByqGSM49AgEGBSuBBAAjA4GGAAQBYY+o/gYJh3dQWvA8UdgxoBmM
WvJnDU81vxDh4Z27y8RSjYo43OnpuoF37Px3aSabfkgXAaANbjhQ54NiL/5eoYIB
Lfounzcmn8t/rBfPLOXpnKKufANuujH3dHtqiiH0KaydOxJIPT9Cmvm6igA2JYHq
m3/v2kQ/hd1skAD2GpuFmR6jUzBRMB0GA1UdDgQWBBSVmVvzcXXaYx2WVM3tk1Ku
ZM+jzzAfBgNVHSMEGDAWgBSVmVvzcXXaYx2WVM3tk1KuZM+jzzAPBgNVHRMBAf8E
BTADAQH/MAoGCCqGSM49BAMEA4GLADCBhwJCALBHvLHN/GLyt+9u5ZqxdAON/W7v
NRZZkO0ej9JuZ8XskokeQWPUpDEB6BfflVS/XKKCFGF2vAnNqsvv3FLnDKsqAkEj
jmJiIY2SxPXz1PJqqorUBmyPc/b9OqXITHHUyLCNReZSy5CDT7z942pK29Td0J4i
Ualhqqb/hjW5CwP+LvsN/g==
-----END CERTIFICATE-----";
    const P521_HOME: &[u8] = b"-----BEGIN CERTIFICATE-----
MIICTTCCAa6gAwIBAgIBBzAKBggqhkjOPQQDBDA3MRgwFgYDVQQKDA9FeGFtcGxl
IENvbXBhbnkxGzAZBgNVBAMMEkV4YW1wbGUgUC01MjEgUm9vdDAgFw0yNjEyMzEx
OTQ5MDJaGA8yMTI2MDgyOTE5NDkwMlowHDEaMBgGA1UEAwwRaG9tZS5leGFtcGxl
LnRlc3QwgZswEAYHKoZIzj0CAQYFK4EEACMDgYYABAAm3nLYemOAZ3/O14zPyTr9
dboFuA7t3ARiLBqVhns+9/9P4iFkkjjcXq3Ra87+LqmJK4EfrgO98/MfZnLVi0BW
iAB58zz019SoGFLwu0spANA9C4E8FsCa0CVcezYXempx1G3A0N3TLTboyC8OwBLk
TppZqkhcSku/zQrwa7AGN4qPy6OBgDB+MBwGA1UdEQQVMBOCEWhvbWUuZXhhbXBs
ZS50ZXN0MBMGA1UdJQQMMAoGCCsGAQUFBwMBMAkGA1UdEwQCMAAwHQYDVR0OBBYE
FD3PrnnupUOinSB/SXsS3pdMrSOrMB8GA1UdIwQYMBaAFJWZW/NxddpjHZZUze2T
Uq5kz6PPMAoGCCqGSM49BAMEA4GMADCBiAJCAOJXcutzyJaOlchwBSwy3lp7hUM9
h3yjZRfv5M8EsIDSIRuCSbHtKBxeEOU5NdQXKmRgrwVqLRKXSNhI9rOfKaLeAkIA
9V2SRbgFs7M4ed5J6BTeSeZq0j0StuyGfzRDy7R5Q0MV2DelNsAU5HT+VzmzTWTE
Npl7cq86mLGxCUPePZXKnaI=
-----END CERTIFICATE-----";

    fn verify(installed: Vec<CertificateDer<'static>>, name: &'static str) -> Result<ServerCertVerified, Error> {
        verify_home(HOME, installed, name)
    }

    fn verify_home(
        home: &[u8],
        installed: Vec<CertificateDer<'static>>,
        name: &'static str,
    ) -> Result<ServerCertVerified, Error> {
        let home = CertificateDer::from_pem_slice(home).unwrap();
        // 1 January 2030, inside the fixtures' validity.
        let now = UnixTime::since_unix_epoch(Duration::from_secs(1_893_456_000));
        ServerTrust::new(installed).unwrap().verify_server_cert(&home, &[], &name.try_into().unwrap(), &[], now)
    }

    #[test]
    fn trusts_an_authority_installed_on_this_computer_for_its_own_names_only() {
        let root = || vec![CertificateDer::from_pem_slice(ROOT).unwrap()];
        assert!(verify(root(), "home.example.test").is_ok());
        let other = verify(root(), "other.example.test").unwrap_err();
        assert_eq!(untrusted_server_code(&other), None);
    }

    #[test]
    fn trusts_an_installed_authority_with_p521_keys() {
        let root = vec![CertificateDer::from_pem_slice(P521_ROOT).unwrap()];
        verify_home(P521_HOME, root, "home.example.test").unwrap();
    }

    #[test]
    fn offers_the_same_key_exchange_as_a_home_connection_with_a_certificate() {
        let config = Arc::new(client_config().unwrap());
        let mut client = rustls::ClientConnection::new(config, "home.example.test".try_into().unwrap()).unwrap();
        let mut hello = Vec::new();
        client.write_tls(&mut hello).unwrap();
        let mut acceptor = rustls::server::Acceptor::default();
        acceptor.read_tls(&mut hello.as_slice()).unwrap();
        let accepted = acceptor.accept().unwrap().unwrap();
        let offered = accepted.client_hello().named_groups().unwrap().to_vec();
        assert_eq!(offered.first(), Some(&rustls::NamedGroup::X25519MLKEM768));
        assert!(offered.contains(&rustls::NamedGroup::X25519));
    }

    #[test]
    fn an_issuers_name_cannot_break_or_turn_the_message_around_it() {
        assert_eq!(displayable("Büro\nRoot\u{202e}CA\u{2066}\u{7f}"), "Büro Root CA  ");
        assert_eq!(displayable(&"ü".repeat(100)), "ü".repeat(64));
    }

    #[test]
    fn names_the_issuer_of_a_server_nobody_here_vouches_for() {
        let error = std::io::Error::other(verify(Vec::new(), "home.example.test").unwrap_err());
        assert_eq!(
            untrusted_server_code(&error).as_deref(),
            Some("server_certificate_untrusted:Example%20B%C3%BCro%20Root")
        );
    }
}
