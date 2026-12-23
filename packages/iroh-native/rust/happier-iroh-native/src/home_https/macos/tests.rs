use std::fs::{self, DirBuilder};
use std::io::Cursor;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::ptr;
use std::sync::Arc;

use core_foundation::array::CFArray;
use core_foundation::base::TCFType;
use core_foundation::data::CFData;
use core_foundation::string::CFString;
use happier_iroh_core::home_https_forwarder::identity::client_config;
use rcgen::{
    BasicConstraints, CertificateParams, CertifiedIssuer, DnType, ExtendedKeyUsagePurpose, IsCa,
    KeyPair, PublicKeyData, PKCS_ECDSA_P256_SHA256,
};
use rustls::client::WebPkiServerVerifier;
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use rustls::server::WebPkiClientVerifier;
use rustls::{ClientConnection, RootCertStore, ServerConfig, ServerConnection, SignatureScheme};
use security_framework::certificate::SecCertificate;
use security_framework::identity::SecIdentity;
use security_framework::key::{GenerateKeyOptions, KeyType, SecKey};
use security_framework::os::macos::identity::SecIdentityExt;
use security_framework::os::macos::keychain::{CreateOptions, SecKeychain};
use security_framework_sys::base::SecKeychainRef;
use security_framework_sys::certificate::SecCertificateAddToKeychain;
use security_framework_sys::import_export::{
    kSecFormatOpenSSL, SecItemExport, SecItemImport, SecItemImportExportKeyParameters,
    SEC_KEY_IMPORT_EXPORT_PARAMS_VERSION,
};
use security_framework_sys::item::kSecAttrIsPermanent;
use zeroize::Zeroizing;

use super::{acquire, IdentityError};

const LABEL: &str = "MTLS-MACHINE-U4";

extern "C" {
    fn SecKeychainDelete(keychain: SecKeychainRef) -> i32;
}

struct Fixture {
    directory: PathBuf,
    keychain: Option<SecKeychain>,
}

impl Fixture {
    fn new() -> Self {
        let mut entropy = Zeroizing::new([0; 32]);
        getrandom::fill(&mut *entropy).unwrap();
        let directory = std::env::temp_dir().join(format!(
            "happier-mtls-machine-u4-{:032x}",
            u128::from_ne_bytes(entropy[..16].try_into().unwrap())
        ));
        DirBuilder::new().mode(0o700).create(&directory).unwrap();
        let mut fixture = Self {
            directory,
            keychain: None,
        };
        let password = Zeroizing::new(format!(
            "{:032x}",
            u128::from_ne_bytes(entropy[16..].try_into().unwrap())
        ));
        fixture.keychain = Some(
            CreateOptions::new()
                .password(&password)
                .create(fixture.path())
                .unwrap(),
        );
        fixture
            .keychain
            .as_mut()
            .unwrap()
            .unlock(Some(&password))
            .unwrap();
        fixture
    }

    fn path(&self) -> PathBuf {
        self.directory.join("MTLS-MACHINE-U4.keychain")
    }

    fn keychain(&self) -> &SecKeychain {
        self.keychain.as_ref().unwrap()
    }

    fn cleanup(&mut self) {
        if let Some(keychain) = self.keychain.take() {
            assert_eq!(
                unsafe { SecKeychainDelete(keychain.as_concrete_TypeRef()) },
                0
            );
        }
        if self.directory.exists() {
            fs::remove_dir_all(&self.directory).unwrap();
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if let Some(keychain) = self.keychain.take() {
            unsafe { SecKeychainDelete(keychain.as_concrete_TypeRef()) };
        }
        let _ = fs::remove_dir_all(&self.directory);
    }
}

struct PublicPoint(Vec<u8>);

impl PublicKeyData for PublicPoint {
    fn der_bytes(&self) -> &[u8] {
        &self.0
    }

