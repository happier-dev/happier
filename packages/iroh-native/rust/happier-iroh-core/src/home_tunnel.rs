use crate::endpoint::{
    accept_first_application_stream, ConsumerRegistration,
    ConsumerSlot, CONSUMER_CHANNEL_CAPACITY,
};
use crate::stream::pump_bidirectional;
use crate::tunnel_connection::TunnelConnection;
use crate::{
    snapshot_for_connection, validate_loopback_bind_addr, validate_loopback_target,
    AcceptedIrohConnection, IrohAlpn, IrohError, IrohPathSnapshot, Result,
    TUNNEL_PREAMBLE,
};
use iroh::RelayUrl;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::str::FromStr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};
use tokio::task::{JoinHandle, JoinSet};

/// Bounded resource-safety window for reading the one-byte tunnel preamble.
/// A peer that neither sends a valid preamble nor closes within this budget
/// gets its stream reset; no local TCP connection is ever opened first.
pub const PREAMBLE_READ_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy)]
pub struct HomeAcceptorConfig {
    pub target: SocketAddr,
}

impl Default for HomeAcceptorConfig {
    fn default() -> Self {
        Self {
            target: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 3000),
        }
    }
}

/// Accept-only status for the Home acceptor: metadata and counters, never
/// payload bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HomeAcceptorStatus {
    pub running: bool,
    pub connections_accepted: u64,
    pub connections_active: u64,
    pub streams_accepted: u64,
    pub streams_rejected: u64,
    pub last_path: Option<IrohPathSnapshot>,
}

/// Stream-level counters owned by the acceptor's own pump loops. Connection
/// admission/refusal/path accounting lives in the endpoint dispatcher's
/// per-ALPN slot and is observed through it.
#[derive(Default)]
struct AcceptorState {
    streams_accepted: AtomicU64,
    streams_rejected: AtomicU64,
}

/// Home-side consumer of the endpoint's single ALPN dispatcher. The
/// [`crate::IrohEndpoint`] owns the one incoming accept loop; this acceptor
/// registers as the `happier/home-tunnel/1` consumer, receives only
/// Home-dispatched authenticated connections, and forwards every accepted
/// stream to the configured loopback Home origin after a bounded one-byte
/// preamble check; no peer-selected destination is ever interpreted. The
/// endpoint's incoming-service profile is enforced per connection at the QUIC
/// transport boundary.
pub struct HomeAcceptor {
    task: JoinHandle<()>,
    shutdown: watch::Sender<bool>,
    state: Arc<AcceptorState>,
    slot: Arc<ConsumerSlot>,
    _registration: ConsumerRegistration,
}

impl HomeAcceptor {
    pub fn start(endpoint: &crate::IrohEndpoint, config: HomeAcceptorConfig) -> Result<Self> {
        validate_loopback_target(&config.target.ip().to_string(), config.target.port())?;
        let (sender, mut receiver) = mpsc::channel(CONSUMER_CHANNEL_CAPACITY);
        // Acquires the exclusive Home consumer slot. A second live acceptor
        // (a second accept owner) fails typed instead of racing the first.
        let registration = endpoint.register_consumer(IrohAlpn::HomeTunnel, sender)?;
        let slot = registration.slot().clone();
        let state = Arc::new(AcceptorState::default());
        let loop_state = Arc::clone(&state);
        let (shutdown, mut shutdown_rx) = watch::channel(false);
        // The consumer loop owns the per-connection JoinSet: shutdown signals
        // every nested connection/stream task, then joins it before public stop
        // returns. Completed connection tasks are reaped as they finish.
        let task = tokio::spawn(async move {
            let mut connections: JoinSet<()> = JoinSet::new();
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => { break; }
                    accepted = receiver.recv() => {
                        let Some(accepted) = accepted else {
                            // Registration released or endpoint shut down.
                            break;
                        };
                        let connection_state = Arc::clone(&loop_state);
                        let connection_shutdown = shutdown_rx.clone();
                        connections.spawn(async move {
                            pump_connection(accepted, config.target, connection_state, connection_shutdown).await;
                        });
                    }
                    Some(_) = connections.join_next(), if !connections.is_empty() => {}
                }
            }
            connections.shutdown().await;
        });
        Ok(Self {
            task,
            shutdown,
            state,
            slot,
            _registration: registration,
        })
    }

    pub fn status(&self) -> HomeAcceptorStatus {
        let running = !self.task.is_finished();
        let counters = &self.slot.counters;
        HomeAcceptorStatus {
            running,
            connections_accepted: counters.connections_accepted.load(Ordering::Relaxed),
            connections_active: counters.connections_active.load(Ordering::Relaxed),
            streams_accepted: self.state.streams_accepted.load(Ordering::Relaxed),
            streams_rejected: self.state.streams_rejected.load(Ordering::Relaxed),
            last_path: counters.last_path.lock().ok().and_then(|slot| slot.clone()),
        }
    }

    /// Stops the acceptor: the consumer loop is aborted and the Home ALPN
    /// registration is released with the acceptor, so the same live endpoint
    /// can start a fresh acceptor without a stale registration.
    pub fn stop(self) {
        let _ = self.shutdown.send(true);
    }

    /// Stops the acceptor and waits until its consumer task has joined every
    /// nested connection/stream pump and released the ALPN registration.
    pub async fn stop_and_wait(mut self) {
        let _ = self.shutdown.send(true);
        let _ = (&mut self.task).await;
    }
}

