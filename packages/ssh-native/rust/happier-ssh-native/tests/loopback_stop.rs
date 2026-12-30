use std::sync::Arc;
use std::time::{Duration, Instant};

use happier_ssh_native::{
    host_key::public_key_fingerprint_sha256,
    tunnel::{start_loopback_tunnel_blocking, stop_loopback_tunnel},
    types::{NativeSshAuthRequest, NativeSshHostKeyVerification, NativeSshLoopbackTunnelRequest},
};
use russh::{
    keys::{Algorithm, PrivateKey},
    server::{self, ChannelOpenHandle, Msg},
    Channel,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
    time::timeout,
};

struct LoopbackPeer {
    held_reply: Option<oneshot::Sender<ChannelOpenHandle>>,
    opened_control: bool,
}

impl server::Handler for LoopbackPeer {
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

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        _: &str,
        _: u32,
        _: &str,
        _: u32,
        reply: ChannelOpenHandle,
        _: &mut server::Session,
    ) -> Result<(), Self::Error> {
        // Establish one usable connection before holding the next open reply.
        if self.opened_control {
            if let Some(held_reply) = self.held_reply.take() {
                let _ = held_reply.send(reply);
                return Ok(());
            }
        }
        self.opened_control = true;
        reply.accept().await;
        tokio::spawn(async move {
            let mut stream = channel.into_stream();
            let mut byte = [0];
            if stream.read_exact(&mut byte).await.is_ok() {
                let _ = stream.write_all(&byte).await;
            }
        });
        Ok(())
    }
}

#[tokio::test]
async fn stop_closes_tunnel_while_peer_holds_channel_open_reply() {
    // Test observation bounds, independent of production deadlines.
    let setup_bound = Duration::from_secs(5);
    let observation_window = Duration::from_secs(1);
    let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
    let fingerprint = public_key_fingerprint_sha256(key.public_key());
    let config = Arc::new(server::Config {
        keys: vec![key],
        ..server::Config::default()
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let peer_port = listener.local_addr().unwrap().port();
    let (held_reply_tx, held_reply_rx) = oneshot::channel();
    let peer = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let session = server::run_stream(
            config,
            socket,
            LoopbackPeer {
                held_reply: Some(held_reply_tx),
                opened_control: false,
            },
        )
        .await
        .unwrap();
        let _ = session.await;
    });
    let tunnel = tokio::task::spawn_blocking(move || {
        start_loopback_tunnel_blocking(NativeSshLoopbackTunnelRequest {
            request_id: "held-tunnel-open".into(),
            host: "127.0.0.1".into(),
            port: peer_port,
            username: "fixture".into(),
            auth: NativeSshAuthRequest {
                username: "fixture".into(),
                password: Some("fixture".into()),
                private_key_pem: None,
                private_key_passphrase: None,
                private_key_passphrase_attempts: 0,
                keyboard_interactive_answers: Vec::new(),
            },
            host_key_verification: NativeSshHostKeyVerification::AcceptOnce {
                fingerprint_sha256: fingerprint,
            },
            connect_timeout_ms: 5_000,
            auth_timeout_ms: 5_000,
            destination_host: "127.0.0.1".into(),
            destination_port: 80,
            requested_local_port: None,
        })
        .unwrap()
    })
    .await
    .unwrap();

    let local_address = ("127.0.0.1", tunnel.local_port);
    let mut control = TcpStream::connect(local_address).await.unwrap();
    control.write_all(b"c").await.unwrap();
    let mut byte = [0];
    timeout(setup_bound, control.read_exact(&mut byte))
        .await
        .expect("control channel replied")
        .unwrap();
    assert_eq!(byte, *b"c");
    drop(control);

    let mut opening = TcpStream::connect(local_address).await.unwrap();
    let held_reply = timeout(setup_bound, held_reply_rx)
        .await
        .expect("peer received channel open")
        .unwrap();

    let mut later = TcpStream::connect(local_address).await.unwrap();
    later.write_all(b"l").await.unwrap();
    let later_elapsed = Instant::now();
    let later_reply = timeout(observation_window, later.read_exact(&mut byte)).await;
    eprintln!(
        "Later connection received reply: {} after {:?}",
        matches!(later_reply, Ok(Ok(_))),
        later_elapsed.elapsed()
    );

    let start = Instant::now();
    stop_loopback_tunnel(&tunnel.native_tunnel_id);
    let dispatched = start.elapsed();
    let mut peer = peer;
    let peer_closed = timeout(observation_window, &mut peer).await;
    let elapsed = start.elapsed();
    let listener_released = TcpListener::bind(local_address).await.is_ok();
    let opening_closed = match timeout(Duration::ZERO, opening.read(&mut byte)).await {
        Ok(Ok(0)) => true,
        Ok(Err(error)) => error.kind() == std::io::ErrorKind::ConnectionReset,
        _ => false,
    };
    eprintln!(
        "Stop dispatch: {dispatched:?}; after {elapsed:?}: peer closed={}, local port released={listener_released}, opening socket closed={opening_closed}",
        peer_closed.is_ok()
    );

    // Release the test with the peer still holding the reply until after observation.
    drop(held_reply);
    let closed = peer_closed.expect("Stop must end the SSH session before the open reply");
    closed.unwrap();
    assert!(listener_released, "Stop must release the local port");
    assert!(opening_closed, "Stop must close the accepted socket");
    later_reply
        .expect("an unrelated local connection must get a reply while the first open is pending")
        .unwrap();
}
