use crate::{verified_remote_endpoint_id, IrohAlpn, IrohCapProfile, IrohError, Result};
use futures_util::future::{BoxFuture, FutureExt, WeakShared};
use std::sync::{Arc, Mutex};

type DialResult = std::result::Result<iroh::endpoint::Connection, Arc<IrohError>>;
type PendingDial = WeakShared<BoxFuture<'static, DialResult>>;

struct ConnectionState {
    current: iroh::endpoint::Connection,
    dial: Option<PendingDial>,
    closed: bool,
}

/// Authenticated connection custody shared by native tunnel listeners. A local
/// stream reuses a healthy connection or replaces a closed one on demand; no
/// idle reconnect task or retry policy runs beside the listener's lifecycle.
pub(crate) struct TunnelConnection {
    endpoint: iroh::Endpoint,
    remote: iroh::EndpointAddr,
    remote_id: iroh::EndpointId,
    alpn: IrohAlpn,
    cap_profile: IrohCapProfile,
    state: Mutex<ConnectionState>,
}

impl TunnelConnection {
    pub(crate) async fn connect(
        endpoint: iroh::Endpoint,
        remote: iroh::EndpointAddr,
        remote_id: iroh::EndpointId,
        alpn: IrohAlpn,
        cap_profile: IrohCapProfile,
    ) -> Result<Self> {
        let connection =
            dial_connection(&endpoint, remote.clone(), remote_id, alpn, cap_profile).await?;
        Ok(Self {
            endpoint,
            remote,
            remote_id,
            alpn,
            cap_profile,
            state: Mutex::new(ConnectionState {
                current: connection,
                dial: None,
                closed: false,
            }),
        })
    }

    pub(crate) fn current(&self) -> iroh::endpoint::Connection {
        self.state
            .lock()
            .expect("tunnel connection")
            .current
            .clone()
    }

    pub(crate) async fn for_local_stream(self: &Arc<Self>) -> DialResult {
        let dial = {
            let mut state = self.state.lock().expect("tunnel connection");
            if state.closed {
                return Err(Arc::new(IrohError::TransportClosed));
            }
            if state.current.close_reason().is_none() {
                return Ok(state.current.clone());
            }
            if let Some(dial) = state.dial.as_ref().and_then(WeakShared::upgrade) {
                dial
            } else {
                let owner = Arc::clone(self);
                let dial = async move {
                    let result = dial_connection(
                        &owner.endpoint,
                        owner.remote.clone(),
                        owner.remote_id,
                        owner.alpn,
                        owner.cap_profile,
                    )
                    .await
                    .map_err(Arc::new);
                    let mut state = owner.state.lock().expect("tunnel connection");
                    state.dial = None;
                    if state.closed {
                        if let Ok(connection) = &result {
                            connection.close(0u32.into(), b"tunnel_released");
                        }
                        return Err(Arc::new(IrohError::TransportClosed));
                    }
                    if let Ok(connection) = &result {
                        state.current = connection.clone();
                    }
                    result
                }
                .boxed()
                .shared();
                // Waiters share either outcome. If all leave, the dial is dropped.
                state.dial = dial.downgrade();
                dial
            }
        };
        dial.await
    }

    pub(crate) fn close(&self, reason: &[u8]) {
        let mut state = self.state.lock().expect("tunnel connection");
        state.closed = true;
        state.current.close(0u32.into(), reason);
    }
}

async fn dial_connection(
    endpoint: &iroh::Endpoint,
    remote: iroh::EndpointAddr,
    remote_id: iroh::EndpointId,
    alpn: IrohAlpn,
    cap_profile: IrohCapProfile,
) -> Result<iroh::endpoint::Connection> {
    let connecting = endpoint
        .connect_with_opts(
            remote,
            alpn.as_bytes(),
            iroh::endpoint::ConnectOptions::new()
                .with_transport_config(cap_profile.transport_config()?),
        )
        .await
        .map_err(IrohError::from)?;
    let connection = connecting.await.map_err(IrohError::from)?;
    verified_remote_endpoint_id(connection.remote_id(), remote_id)?;
    Ok(connection)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::Ipv4Addr, time::Duration};

    async fn direct_endpoint(alpns: Vec<Vec<u8>>) -> iroh::Endpoint {
        iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
            .alpns(alpns)
            .relay_mode(iroh::RelayMode::Disabled)
            .bind_addr((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .bind()
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn closing_the_tunnel_refuses_a_late_successful_redial() {
        let alpn = IrohAlpn::HomeTunnel;
        let server = direct_endpoint(vec![alpn.as_bytes().to_vec()]).await;
        let client = direct_endpoint(vec![]).await;
        let remote = server.addr();
        tokio::time::timeout(Duration::from_secs(10), async {
            let (owner, initial_peer) = tokio::join!(
                TunnelConnection::connect(client.clone(), remote, server.id(), alpn, IrohCapProfile::HomeInteractive),
                async { server.accept().await.unwrap().accept().unwrap().await.unwrap() },
            );
            let owner = Arc::new(owner.unwrap());
            initial_peer.close(0u32.into(), b"retired-peer");
            let incumbent = owner.current();
            incumbent.closed().await;

            let redial = tokio::spawn({
                let owner = Arc::clone(&owner);
                async move { owner.for_local_stream().await }
            });
            // The remote received the redial, but its handshake cannot complete
            // until the transport accepts it. Close at that exact boundary.
            let incoming = server.accept().await.unwrap();
            owner.close(b"tunnel_released");
            let replacement = incoming.accept().unwrap().await;
            let result = redial.await.unwrap();
            assert!(matches!(result, Err(error) if *error == IrohError::TransportClosed),
                "a redial completing after close must refuse the waiting stream");
            assert!(matches!(owner.for_local_stream().await, Err(error) if *error == IrohError::TransportClosed));
            if let Ok(peer) = replacement {
                peer.closed().await;
            }
        }).await.expect("loopback connects and closes through the real QUIC handshake");
        client.close().await;
        server.close().await;
    }
}