impl Drop for HomeAcceptor {
    fn drop(&mut self) {
        let _ = self.shutdown.send(true);
        self.task.abort();
        // `_registration` releases the Home ALPN slot when dropped.
    }
}

/// Streams on one dispatched Home connection. The QUIC transport config
/// already rejects streams beyond the profile cap; this loop accepts
/// everything the transport admitted and gives each stream one fixed-target
/// TCP connection. Completed stream tasks are reaped as they finish. The
/// dispatched connection's endpoint cap lease is released when this pump ends.
///
/// The connection's first stream must arrive inside the endpoint's
/// pre-application custody window; after it has, the loop keeps waiting for
/// further streams for as long as the peer holds the connection open, which is
/// what long-lived Socket.IO sockets rely on.
async fn pump_connection(
    accepted: AcceptedIrohConnection,
    target: SocketAddr,
    state: Arc<AcceptorState>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let mut streams: JoinSet<()> = JoinSet::new();
    let Some((send, recv)) = accept_first_application_stream(&accepted.connection).await else {
        // No first stream: the connection is closed and dropping `accepted`
        // (including its endpoint cap lease) drains the admission.
        return;
    };
    let first_stream_state = Arc::clone(&state);
    streams.spawn(async move {
        pump_stream(send, recv, target, first_stream_state).await;
    });
    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => { break; }
            opened = accepted.connection.accept_bi() => {
                match opened {
                    Ok((send, recv)) => {
                        // Stream accounting happens in `pump_stream` at the preamble
                        // boundary, not here: only a stream that progresses past the
                        // mandatory valid preamble is accepted.
                        let stream_state = Arc::clone(&state);
                        streams.spawn(async move {
                            pump_stream(send, recv, target, stream_state).await;
                        });
                    }
                    Err(_) => break,
                }
            }
            // Reap completed stream tasks instead of retaining them for the
            // lifetime of the connection.
            Some(_) = streams.join_next(), if !streams.is_empty() => {}
        }
    }
    streams.shutdown().await;
    // Dropping `accepted` (including its endpoint cap lease) drains admission.
}

