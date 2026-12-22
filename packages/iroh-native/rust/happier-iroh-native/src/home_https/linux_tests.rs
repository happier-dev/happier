use std::fs;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::Arc;

use happier_iroh_core::home_https_forwarder::identity::client_config;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::server::WebPkiClientVerifier;
use rustls::{ClientConnection, HandshakeKind, RootCertStore, ServerConfig, ServerConnection};

#[test]
#[ignore = "requires a configured disposable SoftHSM2 PKCS#11 token and fixture CA in SSL_CERT_FILE"]
fn soft_hsm_selected_identity_authenticates_tls() {
    let fixture =
        PathBuf::from(std::env::var_os("HAPPIER_M11_FIXTURE_PATH").expect("fixture path"));
    let bytes = |name| fs::read(fixture.join(name)).expect("fixture file");
    let text = |name| fs::read_to_string(fixture.join(name)).expect("fixture reference");
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let mut roots = RootCertStore::empty();
    roots
        .add(CertificateDer::from(bytes("client-ca.der")))
        .expect("fixture CA");
    let verifier = WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider.clone())
        .build()
        .expect("fixture client verifier");
    let server = Arc::new(
        ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .expect("TLS versions")
            .with_client_cert_verifier(verifier)
            .with_single_cert(
                vec![CertificateDer::from(bytes("server-cert.der"))],
                PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(bytes("server-key.der"))),
            )
            .expect("fixture server certificate"),
    );

    let active_bindings = [
        ("reference", "client-1.der"),
        ("other-reference", "client-2.der"),
    ]
    .map(|(reference, expected_leaf)| {
        let identity = super::acquire(&text(reference))
            .ok()
            .expect("selected token identity must resolve");
        let chain = identity
            .chain
            .into_iter()
            .map(CertificateDer::from)
            .collect();
        let client =
            client_config(chain, &identity.schemes, identity.sign).expect("platform TLS config");
        (Arc::new(client), expected_leaf)
    });
    // Both bindings remain live while alternating client handshakes.
    for (client, expected_leaf) in active_bindings.iter().chain(active_bindings.iter()) {
        let mut client =
            ClientConnection::new(Arc::clone(client), "localhost".try_into().unwrap()).unwrap();
        let mut server = ServerConnection::new(server.clone()).unwrap();

        // Consume post-handshake tickets alongside the TLS flights so the same
        // binding can attempt resumption when it opens another connection.
        while client.is_handshaking()
            || server.is_handshaking()
            || client.wants_write()
            || server.wants_write()
        {
            assert!(
                client.wants_write() || server.wants_write(),
                "TLS handshake made no progress"
            );
            if client.wants_write() {
                let mut flight = Vec::new();
                client.write_tls(&mut flight).unwrap();
                server.read_tls(&mut Cursor::new(flight)).unwrap();
                server
                    .process_new_packets()
                    .expect("gateway must verify the token signature");
            }
            if server.wants_write() {
                let mut flight = Vec::new();
                server.write_tls(&mut flight).unwrap();
                client.read_tls(&mut Cursor::new(flight)).unwrap();
                client
                    .process_new_packets()
                    .expect("client must verify the fixture gateway");
            }
        }

        assert_ne!(
            server.handshake_kind(),
            Some(HandshakeKind::Resumed),
            "each connection must prove current access to the token key"
        );
        assert_eq!(
            server.peer_certificates().unwrap()[0].as_ref(),
            bytes(expected_leaf)
        );
    }
}
