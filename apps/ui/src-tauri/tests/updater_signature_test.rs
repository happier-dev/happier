//! What an installed App accepts as an update: served by a company network whose certificate
//! authority is installed on this computer, and signed with its own minisign 2 key.
#![cfg(target_os = "linux")] // Only here can a test install an authority for itself (SSL_CERT_FILE).

use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use base64::Engine as _;
use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
use tauri_plugin_updater::{Error, UpdaterExt};

// Made with minisign 2.0.1 and throwaway keys that no longer exist.
const KEY: &str = "untrusted comment: minisign2 public key 8CCD64B2EC884C88\nU0yITIjssmTNjHNegF/qQegglUK7q2snHu+1jjEsKcia6ktcMfQNmioW\n";
const OTHER_KEY: &str = "untrusted comment: minisign2 public key FCCE4D455A6DE7B5\nU0y1521aRU3O/ALaEDXc7H6/TLtlcjowQe5dyusCxt3Cr+BuicxcTkVA\n";
const PACKAGE: &str = include_str!("fixtures/updater/package.txt");
const SIGNATURE: &str = include_str!("fixtures/updater/package.txt.minisig2");
const FORMER_SIGNATURE: &str = include_str!("fixtures/updater/package.txt.minisig");

fn openssl(dir: &Path, args: &[&str]) {
    let output = Command::new("openssl").current_dir(dir).args(args).output().expect("openssl");
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

fn authority(dir: &Path, name: &str) {
    let (key, certificate) = (format!("{name}.key"), format!("{name}.pem"));
    openssl(dir, &["req", "-x509", "-config", "openssl.cnf", "-extensions", "authority", "-subj", "/CN=Test authority",
        "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", &key, "-out", &certificate]);
}

/// Serves the feed and the packages it names over HTTPS until the test ends.
fn serve(dir: &Path, signature: &str) -> String {
    let certificate = CertificateDer::from_pem_file(dir.join("server.pem")).unwrap();
    let key = PrivateKeyDer::from_pem_file(dir.join("server.key")).unwrap();
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions().unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![certificate], key).unwrap();
    let config = Arc::new(config);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("https://{}", listener.local_addr().unwrap());
    let encoded = base64::engine::general_purpose::STANDARD.encode(signature);
    let feed = |package: &str| serde_json::json!({
        "version": "99.0.0",
        "platforms": { "test": { "url": format!("{origin}/{package}"), "signature": encoded } },
    }).to_string();
    let answers = [
        ("/feed ", feed("package")),
        ("/feed-changed ", feed("changed")),
        ("/package ", PACKAGE.to_owned()),
        ("/changed ", PACKAGE.replace("update", "Update")),
    ];
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = rustls::StreamOwned::new(rustls::ServerConnection::new(config.clone()).unwrap(), stream.unwrap());
            let mut request = Vec::new();
            let mut buffer = [0; 1024];
            while !request.ends_with(b"\r\n\r\n") {
                match stream.read(&mut buffer) {
                    Ok(read) if read > 0 => request.extend_from_slice(&buffer[..read]),
                    _ => break, // A client that does not trust this server leaves during the handshake.
                }
            }
            let request = String::from_utf8_lossy(&request).into_owned();
            let Some((_, body)) = answers.iter().find(|(path, _)| request.starts_with(&format!("GET {path}"))) else { continue };
            let _ = write!(stream, "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            stream.conn.send_close_notify();
            let _ = stream.flush();
        }
    });
    origin
}

fn update(key: &str, feed: String) -> Result<Vec<u8>, Error> {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().plugins.0.insert("updater".into(), serde_json::json!({
        "pubkey": base64::engine::general_purpose::STANDARD.encode(key),
        "endpoints": [feed],
    }));
    let app = tauri::test::mock_builder().plugin(tauri_plugin_updater::Builder::new().build()).build(context).unwrap();
    tauri::async_runtime::block_on(async {
        let updater = app.updater_builder().target("test").build()?;
        updater.check().await?.expect("a newer version").download(|_, _| {}, || {}).await
    })
}

#[test]
fn installs_only_what_its_own_key_signed_from_a_server_this_computer_trusts() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    fs::write(dir.join("openssl.cnf"), "[req]\ndistinguished_name = name\n[name]\n\
        [authority]\nbasicConstraints = critical, CA:TRUE\n\
        [server]\nbasicConstraints = critical, CA:FALSE\nsubjectAltName = IP:127.0.0.1\n").unwrap();
    authority(dir, "company");
    authority(dir, "elsewhere");
    openssl(dir, &["req", "-new", "-config", "openssl.cnf", "-subj", "/CN=Test server", "-newkey", "rsa:2048", "-nodes",
        "-keyout", "server.key", "-out", "server.csr"]);
    openssl(dir, &["x509", "-req", "-in", "server.csr", "-CA", "company.pem", "-CAkey", "company.key", "-CAcreateserial",
        "-extfile", "openssl.cnf", "-extensions", "server", "-days", "2", "-out", "server.pem"]);
    let signed = serve(dir, SIGNATURE);

    std::env::set_var("NO_PROXY", "127.0.0.1");
    std::env::set_var("SSL_CERT_FILE", dir.join("elsewhere.pem"));
    let untrusted = update(KEY, format!("{signed}/feed"));
    assert!(matches!(untrusted, Err(Error::Reqwest(_))), "{untrusted:?}");

    std::env::set_var("SSL_CERT_FILE", dir.join("company.pem"));
    assert_eq!(update(KEY, format!("{signed}/feed")).unwrap(), PACKAGE.as_bytes());

    let relabelled = serve(dir, &SIGNATURE.replace("file:package.txt", "file:another.txt"));
    let former = serve(dir, FORMER_SIGNATURE);
    for (case, key, feed) in [
        ("changed file", KEY, format!("{signed}/feed-changed")),
        ("another key", OTHER_KEY, format!("{signed}/feed")),
        ("changed comment", KEY, format!("{relabelled}/feed")),
        ("former signature", KEY, format!("{former}/feed")),
    ] {
        let refused = update(key, feed);
        assert!(matches!(refused, Err(Error::Minisign(_))), "{case}: {refused:?}");
    }
}