/// One tunneled stream: bounded preamble read → fixed-target TCP connect →
/// bidirectional copy with half-close. Invalid, short, or timed-out preambles
/// reset the stream without ever opening the fixed target; no payload is ever
/// logged.
///
/// This is the single stream-accounting point: exactly one of `streams_accepted`
/// (progressed past the mandatory valid preamble, recorded before any target
/// contact) or `streams_rejected` (invalid, short, EOF, or timed-out preamble)
/// is recorded once per stream.
async fn pump_stream(
    mut send: iroh::endpoint::SendStream,
    mut recv: iroh::endpoint::RecvStream,
    target: SocketAddr,
    state: Arc<AcceptorState>,
) {
    let mut preamble = [0u8; 1];
    let read = tokio::time::timeout(PREAMBLE_READ_TIMEOUT, recv.read_exact(&mut preamble)).await;
    let preamble_ok = matches!(read, Ok(Ok(()))) && preamble[0] == TUNNEL_PREAMBLE;
    if !preamble_ok {
        state.streams_rejected.fetch_add(1, Ordering::Relaxed);
        // Fail closed at the stream: reset it and never touch the target.
        let _ = send.reset(0u32.into());
        return;
    }
    // Accepted exactly here — past the mandatory valid preamble, before any
    // target contact; the paired rejection branch above keeps this the one
    // accounting point per stream (no double counting, no race: one task per
    // stream owns its counter decision).
    state.streams_accepted.fetch_add(1, Ordering::Relaxed);
    let Ok(mut socket) = TcpStream::connect(target).await else {
        let _ = send.reset(0u32.into());
        return;
    };
    let (mut socket_read, mut socket_write) = socket.split();
    pump_bidirectional(&mut socket_read, &mut socket_write, &mut recv, &mut send).await;
}

#[derive(Debug, Clone)]
pub struct HomeTunnelConfig {
    pub endpoint_id: String,
    pub bind_addr: SocketAddr,
    /// Explicit direct addresses learned from the endpoint descriptor.
    ///
    /// Iroh's `EndpointId` is an identity only; without an address lookup
    /// service a client must provide at least one transport address.
    pub direct_addresses: Vec<SocketAddr>,
    /// Validated relay hints for the remote endpoint (used only when the local
    /// relay selection permits them).
    pub relay_urls: Vec<RelayUrl>,
}

impl Default for HomeTunnelConfig {
    fn default() -> Self {
        Self {
            endpoint_id: String::new(),
            bind_addr: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0),
            direct_addresses: Vec::new(),
            relay_urls: Vec::new(),
        }
    }
}

/// Status for one Home tunnel lease: metadata and honest path telemetry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HomeTunnelStatus {
    pub local_origin: String,
    pub connection_active: bool,
    pub streams_opened: u64,
    pub observed_path: Option<IrohPathSnapshot>,
}

#[derive(Default)]
struct TunnelState {
    streams_opened: AtomicU64,
    #[cfg(test)]
    streams_queued: AtomicU64,
    #[cfg(test)]
    streams_finished: AtomicU64,
}

/// Client-side loopback dialer. The tunnel connects to the descriptor endpoint
/// once per healthy connection and multiplexes local TCP streams over it.
/// The next local connection replaces a closed QUIC connection through the
/// shared tunnel connection owner. The returned origin is ephemeral and must
/// not be persisted as a Home profile URL; no background retry runs here.
pub struct HomeTunnel {
    origin: String,
    local_addr: SocketAddr,
    remote_endpoint_id: String,
    connection: Arc<TunnelConnection>,
    task: JoinHandle<()>,
    shutdown: watch::Sender<bool>,
    state: Arc<TunnelState>,
}

// Neither observer consumes payload bytes or treats normal FIN as abandonment.
#[cfg(not(windows))]
async fn wait_for_socket_error(socket: &TcpStream) {
    let _ = socket.async_io(tokio::io::Interest::ERROR, || match socket.take_error()? {
        Some(error) => Err::<(), _>(error),
        None => Err(std::io::ErrorKind::WouldBlock.into()),
    }).await;
}

#[cfg(windows)]
#[path = "home_tunnel_socket_error_windows.rs"]
mod socket_error_windows;
#[cfg(windows)]
use socket_error_windows::wait_for_socket_error;

