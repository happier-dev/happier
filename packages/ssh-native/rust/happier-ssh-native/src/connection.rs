use std::sync::Arc;
use std::sync::Mutex;

use russh::client::{self, Config, Handler};
use russh::keys::PublicKeyOrCertificate;
use tokio::time::{timeout, Duration};

use crate::error::NativeSshError;
use crate::host_key::{
    build_changed_prompt, build_prompt, expected_host_key_fingerprint,
    public_key_fingerprint_sha256, verify_host_key_decision, HostKeyPrompter,
};
use crate::types::{NativeSshExecRequest, NativeSshHostKeyPrompt};

#[derive(Clone)]
pub struct ClientHandler {
    request: Arc<NativeSshExecRequest>,
    prompter: Arc<dyn HostKeyPrompter>,
    observed_prompt: Arc<Mutex<Option<NativeSshHostKeyPrompt>>>,
}

impl ClientHandler {
    pub fn new(
        request: NativeSshExecRequest,
        prompter: Arc<dyn HostKeyPrompter>,
        observed_prompt: Arc<Mutex<Option<NativeSshHostKeyPrompt>>>,
    ) -> Self {
        Self {
            request: Arc::new(request),
            prompter,
            observed_prompt,
        }
    }
}

impl Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        host_identity: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = host_identity else {
            // Happier pins raw host keys. Certificate authority trust is not configured.
            return Ok(false);
        };
        let request = &self.request;
        let fingerprint = public_key_fingerprint_sha256(key);
        if verify_host_key_decision(&request.host_key_verification, &fingerprint) {
            return Ok(true);
        }
        if !matches!(
            request.host_key_verification,
            crate::types::NativeSshHostKeyVerification::Prompt
        ) {
            if let Some(existing) = expected_host_key_fingerprint(&request.host_key_verification) {
                if let Ok(mut observed) = self.observed_prompt.lock() {
                    *observed = Some(build_changed_prompt(request, key, existing));
                }
            }
            return Ok(false);
        }
        let prompt = build_prompt(request, key);
        if let Ok(mut observed) = self.observed_prompt.lock() {
            *observed = Some(prompt.clone());
        }
        let response = self.prompter.prompt(prompt);
        Ok(verify_host_key_decision(&response, &fingerprint))
    }
}

pub async fn connect(
    request: NativeSshExecRequest,
    prompter: Arc<dyn HostKeyPrompter>,
) -> Result<client::Handle<ClientHandler>, NativeSshError> {
    let config = Arc::new(Config::default());
    let timeout_ms = request.connect_timeout_ms.max(1);
    let target = (request.host.clone(), request.port);
    let observed_prompt = Arc::new(Mutex::new(None));
    let result = timeout(
        Duration::from_millis(timeout_ms),
        client::connect(
            config,
            target,
            ClientHandler::new(request, prompter, Arc::clone(&observed_prompt)),
        ),
    )
    .await
    .map_err(|_| NativeSshError::new("connection-failed", "Native SSH connection timed out."))?;
    match result {
        Ok(handle) => Ok(handle),
        Err(error) => {
            if let Ok(mut observed) = observed_prompt.lock() {
                if let Some(prompt) = observed.take() {
                    if prompt.status == "changed" {
                        return Err(NativeSshError::host_key_mismatch(prompt));
                    }
                    return Err(NativeSshError::host_key_untrusted(prompt));
                }
            }
            Err(map_connection_error(error))
        }
    }
}

fn map_connection_error(error: russh::Error) -> NativeSshError {
    if is_intercepted_ssh_transport_error(&error) {
        return NativeSshError::new(
            "network-captive-portal",
            "SSH transport was intercepted before the SSH banner.",
        );
    }
    NativeSshError::new("connection-failed", "Native SSH connection failed.")
}

fn is_intercepted_ssh_transport_error(error: &russh::Error) -> bool {
    match error {
        russh::Error::Version
        | russh::Error::KexInit
        | russh::Error::Kex
        | russh::Error::PacketSize(_)
        | russh::Error::PacketAuth
        | russh::Error::DecryptionError
        | russh::Error::StrictKeyExchangeViolation { .. } => true,
        russh::Error::IO(io_error) => matches!(
            io_error.kind(),
            std::io::ErrorKind::InvalidData | std::io::ErrorKind::UnexpectedEof
        ),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_invalid_ssh_banner_to_captive_portal_diagnostic() {
        let error = map_connection_error(russh::Error::Version);

        assert_eq!(error.code, "network-captive-portal");
    }

    #[test]
    fn keeps_refused_connections_as_connection_failed() {
        let error = map_connection_error(russh::Error::IO(std::io::Error::new(
            std::io::ErrorKind::ConnectionRefused,
            "refused",
        )));

        assert_eq!(error.code, "connection-failed");
    }
}