    fn algorithm(&self) -> &'static rcgen::SignatureAlgorithm {
        &PKCS_ECDSA_P256_SHA256
    }
}

fn install_nonextractable_key(keychain: &SecKeychain) -> PublicPoint {
    let key = SecKey::new(
        GenerateKeyOptions::default()
            .set_key_type(KeyType::ec_sec_prime_random())
            .set_size_in_bits(256),
    )
    .unwrap();
    let public = PublicPoint(
        key.public_key()
            .unwrap()
            .external_representation()
            .unwrap()
            .to_vec(),
    );
    let mut exported = ptr::null();
    // Generate a transient fixture key and transfer it between Security.framework
    // operations in memory. Private key bytes never enter Rust or the filesystem.
    let status = unsafe {
        SecItemExport(
            key.as_CFTypeRef(),
            kSecFormatOpenSSL,
            0,
            ptr::null(),
            &mut exported,
        )
    };
    assert_eq!(status, 0, "transient fixture key export failed");
    assert!(!exported.is_null());
    let data = unsafe { CFData::wrap_under_create_rule(exported) };
    // Security.framework imports non-extractable keys when keyAttributes is
    // specified and omits kSecAttrIsExtractable, as in `security import -x`.
    let attributes =
        CFArray::from_CFTypes(&[unsafe { CFString::wrap_under_get_rule(kSecAttrIsPermanent) }]);
    let parameters = SecItemImportExportKeyParameters {
        version: SEC_KEY_IMPORT_EXPORT_PARAMS_VERSION,
        flags: 0,
        passphrase: ptr::null(),
        alertTitle: ptr::null(),
        alertPrompt: ptr::null(),
        accessRef: ptr::null_mut(),
        keyUsage: ptr::null(),
        keyAttributes: attributes.as_concrete_TypeRef(),
    };
    let mut format = kSecFormatOpenSSL;
    let status = unsafe {
        SecItemImport(
            data.as_concrete_TypeRef(),
            ptr::null(),
            &mut format,
            ptr::null_mut(),
            0,
            &parameters,
            keychain.as_concrete_TypeRef(),
            ptr::null_mut(),
        )
    };
    assert_eq!(status, 0, "fixture key import failed");
    public
}

fn install_certificate(keychain: &SecKeychain, der: &CertificateDer<'_>) {
    let cert = SecCertificate::from_der(der).unwrap();
    assert_eq!(
        unsafe {
            SecCertificateAddToKeychain(cert.as_concrete_TypeRef(), keychain.as_concrete_TypeRef())
        },
        0
    );
}

fn verify_tls_peer(
    identity: super::PlatformIdentity,
    root: CertificateDer<'static>,
    server_certificate: CertificateDer<'static>,
    server_key: KeyPair,
    expected_leaf: &CertificateDer<'_>,
    expected_issuer: &CertificateDer<'_>,
) {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut roots = RootCertStore::empty();
    roots.add(root.clone()).unwrap();
    let roots = Arc::new(roots);
    let verifier = WebPkiServerVerifier::builder_with_provider(roots.clone(), provider.clone())
        .build()
        .unwrap();
    let client_auth = WebPkiClientVerifier::builder_with_provider(roots, provider.clone())
        .build()
        .unwrap();
    let mut config = client_config(
        identity
            .chain
            .into_iter()
            .map(CertificateDer::from)
            .collect(),
        &identity.schemes,
        identity.sign,
    )
    .unwrap();
    // Fixture trust stays inside the test process. The real client key resolver and
    // signature path still run through rustls during mutual authentication.
    config.dangerous().set_certificate_verifier(verifier);
    let mut client =
        ClientConnection::new(Arc::new(config), "localhost".try_into().unwrap()).unwrap();
    let config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_client_cert_verifier(client_auth)
        .with_single_cert(
            vec![server_certificate],
            PrivatePkcs8KeyDer::from(server_key.serialize_der()).into(),
        )
        .unwrap();
    let mut server = ServerConnection::new(Arc::new(config)).unwrap();
    while client.is_handshaking() || server.is_handshaking() {
        assert!(
            client.wants_write() || server.wants_write(),
            "TLS handshake stalled"
        );
        if client.wants_write() {
            let mut flight = Vec::new();
            client.write_tls(&mut flight).unwrap();
            let mut flight = Cursor::new(flight);
            while server.read_tls(&mut flight).unwrap() > 0 {
                server.process_new_packets().unwrap();
            }
        }
        if server.wants_write() {
            let mut flight = Vec::new();
            server.write_tls(&mut flight).unwrap();
            let mut flight = Cursor::new(flight);
            while client.read_tls(&mut flight).unwrap() > 0 {
                client.process_new_packets().unwrap();
            }
        }
    }
    assert_eq!(
        server.peer_certificates().unwrap(),
        [expected_leaf.clone(), expected_issuer.clone()]
    );
}