impl HomeTunnel {
    pub async fn start(endpoint: &crate::IrohEndpoint, config: HomeTunnelConfig) -> Result<Self> {
        validate_loopback_bind_addr(config.bind_addr)?;
        endpoint.ensure_relay_urls(&config.relay_urls).await?;
        let endpoint_id = iroh::EndpointId::from_str(&config.endpoint_id)
            .map_err(|_| IrohError::InvalidDescriptor)?;
        let mut remote = iroh::EndpointAddr::new(endpoint_id);
        for url in &config.relay_urls {
            remote = remote.with_relay_url(url.clone());
        }
        for addr in &config.direct_addresses {
            remote = remote.with_ip_addr(*addr);
        }
        // Authenticate the requested Home before publishing its local listener.
        let connection = Arc::new(TunnelConnection::connect(
            endpoint.endpoint(), remote, endpoint_id, IrohAlpn::HomeTunnel,
            crate::IrohCapProfile::HomeInteractive,
        ).await?);
        let remote_endpoint_id = connection.current().remote_id().to_string();
        let listener = TcpListener::bind(config.bind_addr)
            .await
            .map_err(|_| IrohError::LoopbackBindFailed)?;
        let local_addr = listener
            .local_addr()
            .map_err(|_| IrohError::LoopbackBindFailed)?;

        let state = Arc::new(TunnelState::default());
        let loop_connection = connection.clone();
        let loop_state = Arc::clone(&state);
        let (shutdown, mut shutdown_rx) = watch::channel(false);
        let task = tokio::spawn(async move {
            let mut streams = JoinSet::new();
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => { break; }
                    accepted = listener.accept() => {
                        let Ok((mut socket, _)) = accepted else { break };
                        loop_state.streams_opened.fetch_add(1, Ordering::Relaxed);
                        let stream_connection = loop_connection.clone();
                        #[cfg(test)]
                        let stream_state = loop_state.clone();
                        streams.spawn(async move {
                            // Peek only until the first request byte or observable
                            // EOF/reset. Leave the body in TCP's bounded buffers while
                            // acquisition waits, so the uploader keeps backpressure.
                            // FIN behind unread bytes is a valid request half-close:
                            // the ordinary pump forwards those bytes and EOF in order.
                            let acquire = async {
                                let connection = stream_connection.for_local_stream().await.ok()?;
                                let (mut send, recv) = connection.open_bi().await.ok()?;
                                send.write_all(&[TUNNEL_PREAMBLE]).await.ok()?;
                                Some((send, recv))
                            };
                            tokio::pin!(acquire);
                            let mut first_byte = [0u8; 1];
                            let acquired = tokio::select! {
                                biased;
                                opened = &mut acquire => opened,
                                peeked = socket.peek(&mut first_byte) => {
                                    if !matches!(peeked, Ok(n) if n > 0) {
                                        return;
                                    }
                                    #[cfg(test)]
                                    stream_state.streams_queued.fetch_add(1, Ordering::Relaxed);
                                    tokio::select! {
                                        opened = &mut acquire => opened,
                                        _ = wait_for_socket_error(&socket) => None,
                                    }
                                }
                            };
                            let Some((mut send, mut recv)) = acquired else { return };
                            let (mut socket_read, mut socket_write) = socket.split();
                            pump_bidirectional(
                                &mut socket_read,
                                &mut socket_write,
                                &mut recv,
                                &mut send,
                            )
                            .await;
                        });
                    }
                    Some(_) = streams.join_next(), if !streams.is_empty() => {
                        #[cfg(test)]
                        loop_state.streams_finished.fetch_add(1, Ordering::Relaxed);
                    }
                }
            }
            streams.shutdown().await;
            loop_connection.close(b"tunnel_released");
        });
        Ok(Self {
            origin: format!("http://{}:{}", local_addr.ip(), local_addr.port()),
            local_addr,
            remote_endpoint_id,
            connection,
            task,
            shutdown,
            state,
        })
    }

    pub fn local_origin(&self) -> Result<String> {
        Ok(self.origin.clone())
    }

    pub fn local_addr(&self) -> Result<SocketAddr> {
        Ok(self.local_addr)
    }

    /// The authenticated identity of the connected Home endpoint, verified
    /// against the requested descriptor at start. Hosts report this instead of
    /// echoing the requested descriptor string back to callers.
    pub fn remote_endpoint_id(&self) -> &str {
        &self.remote_endpoint_id
    }

    pub fn status(&self) -> HomeTunnelStatus {
        HomeTunnelStatus {
            local_origin: self.origin.clone(),
            connection_active: !self.task.is_finished() && self.connection.current().close_reason().is_none(),
            streams_opened: self.state.streams_opened.load(Ordering::Relaxed),
            // Live observation: the currently selected path of the lease's
            // one reused Iroh connection. Direct/relay only when actually
            // observed, `unknown` otherwise; path migration is telemetry, so
            // status reflects it without touching the logical connection.
            observed_path: Some(snapshot_for_connection(&self.connection.current())),
        }
    }

    /// Releases this lease only: the loopback listener and the lease's shared
    /// Iroh connection close; the underlying process endpoint (and any sibling
    /// lease) stays healthy. Explicit endpoint shutdown is owned by the
    /// endpoint manager.
    pub fn stop(self) {
        let _ = self.shutdown.send(true);
        self.connection.close(b"tunnel_released");
    }

    /// Releases the lease and waits until the loopback accept task has joined
    /// all active local socket pumps. Native lifecycle APIs use this form
    /// because reporting a completed release while the old runtime origin still
    /// accepts sockets would let callers publish or reuse a resource they no
    /// longer own.
    pub async fn stop_and_wait(self) {
        let _ = self.shutdown.send(true);
        self.connection.close(b"tunnel_released");
        let _ = self.task.await;
    }
}

