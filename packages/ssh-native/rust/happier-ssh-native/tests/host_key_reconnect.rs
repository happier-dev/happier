use std::{borrow::Cow, sync::Arc};

use happier_ssh_native::{
    connection::connect,
    host_key::{public_key_fingerprint_sha256, RejectingHostKeyPrompter},
    types::{NativeSshAuthRequest, NativeSshExecRequest, NativeSshHostKeyVerification},
};
use russh::{
    cipher, kex,
    keys::{Algorithm, PrivateKey},
    server, Disconnect, Preferred,
};
use tokio::net::TcpListener;

struct LoopbackServer;

impl server::Handler for LoopbackServer {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        Ok(if (user, password) == ("fixture", "fixture") {
            server::Auth::Accept
        } else {
            server::Auth::reject()
        })
    }
}

fn server_config(key: PrivateKey) -> Arc<server::Config> {
    Arc::new(server::Config {
        keys: vec![key],
        // Both algorithms were in the 0.60 client defaults. A later client
        // must still reach a host configured to offer only these algorithms.
        preferred: Preferred {
            kex: Cow::Owned(vec![kex::Name::try_from("diffie-hellman-group14-sha256")
                .expect("finite-field DH was in the 0.60 defaults")]),
            cipher: Cow::Owned(vec![
                cipher::Name::try_from("aes128-ctr").expect("AES-CTR was in the 0.60 defaults")
            ]),
            ..Preferred::default()
        },
        ..server::Config::default()
    })
}

#[tokio::test]
async fn verifies_host_keys_on_each_real_connection() {
    use NativeSshHostKeyVerification::{AcceptOnce, Prompt};

    let original = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
    let replacement = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
    let original_fingerprint = public_key_fingerprint_sha256(original.public_key());
    let replacement_fingerprint = public_key_fingerprint_sha256(replacement.public_key());
    let original_server = server_config(original);
    let replacement_server = server_config(replacement);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        for config in [
            original_server.clone(),
            original_server,
            replacement_server.clone(),
            replacement_server,
        ] {
            let (socket, _) = listener.accept().await.unwrap();
            if let Ok(session) = server::run_stream(config, socket, LoopbackServer).await {
                let _ = session.await;
            }
        }
    });
    let connect_with = |verification| {
        connect(
            NativeSshExecRequest {
                request_id: "host-key-reconnect".into(),
                host: "127.0.0.1".into(),
                port,
                username: "fixture".into(),
                command: String::new(),
                input: None,
                auth: NativeSshAuthRequest {
                    username: "fixture".into(),
                    password: Some("fixture".into()),
                    private_key_pem: None,
                    private_key_passphrase: None,
                    private_key_passphrase_attempts: 0,
                    keyboard_interactive_answers: Vec::new(),
                },
                connect_timeout_ms: 5_000,
                auth_timeout_ms: 5_000,
                exec_timeout_ms: 5_000,
                host_key_verification: verification,
            },
            Arc::new(RejectingHostKeyPrompter),
        )
    };
    let original_pin = AcceptOnce {
        fingerprint_sha256: original_fingerprint.clone(),
    };

    // Establish a working control on the same host and pinned key first.
    let mut client = connect_with(original_pin.clone()).await.unwrap();
    assert!(client
        .authenticate_password("fixture", "fixture")
        .await
        .unwrap()
        .success());
    client
        .disconnect(Disconnect::ByApplication, "", "")
        .await
        .unwrap();
    drop(client);

    let unknown = connect_with(Prompt)
        .await
        .err()
        .expect("unapproved host key");
    assert_eq!(unknown.code, "host-key-untrusted");
    assert_eq!(
        unknown.host_key_prompt.unwrap().fingerprint_sha256,
        original_fingerprint
    );

    let changed = connect_with(original_pin)
        .await
        .err()
        .expect("rotated host key");
    assert_eq!(changed.code, "host-key-mismatch");
    let prompt = changed.host_key_prompt.unwrap();
    assert_eq!(
        prompt.existing_fingerprint_sha256.as_deref(),
        Some(original_fingerprint.as_str())
    );
    assert_eq!(prompt.fingerprint_sha256, replacement_fingerprint);

    let mut client = connect_with(AcceptOnce {
        fingerprint_sha256: replacement_fingerprint,
    })
    .await
    .unwrap();
    assert!(client
        .authenticate_password("fixture", "fixture")
        .await
        .unwrap()
        .success());
    client
        .disconnect(Disconnect::ByApplication, "", "")
        .await
        .unwrap();
    drop(client);
    server.await.unwrap();
}