#[test]
fn macos_keychain_grant_performs_tls_with_nonextractable_key() {
    let mut fixture = Fixture::new();
    let public = install_nonextractable_key(fixture.keychain());
    let mut ca_params = CertificateParams::default();
    ca_params
        .distinguished_name
        .push(DnType::CommonName, "MTLS-MACHINE-U4 private fixture CA");
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let root = CertifiedIssuer::self_signed(ca_params, KeyPair::generate().unwrap()).unwrap();
    let server_key = KeyPair::generate().unwrap();
    let mut server_params = CertificateParams::new(vec!["localhost".to_owned()]).unwrap();
    server_params
        .extended_key_usages
        .push(ExtendedKeyUsagePurpose::ServerAuth);
    let server_certificate = server_params.signed_by(&server_key, &root).unwrap();
    let mut issuer_params = CertificateParams::default();
    issuer_params
        .distinguished_name
        .push(DnType::CommonName, "MTLS-MACHINE-U4 fixture issuer");
    issuer_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let issuer =
        CertifiedIssuer::signed_by(issuer_params, KeyPair::generate().unwrap(), &root).unwrap();
    let mut leaf_params = CertificateParams::default();
    leaf_params
        .distinguished_name
        .push(DnType::CommonName, LABEL);
    leaf_params
        .extended_key_usages
        .push(ExtendedKeyUsagePurpose::ClientAuth);
    let leaf = leaf_params.signed_by(&public, &issuer).unwrap();
    install_certificate(fixture.keychain(), issuer.der());
    install_certificate(fixture.keychain(), leaf.der());
    let leaf_certificate = SecCertificate::from_der(leaf.der()).unwrap();
    let fixture_identity =
        SecIdentity::with_certificate(&[fixture.keychain().clone()], &leaf_certificate).unwrap();
    let fixture_private_key = fixture_identity.private_key().unwrap();
    assert!(
        fixture_private_key.external_representation().is_none(),
        "fixture private key was extractable"
    );
    drop(fixture_private_key);
    drop(fixture_identity);

    let reference = format!("keychain:{}#{LABEL}", fixture.path().display());
    let wrong = format!("keychain:{}#another-identity", fixture.path().display());
    assert!(matches!(acquire(&wrong), Err(IdentityError::Unavailable)));
    let binding = acquire(&reference).expect("the explicit Keychain grant should be available");
    assert_eq!(
        binding.schemes,
        [u16::from(SignatureScheme::ECDSA_NISTP256_SHA256)]
    );
    assert_eq!(
        binding.chain.len(),
        2,
        "the dedicated intermediate should be presented"
    );
    verify_tls_peer(
        binding,
        root.der().clone(),
        server_certificate.der().clone(),
        server_key,
        leaf.der(),
        issuer.der(),
    );

    fixture.cleanup();
    assert!(!fixture.directory.exists());
    assert!(matches!(
        acquire(&reference),
        Err(IdentityError::Unavailable)
    ));
}