#[cfg(test)]
mod acquisition_tests {
    use super::*;
    use crate::{EndpointConfig, IrohEndpoint, RelayPolicy};
    use std::future::{poll_fn, Future};
    use std::task::Poll;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    type Streams = Vec<(iroh::endpoint::SendStream, iroh::endpoint::RecvStream)>;

    // Hold real QUIC streams until peer stream credit is exhausted. No mocked
    // domain owner: open_bi is stalled by the real transport's flow control.
    async fn stalled_tunnel() -> (
        IrohEndpoint, IrohEndpoint, HomeTunnel, AcceptedIrohConnection, (Streams, Streams),
    ) {
        let config = EndpointConfig {
            relay_policy: RelayPolicy::Disabled,
            ..EndpointConfig::default()
        };
        let server = IrohEndpoint::bind(&config).await.unwrap();
        let client = IrohEndpoint::bind(&config).await.unwrap();
        let (tx, mut rx) = mpsc::channel(CONSUMER_CHANNEL_CAPACITY);
        let registration = server.register_consumer(IrohAlpn::HomeTunnel, tx).unwrap();
        let direct = server.endpoint().addr().ip_addrs().next().copied().unwrap();
        let tunnel = HomeTunnel::start(&client, HomeTunnelConfig {
            endpoint_id: server.id().to_string(),
            direct_addresses: vec![direct],
            ..HomeTunnelConfig::default()
        }).await.unwrap();
        let accepted = rx.recv().await.unwrap();
        let connection = tunnel.connection.current();
        let mut streams = Vec::new();
        loop {
            let open = connection.open_bi();
            tokio::pin!(open);
            let opened = poll_fn(|cx| Poll::Ready(match open.as_mut().poll(cx) {
                Poll::Ready(result) => Some(result.unwrap()),
                Poll::Pending => None,
            })).await;
            let Some(stream) = opened else { break };
            streams.push(stream);
        }
        assert!(!streams.is_empty(), "fixture must first open real streams successfully");
        // Materialize and accept the held streams so the later control reads
        // the newly admitted stream, not an implicitly opened lower stream ID.
        let mut incoming = Vec::new();
        for (send, _) in &mut streams {
            send.write_all(&[TUNNEL_PREAMBLE]).await.unwrap();
            incoming.push(accepted.connection.accept_bi().await.unwrap());
        }
        // The received connection owns its admission; no acceptor pump is
        // started, so neither the streams nor their credit can be released.
        drop(registration);
        (server, client, tunnel, accepted, (streams, incoming))
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn sustained_upload_backpressures_while_stream_credit_is_stalled() {
        // Observe the actual host's kernel TCP buffering boundary instead of
        // inventing a tunnel upload limit. Neither endpoint has overridden
        // these auto-tuning maxima. The test only keeps one chunk in memory.
        fn tcp_buffer_max(name: &str) -> usize {
            std::fs::read_to_string(format!("/proc/sys/net/ipv4/{name}"))
                .unwrap().split_whitespace().last().unwrap().parse().unwrap()
        }
        let kernel_buffers = tcp_buffer_max("tcp_rmem") + tcp_buffer_max("tcp_wmem");
        let upload_bytes = kernel_buffers * 4;
        let (server, client, tunnel, _accepted, _streams) = stalled_tunnel().await;
        let mut local = TcpStream::connect(tunnel.local_addr().unwrap()).await.unwrap();
        let chunk = [b'z'; 64 * 1024];
        let mut written = 0;
        let upload = tokio::time::timeout(Duration::from_secs(5), async {
            while written < upload_bytes {
                let size = chunk.len().min(upload_bytes - written);
                let count = local.write(&chunk[..size]).await.unwrap();
                assert!(count > 0);
                written += count;
            }
        }).await;
        eprintln!("stalled upload accepted {written} bytes; kernel buffer maxima total {kernel_buffers}; offered {upload_bytes}");
        drop(local);
        tunnel.stop_and_wait().await;
        client.shutdown().await;
        server.shutdown().await;
        assert!(upload.is_err() && written <= kernel_buffers * 2,
            "stalled native acquisition must retain TCP backpressure instead of draining the upload: accepted {written} bytes beyond kernel buffering {kernel_buffers}");
    }

    #[tokio::test]
    async fn empty_local_eof_cancels_stalled_open_bi() {
        let (server, client, tunnel, _accepted, _streams) = stalled_tunnel().await;
        let mut local = TcpStream::connect(tunnel.local_addr().unwrap()).await.unwrap();
        local.shutdown().await.unwrap();
        let mut byte = [0u8; 1];
        let closed = tokio::time::timeout(Duration::from_secs(5), local.read(&mut byte)).await;
        // Capture the observation before teardown, which would otherwise mask
        // the leak by cancelling the owning JoinSet itself.
        tunnel.stop_and_wait().await;
        client.shutdown().await;
        server.shutdown().await;
        assert!(matches!(closed, Ok(Ok(0)) | Ok(Err(_))),
            "empty local EOF must release the accepted socket without QUIC credit");
    }

    #[tokio::test]
    async fn quic_close_settles_credit_blocked_open_bi() {
        let (server, client, tunnel, accepted, _streams) = stalled_tunnel().await;
        let connection = tunnel.connection.current();
        let open = connection.open_bi();
        tokio::pin!(open);
        assert!(poll_fn(|cx| Poll::Ready(open.as_mut().poll(cx).is_pending())).await);
        let mut local = TcpStream::connect(tunnel.local_addr().unwrap()).await.unwrap();
        local.write_all(b"queued request").await.unwrap();
        accepted.connection.close(0u32.into(), b"test_peer_closed");
        let mut byte = [0u8; 1];
        let local_closed = tokio::time::timeout(Duration::from_secs(5), local.read(&mut byte)).await;
        let closed = tokio::time::timeout(Duration::from_secs(5), &mut open).await;
        tunnel.stop_and_wait().await;
        client.shutdown().await;
        server.shutdown().await;
        assert!(matches!(closed, Ok(Err(_))),
            "closed QUIC must wake a blocked stream open");
        assert!(matches!(local_closed, Ok(Ok(0)) | Ok(Err(_))),
            "closed QUIC must release the accepted local socket despite unread request bytes");
    }

    #[tokio::test]
    async fn real_caller_abandonment_releases_acquisition_and_valid_half_close_is_lossless() {
        let (server, client, tunnel, accepted, streams) = stalled_tunnel().await;
        // The real CLI/daemon carrier owns cancellation. Exercise it across
        // the actual Node -> TCP -> native acquisition handoff, before credit
        // recovery; a test-only task completion counter observes socket release.
        // The CLI's source needs the repository's source loader.
        let mut caller = std::process::Command::new("node")
            .current_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../apps/cli"))
            .args(["--conditions=happier-source", "--import", "../../packages/cli-common/registerSourceRuntime.mjs"])
            .arg("src/daemon/peer/iroh/homeCarrierAbandonment.fixture.mjs").arg(tunnel.local_origin().unwrap())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn().unwrap();
        // Loading the CLI source is fixture startup. Measure native acquisition
        // only after the real caller has started its upload.
        let mut stdout = caller.stdout.take().unwrap();
        let ready = tokio::task::spawn_blocking(move || {
            use std::io::Read;
            let mut marker = [0; 6];
            stdout.read_exact(&mut marker).is_ok() && &marker == b"ready\n"
        });
        if !matches!(tokio::time::timeout(Duration::from_secs(15), ready).await, Ok(Ok(true))) {
            let _ = caller.kill();
            let _ = caller.wait();
            tunnel.stop_and_wait().await;
            client.shutdown().await;
            server.shutdown().await;
            panic!("real carrier fixture must start its upload");
        }
        let queued = tokio::time::timeout(Duration::from_secs(5), async {
            while tunnel.state.streams_queued.load(Ordering::Relaxed) == 0 {
                tokio::task::yield_now().await;
            }
        }).await;
        if queued.is_ok() {
            use std::io::Write;
            caller.stdin.as_mut().unwrap().write_all(b"abort\n").unwrap();
        }
        let released = tokio::time::timeout(Duration::from_secs(5), async {
            while tunnel.state.streams_finished.load(Ordering::Relaxed) == 0 {
                tokio::task::yield_now().await;
            }
        }).await;
        // Only permit carrier teardown after observing native task completion.
        if released.is_ok() { drop(caller.stdin.take()); }
        let caller_exit = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(status) = caller.try_wait().unwrap() { break status; }
                tokio::task::yield_now().await;
            }
        }).await;
        if caller_exit.is_err() { let _ = caller.kill(); let _ = caller.wait(); }
        if queued.is_err() || released.is_err() || !caller_exit.as_ref().is_ok_and(|status| status.success()) {
            tunnel.stop_and_wait().await;
            client.shutdown().await;
            server.shutdown().await;
            assert!(queued.is_ok(), "real carrier must queue request bytes during acquisition");
            assert!(released.is_ok(), "real caller abandonment must release the accepted task before QUIC credit returns");
            assert!(caller_exit.as_ref().is_ok_and(|status| status.success()), "real caller fixture must exit successfully");
            return;
        }
        let mut local = TcpStream::connect(tunnel.local_addr().unwrap()).await.unwrap();
        let payload = [b'y'; 65];
        local.write_all(&payload).await.unwrap();
        local.shutdown().await.unwrap();
        let mut premature_byte = [0u8; 1];
        let premature_close = tokio::time::timeout(
            Duration::from_millis(50), local.read(&mut premature_byte),
        ).await;
        // Finish held streams so QUIC crosses its MAX_STREAMS threshold and returns real credit.
        for ((mut c_send, mut c_recv), (mut s_send, mut s_recv)) in streams.0.into_iter().zip(streams.1.into_iter()) {
            let _ = c_send.finish();
            let _ = s_send.finish();
            let _ = s_recv.read_to_end(16).await;
            let _ = c_recv.read_to_end(16).await;
        }
        let exchange = tokio::time::timeout(Duration::from_secs(5), async {
            let (mut send, mut recv) = accepted.connection.accept_bi().await.unwrap();
            // The real receiver waits for upload EOF before responding.
            let received = recv.read_to_end(payload.len() + 1).await.unwrap();
            assert_eq!(received[0], TUNNEL_PREAMBLE);
            assert_eq!(&received[1..], &payload);
            send.write_all(b"ok").await.unwrap();
            send.finish().unwrap();
            let mut response = Vec::new();
            local.read_to_end(&mut response).await.unwrap();
            assert_eq!(&response, b"ok");
        }).await;
        drop(local);
        tunnel.stop_and_wait().await;
        client.shutdown().await;
        server.shutdown().await;
        assert!(queued.is_ok(), "real carrier must queue request bytes during acquisition");
        assert!(caller_exit.as_ref().is_ok_and(|status| status.success()), "real caller fixture must exit successfully");
        assert!(released.is_ok(), "real caller abandonment must release the accepted task before QUIC credit returns");
        assert!(premature_close.is_err(),
            "request half-close must retain queued upload until stream credit returns");
        exchange.expect("resumed stream must preserve upload, directional EOF and response order");
    }
}
