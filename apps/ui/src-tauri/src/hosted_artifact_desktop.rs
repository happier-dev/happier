//! Dedicated desktop adapter for verified hosted-web Artifact bytes.
//!
//! This deliberately does not share `browser::DesktopBrowserState`: that host
//! owns external navigation, persistent profiles, diagnostics, devtools, and
//! an eval surface. This module consumes the existing Artifact token/locator
//! registration and Protocol-authored response table for a restricted,
//! nonpersistent Wry child only.

use crate::browser::{
    child_embedding_supported_for, resolve_current_desktop_browser_platform, DesktopBrowserPlatform,
};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use tauri::{AppHandle, Manager, Runtime, State, Window};

#[cfg(target_os = "macos")]
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, NSObject},
    AllocAnyThread, ClassType, DefinedClass,
};
#[cfg(target_os = "macos")]
use objc2_foundation::{
    NSDictionary, NSKeyValueChangeKey, NSKeyValueObservingOptions,
    NSObjectNSKeyValueObserverRegistration, NSObjectProtocol, NSString,
};
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
use std::borrow::Cow;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
use std::cell::RefCell;
#[cfg(target_os = "macos")]
use std::{ffi::c_void, ptr::null_mut};
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
use tauri::Emitter;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
use url::Url;

const CACHE_NAMESPACE: &str = "happier-plugin-ui-artifacts-v1";
const CACHE_DIRECTORY: &str = "hosted-artifacts-v1";
const DESKTOP_CACHE_BUDGET_BYTES: usize = 192 * 1024 * 1024;
const ARTIFACT_SCHEME: &str = "happier-hosted-artifact";
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
const HOST_EVENT: &str = "desktop-hosted-artifact-event";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StorageLocator {
    namespace: String,
    account_key_hash: String,
    artifact_key_hash: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CacheFileInput {
    relative_path: String,
    digest: String,
    byte_size: usize,
    bytes_base64: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CacheFileExpectation {
    relative_path: String,
    digest: String,
    byte_size: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CachedFileMetadata {
    relative_path: String,
    digest: String,
    byte_size: usize,
    stored_file_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CacheManifest {
    version: u8,
    identity_key_hash: String,
    last_accessed_order: u64,
    /// One persisted record is always the Artifact-owned exact file graph plus
    /// its declared entry. There is deliberately no entry-less variant beside
    /// that contract: no producer has ever written one.
    entry_relative_path: String,
    files: Vec<CachedFileMetadata>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CacheWriteDisposition {
    Persisted,
    NotPersistedOversize,
    NotPersistedCapacity,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CacheReadRequest {
    locator: StorageLocator,
    identity_key_hash: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CacheWriteRequest {
    locator: StorageLocator,
    identity_key_hash: String,
    entry_relative_path: String,
    files: Vec<CacheFileInput>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CacheDescribeRequest {
    locator: StorageLocator,
    identity_key_hash: String,
    files: Vec<CacheFileExpectation>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CacheRemoveRequest {
    locator: StorageLocator,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CacheRemoveAccountRequest {
    namespace: String,
    account_key_hash: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheReadFile {
    relative_path: String,
    digest: String,
    byte_size: usize,
    bytes_base64: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheReadResult {
    identity_key_hash: String,
    entry_relative_path: String,
    files: Vec<CacheReadFile>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheResourceDescription {
    locator: StorageLocator,
    resources: Vec<CachedResourceDescription>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CachedResourceDescription {
    stored_file_name: String,
    digest: String,
    byte_size: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HostedArtifactResource {
    resource_id: String,
    stored_file_name: String,
    digest: String,
    byte_size: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HostedArtifactCurrentLoadResource {
    resource_id: String,
    digest: String,
    byte_size: usize,
    bytes_base64: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PolicyHeadersWire {
    #[serde(rename = "Cache-Control")]
    cache_control: String,
    #[serde(rename = "Content-Security-Policy")]
    content_security_policy: String,
    #[serde(rename = "ETag")]
    etag: String,
    #[serde(rename = "X-Content-Type-Options")]
    x_content_type_options: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum PolicyOutcomeWire {
    Content {
        resource_id: String,
        content_type: String,
        headers: PolicyHeadersWire,
    },
    Rejected {
        code: String,
        status: u16,
    },
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PolicyRouteWire {
    path: String,
    outcome: PolicyOutcomeWire,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PolicyTableWire {
    version: u8,
    routes: Vec<PolicyRouteWire>,
    path_fallback: Option<PolicyOutcomeWire>,
}

#[derive(Clone, Debug)]
struct PolicyHeaders {
    cache_control: String,
    content_security_policy: String,
    etag: String,
    x_content_type_options: String,
}

#[derive(Clone, Debug)]
struct PolicyContent {
    resource_id: String,
    content_type: String,
    headers: PolicyHeaders,
}

#[derive(Clone, Debug)]
enum PolicyOutcome {
    Content(PolicyContent),
    Rejected { status: u16 },
}

#[derive(Clone, Debug)]
struct PolicyTable {
    routes: HashMap<String, PolicyOutcome>,
    path_fallback: Option<PolicyContent>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostedArtifactRegistrationInput {
    token: String,
    storage_partition_id: String,
    storage: HostedArtifactRegistrationStorageInput,
    policy_table: PolicyTableWire,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum HostedArtifactRegistrationStorageInput {
    Persistent {
        locator: StorageLocator,
        resources: Vec<HostedArtifactResource>,
    },
    CurrentLoad {
        resources: Vec<HostedArtifactCurrentLoadResource>,
    },
}

#[derive(Clone, Debug)]
struct HostedArtifactCurrentLoadFile {
    byte_size: usize,
    file: Arc<Mutex<fs::File>>,
}

#[derive(Clone, Debug)]
enum RegisteredArtifactStorage {
    Persistent {
        locator: StorageLocator,
        resources: HashMap<String, HostedArtifactResource>,
    },
    CurrentLoad {
        resources: HashMap<String, HostedArtifactCurrentLoadFile>,
    },
}

#[derive(Clone, Debug)]
struct RegisteredArtifact {
    storage_partition_id: String,
    storage: RegisteredArtifactStorage,
    policy_table: PolicyTable,
}

#[derive(Clone, Debug)]
struct HostedArtifactView {
    token: String,
    owner_window_label: String,
}

#[derive(Default)]
struct HostedArtifactInner {
    registrations: HashMap<String, RegisteredArtifact>,
    // This is only the non-Send Wry child-handle index's synchronized metadata,
    // not a server frame-session or currentness registry. Artifact retains all
    // logical ownership; a removed registration makes every view command fail.
    views: HashMap<String, HostedArtifactView>,
}

#[derive(Default)]
struct CacheAccessOrderState {
    cached: Option<(PathBuf, u64)>,
}

pub struct DesktopHostedArtifactState {
    inner: Arc<RwLock<HostedArtifactInner>>,
    cache_write_lock: Arc<Mutex<CacheAccessOrderState>>,
}

impl Default for DesktopHostedArtifactState {
    fn default() -> Self {
        Self {
            inner: Arc::new(RwLock::new(HostedArtifactInner::default())),
            cache_write_lock: Arc::new(Mutex::new(CacheAccessOrderState::default())),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HostedArtifactRegistrationResult {
    Registered {
        #[serde(rename = "frameOrigin")]
        #[serde(skip_serializing_if = "Option::is_none")]
        frame_origin: Option<String>,
    },
    Unavailable {
        code: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        capability: Option<&'static str>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostedArtifactOpenViewRequest {
    view_id: String,
    token: String,
    title: String,
    initial_path_and_query: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostedArtifactViewRequest {
    view_id: String,
    token: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostedArtifactBoundsRequest {
    view_id: String,
    token: String,
    bounds: HostedArtifactBounds,
    visible: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostedArtifactBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostedArtifactPostMessageRequest {
    view_id: String,
    token: String,
    message: serde_json::Value,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HostedArtifactViewResult {
    Opened,
    Ok,
    Unavailable { code: &'static str },
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HostedArtifactGoBackResult {
    Handled { handled: bool },
    Unavailable { code: &'static str },
}

/// The one frame capability the restricted Artifact child can report. This is
/// intentionally narrower than the general desktop browser's availability:
/// it says only that this process can construct the Artifact-owned direct Wry
/// child, not that it can host external navigation or a persistent profile.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostedArtifactFrameCapability {
    platform: &'static str,
    adapter: &'static str,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HostedArtifactFrameCapabilityResult {
    Available {
        capability: HostedArtifactFrameCapability,
    },
    Unavailable {
        code: &'static str,
    },
}

/// The Artifact host consumes the existing host-platform fact but keeps its
/// own transport decision: the general browser's persistent profile and
/// privileged tools are deliberately not a hosted-Artifact capability.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HostedArtifactDesktopTransport {
    MacOsDirectWry,
    WindowsDirectWry,
    LinuxX11DirectWry,
}

impl HostedArtifactDesktopTransport {
    fn frame_origin(self, partition_id: &str) -> String {
        match self {
            Self::MacOsDirectWry | Self::LinuxX11DirectWry => {
                format!("{ARTIFACT_SCHEME}://{partition_id}")
            }
            Self::WindowsDirectWry => {
                format!("https://{ARTIFACT_SCHEME}.{partition_id}")
            }
        }
    }

    fn registration_frame_origin(self, partition_id: &str) -> Option<String> {
        match self {
            Self::WindowsDirectWry => Some(self.frame_origin(partition_id)),
            Self::MacOsDirectWry | Self::LinuxX11DirectWry => None,
        }
    }
}

/// Which direct-Wry transport this shell *implements* for a desktop platform.
///
/// Structural only. It is derived from `child_embedding_supported_for`, the
/// single owner of "this shell links a `build_as_child` path for that
/// platform". Runtime admission follows that implementation fact independently
/// of either surface's manual-QA schedule.
///
/// Runtime admission uses this executable primitive fact. Loaded QA remains a
/// separate publication/support evidence gate.
fn hosted_artifact_desktop_transport_implementation_for(
    platform: DesktopBrowserPlatform,
) -> Option<HostedArtifactDesktopTransport> {
    if !child_embedding_supported_for(platform) {
        return None;
    }
    match platform {
        DesktopBrowserPlatform::MacOs => Some(HostedArtifactDesktopTransport::MacOsDirectWry),
        DesktopBrowserPlatform::Windows => Some(HostedArtifactDesktopTransport::WindowsDirectWry),
        DesktopBrowserPlatform::LinuxX11 => Some(HostedArtifactDesktopTransport::LinuxX11DirectWry),
        // Unreachable while the primitive owner above is the only gate; kept
        // exhaustive so a new platform cell cannot silently pick a transport.
        DesktopBrowserPlatform::LinuxWayland
        | DesktopBrowserPlatform::LinuxUnknown
        | DesktopBrowserPlatform::Unsupported => None,
    }
}

/// Loaded QA remains evidence for publication/support claims, but it is not a
/// runtime capability bit. The executable adapter/primitive below is the sole
/// runtime admission fact for this platform.
/// The one direct-Wry transport this shell may actually use for a platform:
/// an implemented child-embedding path. Loaded QA remains evidence for
/// publication/support claims, not a hand-maintained runtime capability bit.
fn hosted_artifact_desktop_transport_for(
    platform: DesktopBrowserPlatform,
) -> Option<HostedArtifactDesktopTransport> {
    hosted_artifact_desktop_transport_implementation_for(platform)
}

/// Why this platform cannot frame a hosted Artifact. Each cell states its own
/// blocking fact so no consumer has to restate a generic "desktop is
/// unsupported" claim that is false for the platforms that do have a
/// transport.
fn hosted_artifact_platform_unavailable_code(platform: DesktopBrowserPlatform) -> &'static str {
    match platform {
        // Wry's `build_as_child` returns `UnsupportedWindowHandle` for a
        // Wayland parent handle. The supported Wayland route is
        // `WebViewBuilderExtUnix::build_gtk` against an app-owned `gtk::Fixed`
        // that overlays the shell's own webview, which is a different host
        // widget topology than the direct child this module builds.
        DesktopBrowserPlatform::LinuxWayland => {
            "desktop_hosted_artifact_wayland_gtk_container_unimplemented"
        }
        DesktopBrowserPlatform::LinuxUnknown => "desktop_hosted_artifact_linux_display_unavailable",
        DesktopBrowserPlatform::Unsupported => "desktop_hosted_artifact_platform_unsupported",
        // Implemented desktop primitives do not reach this branch. Keep a
        // typed fallback for exhaustive handling if the primitive is removed.
        DesktopBrowserPlatform::MacOs
        | DesktopBrowserPlatform::Windows
        | DesktopBrowserPlatform::LinuxX11 => "desktop_hosted_artifact_platform_frame_unavailable",
    }
}

fn current_hosted_artifact_platform_unavailable_code() -> &'static str {
    hosted_artifact_platform_unavailable_code(resolve_current_desktop_browser_platform())
}

fn current_hosted_artifact_desktop_transport() -> Option<HostedArtifactDesktopTransport> {
    hosted_artifact_desktop_transport_for(resolve_current_desktop_browser_platform())
}

fn hosted_artifact_frame_capability_for(
    platform: DesktopBrowserPlatform,
) -> HostedArtifactFrameCapabilityResult {
    match hosted_artifact_desktop_transport_for(platform) {
        Some(_) => HostedArtifactFrameCapabilityResult::Available {
            capability: HostedArtifactFrameCapability {
                platform: "desktop",
                adapter: "wry",
            },
        },
        None => HostedArtifactFrameCapabilityResult::Unavailable {
            code: hosted_artifact_platform_unavailable_code(platform),
        },
    }
}

fn is_lower_hex(value: &str, expected_length: usize) -> bool {
    value.len() == expected_length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_digest(value: &str) -> bool {
    value
        .strip_prefix("sha256:")
        .map(|hash| is_lower_hex(hash, 64))
        .unwrap_or(false)
}

fn is_stored_file_name(value: &str) -> bool {
    value
        .strip_suffix(".bin")
        .map(|hash| is_lower_hex(hash, 64))
        .unwrap_or(false)
}

fn is_resource_id(value: &str) -> bool {
    let Some(rest) = value.strip_prefix('r') else {
        return false;
    };
    !rest.is_empty()
        && rest.bytes().all(|byte| byte.is_ascii_digit())
        && (rest == "0" || !rest.starts_with('0'))
}

fn is_opaque_id(value: &str) -> bool {
    let mut characters = value.chars();
    matches!(characters.next(), Some(first) if first.is_ascii_alphabetic())
        && value.len() >= 2
        && value.len() <= 256
        && characters.all(|character| {
            character.is_ascii_alphanumeric() || character == '_' || character == '-'
        })
}

fn is_partition_id(value: &str) -> bool {
    value
        .strip_prefix("hpa_")
        .map(|hash| is_lower_hex(hash, 64))
        .unwrap_or(false)
}

fn validate_locator(locator: &StorageLocator) -> Result<(), String> {
    if locator.namespace != CACHE_NAMESPACE
        || !is_lower_hex(&locator.account_key_hash, 64)
        || !is_lower_hex(&locator.artifact_key_hash, 64)
    {
        return Err("invalid hosted Artifact cache locator".to_string());
    }
    Ok(())
}

fn has_windows_path_syntax(path: &str) -> bool {
    path.contains('\\')
        || path.starts_with("//")
        || path.split('/').any(|segment| {
            let bytes = segment.as_bytes();
            bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
        })
}

fn normalize_artifact_path(path: &str) -> Option<String> {
    if path.contains('\0') || has_windows_path_syntax(path) {
        return None;
    }
    let trimmed = path.trim().trim_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let mut segments = Vec::new();
    for segment in trimmed.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            segments.pop()?;
            continue;
        }
        segments.push(segment);
    }
    (!segments.is_empty()).then(|| segments.join("/"))
}

#[derive(Debug)]
struct NormalizedRequestPath {
    path: String,
    directory_request: bool,
}

fn has_encoded_traversal_or_separator(raw_path: &str) -> bool {
    for raw_segment in raw_path.split('/') {
        if !raw_segment.contains('%') {
            continue;
        }
        let bytes = raw_segment.as_bytes();
        for (index, byte) in bytes.iter().enumerate() {
            if *byte != b'%' {
                continue;
            }
            let Some((high, low)) = bytes.get(index + 1).zip(bytes.get(index + 2)) else {
                return true;
            };
            if !high.is_ascii_hexdigit() || !low.is_ascii_hexdigit() {
                return true;
            }
        }
        let Ok(decoded) = percent_decode_str(raw_segment).decode_utf8() else {
            return true;
        };
        if decoded == "." || decoded == ".." || decoded.contains('/') || decoded.contains('\\') {
            return true;
        }
    }
    false
}

fn normalize_request_path(request_path: &str) -> Option<NormalizedRequestPath> {
    let raw_path = request_path.split('?').next().unwrap_or(request_path);
    if has_encoded_traversal_or_separator(raw_path) {
        return None;
    }
    let decoded = percent_decode_str(raw_path).decode_utf8().ok()?;
    if decoded.contains('\0') || has_windows_path_syntax(&decoded) {
        return None;
    }
    let directory_request = decoded.ends_with('/');
    let trimmed = decoded.trim_start_matches('/');
    if trimmed.is_empty() {
        return Some(NormalizedRequestPath {
            path: String::new(),
            directory_request: false,
        });
    }
    Some(NormalizedRequestPath {
        path: normalize_artifact_path(&trimmed)?,
        directory_request,
    })
}

fn has_file_extension(path: &str) -> bool {
    let basename = path.rsplit('/').next().unwrap_or(path);
    basename.rfind('.').map(|index| index > 0).unwrap_or(false)
}

fn expected_status_for_rejection(code: &str) -> Option<u16> {
    match code {
        "invalid_request_path" => Some(400),
        "mime_type_not_allowed" => Some(415),
        "asset_not_declared" | "directory_listing_disabled" => Some(404),
        _ => None,
    }
}

fn parse_policy_headers(headers: PolicyHeadersWire) -> Result<PolicyHeaders, String> {
    if headers.cache_control.is_empty()
        || headers.content_security_policy.is_empty()
        || headers.etag.is_empty()
        || headers.x_content_type_options.is_empty()
    {
        return Err("invalid hosted Artifact policy headers".to_string());
    }
    Ok(PolicyHeaders {
        cache_control: headers.cache_control,
        content_security_policy: headers.content_security_policy,
        etag: headers.etag,
        x_content_type_options: headers.x_content_type_options,
    })
}

fn parse_policy_outcome(outcome: PolicyOutcomeWire) -> Result<PolicyOutcome, String> {
    match outcome {
        PolicyOutcomeWire::Content {
            resource_id,
            content_type,
            headers,
        } => {
            if !is_resource_id(&resource_id) || content_type.is_empty() {
                return Err("invalid hosted Artifact policy content".to_string());
            }
            Ok(PolicyOutcome::Content(PolicyContent {
                resource_id,
                content_type,
                headers: parse_policy_headers(headers)?,
            }))
        }
        PolicyOutcomeWire::Rejected { code, status } => {
            if expected_status_for_rejection(&code) != Some(status) {
                return Err("invalid hosted Artifact policy rejection".to_string());
            }
            Ok(PolicyOutcome::Rejected { status })
        }
    }
}

fn parse_policy_table(table: PolicyTableWire) -> Result<PolicyTable, String> {
    if table.version != 1 {
        return Err("unsupported hosted Artifact policy table".to_string());
    }
    let mut routes = HashMap::new();
    for route in table.routes {
        let is_canonical = route.path.is_empty()
            || normalize_artifact_path(&route.path).as_deref() == Some(route.path.as_str());
        if !is_canonical || routes.contains_key(&route.path) {
            return Err("invalid hosted Artifact policy route".to_string());
        }
        routes.insert(route.path, parse_policy_outcome(route.outcome)?);
    }
    let path_fallback = match table.path_fallback {
        Some(outcome) => match parse_policy_outcome(outcome)? {
            PolicyOutcome::Content(content) => Some(content),
            PolicyOutcome::Rejected { .. } => {
                return Err("invalid hosted Artifact fallback policy".to_string());
            }
        },
        None => None,
    };
    Ok(PolicyTable {
        routes,
        path_fallback,
    })
}

fn policy_content_resource_ids(table: &PolicyTable) -> impl Iterator<Item = &str> {
    table
        .routes
        .values()
        .filter_map(|outcome| match outcome {
            PolicyOutcome::Content(content) => Some(content.resource_id.as_str()),
            PolicyOutcome::Rejected { .. } => None,
        })
        .chain(
            table
                .path_fallback
                .iter()
                .map(|content| content.resource_id.as_str()),
        )
}

fn resolve_policy_request(table: &PolicyTable, request_path: &str) -> PolicyOutcome {
    let Some(path) = normalize_request_path(request_path) else {
        return PolicyOutcome::Rejected { status: 400 };
    };
    if path.directory_request && !path.path.is_empty() {
        return PolicyOutcome::Rejected { status: 404 };
    }
    if let Some(outcome) = table.routes.get(&path.path) {
        return outcome.clone();
    }
    if !path.directory_request && !has_file_extension(&path.path) {
        if let Some(fallback) = &table.path_fallback {
            return PolicyOutcome::Content(fallback.clone());
        }
    }
    PolicyOutcome::Rejected { status: 404 }
}

fn sha256_hex(bytes: &[u8]) -> String {
    #[cfg(test)]
    tests::observe_content_hash(bytes);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = Sha256::digest(bytes);
    let mut out = [0u8; 64];
    for (index, &byte) in digest.iter().enumerate() {
        out[index * 2] = HEX[(byte >> 4) as usize];
        out[index * 2 + 1] = HEX[(byte & 0x0f) as usize];
    }
    String::from_utf8(out.to_vec()).expect("hex bytes are valid UTF-8")
}

fn file_name_for(relative_path: &str, digest: &str) -> String {
    let mut input = String::with_capacity(relative_path.len() + digest.len() + 1);
    input.push_str(relative_path);
    input.push('\0');
    input.push_str(digest);
    format!("{}.bin", sha256_hex(input.as_bytes()))
}

fn cache_root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join(CACHE_DIRECTORY))
        .map_err(|error| error.to_string())
}

fn artifact_directory(root: &Path, locator: &StorageLocator) -> Result<PathBuf, String> {
    validate_locator(locator)?;
    Ok(root
        .join(CACHE_NAMESPACE)
        .join(&locator.account_key_hash)
        .join(&locator.artifact_key_hash))
}

/**
 * The cache root is a private native boundary, not a path supplied by an
 * Artifact. Every existing read/serve/delete path first proves that it is an
 * ordinary directory, then that its canonical target is the exact expected
 * path below this root. This rejects a tampered cache symlink instead of
 * following it into another Account, another Artifact, or an arbitrary local
 * file.
 */
fn resolve_existing_cache_root(root: &Path) -> Result<PathBuf, String> {
    let metadata = fs::symlink_metadata(root).map_err(|error| error.to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("hosted Artifact cache root is not a direct directory".to_string());
    }
    fs::canonicalize(root).map_err(|error| error.to_string())
}

fn prepare_cache_root_for_write(root: &Path) -> Result<PathBuf, String> {
    // Creation may race a local tamperer, so immediately re-read the final
    // filesystem object through the same no-symlink root gate as reads.
    fs::create_dir_all(root).map_err(|error| error.to_string())?;
    resolve_existing_cache_root(root)
}

fn resolve_existing_cache_directory_within(
    root: &Path,
    directory: &Path,
) -> Result<PathBuf, String> {
    let canonical_root = resolve_existing_cache_root(root)?;
    let relative_directory = directory
        .strip_prefix(root)
        .or_else(|_| directory.strip_prefix(&canonical_root))
        .map_err(|_| "hosted Artifact cache directory is outside its root".to_string())?;
    if relative_directory.as_os_str().is_empty()
        || relative_directory
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err("invalid hosted Artifact cache directory path".to_string());
    }
    let expected_directory = canonical_root.join(relative_directory);
    let metadata = fs::symlink_metadata(directory).map_err(|error| error.to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("hosted Artifact cache directory is not a direct directory".to_string());
    }
    let canonical_directory = fs::canonicalize(directory).map_err(|error| error.to_string())?;
    if canonical_directory != expected_directory {
        return Err("hosted Artifact cache directory does not match its locator".to_string());
    }
    Ok(canonical_directory)
}

fn resolve_existing_artifact_directory(
    root: &Path,
    locator: &StorageLocator,
) -> Result<PathBuf, String> {
    let directory = artifact_directory(root, locator)?;
    resolve_existing_cache_directory_within(root, &directory)
}

fn prepare_artifact_parent_for_write(
    root: &Path,
    locator: &StorageLocator,
) -> Result<PathBuf, String> {
    let directory = artifact_directory(root, locator)?;
    let parent = directory
        .parent()
        .ok_or_else(|| "hosted Artifact cache directory has no parent".to_string())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    // `parent` is intentionally re-resolved after creation. A symlink at any
    // hash-qualified component must not redirect a cache write outside root.
    resolve_existing_cache_directory_within(root, parent)?;
    Ok(directory)
}

fn resolve_confined_cache_file_in_canonical_dir(
    canonical_directory: &Path,
    file_name: &str,
) -> Result<PathBuf, String> {
    if file_name.is_empty()
        || file_name == "."
        || file_name == ".."
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains('\0')
    {
        return Err("invalid hosted Artifact cache file name".to_string());
    }
    let candidate = canonical_directory.join(file_name);
    let metadata = fs::symlink_metadata(&candidate).map_err(|error| error.to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("hosted Artifact cache file is not a direct file".to_string());
    }
    let canonical_file = fs::canonicalize(&candidate).map_err(|error| error.to_string())?;
    if canonical_file.parent() != Some(canonical_directory) {
        return Err("hosted Artifact cache file escapes its directory".to_string());
    }
    Ok(canonical_file)
}

fn resolve_confined_cache_file(directory: &Path, file_name: &str) -> Result<PathBuf, String> {
    let canonical_directory = fs::canonicalize(directory).map_err(|error| error.to_string())?;
    resolve_confined_cache_file_in_canonical_dir(&canonical_directory, file_name)
}

/// Verifies confinement, direct-file type (with `O_NOFOLLOW` on unix), and exact byte size
/// using file metadata (`fstat`) without reading or allocating file bytes.
fn validate_confined_file_name(file_name: &str) -> Result<(), String> {
    if file_name.is_empty()
        || file_name == "."
        || file_name == ".."
        || file_name.contains(47 as char)
        || file_name.contains(92 as char)
        || file_name.contains(0 as char)
    {
        return Err("invalid hosted Artifact cache file name".to_string());
    }
    Ok(())
}

fn verify_confined_cache_file_in_canonical_dir(
    canonical_directory: &Path,
    file_name: &str,
    expected_byte_size: usize,
) -> Result<(), String> {
    #[cfg(unix)]
    let metadata = {
        use std::os::unix::fs::OpenOptionsExt;

        // `canonical_directory` is already canonical and `file_name` is validated single-component,
        // so `open(O_NOFOLLOW)` + `fstat` atomically enforces confinement and non-symlink type.
        validate_confined_file_name(file_name)?;
        let candidate = canonical_directory.join(file_name);
        let file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&candidate)
            .map_err(|error| {
                if error.raw_os_error() == Some(libc::ELOOP) {
                    "hosted Artifact cache file is not a direct file".to_string()
                } else {
                    error.to_string()
                }
            })?;
        file.metadata().map_err(|error| error.to_string())?
    };
    #[cfg(not(unix))]
    let metadata = {
        let path = resolve_confined_cache_file_in_canonical_dir(canonical_directory, file_name)?;
        fs::metadata(path).map_err(|error| error.to_string())?
    };
    if !metadata.is_file() {
        return Err("hosted Artifact cache file is not a direct file".to_string());
    }
    if metadata.len() != expected_byte_size as u64 {
        return Err("hosted Artifact cache file integrity mismatch".to_string());
    }
    Ok(())
}

fn read_confined_cache_file_in_canonical_dir(
    canonical_directory: &Path,
    file_name: &str,
) -> Result<Vec<u8>, String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;

        validate_confined_file_name(file_name)?;
        let candidate = canonical_directory.join(file_name);
        let mut file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&candidate)
            .map_err(|error| {
                if error.raw_os_error() == Some(libc::ELOOP) {
                    "hosted Artifact cache file is not a direct file".to_string()
                } else {
                    error.to_string()
                }
            })?;
        let metadata = file.metadata().map_err(|error| error.to_string())?;
        if !metadata.is_file() {
            return Err("hosted Artifact cache file is not a direct file".to_string());
        }
        let mut bytes = Vec::with_capacity(usize::try_from(metadata.len()).unwrap_or(0));
        file.read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        Ok(bytes)
    }
    #[cfg(not(unix))]
    {
        let path = resolve_confined_cache_file_in_canonical_dir(canonical_directory, file_name)?;
        fs::read(path).map_err(|error| error.to_string())
    }
}

#[cfg(test)]
fn read_confined_cache_file(directory: &Path, file_name: &str) -> Result<Vec<u8>, String> {
    let canonical_directory = fs::canonicalize(directory).map_err(|error| error.to_string())?;
    read_confined_cache_file_in_canonical_dir(&canonical_directory, file_name)
}

fn account_directory(
    root: &Path,
    namespace: &str,
    account_key_hash: &str,
) -> Result<PathBuf, String> {
    if namespace != CACHE_NAMESPACE || !is_lower_hex(account_key_hash, 64) {
        return Err("invalid hosted Artifact cache account locator".to_string());
    }
    Ok(root.join(CACHE_NAMESPACE).join(account_key_hash))
}

fn validate_manifest(manifest: &CacheManifest, locator: &StorageLocator) -> Result<(), String> {
    if manifest.version != 1
        || manifest.identity_key_hash != locator.artifact_key_hash
        || !is_lower_hex(&manifest.identity_key_hash, 64)
        || manifest.last_accessed_order == 0
        || manifest.files.is_empty()
    {
        return Err("invalid hosted Artifact cache manifest".to_string());
    }
    let mut paths = HashSet::new();
    let mut file_names = HashSet::new();
    for file in &manifest.files {
        if normalize_artifact_path(&file.relative_path).as_deref()
            != Some(file.relative_path.as_str())
            || !is_digest(&file.digest)
            || !is_stored_file_name(&file.stored_file_name)
            || file_name_for(&file.relative_path, &file.digest) != file.stored_file_name
            || !paths.insert(file.relative_path.as_str())
            || !file_names.insert(file.stored_file_name.as_str())
        {
            return Err("invalid hosted Artifact cache file manifest".to_string());
        }
    }
    if !paths.contains(manifest.entry_relative_path.as_str()) {
        return Err("hosted Artifact cache entry is not declared".to_string());
    }
    Ok(())
}

fn read_manifest(directory: &Path, locator: &StorageLocator) -> Result<CacheManifest, String> {
    let bytes = read_confined_cache_file_in_canonical_dir(directory, "manifest.json")?;
    let manifest =
        serde_json::from_slice::<CacheManifest>(&bytes).map_err(|error| error.to_string())?;
    validate_manifest(&manifest, locator)?;
    Ok(manifest)
}

fn read_file_bytes(directory: &Path, file: &CachedFileMetadata) -> Result<Vec<u8>, String> {
    let bytes = read_confined_cache_file_in_canonical_dir(directory, &file.stored_file_name)?;
    // The cache writer verifies content before committing the manifest.
    if bytes.len() != file.byte_size {
        return Err("hosted Artifact cache file integrity mismatch".to_string());
    }
    Ok(bytes)
}

#[derive(Debug)]
struct CacheEntryOnDisk {
    locator: StorageLocator,
    directory: PathBuf,
    last_accessed_order: u64,
    charge: usize,
}

fn cache_entry_charge(
    manifest: &CacheManifest,
    manifest_byte_size: usize,
) -> Result<usize, String> {
    manifest
        .files
        .iter()
        .try_fold(manifest_byte_size, |total, file| {
            total
                .checked_add(file.byte_size)
                .ok_or_else(|| "hosted Artifact cache byte accounting overflow".to_string())
        })
}

#[cfg(test)]
fn projected_cache_entry_charge(
    input: &CacheWriteRequest,
    last_accessed_order: u64,
) -> Result<usize, String> {
    let manifest = CacheManifest {
        version: 1,
        identity_key_hash: input.identity_key_hash.clone(),
        last_accessed_order,
        entry_relative_path: input.entry_relative_path.clone(),
        files: input
            .files
            .iter()
            .map(|file| CachedFileMetadata {
                relative_path: file.relative_path.clone(),
                digest: file.digest.clone(),
                byte_size: file.byte_size,
                stored_file_name: file_name_for(&file.relative_path, &file.digest),
            })
            .collect(),
    };
    let manifest_bytes = serde_json::to_vec(&manifest).map_err(|error| error.to_string())?;
    cache_entry_charge(&manifest, manifest_bytes.len())
}

#[cfg(test)]
fn cache_entry_charge_on_disk(root: &Path, locator: &StorageLocator) -> Result<usize, String> {
    let directory = resolve_existing_artifact_directory(root, locator)?;
    let manifest_bytes = read_confined_cache_file(&directory, "manifest.json")?;
    let manifest = serde_json::from_slice::<CacheManifest>(&manifest_bytes)
        .map_err(|error| error.to_string())?;
    validate_manifest(&manifest, locator)?;
    cache_entry_charge(&manifest, manifest_bytes.len())
}

fn remove_cache_path_if_present_within(root: &Path, path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
        Ok(metadata) if metadata.file_type().is_symlink() || metadata.is_file() => {
            fs::remove_file(path).map_err(|error| error.to_string())
        }
        Ok(metadata) if metadata.is_dir() => remove_cache_directory_if_present_within(root, path),
        Ok(_) => Err("hosted Artifact cache contains an unsupported filesystem entry".to_string()),
    }
}

fn scan_cache_entries(root: &Path) -> Result<Vec<CacheEntryOnDisk>, String> {
    match fs::symlink_metadata(root) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
        Ok(_) => {}
    }
    resolve_existing_cache_root(root)?;
    let namespace_directory = root.join(CACHE_NAMESPACE);
    match fs::symlink_metadata(&namespace_directory) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
        Ok(_) => {
            resolve_existing_cache_directory_within(root, &namespace_directory)?;
        }
    }

    let mut entries = Vec::new();
    for account_entry in fs::read_dir(&namespace_directory).map_err(|error| error.to_string())? {
        let account_entry = account_entry.map_err(|error| error.to_string())?;
        let account_path = account_entry.path();
        let account_name = account_entry.file_name();
        let Some(account_key_hash) = account_name.to_str() else {
            remove_cache_path_if_present_within(root, &account_path)?;
            continue;
        };
        if !is_lower_hex(account_key_hash, 64)
            || !account_entry
                .file_type()
                .map_err(|error| error.to_string())?
                .is_dir()
        {
            remove_cache_path_if_present_within(root, &account_path)?;
            continue;
        }
        if resolve_existing_cache_directory_within(root, &account_path).is_err() {
            remove_cache_path_if_present_within(root, &account_path)?;
            continue;
        }
        for artifact_entry in fs::read_dir(&account_path).map_err(|error| error.to_string())? {
            let artifact_entry = artifact_entry.map_err(|error| error.to_string())?;
            let artifact_path = artifact_entry.path();
            let artifact_name = artifact_entry.file_name();
            let artifact_key_hash = artifact_name.to_string_lossy();
            if !artifact_entry
                .file_type()
                .map_err(|error| error.to_string())?
                .is_dir()
                || !is_lower_hex(&artifact_key_hash, 64)
            {
                remove_cache_path_if_present_within(root, &artifact_path)?;
                continue;
            }
            let locator = StorageLocator {
                namespace: CACHE_NAMESPACE.to_string(),
                account_key_hash: account_key_hash.to_string(),
                artifact_key_hash: artifact_key_hash.into_owned(),
            };
            let directory = match resolve_existing_artifact_directory(root, &locator) {
                Ok(directory) => directory,
                Err(_) => {
                    remove_cache_path_if_present_within(root, &artifact_path)?;
                    continue;
                }
            };
            let manifest_bytes = match read_confined_cache_file_in_canonical_dir(&directory, "manifest.json") {
                Ok(bytes) => bytes,
                Err(_) => {
                    remove_cache_directory_if_present_within(root, &directory)?;
                    continue;
                }
            };
            let manifest = match serde_json::from_slice::<CacheManifest>(&manifest_bytes)
                .map_err(|error| error.to_string())
                .and_then(|manifest| {
                    validate_manifest(&manifest, &locator)?;
                    Ok(manifest)
                }) {
                Ok(manifest) => manifest,
                Err(_) => {
                    remove_cache_directory_if_present_within(root, &directory)?;
                    continue;
                }
            };
            let expected_sizes = manifest
                .files
                .iter()
                .map(|file| (file.stored_file_name.as_str(), file.byte_size))
                .chain(std::iter::once(("manifest.json", manifest_bytes.len())))
                .collect::<HashMap<_, _>>();
            let mut actual_names = HashSet::new();
            let mut valid_files = true;
            for file_entry in fs::read_dir(&directory).map_err(|error| error.to_string())? {
                let file_entry = file_entry.map_err(|error| error.to_string())?;
                let file_type = file_entry.file_type().map_err(|error| error.to_string())?;
                let Some(file_name) = file_entry.file_name().to_str().map(str::to_string) else {
                    valid_files = false;
                    break;
                };
                let actual_size = file_entry
                    .metadata()
                    .ok()
                    .and_then(|metadata| usize::try_from(metadata.len()).ok());
                if !file_type.is_file()
                    || actual_size != expected_sizes.get(file_name.as_str()).copied()
                {
                    valid_files = false;
                    break;
                }
                actual_names.insert(file_name);
            }
            if !valid_files
                || actual_names.len() != expected_sizes.len()
                || !expected_sizes
                    .keys()
                    .all(|name| actual_names.contains(*name))
            {
                remove_cache_directory_if_present_within(root, &directory)?;
                continue;
            }
            entries.push(CacheEntryOnDisk {
                locator,
                directory,
                last_accessed_order: manifest.last_accessed_order,
                charge: cache_entry_charge(&manifest, manifest_bytes.len())?,
            });
        }
    }
    Ok(entries)
}

fn max_cache_access_order_on_disk(root: &Path) -> Result<u64, String> {
    Ok(scan_cache_entries(root)?
        .into_iter()
        .map(|entry| entry.last_accessed_order)
        .max()
        .unwrap_or(0))
}

fn next_cache_access_order_in_state_with(
    state: &mut CacheAccessOrderState,
    root: &Path,
    scan_max: impl FnOnce(&Path) -> Result<u64, String>,
) -> Result<u64, String> {
    if let Some((cached_root, last_order)) = state.cached.as_mut() {
        if cached_root.as_path() == root {
            let next = last_order
                .checked_add(1)
                .ok_or_else(|| "hosted Artifact cache access order exhausted".to_string())?;
            *last_order = next;
            return Ok(next);
        }
    }
    let next = scan_max(root)?
        .checked_add(1)
        .ok_or_else(|| "hosted Artifact cache access order exhausted".to_string())?;
    state.cached = Some((root.to_path_buf(), next));
    Ok(next)
}

fn next_cache_access_order_in_state(
    state: &mut CacheAccessOrderState,
    root: &Path,
) -> Result<u64, String> {
    next_cache_access_order_in_state_with(state, root, max_cache_access_order_on_disk)
}

fn replace_manifest(directory: &Path, manifest: &CacheManifest) -> Result<(), String> {
    let manifest_bytes = serde_json::to_vec(manifest).map_err(|error| error.to_string())?;
    let pending = directory.join("manifest.access.partial");
    match fs::remove_file(&pending) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    let mut pending_file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&pending)
        .map_err(|error| error.to_string())?;
    pending_file
        .write_all(&manifest_bytes)
        .map_err(|error| error.to_string())?;
    // Access-order refresh is non-authoritative eviction metadata; atomic write + rename
    // avoids a per-read `fsync`/`F_FULLFSYNC` stall while keeping the committed manifest intact.
    drop(pending_file);
    #[cfg(windows)]
    fs::remove_file(directory.join("manifest.json")).map_err(|error| error.to_string())?;
    fs::rename(pending, directory.join("manifest.json")).map_err(|error| error.to_string())
}

fn refresh_cache_entry_access(
    directory: &Path,
    _locator: &StorageLocator,
    mut manifest: CacheManifest,
    last_accessed_order: u64,
) -> Result<CacheManifest, String> {
    if last_accessed_order == 0 {
        return Err("invalid hosted Artifact cache manifest".to_string());
    }
    manifest.last_accessed_order = last_accessed_order;
    // `manifest` was just validated by `read_manifest`; only `last_accessed_order` changed.
    replace_manifest(directory, &manifest)?;
    Ok(manifest)
}

fn refresh_cache_entry_access_preserving_committed_record(
    directory: &Path,
    locator: &StorageLocator,
    manifest: CacheManifest,
    last_accessed_order: u64,
) -> Result<CacheManifest, String> {
    match refresh_cache_entry_access(directory, locator, manifest, last_accessed_order) {
        Ok(refreshed) => Ok(refreshed),
        Err(refresh_error) => {
            // The access stamp is eviction ordering, not cache authority. If
            // the previously committed manifest is still intact, keep serving
            // its already-verified bytes at the older order. If replacement
            // disturbed the commit marker (notably on Windows), fail closed.
            read_manifest(directory, locator).map_err(|_| refresh_error)
        }
    }
}

fn cache_evictions_for_write(
    root: &Path,
    incoming_locator: &StorageLocator,
    incoming_charge: usize,
    budget: usize,
    protected_locators: &HashSet<StorageLocator>,
) -> Result<Option<Vec<PathBuf>>, String> {
    if protected_locators.contains(incoming_locator) {
        return Ok(None);
    }
    let mut entries = scan_cache_entries(root)?;
    entries.retain(|entry| &entry.locator != incoming_locator);
    let mut total = entries.iter().try_fold(incoming_charge, |total, entry| {
        total
            .checked_add(entry.charge)
            .ok_or_else(|| "hosted Artifact cache byte accounting overflow".to_string())
    })?;
    entries.sort_by(|left, right| {
        left.last_accessed_order
            .cmp(&right.last_accessed_order)
            .then_with(|| left.directory.cmp(&right.directory))
    });
    let mut evictions = Vec::new();
    for entry in entries {
        if total <= budget {
            break;
        }
        if protected_locators.contains(&entry.locator) {
            continue;
        }
        total = total.saturating_sub(entry.charge);
        evictions.push(entry.directory);
    }
    if total > budget {
        return Ok(None);
    }
    Ok(Some(evictions))
}

fn remove_cache_directory_if_present_within(root: &Path, path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(root) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
        Ok(_) => {}
    }
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(
                    "hosted Artifact cache deletion refused a non-directory path".to_string(),
                );
            }
            let canonical = resolve_existing_cache_directory_within(root, path)?;
            fs::remove_dir_all(canonical).map_err(|error| error.to_string())
        }
    }
}

fn retire_cache_manifest_if_present_within(root: &Path, directory: &Path) -> Result<(), String> {
    match fs::symlink_metadata(root) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
        Ok(_) => {}
    }
    match fs::symlink_metadata(directory) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            return Err("hosted Artifact cache retirement refused a non-directory path".to_string())
        }
        Ok(_) => {}
    }
    let canonical = resolve_existing_cache_directory_within(root, directory)?;
    let manifest = canonical.join("manifest.json");
    match fs::symlink_metadata(&manifest) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            Err("hosted Artifact cache retirement refused a non-file manifest".to_string())
        }
        Ok(_) => fs::remove_file(manifest).map_err(|error| error.to_string()),
    }
}

fn retire_artifact_cache_directory_with<F>(
    root: &Path,
    directory: &Path,
    physical_delete: F,
) -> Result<(), String>
where
    F: FnOnce(&Path, &Path) -> Result<(), String>,
{
    retire_cache_manifest_if_present_within(root, directory)?;
    physical_delete(root, directory)
}

fn retire_account_cache_directory_with<F>(
    root: &Path,
    account_directory: &Path,
    physical_delete: F,
) -> Result<(), String>
where
    F: FnOnce(&Path, &Path) -> Result<(), String>,
{
    match fs::symlink_metadata(account_directory) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return physical_delete(root, account_directory)
        }
        Err(error) => return Err(error.to_string()),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            return Err(
                "hosted Artifact Account cache retirement refused a non-directory path".to_string(),
            )
        }
        Ok(_) => {}
    }
    let canonical = resolve_existing_cache_directory_within(root, account_directory)?;
    for entry in fs::read_dir(canonical).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry
            .file_type()
            .map_err(|error| error.to_string())?
            .is_dir()
        {
            retire_cache_manifest_if_present_within(
                root,
                &account_directory.join(entry.file_name()),
            )?;
        }
    }
    physical_delete(root, account_directory)
}

struct RawCacheFile {
    relative_path: String,
    digest: String,
    byte_size: usize,
    bytes: Vec<u8>,
}

struct RawCacheReadResult {
    identity_key_hash: String,
    entry_relative_path: String,
    files: Vec<RawCacheFile>,
}

struct RawCacheWriteRequest {
    locator: StorageLocator,
    identity_key_hash: String,
    entry_relative_path: String,
    files: Vec<RawCacheFile>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheReadBinaryHeadFile<'a> {
    relative_path: &'a str,
    digest: &'a str,
    byte_size: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheReadBinaryHead<'a> {
    identity_key_hash: &'a str,
    entry_relative_path: &'a str,
    files: Vec<CacheReadBinaryHeadFile<'a>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CacheWriteBinaryHead {
    locator: StorageLocator,
    identity_key_hash: String,
    entry_relative_path: String,
    files: Vec<CacheFileExpectation>,
}

/// Encodes a cache read response as `[u32 LE head_len][UTF-8 JSON head][raw concatenated file bytes]`
/// (empty 0-byte frame on miss), eliminating Base64 inflation and multi-MiB JSON serialization.
fn encode_cache_read_ipc_frame(record: Option<&RawCacheReadResult>) -> Result<Vec<u8>, String> {
    let Some(record) = record else {
        return Ok(Vec::new());
    };
    let head = CacheReadBinaryHead {
        identity_key_hash: &record.identity_key_hash,
        entry_relative_path: &record.entry_relative_path,
        files: record
            .files
            .iter()
            .map(|file| CacheReadBinaryHeadFile {
                relative_path: &file.relative_path,
                digest: &file.digest,
                byte_size: file.byte_size,
            })
            .collect(),
    };
    let head_bytes = serde_json::to_vec(&head).map_err(|error| error.to_string())?;
    let head_len = u32::try_from(head_bytes.len()).map_err(|error| error.to_string())?;
    let total_body: usize = record.files.iter().map(|file| file.bytes.len()).sum();
    let mut frame = Vec::with_capacity(4 + head_bytes.len() + total_body);
    frame.extend_from_slice(&head_len.to_le_bytes());
    frame.extend_from_slice(&head_bytes);
    for file in &record.files {
        frame.extend_from_slice(&file.bytes);
    }
    Ok(frame)
}

/// Decodes `[u32 LE head_len][UTF-8 JSON head][raw concatenated file bytes]` directly without Base64.
fn decode_cache_write_ipc_frame(frame: &[u8]) -> Result<RawCacheWriteRequest, String> {
    let malformed = || "desktop_hosted_artifact_cache_write received a malformed write frame".to_owned();
    let head_len = frame
        .get(..4)
        .and_then(|bytes| <[u8; 4]>::try_from(bytes).ok())
        .map(|bytes| u32::from_le_bytes(bytes) as usize)
        .ok_or_else(malformed)?;
    let body_start = 4_usize.checked_add(head_len).ok_or_else(malformed)?;
    let head_slice = frame.get(4..body_start).ok_or_else(malformed)?;
    let head: CacheWriteBinaryHead =
        serde_json::from_slice(head_slice).map_err(|_| malformed())?;
    let mut offset = body_start;
    let mut files = Vec::with_capacity(head.files.len());
    for file in head.files {
        let end = offset.checked_add(file.byte_size).ok_or_else(malformed)?;
        let slice = frame.get(offset..end).ok_or_else(malformed)?;
        offset = end;
        files.push(RawCacheFile {
            relative_path: file.relative_path,
            digest: file.digest,
            byte_size: file.byte_size,
            bytes: slice.to_vec(),
        });
    }
    if offset != frame.len() {
        return Err(malformed());
    }
    Ok(RawCacheWriteRequest {
        locator: head.locator,
        identity_key_hash: head.identity_key_hash,
        entry_relative_path: head.entry_relative_path,
        files,
    })
}

fn raw_write_request_from_legacy(input: &CacheWriteRequest) -> Result<RawCacheWriteRequest, String> {
    let mut files = Vec::with_capacity(input.files.len());
    for file in &input.files {
        let bytes = BASE64_STANDARD
            .decode(file.bytes_base64.as_bytes())
            .map_err(|_| "invalid hosted Artifact cache file encoding".to_string())?;
        files.push(RawCacheFile {
            relative_path: file.relative_path.clone(),
            digest: file.digest.clone(),
            byte_size: file.byte_size,
            bytes,
        });
    }
    Ok(RawCacheWriteRequest {
        locator: input.locator.clone(),
        identity_key_hash: input.identity_key_hash.clone(),
        entry_relative_path: input.entry_relative_path.clone(),
        files,
    })
}

fn decode_cache_write_invoke_body(
    body: &tauri::ipc::InvokeBody,
) -> Result<RawCacheWriteRequest, String> {
    match body {
        tauri::ipc::InvokeBody::Raw(frame) => decode_cache_write_ipc_frame(frame),
        tauri::ipc::InvokeBody::Json(value) => {
            if value.is_array() {
                let frame: Vec<u8> = serde_json::from_value(value.clone()).map_err(|error| {
                    format!("desktop_hosted_artifact_cache_write expects a write frame: {error}")
                })?;
                decode_cache_write_ipc_frame(&frame)
            } else {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase", deny_unknown_fields)]
                struct LegacyWriteEnvelope {
                    input: CacheWriteRequest,
                }
                let legacy: LegacyWriteEnvelope =
                    serde_json::from_value(value.clone()).map_err(|error| {
                        format!(
                            "desktop_hosted_artifact_cache_write expects a write frame: {error}"
                        )
                    })?;
                raw_write_request_from_legacy(&legacy.input)
            }
        }
    }
}

fn read_cache_record_raw_with_access(
    root: &Path,
    locator: &StorageLocator,
    identity_key_hash: &str,
    last_accessed_order: u64,
) -> Result<Option<RawCacheReadResult>, String> {
    validate_locator(locator)?;
    if identity_key_hash != locator.artifact_key_hash {
        return Ok(None);
    }
    let directory = match resolve_existing_artifact_directory(root, locator) {
        Ok(directory) => directory,
        Err(_) => return Ok(None),
    };
    let manifest = match read_manifest(&directory, locator) {
        Ok(manifest) => manifest,
        Err(_) => {
            remove_cache_directory_if_present_within(root, &directory)?;
            return Ok(None);
        }
    };
    let mut files = Vec::with_capacity(manifest.files.len());
    for file in &manifest.files {
        let bytes = match read_file_bytes(&directory, file) {
            Ok(bytes) => bytes,
            Err(_) => {
                remove_cache_directory_if_present_within(root, &directory)?;
                return Ok(None);
            }
        };
        files.push(RawCacheFile {
            relative_path: file.relative_path.clone(),
            digest: file.digest.clone(),
            byte_size: file.byte_size,
            bytes,
        });
    }
    let manifest = refresh_cache_entry_access_preserving_committed_record(
        &directory,
        locator,
        manifest,
        last_accessed_order,
    )?;
    Ok(Some(RawCacheReadResult {
        identity_key_hash: manifest.identity_key_hash,
        entry_relative_path: manifest.entry_relative_path,
        files,
    }))
}

#[cfg(test)]
fn read_cache_record_with_access(
    root: &Path,
    locator: &StorageLocator,
    identity_key_hash: &str,
    last_accessed_order: u64,
) -> Result<Option<CacheReadResult>, String> {
    Ok(
        read_cache_record_raw_with_access(root, locator, identity_key_hash, last_accessed_order)?
            .map(|record| CacheReadResult {
                identity_key_hash: record.identity_key_hash,
                entry_relative_path: record.entry_relative_path,
                files: record
                    .files
                    .into_iter()
                    .map(|file| CacheReadFile {
                        relative_path: file.relative_path,
                        digest: file.digest,
                        byte_size: file.byte_size,
                        bytes_base64: BASE64_STANDARD.encode(file.bytes),
                    })
                    .collect(),
            }),
    )
}

#[cfg(test)]
fn write_cache_record_with_budget(
    root: &Path,
    input: &CacheWriteRequest,
    budget: usize,
    last_accessed_order: u64,
) -> Result<CacheWriteDisposition, String> {
    write_cache_record_with_budget_protecting(
        root,
        input,
        budget,
        last_accessed_order,
        &HashSet::new(),
    )
}

#[cfg(test)]
fn write_cache_record_with_budget_protecting(
    root: &Path,
    input: &CacheWriteRequest,
    budget: usize,
    last_accessed_order: u64,
    protected_locators: &HashSet<StorageLocator>,
) -> Result<CacheWriteDisposition, String> {
    let raw = raw_write_request_from_legacy(input)?;
    write_cache_record_raw_with_budget_protecting(
        root,
        raw,
        budget,
        last_accessed_order,
        protected_locators,
    )
}

fn write_cache_record_raw_with_budget_protecting(
    root: &Path,
    input: RawCacheWriteRequest,
    budget: usize,
    last_accessed_order: u64,
    protected_locators: &HashSet<StorageLocator>,
) -> Result<CacheWriteDisposition, String> {
    validate_locator(&input.locator)?;
    if input.identity_key_hash != input.locator.artifact_key_hash || input.files.is_empty() {
        return Err("invalid hosted Artifact cache write".to_string());
    }

    // Verify and account before touching the filesystem. In particular, a
    // valid record that cannot fit this cache must reach the current-load
    // disposition even when persistent storage is full or unavailable.
    let mut paths = HashSet::new();
    let mut names = HashSet::new();
    let mut verified_files = Vec::with_capacity(input.files.len());
    for file in input.files {
        if normalize_artifact_path(&file.relative_path).as_deref()
            != Some(file.relative_path.as_str())
            || !is_digest(&file.digest)
            || !paths.insert(file.relative_path.clone())
        {
            return Err("invalid hosted Artifact cache file".to_string());
        }
        if file.bytes.len() != file.byte_size
            || format!("sha256:{}", sha256_hex(&file.bytes)) != file.digest
        {
            return Err("invalid hosted Artifact cache file integrity".to_string());
        }
        let stored_file_name = file_name_for(&file.relative_path, &file.digest);
        if !names.insert(stored_file_name.clone()) {
            return Err("duplicate hosted Artifact cache stored file".to_string());
        }
        verified_files.push((
            CachedFileMetadata {
                relative_path: file.relative_path,
                digest: file.digest,
                byte_size: file.byte_size,
                stored_file_name,
            },
            file.bytes,
        ));
    }
    if !paths.contains(input.entry_relative_path.as_str()) {
        return Err("hosted Artifact cache entry is not declared".to_string());
    }
    let manifest = CacheManifest {
        version: 1,
        identity_key_hash: input.identity_key_hash,
        last_accessed_order,
        entry_relative_path: input.entry_relative_path,
        files: verified_files
            .iter()
            .map(|(metadata, _)| metadata.clone())
            .collect(),
    };
    if last_accessed_order == 0 {
        return Err("invalid hosted Artifact cache manifest".to_string());
    }
    // Every locator, file path, digest, size, entry, and stored_file_name was validated above.
    let manifest_bytes = serde_json::to_vec(&manifest).map_err(|error| error.to_string())?;
    let incoming_charge = cache_entry_charge(&manifest, manifest_bytes.len())?;
    if incoming_charge > budget {
        return Ok(CacheWriteDisposition::NotPersistedOversize);
    }

    prepare_cache_root_for_write(root)?;
    // A write is the cache's natural reconciliation point. Incomplete
    // directories have no commit marker and are removed here instead of
    // requiring a timer or a separate cleanup service.
    let Some(evictions) = cache_evictions_for_write(
        root,
        &input.locator,
        incoming_charge,
        budget,
        protected_locators,
    )?
    else {
        return Ok(CacheWriteDisposition::NotPersistedCapacity);
    };
    let directory = prepare_artifact_parent_for_write(root, &input.locator)?;
    let partial = directory.with_extension("partial");
    remove_cache_directory_if_present_within(root, &partial)?;
    fs::create_dir(&partial).map_err(|error| error.to_string())?;

    let write_result = (|| -> Result<(), String> {
        for (file, bytes) in &verified_files {
            let path = partial.join(&file.stored_file_name);
            let mut output = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .map_err(|error| error.to_string())?;
            output.write_all(bytes).map_err(|error| error.to_string())?;
        }
        let mut manifest_file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(partial.join("manifest.json"))
            .map_err(|error| error.to_string())?;
        // The manifest is the only commit marker and is written after every
        // verified data member. A partial directory is never readable as a
        // valid record.
        manifest_file
            .write_all(&manifest_bytes)
            .map_err(|error| error.to_string())?;
        manifest_file
            .sync_all()
            .map_err(|error| error.to_string())?;
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = remove_cache_directory_if_present_within(root, &partial);
        return Err(error);
    }
    for eviction in evictions {
        if let Err(error) = remove_cache_directory_if_present_within(root, &eviction) {
            let _ = remove_cache_directory_if_present_within(root, &partial);
            return Err(error);
        }
    }
    remove_cache_directory_if_present_within(root, &directory)?;
    fs::rename(&partial, &directory).map_err(|error| error.to_string())?;
    Ok(CacheWriteDisposition::Persisted)
}

fn describe_cache_resource_with_access(
    root: &Path,
    input: &CacheDescribeRequest,
    last_accessed_order: u64,
) -> Result<Option<CacheResourceDescription>, String> {
    validate_locator(&input.locator)?;
    if input.identity_key_hash != input.locator.artifact_key_hash || input.files.is_empty() {
        return Ok(None);
    }
    let directory = match resolve_existing_artifact_directory(root, &input.locator) {
        Ok(directory) => directory,
        Err(_) => return Ok(None),
    };
    let manifest = match read_manifest(&directory, &input.locator) {
        Ok(manifest) if manifest.identity_key_hash == input.identity_key_hash => manifest,
        _ => {
            remove_cache_directory_if_present_within(root, &directory)?;
            return Ok(None);
        }
    };
    let metadata_by_path = manifest
        .files
        .iter()
        .map(|file| (file.relative_path.as_str(), file))
        .collect::<HashMap<_, _>>();
    let canonical_directory = directory.as_path();
    let mut declared_paths = HashSet::new();
    let mut resources = Vec::with_capacity(input.files.len());
    for expected in &input.files {
        if normalize_artifact_path(&expected.relative_path).as_deref()
            != Some(expected.relative_path.as_str())
            || !is_digest(&expected.digest)
            || !declared_paths.insert(expected.relative_path.as_str())
        {
            return Ok(None);
        }
        let Some(file) = metadata_by_path.get(expected.relative_path.as_str()) else {
            return Ok(None);
        };
        if file.digest != expected.digest
            || file.byte_size != expected.byte_size
            || verify_confined_cache_file_in_canonical_dir(
                canonical_directory,
                &file.stored_file_name,
                file.byte_size,
            )
            .is_err()
        {
            remove_cache_directory_if_present_within(root, &directory)?;
            return Ok(None);
        }
        resources.push(CachedResourceDescription {
            stored_file_name: file.stored_file_name.clone(),
            digest: file.digest.clone(),
            byte_size: file.byte_size,
        });
    }
    refresh_cache_entry_access_preserving_committed_record(
        &directory,
        &input.locator,
        manifest,
        last_accessed_order,
    )?;
    Ok(Some(CacheResourceDescription {
        locator: input.locator.clone(),
        resources,
    }))
}

fn read_cache_record_in_state_with(
    order_state: &mut CacheAccessOrderState,
    root: &Path,
    input: &CacheReadRequest,
    scan_max: impl FnOnce(&Path) -> Result<u64, String>,
) -> Result<Option<RawCacheReadResult>, String> {
    validate_locator(&input.locator)?;
    if input.identity_key_hash != input.locator.artifact_key_hash {
        return Ok(None);
    }
    // Check directory existence before allocating an access order so cold cache misses
    // never trigger a full `scan_cache_entries` walk across unrelated cached artifacts.
    if resolve_existing_artifact_directory(root, &input.locator).is_err() {
        return Ok(None);
    }
    let access_order = next_cache_access_order_in_state_with(order_state, root, scan_max)?;
    read_cache_record_raw_with_access(
        root,
        &input.locator,
        &input.identity_key_hash,
        access_order,
    )
}

fn describe_cache_resource_in_state_with(
    order_state: &mut CacheAccessOrderState,
    root: &Path,
    input: &CacheDescribeRequest,
    scan_max: impl FnOnce(&Path) -> Result<u64, String>,
) -> Result<Option<CacheResourceDescription>, String> {
    validate_locator(&input.locator)?;
    if input.identity_key_hash != input.locator.artifact_key_hash || input.files.is_empty() {
        return Ok(None);
    }
    if resolve_existing_artifact_directory(root, &input.locator).is_err() {
        return Ok(None);
    }
    let access_order = next_cache_access_order_in_state_with(order_state, root, scan_max)?;
    describe_cache_resource_with_access(root, input, access_order)
}

#[tauri::command]
pub async fn desktop_hosted_artifact_cache_read(
    app: AppHandle,
    state: State<'_, DesktopHostedArtifactState>,
    input: CacheReadRequest,
) -> Result<tauri::ipc::Response, String> {
    let cache_write_lock = Arc::clone(&state.cache_write_lock);
    let root = cache_root(&app)?;
    let frame = tauri::async_runtime::spawn_blocking(move || {
        let mut order_state = cache_write_lock
            .lock()
            .map_err(|_| "hosted Artifact cache write lock poisoned".to_string())?;
        let record = read_cache_record_in_state_with(
            &mut order_state,
            &root,
            &input,
            max_cache_access_order_on_disk,
        )?;
        encode_cache_read_ipc_frame(record.as_ref())
    })
    .await
    .map_err(|error| format!("hosted Artifact cache read task failed: {error}"))??;
    Ok(tauri::ipc::Response::new(frame))
}

#[tauri::command]
pub async fn desktop_hosted_artifact_cache_write(
    app: AppHandle,
    state: State<'_, DesktopHostedArtifactState>,
    request: tauri::ipc::Request<'_>,
) -> Result<CacheWriteDisposition, String> {
    let raw_request = decode_cache_write_invoke_body(request.body())?;
    let cache_write_lock = Arc::clone(&state.cache_write_lock);
    let inner = Arc::clone(&state.inner);
    let root = cache_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut order_state = cache_write_lock
            .lock()
            .map_err(|_| "hosted Artifact cache write lock poisoned".to_string())?;
        let access_order = next_cache_access_order_in_state(&mut order_state, &root)?;
        let protected_locators = inner
            .read()
            .map_err(|_| "hosted Artifact registry lock poisoned".to_string())?
            .registrations
            .values()
            .filter_map(|registration| match &registration.storage {
                RegisteredArtifactStorage::Persistent { locator, .. } => Some(locator.clone()),
                RegisteredArtifactStorage::CurrentLoad { .. } => None,
            })
            .collect::<HashSet<_>>();
        write_cache_record_raw_with_budget_protecting(
            &root,
            raw_request,
            DESKTOP_CACHE_BUDGET_BYTES,
            access_order,
            &protected_locators,
        )
    })
    .await
    .map_err(|error| format!("hosted Artifact cache write task failed: {error}"))?
}

#[tauri::command]
pub async fn desktop_hosted_artifact_cache_describe(
    app: AppHandle,
    state: State<'_, DesktopHostedArtifactState>,
    input: CacheDescribeRequest,
) -> Result<Option<CacheResourceDescription>, String> {
    let cache_write_lock = Arc::clone(&state.cache_write_lock);
    let root = cache_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut order_state = cache_write_lock
            .lock()
            .map_err(|_| "hosted Artifact cache write lock poisoned".to_string())?;
        describe_cache_resource_in_state_with(
            &mut order_state,
            &root,
            &input,
            max_cache_access_order_on_disk,
        )
    })
    .await
    .map_err(|error| format!("hosted Artifact cache describe task failed: {error}"))?
}

#[tauri::command]
pub async fn desktop_hosted_artifact_cache_remove(
    app: AppHandle,
    state: State<'_, DesktopHostedArtifactState>,
    input: CacheRemoveRequest,
) -> Result<(), String> {
    let cache_write_lock = Arc::clone(&state.cache_write_lock);
    let root = cache_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _write_guard = cache_write_lock
            .lock()
            .map_err(|_| "hosted Artifact cache write lock poisoned".to_string())?;
        let directory = artifact_directory(&root, &input.locator)?;
        retire_artifact_cache_directory_with(
            &root,
            &directory,
            remove_cache_directory_if_present_within,
        )
    })
    .await
    .map_err(|error| format!("hosted Artifact cache remove task failed: {error}"))?
}

#[tauri::command]
pub async fn desktop_hosted_artifact_cache_remove_account(
    app: AppHandle,
    state: State<'_, DesktopHostedArtifactState>,
    input: CacheRemoveAccountRequest,
) -> Result<(), String> {
    let cache_write_lock = Arc::clone(&state.cache_write_lock);
    let root = cache_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _write_guard = cache_write_lock
            .lock()
            .map_err(|_| "hosted Artifact cache write lock poisoned".to_string())?;
        let directory = account_directory(&root, &input.namespace, &input.account_key_hash)?;
        retire_account_cache_directory_with(&root, &directory, remove_cache_directory_if_present_within)
    })
    .await
    .map_err(|error| format!("hosted Artifact cache account remove task failed: {error}"))?
}

struct RawCurrentLoadResource {
    resource_id: String,
    digest: String,
    byte_size: usize,
    bytes: Vec<u8>,
}

enum RawRegistrationStorage {
    Persistent {
        locator: StorageLocator,
        resources: Vec<HostedArtifactResource>,
    },
    CurrentLoad {
        resources: Vec<RawCurrentLoadResource>,
    },
}

struct RawRegistrationInput {
    token: String,
    storage_partition_id: String,
    storage: RawRegistrationStorage,
    policy_table: PolicyTableWire,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RegisterCurrentLoadBinaryResourceHead {
    resource_id: String,
    digest: String,
    byte_size: usize,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum RegisterCurrentLoadBinaryStorageHead {
    CurrentLoad {
        resources: Vec<RegisterCurrentLoadBinaryResourceHead>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RegisterCurrentLoadBinaryHead {
    token: String,
    storage_partition_id: String,
    storage: RegisterCurrentLoadBinaryStorageHead,
    policy_table: PolicyTableWire,
}

/// Decodes `[u32 LE head_len][UTF-8 JSON head][raw concatenated resource bytes]` directly without Base64.
fn decode_register_ipc_frame(frame: &[u8]) -> Result<RawRegistrationInput, String> {
    let malformed = || "invalid hosted Artifact registration frame".to_string();
    let head_len = frame
        .get(..4)
        .and_then(|bytes| <[u8; 4]>::try_from(bytes).ok())
        .map(|bytes| u32::from_le_bytes(bytes) as usize)
        .ok_or_else(malformed)?;
    let body_start = 4_usize.checked_add(head_len).ok_or_else(malformed)?;
    let head_slice = frame.get(4..body_start).ok_or_else(malformed)?;
    let head: RegisterCurrentLoadBinaryHead =
        serde_json::from_slice(head_slice).map_err(|_| malformed())?;
    let RegisterCurrentLoadBinaryStorageHead::CurrentLoad { resources: head_resources } = head.storage;
    let mut offset = body_start;
    let mut resources = Vec::with_capacity(head_resources.len());
    for resource in head_resources {
        let end = offset.checked_add(resource.byte_size).ok_or_else(malformed)?;
        let slice = frame.get(offset..end).ok_or_else(malformed)?;
        offset = end;
        resources.push(RawCurrentLoadResource {
            resource_id: resource.resource_id,
            digest: resource.digest,
            byte_size: resource.byte_size,
            bytes: slice.to_vec(),
        });
    }
    if offset != frame.len() {
        return Err(malformed());
    }
    Ok(RawRegistrationInput {
        token: head.token,
        storage_partition_id: head.storage_partition_id,
        storage: RawRegistrationStorage::CurrentLoad { resources },
        policy_table: head.policy_table,
    })
}

fn raw_registration_from_legacy(
    input: HostedArtifactRegistrationInput,
) -> Result<RawRegistrationInput, String> {
    let storage = match input.storage {
        HostedArtifactRegistrationStorageInput::Persistent { locator, resources } => {
            RawRegistrationStorage::Persistent { locator, resources }
        }
        HostedArtifactRegistrationStorageInput::CurrentLoad { resources } => {
            let mut decoded = Vec::with_capacity(resources.len());
            for resource in resources {
                let bytes = BASE64_STANDARD
                    .decode(resource.bytes_base64.as_bytes())
                    .map_err(|_| "invalid hosted Artifact current-load encoding".to_string())?;
                decoded.push(RawCurrentLoadResource {
                    resource_id: resource.resource_id,
                    digest: resource.digest,
                    byte_size: resource.byte_size,
                    bytes,
                });
            }
            RawRegistrationStorage::CurrentLoad { resources: decoded }
        }
    };
    Ok(RawRegistrationInput {
        token: input.token,
        storage_partition_id: input.storage_partition_id,
        storage,
        policy_table: input.policy_table,
    })
}

fn decode_register_invoke_body(
    body: &tauri::ipc::InvokeBody,
) -> Result<RawRegistrationInput, String> {
    match body {
        tauri::ipc::InvokeBody::Raw(frame) => decode_register_ipc_frame(frame),
        tauri::ipc::InvokeBody::Json(value) => {
            if value.is_array() {
                let frame: Vec<u8> = serde_json::from_value(value.clone())
                    .map_err(|_| "invalid hosted Artifact registration frame".to_string())?;
                decode_register_ipc_frame(&frame)
            } else {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase", deny_unknown_fields)]
                struct LegacyRegisterEnvelope {
                    input: HostedArtifactRegistrationInput,
                }
                let legacy: LegacyRegisterEnvelope = serde_json::from_value(value.clone())
                    .map_err(|_| "invalid hosted Artifact registration input".to_string())?;
                raw_registration_from_legacy(legacy.input)
            }
        }
    }
}

fn registered_artifact_from_raw_input(
    input: RawRegistrationInput,
) -> Result<(String, RegisteredArtifact), String> {
    if !is_opaque_id(&input.token) || !is_partition_id(&input.storage_partition_id) {
        return Err("invalid hosted Artifact registration identity".to_string());
    }
    let policy_table = parse_policy_table(input.policy_table)?;
    let storage = match input.storage {
        RawRegistrationStorage::Persistent { locator, resources } => {
            validate_locator(&locator)?;
            let mut admitted = HashMap::new();
            let mut stored_file_names = HashSet::new();
            for resource in resources {
                if !is_resource_id(&resource.resource_id)
                    || !is_stored_file_name(&resource.stored_file_name)
                    || !is_digest(&resource.digest)
                    || admitted.contains_key(&resource.resource_id)
                    || !stored_file_names.insert(resource.stored_file_name.clone())
                {
                    return Err("invalid hosted Artifact registration resource".to_string());
                }
                admitted.insert(resource.resource_id.clone(), resource);
            }
            if admitted.is_empty()
                || policy_content_resource_ids(&policy_table)
                    .any(|resource_id| !admitted.contains_key(resource_id))
            {
                return Err("hosted Artifact policy resource is unavailable".to_string());
            }
            RegisteredArtifactStorage::Persistent {
                locator,
                resources: admitted,
            }
        }
        RawRegistrationStorage::CurrentLoad { resources } => {
            let mut admitted = HashMap::new();
            for resource in resources {
                if !is_resource_id(&resource.resource_id)
                    || !is_digest(&resource.digest)
                    || admitted.contains_key(&resource.resource_id)
                {
                    return Err("invalid hosted Artifact registration resource".to_string());
                }
                if resource.bytes.len() != resource.byte_size
                    || format!("sha256:{}", sha256_hex(&resource.bytes)) != resource.digest
                {
                    return Err("invalid hosted Artifact current-load integrity".to_string());
                }
                let mut file = tempfile::tempfile().map_err(|error| error.to_string())?;
                file.write_all(&resource.bytes)
                    .map_err(|error| error.to_string())?;
                file.flush().map_err(|error| error.to_string())?;
                file.seek(SeekFrom::Start(0))
                    .map_err(|error| error.to_string())?;
                admitted.insert(
                    resource.resource_id,
                    HostedArtifactCurrentLoadFile {
                        byte_size: resource.byte_size,
                        file: Arc::new(Mutex::new(file)),
                    },
                );
            }
            if admitted.is_empty()
                || policy_content_resource_ids(&policy_table)
                    .any(|resource_id| !admitted.contains_key(resource_id))
            {
                return Err("hosted Artifact policy resource is unavailable".to_string());
            }
            RegisteredArtifactStorage::CurrentLoad {
                resources: admitted,
            }
        }
    };
    Ok((
        input.token,
        RegisteredArtifact {
            storage_partition_id: input.storage_partition_id,
            storage,
            policy_table,
        },
    ))
}

#[cfg(test)]
fn registered_artifact_from_input(
    input: HostedArtifactRegistrationInput,
) -> Result<(String, RegisteredArtifact), String> {
    registered_artifact_from_raw_input(raw_registration_from_legacy(input)?)
}

fn insert_hosted_artifact_registration(
    inner: &mut HostedArtifactInner,
    token: String,
    registration: RegisteredArtifact,
) -> bool {
    match inner.registrations.entry(token) {
        std::collections::hash_map::Entry::Vacant(entry) => {
            entry.insert(registration);
            true
        }
        std::collections::hash_map::Entry::Occupied(_) => false,
    }
}

#[tauri::command]
pub fn desktop_hosted_artifact_get_frame_capability() -> HostedArtifactFrameCapabilityResult {
    hosted_artifact_frame_capability_for(resolve_current_desktop_browser_platform())
}

fn verify_persistent_artifact_resources(
    locator: &StorageLocator,
    resources: &HashMap<String, HostedArtifactResource>,
    cache_root: &Path,
) -> bool {
    let Ok(directory) = resolve_existing_artifact_directory(cache_root, locator) else {
        return false;
    };
    let Ok(canonical_directory) = fs::canonicalize(&directory) else {
        return false;
    };
    resources.values().all(|resource| {
        verify_confined_cache_file_in_canonical_dir(
            &canonical_directory,
            &resource.stored_file_name,
            resource.byte_size,
        )
        .is_ok()
    })
}

fn commit_hosted_artifact_registration(
    input: RawRegistrationInput,
    transport: HostedArtifactDesktopTransport,
    cache_root_result: Result<PathBuf, String>,
    cache_write_lock: &Mutex<CacheAccessOrderState>,
    inner_state: &RwLock<HostedArtifactInner>,
) -> HostedArtifactRegistrationResult {
    let Ok((token, registration)) = registered_artifact_from_raw_input(input) else {
        return HostedArtifactRegistrationResult::Unavailable {
            code: "native_artifact_resource_registration_failed",
            capability: None,
        };
    };
    let frame_origin = transport.registration_frame_origin(&registration.storage_partition_id);
    // Only Persistent registrations inspect the persistent cache directory; CurrentLoad writes
    // private tempfiles and must never serialize behind unrelated persistent cache disk evictions.
    let _write_guard = if let RegisteredArtifactStorage::Persistent { locator, resources } =
        &registration.storage
    {
        let guard = match cache_write_lock.lock() {
            Ok(guard) => guard,
            Err(_) => {
                return HostedArtifactRegistrationResult::Unavailable {
                    code: "native_artifact_resource_registration_failed",
                    capability: None,
                }
            }
        };
        let Ok(root) = cache_root_result else {
            return HostedArtifactRegistrationResult::Unavailable {
                code: "native_artifact_resource_registration_failed",
                capability: None,
            };
        };
        if !verify_persistent_artifact_resources(locator, resources, &root) {
            return HostedArtifactRegistrationResult::Unavailable {
                code: "native_artifact_resource_registration_failed",
                capability: None,
            };
        }
        Some(guard)
    } else {
        None
    };
    let mut inner = match inner_state.write() {
        Ok(inner) => inner,
        Err(_) => {
            return HostedArtifactRegistrationResult::Unavailable {
                code: "native_artifact_resource_registration_failed",
                capability: None,
            };
        }
    };
    if !insert_hosted_artifact_registration(&mut inner, token, registration) {
        return HostedArtifactRegistrationResult::Unavailable {
            code: "native_artifact_resource_registration_failed",
            capability: None,
        };
    }
    HostedArtifactRegistrationResult::Registered { frame_origin }
}

#[tauri::command]
pub async fn desktop_hosted_artifact_register(
    app: AppHandle,
    state: State<'_, DesktopHostedArtifactState>,
    request: tauri::ipc::Request<'_>,
) -> Result<HostedArtifactRegistrationResult, String> {
    let Some(transport) = current_hosted_artifact_desktop_transport() else {
        let _ = (state, request);
        return Ok(HostedArtifactRegistrationResult::Unavailable {
            code: "hosted_web_profile_isolation_unavailable",
            capability: Some("MULTI_PROFILE"),
        });
    };
    let Ok(input) = decode_register_invoke_body(request.body()) else {
        return Ok(HostedArtifactRegistrationResult::Unavailable {
            code: "native_artifact_resource_registration_failed",
            capability: None,
        });
    };
    let cache_root_result = cache_root(&app);
    let cache_write_lock = Arc::clone(&state.cache_write_lock);
    let inner_state = Arc::clone(&state.inner);
    let result = match tauri::async_runtime::spawn_blocking(move || {
        commit_hosted_artifact_registration(
            input,
            transport,
            cache_root_result,
            &cache_write_lock,
            &inner_state,
        )
    })
    .await
    {
        Ok(result) => result,
        Err(_) => HostedArtifactRegistrationResult::Unavailable {
            code: "native_artifact_resource_registration_failed",
            capability: None,
        },
    };
    Ok(result)
}

#[tauri::command]
pub fn desktop_hosted_artifact_unregister(
    state: State<'_, DesktopHostedArtifactState>,
    token: String,
) -> bool {
    let view_ids = {
        let mut inner = match state.inner.write() {
            Ok(inner) => inner,
            Err(_) => return false,
        };
        retire_hosted_artifact_registration(&mut inner, &token)
    };
    // Physical child destruction is intentionally a native best effort after
    // the registration is removed. Artifact currentness has already retired
    // the token synchronously on the JavaScript side.
    for view_id in view_ids {
        remove_native_view(&view_id);
    }
    true
}

fn retire_hosted_artifact_registration(
    inner: &mut HostedArtifactInner,
    token: &str,
) -> Vec<String> {
    // Unregistration is an idempotent retirement acknowledgement. If native
    // cleanup committed but its response was lost, the JS registry retries the
    // same opaque token; absence then proves the desired retired state rather
    // than a failure requiring another cleanup controller.
    inner.registrations.remove(token);
    let view_ids = inner
        .views
        .iter()
        .filter_map(|(view_id, view)| (view.token == token).then(|| view_id.clone()))
        .collect::<Vec<_>>();
    for view_id in &view_ids {
        inner.views.remove(view_id);
    }
    view_ids
}

fn view_is_active(inner: &HostedArtifactInner, view_id: &str, token: &str) -> bool {
    inner
        .views
        .get(view_id)
        .map(|view| view.token == token && inner.registrations.contains_key(token))
        .unwrap_or(false)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn artifact_initial_url(
    transport: HostedArtifactDesktopTransport,
    partition_id: &str,
    initial_path_and_query: &str,
) -> Option<String> {
    if !is_partition_id(partition_id)
        || !initial_path_and_query.starts_with('/')
        || initial_path_and_query.contains('#')
        || initial_path_and_query.len() > 16 * 1024
    {
        return None;
    }
    let candidate = format!(
        "{}{initial_path_and_query}",
        transport.frame_origin(partition_id)
    );
    is_allowed_artifact_navigation(&candidate, transport, partition_id).then_some(candidate)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn has_exact_origin(url: &Url) -> bool {
    url.username().is_empty() && url.password().is_none() && url.port().is_none()
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn is_allowed_artifact_navigation(
    raw_url: &str,
    transport: HostedArtifactDesktopTransport,
    partition_id: &str,
) -> bool {
    let Ok(url) = Url::parse(raw_url) else {
        return false;
    };
    match transport {
        HostedArtifactDesktopTransport::MacOsDirectWry
        | HostedArtifactDesktopTransport::LinuxX11DirectWry => {
            url.scheme() == ARTIFACT_SCHEME
                && url.host_str() == Some(partition_id)
                && has_exact_origin(&url)
        }
        HostedArtifactDesktopTransport::WindowsDirectWry => {
            url.scheme() == "https"
                && url.host_str() == Some(format!("{ARTIFACT_SCHEME}.{partition_id}").as_str())
                && has_exact_origin(&url)
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn is_allowed_artifact_protocol_request(raw_url: &str, partition_id: &str) -> bool {
    let Ok(url) = Url::parse(raw_url) else {
        return false;
    };
    url.scheme() == ARTIFACT_SCHEME
        && url.host_str() == Some(partition_id)
        && has_exact_origin(&url)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn protocol_response(
    status: u16,
    headers: Option<&PolicyHeaders>,
    content_type: Option<&str>,
    body: Vec<u8>,
) -> wry::http::Response<Cow<'static, [u8]>> {
    let mut builder = wry::http::Response::builder().status(status);
    if let Some(headers) = headers {
        builder = builder
            .header("Cache-Control", &headers.cache_control)
            .header("Content-Security-Policy", &headers.content_security_policy)
            .header("ETag", &headers.etag)
            .header("X-Content-Type-Options", &headers.x_content_type_options);
    }
    if let Some(content_type) = content_type {
        builder = builder.header("Content-Type", content_type);
    }
    builder.body(Cow::Owned(body)).unwrap_or_else(|_| {
        wry::http::Response::builder()
            .status(404)
            .body(Cow::Owned(Vec::new()))
            .expect("static protocol response is valid")
    })
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn read_registered_artifact_resource(
    registration: &RegisteredArtifact,
    cache_root: &Path,
    resource_id: &str,
) -> Option<Vec<u8>> {
    match &registration.storage {
        RegisteredArtifactStorage::Persistent { locator, resources } => {
            let resource = resources.get(resource_id)?;
            let directory = resolve_existing_artifact_directory(cache_root, locator).ok()?;
            let bytes = read_confined_cache_file_in_canonical_dir(&directory, &resource.stored_file_name).ok()?;
            (bytes.len() == resource.byte_size).then_some(bytes)
        }
        RegisteredArtifactStorage::CurrentLoad { resources } => {
            let resource = resources.get(resource_id)?;
            let mut file = resource.file.lock().ok()?;
            file.seek(SeekFrom::Start(0)).ok()?;
            let mut bytes = Vec::with_capacity(resource.byte_size);
            file.read_to_end(&mut bytes).ok()?;
            (bytes.len() == resource.byte_size).then_some(bytes)
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn serve_artifact_protocol_request(
    inner: &Arc<RwLock<HostedArtifactInner>>,
    cache_root: &Path,
    token: &str,
    partition_id: &str,
    request: wry::http::Request<Vec<u8>>,
) -> wry::http::Response<Cow<'static, [u8]>> {
    // A registered Artifact is a read-only byte source. Reject every
    // non-GET method before path policy or cache access so this custom scheme
    // cannot become an alternate form/fetch endpoint for the guest.
    if request.method() != wry::http::Method::GET {
        return protocol_response(405, None, None, Vec::new());
    }
    let request_url = request.uri().to_string();
    if !is_allowed_artifact_protocol_request(&request_url, partition_id) {
        return protocol_response(404, None, None, Vec::new());
    }
    // Keep a shared read lock through the byte copy: concurrent protocol reads
    // and GUI-thread view commands run without blocking each other, while
    // unregistration takes a write lock so in-flight reads finish before
    // token denial completes and the physical LRU may regard bytes as unmounted.
    let (content, bytes) = {
        let registry = match inner.read() {
            Ok(registry) => registry,
            Err(_) => return protocol_response(404, None, None, Vec::new()),
        };
        let Some(registration) = registry
            .registrations
            .get(token)
            .filter(|registration| registration.storage_partition_id == partition_id)
        else {
            return protocol_response(404, None, None, Vec::new());
        };
        let content = match resolve_policy_request(&registration.policy_table, request.uri().path())
        {
            PolicyOutcome::Content(content) => content,
            PolicyOutcome::Rejected { status } => {
                return protocol_response(status, None, None, Vec::new());
            }
        };
        let Some(bytes) =
            read_registered_artifact_resource(registration, cache_root, &content.resource_id)
        else {
            return protocol_response(404, None, None, Vec::new());
        };
        (content, bytes)
    };
    protocol_response(
        200,
        Some(&content.headers),
        Some(&content.content_type),
        bytes,
    )
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HostedArtifactHostEvent {
    view_id: String,
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    can_go_back: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn hosted_artifact_history_state_event(
    view_id: impl Into<String>,
    can_go_back: bool,
) -> HostedArtifactHostEvent {
    HostedArtifactHostEvent {
        view_id: view_id.into(),
        kind: "historyState",
        can_go_back: Some(can_go_back),
        message: None,
        code: None,
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn hosted_artifact_process_terminated_event(view_id: impl Into<String>) -> HostedArtifactHostEvent {
    HostedArtifactHostEvent {
        view_id: view_id.into(),
        kind: "error",
        can_go_back: None,
        message: None,
        code: Some("hosted_web_content_process_terminated"),
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn emit_hosted_artifact_event<R: Runtime>(window: &Window<R>, event: HostedArtifactHostEvent) {
    let _ = window.emit(HOST_EVENT, event);
}

#[cfg(target_os = "windows")]
fn configure_windows_hosted_artifact_view<R: Runtime>(
    webview: &wry::WebView,
    window: &Window<R>,
    view_id: &str,
) -> Result<(), String> {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        },
        HistoryChangedEventHandler, ProcessFailedEventHandler,
    };
    use wry::WebViewExtWindows;

    let native_webview = webview.webview();
    let window_for_history = window.clone();
    let view_id_for_history = view_id.to_owned();
    let history_handler = HistoryChangedEventHandler::create(Box::new(move |webview, _| {
        if let Some(webview) = webview {
            let mut can_go_back = Default::default();
            if unsafe { webview.CanGoBack(&mut can_go_back) }.is_ok() {
                emit_hosted_artifact_event(
                    &window_for_history,
                    hosted_artifact_history_state_event(
                        view_id_for_history.clone(),
                        can_go_back.as_bool(),
                    ),
                );
            }
        }
        Ok(())
    }));
    let mut history_token = 0;
    unsafe {
        native_webview
            .add_HistoryChanged(&history_handler, &mut history_token)
            .map_err(|error| error.to_string())?;
    }

    let window_for_crash = window.clone();
    let view_id_for_crash = view_id.to_owned();
    let process_failed_handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else {
            return Ok(());
        };
        let mut kind = Default::default();
        unsafe { args.ProcessFailedKind(&mut kind)? };
        // WebView2 also reports subordinate-frame, utility, GPU, and temporary
        // unresponsive episodes. Only loss of the browser or the renderer that
        // owns this top-level child is equivalent to WKWebView/WebKitGTK's
        // content-process termination contract.
        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
            || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
        {
            emit_hosted_artifact_event(
                &window_for_crash,
                hosted_artifact_process_terminated_event(view_id_for_crash.clone()),
            );
        }
        Ok(())
    }));
    let mut process_failed_token = 0;
    unsafe {
        native_webview
            .add_ProcessFailed(&process_failed_handler, &mut process_failed_token)
            .map_err(|error| error.to_string())?;
    }

    let mut can_go_back = Default::default();
    unsafe {
        native_webview
            .CanGoBack(&mut can_go_back)
            .map_err(|error| error.to_string())?;
    }
    emit_hosted_artifact_event(
        window,
        hosted_artifact_history_state_event(view_id, can_go_back.as_bool()),
    );
    Ok(())
}

#[cfg(target_os = "linux")]
fn configure_linux_hosted_artifact_view<R: Runtime>(
    webview: &wry::WebView,
    window: &Window<R>,
    view_id: &str,
    title: &str,
) -> Result<(), String> {
    use gtk::prelude::*;
    use webkit2gtk::WebViewExt as _;
    use wry::WebViewExtUnix;

    let native_webview = webview.webview();
    let accessible = native_webview.accessible().ok_or_else(|| {
        "desktop hosted Artifact child accessibility boundary is unavailable".to_owned()
    })?;
    // The guest may change its document title. Name the native WebKitGTK
    // boundary itself so the host-owned plugin/surface identity remains the
    // accessible identity of the embedded content.
    accessible.set_name(title);

    let window_for_history = window.clone();
    let view_id_for_history = view_id.to_owned();
    native_webview.connect_notify_local(Some("can-go-back"), move |webview, _| {
        emit_hosted_artifact_event(
            &window_for_history,
            hosted_artifact_history_state_event(view_id_for_history.clone(), webview.can_go_back()),
        );
    });

    let window_for_crash = window.clone();
    let view_id_for_crash = view_id.to_owned();
    native_webview.connect_web_process_terminated(move |_, _| {
        emit_hosted_artifact_event(
            &window_for_crash,
            hosted_artifact_process_terminated_event(view_id_for_crash.clone()),
        );
    });

    emit_hosted_artifact_event(
        window,
        hosted_artifact_history_state_event(view_id, native_webview.can_go_back()),
    );
    Ok(())
}

/// The typed fatal code for guest traffic that cannot ride the negotiated
/// bridge at all.
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
const HOSTED_WEB_BRIDGE_IPC_INVALID: &str = "hosted_web_bridge_ipc_invalid";

/// Transport-level classification of one inbound guest IPC body. There is
/// deliberately no size gate: no backend in the vendored Wry imposes an
/// inbound IPC ceiling, so a private one could only silently strand a
/// negotiated Host API request whose promise then never settles. A body that
/// is not a JSON object can never be a bridge envelope, so it takes the
/// existing fatal host path (error event -> pane disposal) instead of being
/// swallowed.
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
#[derive(Debug, PartialEq, Eq)]
enum InboundHostApiIpc {
    Deliver,
    FatalBridgeInvalid,
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
struct TopLevelJsonObjectCheck;

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
impl<'de> serde::de::Deserialize<'de> for TopLevelJsonObjectCheck {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor;

        impl<'de> serde::de::Visitor<'de> for ObjectVisitor {
            type Value = TopLevelJsonObjectCheck;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a JSON object")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                while map
                    .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
                    .is_some()
                {}
                Ok(TopLevelJsonObjectCheck)
            }
        }

        deserializer.deserialize_any(ObjectVisitor)
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn classify_inbound_host_api_ipc(message: &str) -> InboundHostApiIpc {
    match serde_json::from_str::<TopLevelJsonObjectCheck>(message) {
        Ok(TopLevelJsonObjectCheck) => InboundHostApiIpc::Deliver,
        Err(_) => InboundHostApiIpc::FatalBridgeInvalid,
    }
}

fn hosted_artifact_host_message_delivery_script(
    message: &serde_json::Value,
) -> Result<String, String> {
    let data = serde_json::to_string(message).map_err(|error| error.to_string())?;
    // This is the sole fixed host-to-guest delivery expression for the
    // established bridge. It is not a caller-provided eval API: the command
    // accepts structured data, and its only interpolated fragment is a JSON
    // serialization rather than executable source.
    Ok(format!(
        "window.dispatchEvent(new MessageEvent('message',{{data:{data},origin:location.origin}}));"
    ))
}

#[cfg(target_os = "macos")]
struct HostedArtifactHistoryObserverIvars {
    object: Retained<wry::WryWebView>,
    handler: Box<dyn Fn(bool)>,
}

#[cfg(target_os = "macos")]
define_class!(
    #[unsafe(super(NSObject))]
    #[name = "HappierHostedArtifactHistoryObserver"]
    #[ivars = HostedArtifactHistoryObserverIvars]
    struct HostedArtifactHistoryObserver;

    impl HostedArtifactHistoryObserver {
        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn observe_value_for_key_path(
            &self,
            key_path: Option<&NSString>,
            _of_object: Option<&AnyObject>,
            _change: Option<&NSDictionary<NSKeyValueChangeKey, AnyObject>>,
            _context: *mut c_void,
        ) {
            if key_path.is_some_and(|key_path| key_path.to_string() == "canGoBack") {
                let can_go_back: bool = unsafe { msg_send![&*self.ivars().object, canGoBack] };
                (self.ivars().handler)(can_go_back);
            }
        }
    }

    unsafe impl NSObjectProtocol for HostedArtifactHistoryObserver {}
);

#[cfg(target_os = "macos")]
impl HostedArtifactHistoryObserver {
    fn new(webview: Retained<wry::WryWebView>, handler: Box<dyn Fn(bool)>) -> Retained<Self> {
        let observer = Self::alloc().set_ivars(HostedArtifactHistoryObserverIvars {
            object: webview,
            handler,
        });
        let observer: Retained<Self> = unsafe { msg_send![super(observer), init] };
        unsafe {
            observer
                .ivars()
                .object
                .addObserver_forKeyPath_options_context(
                    &observer,
                    &NSString::from_str("canGoBack"),
                    NSKeyValueObservingOptions::New,
                    null_mut(),
                );
        }
        observer
    }
}

#[cfg(target_os = "macos")]
impl Drop for HostedArtifactHistoryObserver {
    fn drop(&mut self) {
        unsafe {
            self.ivars()
                .object
                .removeObserver_forKeyPath(self, &NSString::from_str("canGoBack"));
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
thread_local! {
    static NATIVE_HOSTED_ARTIFACT_VIEWS: RefCell<HashMap<String, WryHostedArtifactView>> =
        RefCell::new(HashMap::new());
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn replace_native_view(view_id: String, view: WryHostedArtifactView) {
    NATIVE_HOSTED_ARTIFACT_VIEWS.with(|views| {
        views.borrow_mut().insert(view_id, view);
    });
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn remove_native_view(view_id: &str) {
    let removed = NATIVE_HOSTED_ARTIFACT_VIEWS.with(|views| views.borrow_mut().remove(view_id));
    drop(removed);
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn remove_native_view(_view_id: &str) {
    // Non-desktop targets never construct this direct Wry child. Logical
    // registration retirement above remains authoritative for those targets.
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn with_native_view<T>(
    view_id: &str,
    operation: impl FnOnce(&WryHostedArtifactView) -> Result<T, String>,
) -> Result<T, String> {
    NATIVE_HOSTED_ARTIFACT_VIEWS.with(|views| {
        let views = views.borrow();
        let Some(view) = views.get(view_id) else {
            return Err("desktop hosted Artifact child view is missing".to_string());
        };
        operation(view)
    })
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
struct WryHostedArtifactView {
    // Wry requires the context to outlive its child WebView. It is constructed
    // with no profile path and `with_incognito(true)`, so it cannot become the
    // generic desktop browser's persistent profile owner.
    _context: wry::WebContext,
    // Keeps the macOS-native KVO subscription alive while the direct Wry
    // child exists. It is the factual history source; guests cannot publish
    // this state through the Artifact bridge.
    #[cfg(target_os = "macos")]
    _history_observer: Retained<HostedArtifactHistoryObserver>,
    webview: wry::WebView,
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
impl WryHostedArtifactView {
    fn new<R: Runtime>(
        window: &Window<R>,
        request: &HostedArtifactOpenViewRequest,
        transport: HostedArtifactDesktopTransport,
        partition_id: &str,
        inner: Arc<RwLock<HostedArtifactInner>>,
        cache_root: PathBuf,
    ) -> Result<Self, String> {
        #[cfg(target_os = "macos")]
        use wry::{WebViewBuilderExtDarwin, WebViewExtMacOS};

        let initial_url =
            artifact_initial_url(transport, partition_id, &request.initial_path_and_query)
                .ok_or_else(|| "invalid hosted Artifact initial path".to_string())?;
        let mut context = wry::WebContext::new(None);
        context.set_allows_automation(false);
        let token_for_protocol = request.token.clone();
        let partition_for_protocol = partition_id.to_string();
        let token_for_navigation = request.token.clone();
        let partition_for_navigation = partition_id.to_string();
        let view_id_for_load = request.view_id.clone();
        let window_for_load = window.clone();
        let builder = wry::WebViewBuilder::new_with_web_context(&mut context)
            .with_id(request.view_id.as_str())
            .with_url(initial_url)
            .with_visible(false)
            .with_incognito(true)
            .with_devtools(false)
            // Hosted plugin content is trusted application code, but it does
            // not own direct camera or process-microphone capture. Capture
            // remains mediated by the app shell's canonical owners.
            .with_media_capture_enabled(false)
            .with_navigation_handler(move |url| {
                // Token is captured only to make this closure's binding
                // explicit; permitted navigation remains only the registered
                // partition Artifact origin, never arbitrary URLs.
                let _ = &token_for_navigation;
                is_allowed_artifact_navigation(&url, transport, &partition_for_navigation)
            })
            .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
            .with_download_started_handler(|_, _| false)
            .with_initialization_script_for_main_only(HOSTED_ARTIFACT_IPC_BOOTSTRAP, true)
            .with_custom_protocol(
                ARTIFACT_SCHEME.into(),
                move |_webview_id, protocol_request| {
                    serve_artifact_protocol_request(
                        &inner,
                        &cache_root,
                        &token_for_protocol,
                        &partition_for_protocol,
                        protocol_request,
                    )
                },
            )
            .with_on_page_load_handler(move |event, _url| {
                let kind = match event {
                    wry::PageLoadEvent::Started => "loadStarted",
                    wry::PageLoadEvent::Finished => "loadFinished",
                };
                emit_hosted_artifact_event(
                    &window_for_load,
                    HostedArtifactHostEvent {
                        view_id: view_id_for_load.clone(),
                        kind,
                        can_go_back: None,
                        message: None,
                        code: None,
                    },
                );
            })
            .with_ipc_handler({
                let view_id_for_ipc = request.view_id.clone();
                let window_for_ipc = window.clone();
                move |request| {
                    let message = request.into_body();
                    let event = match classify_inbound_host_api_ipc(&message) {
                        // Existing response path: the JS bridge validates the
                        // envelope and settles any active request.
                        InboundHostApiIpc::Deliver => HostedArtifactHostEvent {
                            view_id: view_id_for_ipc.clone(),
                            kind: "message",
                            can_go_back: None,
                            message: Some(message),
                            code: None,
                        },
                        // Existing fatal host path: traffic outside the
                        // negotiated bridge grammar is surfaced to the pane's
                        // disposal owner instead of being swallowed, so no
                        // negotiated promise is stranded by this transport.
                        InboundHostApiIpc::FatalBridgeInvalid => HostedArtifactHostEvent {
                            view_id: view_id_for_ipc.clone(),
                            kind: "error",
                            can_go_back: None,
                            message: None,
                            code: Some(HOSTED_WEB_BRIDGE_IPC_INVALID),
                        },
                    };
                    emit_hosted_artifact_event(&window_for_ipc, event);
                }
            });
        #[cfg(target_os = "windows")]
        let builder = {
            use wry::WebViewBuilderExtWindows;

            // WebView2 maps custom protocols to HTTP unless this is explicit.
            // The returned HTTPS origin is the exact bridge sender binding.
            builder.with_https_scheme(true)
        };
        #[cfg(target_os = "macos")]
        let builder = {
            let view_id_for_crash = request.view_id.clone();
            let window_for_crash = window.clone();
            builder.with_on_web_content_process_terminate_handler(move || {
                emit_hosted_artifact_event(
                    &window_for_crash,
                    hosted_artifact_process_terminated_event(view_id_for_crash.clone()),
                );
            })
        };
        // `with_incognito(true)` is the nonpersistent-store authority. Do not
        // add a data-store identifier: that is the generic browser's profile
        // mechanism and would be a second persistence path here.
        let webview = builder
            .build_as_child(window)
            .map_err(|error| error.to_string())?;

        #[cfg(target_os = "macos")]
        {
            let native_webview = webview.webview();
            let accessibility_title = NSString::from_str(&request.title);
            // The hosted guest may set or change its own document title, but
            // that is not a substitute for the host-owned plugin/surface
            // identity. Name the native WKWebView boundary itself before it
            // enters the accessibility tree.
            unsafe {
                let _: () = msg_send![
                    &*native_webview,
                    setAccessibilityLabel: &*accessibility_title
                ];
            }
            let view_id_for_history = request.view_id.clone();
            let window_for_history = window.clone();
            let history_observer = HostedArtifactHistoryObserver::new(
                native_webview.clone(),
                Box::new(move |can_go_back| {
                    emit_hosted_artifact_event(
                        &window_for_history,
                        hosted_artifact_history_state_event(
                            view_id_for_history.clone(),
                            can_go_back,
                        ),
                    );
                }),
            );
            let can_go_back = unsafe { native_webview.as_super().canGoBack() };
            emit_hosted_artifact_event(
                window,
                hosted_artifact_history_state_event(request.view_id.clone(), can_go_back),
            );
            return Ok(Self {
                _context: context,
                _history_observer: history_observer,
                webview,
            });
        }

        #[cfg(target_os = "windows")]
        configure_windows_hosted_artifact_view(&webview, window, &request.view_id)?;

        #[cfg(target_os = "linux")]
        configure_linux_hosted_artifact_view(&webview, window, &request.view_id, &request.title)?;

        #[cfg(not(target_os = "macos"))]
        Ok(Self {
            _context: context,
            webview,
        })
    }

    fn set_bounds(&self, bounds: &HostedArtifactBounds, visible: bool) -> Result<(), String> {
        if !bounds.x.is_finite()
            || !bounds.y.is_finite()
            || !bounds.width.is_finite()
            || !bounds.height.is_finite()
            || bounds.width < 0.0
            || bounds.height < 0.0
        {
            return Err("invalid hosted Artifact child bounds".to_string());
        }
        let rect = wry::Rect {
            position: wry::dpi::LogicalPosition::new(bounds.x, bounds.y).into(),
            size: wry::dpi::LogicalSize::new(bounds.width, bounds.height).into(),
        };
        self.webview
            .set_bounds(rect)
            .map_err(|error| error.to_string())?;
        self.webview
            .set_visible(visible)
            .map_err(|error| error.to_string())
    }

    fn post_host_message(&self, message: &serde_json::Value) -> Result<(), String> {
        let script = hosted_artifact_host_message_delivery_script(message)?;
        self.webview
            .evaluate_script(&script)
            .map_err(|error| error.to_string())
    }

    fn go_back(&self) -> Result<bool, String> {
        self.webview.go_back().map_err(|error| error.to_string())
    }
}

// The bootstrap gives the guest exactly the established native-webview
// postMessage carrier. It does not expose `__TAURI__`, invoke, filesystem,
// devtools, navigation, arbitrary JS evaluation, or a generic ambient bridge.
const HOSTED_ARTIFACT_IPC_BOOTSTRAP: &str = r#"
(() => {
  const postMessage = (message) => {
    if (typeof message !== 'string' || !window.ipc || typeof window.ipc.postMessage !== 'function') return;
    window.ipc.postMessage(message);
  };
  Object.defineProperty(window, 'ReactNativeWebView', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: Object.freeze({ postMessage }),
  });
})();
"#;

#[tauri::command]
pub fn desktop_hosted_artifact_open_view<R: Runtime>(
    window: Window<R>,
    state: State<'_, DesktopHostedArtifactState>,
    request: HostedArtifactOpenViewRequest,
) -> HostedArtifactViewResult {
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (window, state, request);
        return HostedArtifactViewResult::Unavailable {
            code: "desktop_hosted_artifact_platform_unsupported",
        };
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        let Some(transport) = current_hosted_artifact_desktop_transport() else {
            return HostedArtifactViewResult::Unavailable {
                code: current_hosted_artifact_platform_unavailable_code(),
            };
        };
        let partition_id = {
            let inner = match state.inner.read() {
                Ok(inner) => inner,
                Err(_) => {
                    return HostedArtifactViewResult::Unavailable {
                        code: "desktop_hosted_artifact_unavailable",
                    };
                }
            };
            if inner.views.contains_key(&request.view_id) {
                return HostedArtifactViewResult::Unavailable {
                    code: "desktop_hosted_artifact_view_already_open",
                };
            }
            let Some(registration) = inner.registrations.get(&request.token) else {
                return HostedArtifactViewResult::Unavailable {
                    code: "desktop_hosted_artifact_registration_unavailable",
                };
            };
            registration.storage_partition_id.clone()
        };
        let root = match cache_root(window.app_handle()) {
            Ok(root) => root,
            Err(_) => {
                return HostedArtifactViewResult::Unavailable {
                    code: "desktop_hosted_artifact_unavailable",
                };
            }
        };
        let view = match WryHostedArtifactView::new(
            &window,
            &request,
            transport,
            &partition_id,
            Arc::clone(&state.inner),
            root,
        ) {
            Ok(view) => view,
            Err(_) => {
                return HostedArtifactViewResult::Unavailable {
                    code: "desktop_hosted_artifact_unavailable",
                };
            }
        };
        let mut inner = match state.inner.write() {
            Ok(inner) => inner,
            Err(_) => {
                return HostedArtifactViewResult::Unavailable {
                    code: "desktop_hosted_artifact_unavailable",
                };
            }
        };
        if !inner.registrations.contains_key(&request.token)
            || inner.views.contains_key(&request.view_id)
        {
            return HostedArtifactViewResult::Unavailable {
                code: "desktop_hosted_artifact_registration_unavailable",
            };
        }
        inner.views.insert(
            request.view_id.clone(),
            HostedArtifactView {
                token: request.token.clone(),
                owner_window_label: window.label().to_owned(),
            },
        );
        // Keep registration/view metadata and the native child installation in
        // one critical section. `unregister` retires both under this lock, so
        // it cannot remove a view before this newly-created child is visible
        // to native teardown.
        replace_native_view(request.view_id, view);
        HostedArtifactViewResult::Opened
    }
}

#[tauri::command]
pub fn desktop_hosted_artifact_set_bounds(
    state: State<'_, DesktopHostedArtifactState>,
    request: HostedArtifactBoundsRequest,
) -> HostedArtifactViewResult {
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (state, request);
        return HostedArtifactViewResult::Unavailable {
            code: "desktop_hosted_artifact_platform_unsupported",
        };
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        if current_hosted_artifact_desktop_transport().is_none() {
            return HostedArtifactViewResult::Unavailable {
                code: current_hosted_artifact_platform_unavailable_code(),
            };
        }
        // Hold the registration lock through the native mutation. Otherwise an
        // unregister could retire the token after the check and before the
        // child is reached, allowing a stale bounds update to affect it.
        let applied = state
            .inner
            .read()
            .map(|inner| {
                view_is_active(&inner, &request.view_id, &request.token)
                    && with_native_view(&request.view_id, |view| {
                        view.set_bounds(&request.bounds, request.visible)
                    })
                    .is_ok()
            })
            .unwrap_or(false);
        if !applied {
            return HostedArtifactViewResult::Unavailable {
                code: "desktop_hosted_artifact_view_unavailable",
            };
        }
        HostedArtifactViewResult::Ok
    }
}

#[tauri::command]
pub fn desktop_hosted_artifact_post_message(
    state: State<'_, DesktopHostedArtifactState>,
    request: HostedArtifactPostMessageRequest,
) -> HostedArtifactViewResult {
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (state, request);
        return HostedArtifactViewResult::Unavailable {
            code: "desktop_hosted_artifact_platform_unsupported",
        };
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        if current_hosted_artifact_desktop_transport().is_none() {
            return HostedArtifactViewResult::Unavailable {
                code: current_hosted_artifact_platform_unavailable_code(),
            };
        }
        // As with bounds, serialize currentness with delivery. A command that
        // observes a retired token must never reach the child view.
        let delivered = state
            .inner
            .read()
            .map(|inner| {
                view_is_active(&inner, &request.view_id, &request.token)
                    && with_native_view(&request.view_id, |view| {
                        view.post_host_message(&request.message)
                    })
                    .is_ok()
            })
            .unwrap_or(false);
        if !delivered {
            return HostedArtifactViewResult::Unavailable {
                code: "desktop_hosted_artifact_view_unavailable",
            };
        }
        HostedArtifactViewResult::Ok
    }
}

#[tauri::command]
pub fn desktop_hosted_artifact_go_back(
    state: State<'_, DesktopHostedArtifactState>,
    request: HostedArtifactViewRequest,
) -> HostedArtifactGoBackResult {
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (state, request);
        return HostedArtifactGoBackResult::Unavailable {
            code: "desktop_hosted_artifact_platform_unsupported",
        };
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        if current_hosted_artifact_desktop_transport().is_none() {
            return HostedArtifactGoBackResult::Unavailable {
                code: current_hosted_artifact_platform_unavailable_code(),
            };
        }
        // Hold the registration lock through the native operation, just as
        // bounds and host-message delivery do. A retired token must not send
        // a Back command to a reused child view.
        let handled = state.inner.read().ok().and_then(|inner| {
            if !view_is_active(&inner, &request.view_id, &request.token) {
                return None;
            }
            with_native_view(&request.view_id, |view| view.go_back()).ok()
        });
        match handled {
            Some(handled) => HostedArtifactGoBackResult::Handled { handled },
            None => HostedArtifactGoBackResult::Unavailable {
                code: "desktop_hosted_artifact_view_unavailable",
            },
        }
    }
}

#[tauri::command]
pub fn desktop_hosted_artifact_close_view(
    state: State<'_, DesktopHostedArtifactState>,
    request: HostedArtifactViewRequest,
) -> HostedArtifactViewResult {
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (state, request);
        return HostedArtifactViewResult::Unavailable {
            code: "desktop_hosted_artifact_platform_unsupported",
        };
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        if current_hosted_artifact_desktop_transport().is_none() {
            return HostedArtifactViewResult::Unavailable {
                code: current_hosted_artifact_platform_unavailable_code(),
            };
        }
        let removed = state
            .inner
            .write()
            .map(|mut inner| {
                if !view_is_active(&inner, &request.view_id, &request.token) {
                    return false;
                }
                inner.views.remove(&request.view_id);
                true
            })
            .unwrap_or(false);
        if !removed {
            return HostedArtifactViewResult::Unavailable {
                code: "desktop_hosted_artifact_view_unavailable",
            };
        }
        remove_native_view(&request.view_id);
        HostedArtifactViewResult::Ok
    }
}

impl DesktopHostedArtifactState {
    /// Retires every hosted Artifact child view owned by a destroyed window, releasing the
    /// registration write lock before tearing down native WebViews (matching `unregister` and
    /// `close_view` so custom-protocol readers cannot AB-BA deadlock during WebView drop).
    pub(crate) fn close_window(&self, window_label: &str) {
        let view_ids: Vec<String> = {
            let Ok(mut inner) = self.inner.write() else {
                return;
            };
            let view_ids: Vec<String> = inner
                .views
                .iter()
                .filter(|(_, view)| view.owner_window_label == window_label)
                .map(|(view_id, _)| view_id.clone())
                .collect();
            for view_id in &view_ids {
                inner.views.remove(view_id);
            }
            view_ids
        };
        for view_id in &view_ids {
            remove_native_view(view_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;

    thread_local! {
        static CONTENT_HASH_PROBE: std::cell::RefCell<Option<(Vec<u8>, usize)>> = const {
            std::cell::RefCell::new(None)
        };
    }

    pub(super) fn observe_content_hash(bytes: &[u8]) {
        CONTENT_HASH_PROBE.with(|probe| {
            if let Some((expected, count)) = probe.borrow_mut().as_mut() {
                if bytes == expected.as_slice() {
                    *count += 1;
                }
            }
        });
    }

    fn count_content_hashes(bytes: &[u8], operation: impl FnOnce()) -> usize {
        CONTENT_HASH_PROBE.with(|probe| *probe.borrow_mut() = Some((bytes.to_vec(), 0)));
        operation();
        CONTENT_HASH_PROBE.with(|probe| probe.borrow_mut().take().expect("hash probe exists").1)
    }

    const DESKTOP_HOSTED_ARTIFACT_COMMANDS: &[&str] = &[
        "desktop_hosted_artifact_get_frame_capability",
        "desktop_hosted_artifact_register",
        "desktop_hosted_artifact_unregister",
        "desktop_hosted_artifact_cache_read",
        "desktop_hosted_artifact_cache_write",
        "desktop_hosted_artifact_cache_describe",
        "desktop_hosted_artifact_cache_remove",
        "desktop_hosted_artifact_cache_remove_account",
        "desktop_hosted_artifact_open_view",
        "desktop_hosted_artifact_set_bounds",
        "desktop_hosted_artifact_post_message",
        "desktop_hosted_artifact_go_back",
        "desktop_hosted_artifact_close_view",
    ];

    #[test]
    fn unregister_retries_acknowledge_an_already_retired_token() {
        let token = "hpat_retry";
        let mut inner = HostedArtifactInner::default();
        inner.views.insert(
            "view-retry".to_owned(),
            HostedArtifactView {
                token: token.to_owned(),
                owner_window_label: "main".to_owned(),
            },
        );

        assert_eq!(
            retire_hosted_artifact_registration(&mut inner, token),
            vec!["view-retry".to_owned()],
        );
        assert!(retire_hosted_artifact_registration(&mut inner, token).is_empty());
    }

    fn manifest_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    }

    fn permission_name_for_command(command: &str) -> String {
        format!("allow-{}", command.replace('_', "-"))
    }

    fn rust_sources_below(directory: &std::path::Path, sources: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(directory).expect("Rust source directory should be readable") {
            let path = entry.expect("Rust source entry should be readable").path();
            if path.is_dir() {
                rust_sources_below(&path, sources);
            } else if path.extension().and_then(|extension| extension.to_str()) == Some("rs") {
                sources.push(path);
            }
        }
    }

    #[test]
    fn every_direct_production_wry_builder_explicitly_denies_media_capture() {
        let mut sources = Vec::new();
        rust_sources_below(&manifest_dir().join("src"), &mut sources);

        // Build the search terms at runtime so this inventory test does not
        // count its own string literals as production builder configuration.
        let constructor = ["WebViewBuilder", "::new"].concat();
        let denied_capture = [".with_media_capture_enabled", "(false)"].concat();
        let mut builder_count = 0;

        for path in sources {
            let source = fs::read_to_string(&path).unwrap_or_else(|error| {
                panic!("failed to read Rust source {}: {error}", path.display())
            });
            let constructors = source.matches(&constructor).count();
            if constructors == 0 {
                continue;
            }

            builder_count += constructors;
            assert_eq!(
                source.matches(&denied_capture).count(),
                constructors,
                "every direct Wry builder in {} must explicitly deny media capture; app-shell capture is owned outside these child-view builders",
                path.display(),
            );
        }

        assert!(
            builder_count > 0,
            "the production Wry builder inventory should not be empty",
        );
    }

    #[test]
    fn vendored_wry_enforces_media_capture_policy_on_every_desktop_backend() {
        let wry_source = manifest_dir().join("vendor").join("wry").join("src");
        let backend_contracts = [
            (
                "wkwebview/mod.rs",
                [
                    "attributes.media_capture_enabled",
                    "WryWebViewUIDelegate::new",
                ]
                .as_slice(),
            ),
            (
                "webview2/mod.rs",
                [
                    "attributes.media_capture_enabled",
                    "COREWEBVIEW2_PERMISSION_KIND_MICROPHONE",
                    "COREWEBVIEW2_PERMISSION_KIND_CAMERA",
                    "COREWEBVIEW2_PERMISSION_STATE_DENY",
                ]
                .as_slice(),
            ),
            (
                "webkitgtk/mod.rs",
                [
                    "attributes.media_capture_enabled",
                    "connect_permission_request",
                    "UserMediaPermissionRequest",
                    "request.deny()",
                ]
                .as_slice(),
            ),
        ];

        for (relative_path, required_fragments) in backend_contracts {
            let path = wry_source.join(relative_path);
            let source = fs::read_to_string(&path).unwrap_or_else(|error| {
                panic!(
                    "failed to read vendored Wry backend {}: {error}",
                    path.display()
                )
            });
            for fragment in required_fragments {
                assert!(
                    source.contains(fragment),
                    "{} must consume the media-capture policy through `{fragment}`",
                    path.display(),
                );
            }
        }
    }

    #[test]
    fn hosted_artifact_commands_are_registered_for_generated_acl_and_main_capability() {
        let manifest_dir = manifest_dir();
        let default_capability: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(manifest_dir.join("capabilities").join("default.json"))
                .expect("default Tauri capability should be readable"),
        )
        .expect("default Tauri capability should be valid JSON");
        let permissions = default_capability["permissions"]
            .as_array()
            .expect("default Tauri capability permissions should be an array");

        for command in DESKTOP_HOSTED_ARTIFACT_COMMANDS {
            let permission = permission_name_for_command(command);
            assert!(
                permissions.contains(&serde_json::Value::String(permission.clone())),
                "default capability should include {permission}",
            );

            let generated_permission = manifest_dir
                .join("permissions")
                .join("autogenerated")
                .join(format!("{command}.toml"));
            let raw = fs::read_to_string(&generated_permission).unwrap_or_else(|error| {
                panic!(
                    "failed to read generated permission {}: {error}",
                    generated_permission.display()
                )
            });
            assert!(
                raw.contains(&format!("identifier = \"{permission}\"")),
                "{} should declare {permission}",
                generated_permission.display(),
            );
            assert!(
                raw.contains(&format!("commands.allow = [\"{command}\"]")),
                "{} should allow {command}",
                generated_permission.display(),
            );
        }
    }

    fn valid_content(resource_id: &str) -> serde_json::Value {
        json!({
            "kind": "content",
            "resourceId": resource_id,
            "contentType": "text/html; charset=utf-8",
            "headers": {
                "Cache-Control": "public, max-age=31536000, immutable",
                "Content-Security-Policy": "default-src 'none'",
                "ETag": "\"sha256:test\"",
                "X-Content-Type-Options": "nosniff"
            }
        })
    }

    #[test]
    fn open_view_request_requires_and_preserves_the_host_owned_accessible_title() {
        let request = serde_json::from_value::<HostedArtifactOpenViewRequest>(json!({
            "viewId": "hpa_view_test",
            "token": "hpat_test_token",
            "title": "Plugin preview",
            "initialPathAndQuery": "/"
        }))
        .expect("hosted Artifact open request should admit its resolved title");
        assert_eq!(request.title, "Plugin preview");

        assert!(
            serde_json::from_value::<HostedArtifactOpenViewRequest>(json!({
                "viewId": "hpa_view_test",
                "token": "hpat_test_token",
                "initialPathAndQuery": "/"
            }))
            .is_err()
        );
    }

    #[test]
    fn native_table_interpreter_uses_the_serialized_policy_and_rejects_encoded_traversal() {
        let wire = serde_json::from_value::<PolicyTableWire>(json!({
            "version": 1,
            "routes": [
                { "path": "", "outcome": valid_content("r0") },
                { "path": "assets/app.js", "outcome": valid_content("r1") }
            ],
            "pathFallback": valid_content("r0")
        }))
        .expect("test table should deserialize");
        let table = parse_policy_table(wire).expect("test table should validate");

        assert!(matches!(
            resolve_policy_request(&table, "/settings/team"),
            PolicyOutcome::Content(PolicyContent { resource_id, .. }) if resource_id == "r0"
        ));
        assert!(matches!(
            resolve_policy_request(&table, "/assets%2Fapp.js"),
            PolicyOutcome::Rejected { status: 400 }
        ));
        assert!(matches!(
            resolve_policy_request(&table, "/assets/%"),
            PolicyOutcome::Rejected { status: 400 }
        ));
        assert!(matches!(
            resolve_policy_request(&table, "/assets/"),
            PolicyOutcome::Rejected { status: 404 }
        ));
    }

    #[test]
    fn registration_requires_every_policy_content_resource_to_be_declared() {
        let input = serde_json::from_value::<HostedArtifactRegistrationInput>(json!({
            "token": "hpat_test_token",
            "storagePartitionId": format!("hpa_{}", "a".repeat(64)),
            "storage": {
                "kind": "persistent",
                "locator": {
                    "namespace": CACHE_NAMESPACE,
                    "accountKeyHash": "b".repeat(64),
                    "artifactKeyHash": "c".repeat(64)
                },
                "resources": [{
                    "resourceId": "r0",
                    "storedFileName": format!("{}.bin", "d".repeat(64)),
                    "digest": format!("sha256:{}", "e".repeat(64)),
                    "byteSize": 1
                }]
            },
            "policyTable": {
                "version": 1,
                "routes": [{ "path": "", "outcome": valid_content("r1") }]
            }
        }))
        .expect("test registration should deserialize");

        assert!(registered_artifact_from_input(input).is_err());
    }

    #[test]
    fn hosted_artifact_transport_admits_every_implemented_child_embedding_platform() {
        let partition_id = format!("hpa_{}", "a".repeat(64));
        // The Windows and X11 direct-Wry paths stay implemented and selectable in
        // source; only their product advertisement waits on their own loaded proof.
        assert_eq!(
            hosted_artifact_desktop_transport_implementation_for(DesktopBrowserPlatform::MacOs),
            Some(HostedArtifactDesktopTransport::MacOsDirectWry),
        );
        assert_eq!(
            HostedArtifactDesktopTransport::MacOsDirectWry.frame_origin(&partition_id),
            format!("{ARTIFACT_SCHEME}://{partition_id}"),
        );
        assert_eq!(
            hosted_artifact_desktop_transport_implementation_for(DesktopBrowserPlatform::Windows),
            Some(HostedArtifactDesktopTransport::WindowsDirectWry),
        );
        assert_eq!(
            HostedArtifactDesktopTransport::WindowsDirectWry.frame_origin(&partition_id),
            format!("https://{ARTIFACT_SCHEME}.{partition_id}"),
        );
        assert_eq!(
            hosted_artifact_desktop_transport_implementation_for(DesktopBrowserPlatform::LinuxX11),
            Some(HostedArtifactDesktopTransport::LinuxX11DirectWry),
        );
        assert_eq!(
            HostedArtifactDesktopTransport::LinuxX11DirectWry.frame_origin(&partition_id),
            format!("{ARTIFACT_SCHEME}://{partition_id}"),
        );
        // Wayland has no implemented child-embedding primitive, so this owner must not
        // manufacture a transport for it.
        for platform in [
            DesktopBrowserPlatform::LinuxWayland,
            DesktopBrowserPlatform::LinuxUnknown,
            DesktopBrowserPlatform::Unsupported,
        ] {
            assert_eq!(
                hosted_artifact_desktop_transport_implementation_for(platform),
                None,
            );
        }
    }

    #[test]
    fn hosted_artifact_transport_is_admitted_by_the_executable_primitive() {
        // Runtime capability is a factual adapter/primitive query. Loaded QA
        // remains evidence for publication/support claims, but must not be
        // copied into a hand-maintained runtime proof bit.
        for platform in [
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPlatform::Windows,
            DesktopBrowserPlatform::LinuxX11,
            DesktopBrowserPlatform::LinuxWayland,
            DesktopBrowserPlatform::LinuxUnknown,
            DesktopBrowserPlatform::Unsupported,
        ] {
            assert_eq!(
                hosted_artifact_desktop_transport_for(platform).is_some(),
                child_embedding_supported_for(platform),
                "{platform:?} runtime admission disagreed with its executable primitive",
            );
        }
    }

    #[test]
    fn hosted_artifact_transport_never_outruns_the_child_embedding_primitive_owner() {
        for platform in [
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPlatform::Windows,
            DesktopBrowserPlatform::LinuxX11,
            DesktopBrowserPlatform::LinuxWayland,
            DesktopBrowserPlatform::LinuxUnknown,
            DesktopBrowserPlatform::Unsupported,
        ] {
            assert_eq!(
                hosted_artifact_desktop_transport_implementation_for(platform).is_some(),
                child_embedding_supported_for(platform),
                "{platform:?} hosted-Artifact transport disagreed with the primitive owner",
            );
            assert!(
                !hosted_artifact_desktop_transport_for(platform).is_some()
                    || child_embedding_supported_for(platform),
                "{platform:?} admitted a transport the primitive owner does not support",
            );
        }
    }

    #[test]
    fn hosted_artifact_frame_capability_reports_one_derived_status_per_platform() {
        // An unavailable platform states why, so no consumer has to restate a generic
        // "desktop is unsupported" claim. Implemented desktop primitives report
        // their executable adapter; loaded QA remains a separate publication gate.
        for (platform, code) in [
            (
                DesktopBrowserPlatform::LinuxWayland,
                "desktop_hosted_artifact_wayland_gtk_container_unimplemented",
            ),
            (
                DesktopBrowserPlatform::LinuxUnknown,
                "desktop_hosted_artifact_linux_display_unavailable",
            ),
            (
                DesktopBrowserPlatform::Unsupported,
                "desktop_hosted_artifact_platform_unsupported",
            ),
        ] {
            assert_eq!(
                serde_json::to_value(hosted_artifact_frame_capability_for(platform))
                    .expect("unavailable hosted Artifact capability should serialize"),
                json!({ "kind": "unavailable", "code": code }),
            );
        }
        for platform in [
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPlatform::Windows,
            DesktopBrowserPlatform::LinuxX11,
        ] {
            assert_eq!(
                serde_json::to_value(hosted_artifact_frame_capability_for(platform))
                    .expect("implemented hosted Artifact capability should serialize"),
                json!({
                    "kind": "available",
                    "capability": { "platform": "desktop", "adapter": "wry" },
                }),
            );
        }
    }

    #[test]
    fn binary_ipc_cache_write_and_read_roundtrip_without_base64_and_fail_closed() {
        let root = tempfile::tempdir().unwrap();
        let entry_bytes = b"<!doctype html><html><body>binary-hosted</body></html>".to_vec();
        let script_bytes = b"export const binary = true;".to_vec();
        let entry_digest = format!("sha256:{}", sha256_hex(&entry_bytes));
        let script_digest = format!("sha256:{}", sha256_hex(&script_bytes));
        let locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "a".repeat(64),
            artifact_key_hash: "b".repeat(64),
        };
        let head = serde_json::json!({
            "locator": locator,
            "identityKeyHash": locator.artifact_key_hash,
            "entryRelativePath": "hosted/index.html",
            "files": [
                { "relativePath": "hosted/index.html", "digest": entry_digest, "byteSize": entry_bytes.len() },
                { "relativePath": "hosted/app.js", "digest": script_digest, "byteSize": script_bytes.len() },
            ]
        });
        let head_bytes = serde_json::to_vec(&head).unwrap();
        let mut frame = Vec::new();
        frame.extend_from_slice(&(head_bytes.len() as u32).to_le_bytes());
        frame.extend_from_slice(&head_bytes);
        frame.extend_from_slice(&entry_bytes);
        frame.extend_from_slice(&script_bytes);

        let decoded = decode_cache_write_invoke_body(&tauri::ipc::InvokeBody::Raw(frame.clone())).unwrap();
        assert_eq!(
            write_cache_record_raw_with_budget_protecting(
                root.path(),
                decoded,
                DESKTOP_CACHE_BUDGET_BYTES,
                1,
                &HashSet::new(),
            )
            .unwrap(),
            CacheWriteDisposition::Persisted
        );

        let raw_read = read_cache_record_raw_with_access(
            root.path(),
            &locator,
            &locator.artifact_key_hash,
            2,
        )
        .unwrap()
        .expect("cached record should be readable");
        let response_frame = encode_cache_read_ipc_frame(Some(&raw_read)).unwrap();
        let resp_head_len = u32::from_le_bytes(response_frame[..4].try_into().unwrap()) as usize;
        let resp_head: serde_json::Value =
            serde_json::from_slice(&response_frame[4..4 + resp_head_len]).unwrap();
        assert_eq!(resp_head["entryRelativePath"], "hosted/index.html");
        assert!(resp_head["files"][0].get("bytesBase64").is_none());
        let body = &response_frame[4 + resp_head_len..];
        assert_eq!(&body[..entry_bytes.len()], entry_bytes.as_slice());
        assert_eq!(&body[entry_bytes.len()..], script_bytes.as_slice());

        // Cache miss encodes as an empty 0-byte frame.
        assert!(encode_cache_read_ipc_frame(None).unwrap().is_empty());

        // Truncated or trailing binary write frames fail closed.
        assert!(decode_cache_write_ipc_frame(&frame[..frame.len() - 1]).is_err());
        let mut extra = frame.clone();
        extra.push(0);
        assert!(decode_cache_write_ipc_frame(&extra).is_err());

        // PostMessage JSON byte-array fallback works identically.
        let array_body = serde_json::Value::Array(
            frame.iter().map(|&byte| serde_json::Value::from(byte)).collect(),
        );
        let decoded_array =
            decode_cache_write_invoke_body(&tauri::ipc::InvokeBody::Json(array_body)).unwrap();
        assert_eq!(decoded_array.files.len(), 2);
        assert_eq!(decoded_array.files[0].bytes, entry_bytes);
    }

    #[test]
    fn published_hosted_web_doc_states_this_owner_s_status_for_every_desktop_platform() {
        // The published availability statement must be derived from this owner rather than
        // hand-maintained: a generic "packaged desktop" claim is wrong for Wayland, and a
        // "macOS only" claim is wrong for Windows and X11.
        let doc = fs::read_to_string(
            manifest_dir()
                .ancestors()
                .nth(3)
                .expect("src-tauri should live under apps/ui")
                .join("apps/docs/content/docs/plugins/ui/hosted-web.mdx"),
        )
        .expect("published hosted-web doc should be readable");

        assert!(
            !doc.contains("packaged runtime support remains unavailable until the platform-specific frame adapter is present and verified"),
            "the retired global availability sentence must not outlive the per-platform status",
        );

        // Each status is checked against THAT platform's own table row. A
        // whole-document `contains` cannot fail while any other row happens to
        // publish the same status string, so it would silently accept a row
        // that still advertises a withdrawn capability.
        for (platform, row_label) in [
            (DesktopBrowserPlatform::MacOs, "Packaged desktop — macOS"),
            (
                DesktopBrowserPlatform::Windows,
                "Packaged desktop — Windows",
            ),
            (
                DesktopBrowserPlatform::LinuxX11,
                "Packaged desktop — Linux/X11",
            ),
            (
                DesktopBrowserPlatform::LinuxWayland,
                "Packaged desktop — Linux/Wayland",
            ),
            (
                DesktopBrowserPlatform::LinuxUnknown,
                "Packaged desktop — Linux, no display server",
            ),
        ] {
            let documented = match hosted_artifact_frame_capability_for(platform) {
                HostedArtifactFrameCapabilityResult::Available { capability } => {
                    format!(
                        "{{ platform: '{}', adapter: '{}' }}",
                        capability.platform, capability.adapter,
                    )
                }
                HostedArtifactFrameCapabilityResult::Unavailable { code } => code.to_string(),
            };
            let row_prefix = format!("| {row_label} |");
            let row = doc
                .lines()
                .find(|line| line.starts_with(&row_prefix))
                .unwrap_or_else(|| panic!("hosted-web doc has no {row_label:?} status row"));
            assert!(
                row.contains(&documented),
                "hosted-web doc row {row_label:?} omits the derived status {documented:?} for {platform:?}: {row}",
            );
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    #[test]
    fn inbound_host_api_ipc_delivers_valid_envelopes_at_any_size() {
        // Vendored Wry imposes no inbound IPC ceiling on any desktop backend
        // (wkwebview delegate, WebView2 WebMessageReceived, WebKitGTK script
        // handler all hand the full body to the handler), so a large
        // negotiated envelope must ride the existing response path.
        let payload = "a".repeat(300 * 1024);
        let oversized = format!("{{\"kind\":\"request\",\"payload\":\"{payload}\"}}");
        assert_eq!(
            classify_inbound_host_api_ipc(&oversized),
            InboundHostApiIpc::Deliver,
        );
        assert_eq!(
            classify_inbound_host_api_ipc("{\"kind\":\"ready\"}"),
            InboundHostApiIpc::Deliver,
        );
        assert_eq!(
            classify_inbound_host_api_ipc("{}"),
            InboundHostApiIpc::Deliver
        );
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    #[test]
    fn inbound_host_api_ipc_routes_non_object_traffic_to_the_fatal_host_path() {
        // Non-object traffic cannot be a negotiated envelope. It must settle
        // through the existing fatal host/disposal path, never a silent drop.
        assert_eq!(
            classify_inbound_host_api_ipc("not json"),
            InboundHostApiIpc::FatalBridgeInvalid,
        );
        assert_eq!(
            classify_inbound_host_api_ipc("[1,2,3]"),
            InboundHostApiIpc::FatalBridgeInvalid,
        );
        assert_eq!(
            classify_inbound_host_api_ipc("\"text\""),
            InboundHostApiIpc::FatalBridgeInvalid,
        );
        // serde_json's default recursion limit must not turn a
        // parse-refused body into a silently swallowed one either.
        let deep = format!("{}{}", "[".repeat(10_000), "]".repeat(10_000));
        assert_eq!(
            classify_inbound_host_api_ipc(&deep),
            InboundHostApiIpc::FatalBridgeInvalid,
        );
    }

    #[test]
    fn hosted_artifact_host_delivery_uses_a_fixed_message_event_template_with_json_payload() {
        let message = json!({
            "kind": "bootstrap",
            "payload": { "text": "\"}); globalThis.happierInjected = true; //" },
        });
        let payload = serde_json::to_string(&message).expect("fixture should serialize as JSON");

        assert_eq!(
            hosted_artifact_host_message_delivery_script(&message)
                .expect("hosted Artifact delivery script should serialize"),
            format!(
                "window.dispatchEvent(new MessageEvent('message',{{data:{payload},origin:location.origin}}));"
            ),
        );
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    #[test]
    fn hosted_artifact_host_events_keep_history_and_failure_payloads_exact() {
        let history = hosted_artifact_history_state_event("hpa_view_test", true);
        assert_eq!(
            serde_json::to_value(history).expect("history event should serialize"),
            json!({
                "viewId": "hpa_view_test",
                "kind": "historyState",
                "canGoBack": true,
            }),
        );

        let failure = hosted_artifact_process_terminated_event("hpa_view_test");
        assert_eq!(
            serde_json::to_value(failure).expect("failure event should serialize"),
            json!({
                "viewId": "hpa_view_test",
                "kind": "error",
                "code": "hosted_web_content_process_terminated",
            }),
        );
    }

    #[test]
    fn hosted_artifact_registration_serializes_only_the_verified_transport_origin() {
        let partition_id = format!("hpa_{}", "a".repeat(64));
        let macos = HostedArtifactRegistrationResult::Registered {
            frame_origin: HostedArtifactDesktopTransport::MacOsDirectWry
                .registration_frame_origin(&partition_id),
        };
        assert_eq!(
            serde_json::to_value(macos).expect("macOS registration should serialize"),
            json!({ "kind": "registered" }),
        );

        let windows = HostedArtifactRegistrationResult::Registered {
            frame_origin: HostedArtifactDesktopTransport::WindowsDirectWry
                .registration_frame_origin(&partition_id),
        };
        assert_eq!(
            serde_json::to_value(windows).expect("Windows registration should serialize"),
            json!({
                "kind": "registered",
                "frameOrigin": format!("https://{ARTIFACT_SCHEME}.{partition_id}"),
            }),
        );
    }

    #[test]
    fn hosted_artifact_windows_transport_separates_frame_and_protocol_origins() {
        let partition_id = format!("hpa_{}", "a".repeat(64));
        let frame_url = format!("https://{ARTIFACT_SCHEME}.{partition_id}/index.html?theme=dark");
        let protocol_url = format!("{ARTIFACT_SCHEME}://{partition_id}/index.html?theme=dark");

        assert_eq!(
            artifact_initial_url(
                HostedArtifactDesktopTransport::WindowsDirectWry,
                &partition_id,
                "/index.html?theme=dark",
            ),
            Some(frame_url.clone()),
        );
        assert!(is_allowed_artifact_navigation(
            &frame_url,
            HostedArtifactDesktopTransport::WindowsDirectWry,
            &partition_id,
        ));
        assert!(!is_allowed_artifact_navigation(
            &protocol_url,
            HostedArtifactDesktopTransport::WindowsDirectWry,
            &partition_id,
        ));
        assert!(is_allowed_artifact_protocol_request(
            &protocol_url,
            &partition_id,
        ));
        assert!(!is_allowed_artifact_protocol_request(
            &frame_url,
            &partition_id,
        ));
    }

    fn cache_write_fixture(
        account_digit: char,
        artifact_digit: char,
        payload: &[u8],
    ) -> CacheWriteRequest {
        let relative_path = "index.html".to_string();
        let digest = format!("sha256:{}", sha256_hex(payload));
        CacheWriteRequest {
            locator: StorageLocator {
                namespace: CACHE_NAMESPACE.to_string(),
                account_key_hash: account_digit.to_string().repeat(64),
                artifact_key_hash: artifact_digit.to_string().repeat(64),
            },
            identity_key_hash: artifact_digit.to_string().repeat(64),
            entry_relative_path: relative_path.clone(),
            files: vec![CacheFileInput {
                relative_path,
                digest,
                byte_size: payload.len(),
                bytes_base64: BASE64_STANDARD.encode(payload),
            }],
        }
    }

    #[test]
    fn cache_budget_charges_payload_and_the_exact_persisted_manifest_bytes() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let payload = b"metadata must count too";
        let input = cache_write_fixture('a', 'b', payload);

        assert_eq!(
            write_cache_record_with_budget(&root, &input, usize::MAX, 1)
                .expect("cache write should succeed"),
            CacheWriteDisposition::Persisted,
        );
        let directory =
            artifact_directory(&root, &input.locator).expect("cache directory should resolve");
        let manifest_bytes =
            fs::read(directory.join("manifest.json")).expect("manifest should be persisted");
        let manifest =
            read_manifest(&directory, &input.locator).expect("manifest should remain valid");

        assert_eq!(
            cache_entry_charge(&manifest, manifest_bytes.len())
                .expect("entry charge should be representable"),
            payload.len() + manifest_bytes.len(),
        );
    }

    #[test]
    fn cache_budget_evicts_globally_across_accounts_and_read_refreshes_lru_order() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let first = cache_write_fixture('a', 'a', b"first");
        let second = cache_write_fixture('b', 'b', b"second");
        let third = cache_write_fixture('c', 'c', b"third");

        write_cache_record_with_budget(&root, &first, usize::MAX, 1)
            .expect("first cache write should succeed");
        write_cache_record_with_budget(&root, &second, usize::MAX, 2)
            .expect("second cache write should succeed");
        read_cache_record_with_access(&root, &first.locator, &first.identity_key_hash, 3)
            .expect("cache read should succeed")
            .expect("first entry should exist");
        let two_entry_budget = cache_entry_charge_on_disk(&root, &first.locator)
            .expect("refreshed first charge should exist")
            + projected_cache_entry_charge(&third, 4)
                .expect("third charge should be representable");
        write_cache_record_with_budget(&root, &third, two_entry_budget, 4)
            .expect("third cache write should succeed");

        assert!(resolve_existing_artifact_directory(&root, &first.locator).is_ok());
        assert!(resolve_existing_artifact_directory(&root, &second.locator).is_err());
        assert!(resolve_existing_artifact_directory(&root, &third.locator).is_ok());
    }

    #[test]
    fn cache_read_keeps_verified_bytes_when_only_access_order_refresh_fails() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let input = cache_write_fixture('a', 'b', b"still readable");
        write_cache_record_with_budget(&root, &input, usize::MAX, 1)
            .expect("cache write should succeed");
        let directory = resolve_existing_artifact_directory(&root, &input.locator)
            .expect("cache directory should exist");
        fs::create_dir(directory.join("manifest.access.partial"))
            .expect("refresh blocker should exist");

        let record =
            read_cache_record_with_access(&root, &input.locator, &input.identity_key_hash, 2)
                .expect("ordering-only metadata failure must not hide verified bytes")
                .expect("verified cache record should remain available");

        assert_eq!(
            record.files[0].bytes_base64,
            BASE64_STANDARD.encode(b"still readable")
        );
        let manifest = read_manifest(&directory, &input.locator)
            .expect("the previous committed manifest should remain authoritative");
        assert_eq!(manifest.last_accessed_order, 1);
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    #[test]
    fn native_cache_reads_describes_and_serves_admitted_content_without_rehashing() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let input = cache_write_fixture('a', 'b', b"native descriptor");
        let ingress_hashes = count_content_hashes(b"native descriptor", || {
            write_cache_record_with_budget(&root, &input, usize::MAX, 1)
                .expect("cache write should succeed");
        });
        assert_eq!(
            ingress_hashes, 1,
            "cache ingress verifies each incoming file once",
        );
        let description = CacheDescribeRequest {
            locator: input.locator.clone(),
            identity_key_hash: input.identity_key_hash.clone(),
            files: input
                .files
                .iter()
                .map(|file| CacheFileExpectation {
                    relative_path: file.relative_path.clone(),
                    digest: file.digest.clone(),
                    byte_size: file.byte_size,
                })
                .collect(),
        };

        let directory = resolve_existing_artifact_directory(&root, &input.locator)
            .expect("cache directory should remain available");
        let manifest = read_manifest(&directory, &input.locator)
            .expect("committed manifest should remain available");
        let mut registration = current_load_registration_input(
            "hpat_cached",
            &format!("hpa_{}", "c".repeat(64)),
            b"native descriptor",
            input.files[0].digest.clone(),
        );
        registration.storage = HostedArtifactRegistrationStorageInput::Persistent {
            locator: input.locator.clone(),
            resources: vec![HostedArtifactResource {
                resource_id: "r0".to_string(),
                stored_file_name: manifest.files[0].stored_file_name.clone(),
                digest: input.files[0].digest.clone(),
                byte_size: input.files[0].byte_size,
            }],
        };
        let (_, registration) = registered_artifact_from_input(registration)
            .expect("persistent registration should be admitted");
        let hashes = count_content_hashes(b"native descriptor", || {
            for access_order in 2..=4 {
                let record = read_cache_record_with_access(
                    &root,
                    &input.locator,
                    &input.identity_key_hash,
                    access_order,
                )
                .expect("cache read should succeed")
                .expect("cache record should exist");
                assert_eq!(
                    record.files[0].bytes_base64,
                    BASE64_STANDARD.encode(b"native descriptor"),
                );
                describe_cache_resource_with_access(&root, &description, access_order)
                    .expect("native cache description should succeed")
                    .expect("native cache description should exist");
                assert_eq!(
                    read_registered_artifact_resource(&registration, &root, "r0"),
                    Some(b"native descriptor".to_vec()),
                );
            }
        });
        assert_eq!(
            hashes, 0,
            "admitted cache content must not be rehashed on reads",
        );

        let directory = resolve_existing_artifact_directory(&root, &input.locator)
            .expect("cache directory should remain available");
        let manifest = read_manifest(&directory, &input.locator)
            .expect("refreshed manifest should remain valid");
        assert_eq!(manifest.last_accessed_order, 4);

        let replacement = cache_write_fixture('a', 'b', b"updated native descriptor");
        let hashes = count_content_hashes(b"updated native descriptor", || {
            write_cache_record_with_budget(&root, &replacement, usize::MAX, 5)
                .expect("new content should pass ingress");
        });
        assert_eq!(hashes, 1, "changed content is verified at write ingress");
        let record = read_cache_record_with_access(
            &root,
            &replacement.locator,
            &replacement.identity_key_hash,
            6,
        )
        .expect("replacement read should succeed")
        .expect("replacement should exist");
        assert_eq!(
            record.files[0].bytes_base64,
            BASE64_STANDARD.encode(b"updated native descriptor"),
        );
    }

    #[test]
    fn cache_write_rejects_corrupt_ingress_without_replacing_admitted_content() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let input = cache_write_fixture('a', 'b', b"admitted content");
        write_cache_record_with_budget(&root, &input, usize::MAX, 1)
            .expect("initial content should pass ingress");
        let mut corrupt = cache_write_fixture('a', 'b', b"admitted content");
        corrupt.files[0].bytes_base64 = BASE64_STANDARD.encode(b"corrupted bytes!");
        assert!(write_cache_record_with_budget(&root, &corrupt, usize::MAX, 2).is_err());
        let record = read_cache_record_with_access(
            &root,
            &input.locator,
            &input.identity_key_hash,
            3,
        )
        .expect("admitted record should remain readable")
        .expect("record should exist");
        assert_eq!(record.files[0].bytes_base64, input.files[0].bytes_base64);
    }

    #[test]
    fn cache_budget_replacement_accounts_only_the_current_record() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let original = cache_write_fixture('a', 'a', &vec![7; 512]);
        let replacement = cache_write_fixture('a', 'a', b"small replacement");
        let peer = cache_write_fixture('b', 'b', b"peer");

        write_cache_record_with_budget(&root, &original, usize::MAX, 1)
            .expect("original cache write should succeed");
        write_cache_record_with_budget(&root, &replacement, usize::MAX, 2)
            .expect("replacement cache write should succeed");
        let budget = cache_entry_charge_on_disk(&root, &replacement.locator)
            .expect("replacement charge should exist")
            + projected_cache_entry_charge(&peer, 3).expect("peer charge should be representable");

        write_cache_record_with_budget(&root, &peer, budget, 3)
            .expect("peer cache write should succeed");

        assert!(resolve_existing_artifact_directory(&root, &replacement.locator).is_ok());
        assert!(resolve_existing_artifact_directory(&root, &peer.locator).is_ok());
    }

    #[test]
    fn oversized_verified_cache_record_is_not_persisted() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let input = cache_write_fixture('a', 'b', b"verified current-load bytes");
        let payload_only_budget = input.files[0].byte_size;

        assert_eq!(
            write_cache_record_with_budget(&root, &input, payload_only_budget, 1)
                .expect("oversized verified write should not fail"),
            CacheWriteDisposition::NotPersistedOversize,
        );
        assert!(!root.exists());
        assert!(resolve_existing_artifact_directory(&root, &input.locator).is_err());
    }

    #[test]
    fn cache_budget_never_evicts_bytes_used_by_a_registered_native_token() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let mounted = cache_write_fixture('a', 'a', b"mounted native bytes");
        let incoming = cache_write_fixture('b', 'b', b"incoming current-load bytes");
        write_cache_record_with_budget(&root, &mounted, usize::MAX, 1)
            .expect("mounted record should persist");
        let budget = cache_entry_charge_on_disk(&root, &mounted.locator)
            .expect("mounted charge should exist")
            .max(
                projected_cache_entry_charge(&incoming, 2)
                    .expect("incoming charge should be representable"),
            );
        let protected = HashSet::from([mounted.locator.clone()]);

        assert_eq!(
            write_cache_record_with_budget_protecting(&root, &incoming, budget, 2, &protected,)
                .expect("capacity fallback should not fail"),
            CacheWriteDisposition::NotPersistedCapacity,
        );
        assert!(resolve_existing_artifact_directory(&root, &mounted.locator).is_ok());
        assert!(resolve_existing_artifact_directory(&root, &incoming.locator).is_err());
    }

    fn current_load_registration_input(
        token: &str,
        partition_id: &str,
        bytes: &[u8],
        digest: String,
    ) -> HostedArtifactRegistrationInput {
        HostedArtifactRegistrationInput {
            token: token.to_string(),
            storage_partition_id: partition_id.to_string(),
            storage: HostedArtifactRegistrationStorageInput::CurrentLoad {
                resources: vec![HostedArtifactCurrentLoadResource {
                    resource_id: "r0".to_string(),
                    digest: digest.clone(),
                    byte_size: bytes.len(),
                    bytes_base64: BASE64_STANDARD.encode(bytes),
                }],
            },
            policy_table: PolicyTableWire {
                version: 1,
                routes: vec![PolicyRouteWire {
                    path: "".to_string(),
                    outcome: PolicyOutcomeWire::Content {
                        resource_id: "r0".to_string(),
                        content_type: "text/html; charset=utf-8".to_string(),
                        headers: PolicyHeadersWire {
                            cache_control: "no-store".to_string(),
                            content_security_policy: "default-src 'none'".to_string(),
                            etag: format!("\"{digest}\""),
                            x_content_type_options: "nosniff".to_string(),
                        },
                    },
                }],
                path_fallback: None,
            },
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    #[test]
    fn current_load_serves_admitted_content_without_rehashing_until_token_retirement() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let bytes = b"oversized current-load resource".to_vec();
        let digest = format!("sha256:{}", sha256_hex(&bytes));
        let token = "hpat_current_load".to_string();
        let partition_id = format!("hpa_{}", "c".repeat(64));
        let (_, registration) = registered_artifact_from_input(current_load_registration_input(
            &token,
            &partition_id,
            &bytes,
            digest,
        ))
        .expect("verified current-load registration should be admitted");
        let inner = Arc::new(RwLock::new(HostedArtifactInner {
            registrations: HashMap::from([(token.clone(), registration)]),
            views: HashMap::new(),
        }));
        let request = || {
            wry::http::Request::builder()
                .method("GET")
                .uri(format!("{ARTIFACT_SCHEME}://{partition_id}/"))
                .body(Vec::new())
                .expect("protocol request should be valid")
        };

        let hashes = count_content_hashes(&bytes, || {
            for _ in 0..3 {
                let response =
                    serve_artifact_protocol_request(&inner, &root, &token, &partition_id, request());
                assert_eq!(response.status().as_u16(), 200);
                assert_eq!(response.body().as_ref(), bytes.as_slice());
            }
        });
        assert_eq!(
            hashes, 0,
            "current-load serving consumes already admitted bytes",
        );
        assert!(!root.exists());

        let in_flight = inner
            .read()
            .expect("registration lock should be available")
            .registrations
            .get(&token)
            .expect("registration should exist")
            .clone();
        retire_hosted_artifact_registration(
            &mut inner.write().expect("registration lock should be available"),
            &token,
        );
        let retired =
            serve_artifact_protocol_request(&inner, &root, &token, &partition_id, request());
        assert_eq!(retired.status().as_u16(), 404);
        assert_eq!(
            read_registered_artifact_resource(&in_flight, &root, "r0"),
            Some(bytes),
        );
    }

    #[test]
    fn current_load_registration_rejects_a_digest_mismatch() {
        let bytes = b"verified current-load resource";
        let result = registered_artifact_from_input(current_load_registration_input(
            "hpat_current_load",
            &format!("hpa_{}", "c".repeat(64)),
            bytes,
            format!("sha256:{}", "d".repeat(64)),
        ));

        assert!(result.is_err());
    }

    #[test]
    fn duplicate_token_rejection_drops_uncommitted_current_load_files() {
        let token = "hpat_duplicate_current_load";
        let partition_id = format!("hpa_{}", "c".repeat(64));
        let first_bytes = b"first current load";
        let candidate_bytes = b"uncommitted current load";
        let (_, first) = registered_artifact_from_input(current_load_registration_input(
            token,
            &partition_id,
            first_bytes,
            format!("sha256:{}", sha256_hex(first_bytes)),
        ))
        .expect("first current-load registration should be valid");
        let (_, candidate) = registered_artifact_from_input(current_load_registration_input(
            token,
            &partition_id,
            candidate_bytes,
            format!("sha256:{}", sha256_hex(candidate_bytes)),
        ))
        .expect("candidate current-load registration should be valid");
        let candidate_file = match &candidate.storage {
            RegisteredArtifactStorage::CurrentLoad { resources } => Arc::downgrade(
                &resources
                    .get("r0")
                    .expect("candidate resource should exist")
                    .file,
            ),
            RegisteredArtifactStorage::Persistent { .. } => {
                panic!("candidate should use current-load storage")
            }
        };
        let mut inner = HostedArtifactInner {
            registrations: HashMap::new(),
            views: HashMap::new(),
        };

        assert!(insert_hosted_artifact_registration(
            &mut inner,
            token.to_string(),
            first,
        ));
        assert!(!insert_hosted_artifact_registration(
            &mut inner,
            token.to_string(),
            candidate,
        ));
        assert!(candidate_file.upgrade().is_none());
    }

    #[test]
    fn cache_budget_reclaims_partial_and_manifestless_orphan_directories() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let input = cache_write_fixture('a', 'b', b"valid record");
        let orphan_locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "c".repeat(64),
            artifact_key_hash: "d".repeat(64),
        };
        prepare_cache_root_for_write(&root).expect("cache root should exist");
        let orphan =
            artifact_directory(&root, &orphan_locator).expect("orphan directory should resolve");
        fs::create_dir_all(&orphan).expect("orphan directory should exist");
        fs::write(orphan.join("uncommitted.bin"), b"orphan").expect("orphan bytes should exist");
        let partial = artifact_directory(&root, &input.locator)
            .expect("partial directory should resolve")
            .with_extension("partial");
        fs::create_dir_all(&partial).expect("partial directory should exist");
        fs::write(partial.join("partial.bin"), b"partial").expect("partial bytes should exist");

        write_cache_record_with_budget(&root, &input, usize::MAX, 1)
            .expect("valid cache write should succeed");

        assert!(!orphan.exists());
        assert!(!partial.exists());
        assert!(resolve_existing_artifact_directory(&root, &input.locator).is_ok());
    }

    #[test]
    fn protocol_serves_registered_artifact_bytes_only_to_get_requests() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "a".repeat(64),
            artifact_key_hash: "b".repeat(64),
        };
        let directory =
            artifact_directory(&root, &locator).expect("cache directory should resolve");
        fs::create_dir_all(&directory).expect("artifact cache directory should exist");

        let bytes = b"registered static Artifact bytes".to_vec();
        let digest = format!("sha256:{}", sha256_hex(&bytes));
        let stored_file_name = file_name_for("index.html", &digest);
        fs::write(directory.join(&stored_file_name), &bytes)
            .expect("registered resource fixture should exist");

        let token = "hpat_test_token".to_string();
        let partition_id = format!("hpa_{}", "c".repeat(64));
        let registration = RegisteredArtifact {
            storage_partition_id: partition_id.clone(),
            storage: RegisteredArtifactStorage::Persistent {
                locator,
                resources: HashMap::from([(
                    "r0".to_string(),
                    HostedArtifactResource {
                        resource_id: "r0".to_string(),
                        stored_file_name,
                        digest,
                        byte_size: bytes.len(),
                    },
                )]),
            },
            policy_table: PolicyTable {
                routes: HashMap::from([(
                    "".to_string(),
                    PolicyOutcome::Content(PolicyContent {
                        resource_id: "r0".to_string(),
                        content_type: "text/html; charset=utf-8".to_string(),
                        headers: PolicyHeaders {
                            cache_control: "public, max-age=31536000, immutable".to_string(),
                            content_security_policy: "default-src 'none'".to_string(),
                            etag: "\"sha256:test\"".to_string(),
                            x_content_type_options: "nosniff".to_string(),
                        },
                    }),
                )]),
                path_fallback: None,
            },
        };
        let inner = Arc::new(RwLock::new(HostedArtifactInner {
            registrations: HashMap::from([(token.clone(), registration)]),
            views: HashMap::new(),
        }));
        let request = wry::http::Request::builder()
            .method("POST")
            .uri(format!("{ARTIFACT_SCHEME}://{partition_id}/"))
            .body(Vec::new())
            .expect("protocol request should be valid");

        let response =
            serve_artifact_protocol_request(&inner, &root, &token, &partition_id, request);

        assert_eq!(response.status().as_u16(), 405);
        assert!(response.body().is_empty());
    }

    #[test]
    fn cache_retirement_removes_the_commit_marker_before_physical_deletion_failure() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "a".repeat(64),
            artifact_key_hash: "b".repeat(64),
        };
        let directory =
            artifact_directory(&root, &locator).expect("cache directory should resolve");
        fs::create_dir_all(&directory).expect("artifact cache directory should exist");
        fs::write(directory.join("manifest.json"), b"committed")
            .expect("commit marker should exist");
        fs::write(directory.join("resource.bin"), b"surviving bytes")
            .expect("resource fixture should exist");

        let result =
            retire_artifact_cache_directory_with(&root, &directory, |_root, _directory| {
                Err("simulated physical deletion failure".to_string())
            });

        assert_eq!(
            result,
            Err("simulated physical deletion failure".to_string())
        );
        assert!(!directory.join("manifest.json").exists());
        assert!(directory.join("resource.bin").exists());
    }

    #[test]
    fn account_cache_retirement_removes_every_commit_marker_before_physical_deletion_failure() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let account_directory = root.join(CACHE_NAMESPACE).join("a".repeat(64));
        for artifact_key_hash in ["b".repeat(64), "c".repeat(64)] {
            let directory = account_directory.join(artifact_key_hash);
            fs::create_dir_all(&directory).expect("artifact cache directory should exist");
            fs::write(directory.join("manifest.json"), b"committed")
                .expect("commit marker should exist");
            fs::write(directory.join("resource.bin"), b"surviving bytes")
                .expect("resource fixture should exist");
        }

        let result =
            retire_account_cache_directory_with(&root, &account_directory, |_root, _directory| {
                Err("simulated Account deletion failure".to_string())
            });

        assert_eq!(
            result,
            Err("simulated Account deletion failure".to_string())
        );
        for artifact_key_hash in ["b".repeat(64), "c".repeat(64)] {
            let directory = account_directory.join(artifact_key_hash);
            assert!(!directory.join("manifest.json").exists());
            assert!(directory.join("resource.bin").exists());
        }
    }

    #[test]
    fn protocol_serves_a_registered_relative_artifact_graph_from_native_cache() {
        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "a".repeat(64),
            artifact_key_hash: "b".repeat(64),
        };
        let directory =
            artifact_directory(&root, &locator).expect("cache directory should resolve");
        fs::create_dir_all(&directory).expect("artifact cache directory should exist");

        // The desktop transport never uses a browser/network cache: every
        // relative document member resolves through this registration into the
        // confined native Artifact directory.
        let assets = vec![
            (
                "",
                "text/html; charset=utf-8",
                b"<img src=\"assets/logo.png\"><script src=\"assets/app.js\"></script>".to_vec(),
            ),
            (
                "assets/app.js",
                "text/javascript; charset=utf-8",
                b"import './app.css';".to_vec(),
            ),
            (
                "assets/app.css",
                "text/css; charset=utf-8",
                b"@font-face { src: url('./ui.woff2'); }".to_vec(),
            ),
            ("assets/logo.png", "image/png", vec![0x89, 0x50, 0x4e, 0x47]),
            (
                "assets/ui.woff2",
                "font/woff2",
                vec![0x77, 0x4f, 0x46, 0x32],
            ),
        ];
        let mut resources = HashMap::new();
        let mut routes = HashMap::new();
        for (index, (path, content_type, bytes)) in assets.iter().enumerate() {
            let resource_id = format!("r{index}");
            let digest = format!("sha256:{}", sha256_hex(bytes));
            let stored_file_name = file_name_for(path, &digest);
            fs::write(directory.join(&stored_file_name), bytes)
                .expect("registered resource fixture should exist");
            resources.insert(
                resource_id.clone(),
                HostedArtifactResource {
                    resource_id: resource_id.clone(),
                    stored_file_name,
                    digest: digest.clone(),
                    byte_size: bytes.len(),
                },
            );
            routes.insert(
                (*path).to_string(),
                PolicyOutcome::Content(PolicyContent {
                    resource_id,
                    content_type: (*content_type).to_string(),
                    headers: PolicyHeaders {
                        cache_control: "public, max-age=31536000, immutable".to_string(),
                        content_security_policy: "default-src 'none'".to_string(),
                        etag: format!("\"{digest}\""),
                        x_content_type_options: "nosniff".to_string(),
                    },
                }),
            );
        }

        let token = "hpat_test_token".to_string();
        let partition_id = format!("hpa_{}", "c".repeat(64));
        let registration = RegisteredArtifact {
            storage_partition_id: partition_id.clone(),
            storage: RegisteredArtifactStorage::Persistent { locator, resources },
            policy_table: PolicyTable {
                routes,
                path_fallback: None,
            },
        };
        let inner = Arc::new(RwLock::new(HostedArtifactInner {
            registrations: HashMap::from([(token.clone(), registration)]),
            views: HashMap::new(),
        }));

        for (path, content_type, bytes) in assets {
            let request = wry::http::Request::builder()
                .method("GET")
                .uri(format!("{ARTIFACT_SCHEME}://{partition_id}/{path}"))
                .body(Vec::new())
                .expect("protocol request should be valid");
            let response =
                serve_artifact_protocol_request(&inner, &root, &token, &partition_id, request);

            assert_eq!(response.status().as_u16(), 200, "{path}");
            assert_eq!(
                response
                    .headers()
                    .get("Content-Type")
                    .expect("content type should be set")
                    .to_str()
                    .expect("content type should be valid"),
                content_type,
                "{path}"
            );
            assert_eq!(response.body().as_ref(), bytes.as_slice(), "{path}");
        }

        // Native token retirement is the protocol's currentness boundary: the
        // same cache bytes are no longer addressable after the canonical
        // registration has been removed.
        inner
            .write()
            .expect("registration lock should be available")
            .registrations
            .remove(&token);
        let retired_request = wry::http::Request::builder()
            .method("GET")
            .uri(format!("{ARTIFACT_SCHEME}://{partition_id}/"))
            .body(Vec::new())
            .expect("retired protocol request should be valid");
        let retired_response =
            serve_artifact_protocol_request(&inner, &root, &token, &partition_id, retired_request);
        assert_eq!(retired_response.status().as_u16(), 404);
        assert!(retired_response.body().is_empty());
    }

    #[test]
    fn cache_manifest_has_exactly_one_record_shape_carrying_a_declared_entry() {
        let locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "a".repeat(64),
            artifact_key_hash: "b".repeat(64),
        };
        let bytes = b"entry".to_vec();
        let digest = format!("sha256:{}", sha256_hex(&bytes));
        let complete = serde_json::json!({
            "version": 1,
            "identityKeyHash": locator.artifact_key_hash,
            "lastAccessedOrder": 1,
            "entryRelativePath": "index.html",
            "files": [{
                "relativePath": "index.html",
                "digest": digest,
                "byteSize": bytes.len(),
                "storedFileName": file_name_for("index.html", &digest),
            }],
        });
        let manifest = serde_json::from_value::<CacheManifest>(complete.clone())
            .expect("the canonical record shape should deserialize");
        assert!(validate_manifest(&manifest, &locator).is_ok());

        // The Artifact-owned exact file graph plus its declared entry is the
        // only persisted record shape. An entry-less draft has no producer and
        // must not survive as a second readable arm.
        let mut entryless = complete
            .as_object()
            .expect("fixture should be an object")
            .clone();
        entryless.remove("entryRelativePath");
        assert!(
            serde_json::from_value::<CacheManifest>(serde_json::Value::Object(entryless)).is_err()
        );

        let mut undeclared = complete
            .as_object()
            .expect("fixture should be an object")
            .clone();
        undeclared.insert(
            "entryRelativePath".to_string(),
            serde_json::Value::String("missing.html".to_string()),
        );
        let manifest =
            serde_json::from_value::<CacheManifest>(serde_json::Value::Object(undeclared))
                .expect("an undeclared entry is a validation failure, not a decode failure");
        assert!(validate_manifest(&manifest, &locator).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn cache_and_protocol_reject_a_resource_symlink_that_escapes_the_artifact_directory() {
        use std::os::unix::fs::symlink;

        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "a".repeat(64),
            artifact_key_hash: "b".repeat(64),
        };
        let directory =
            artifact_directory(&root, &locator).expect("cache directory should resolve");
        fs::create_dir_all(&directory).expect("artifact cache directory should exist");

        let bytes = b"outside the artifact cache".to_vec();
        let outside = temporary.path().join("outside.bin");
        fs::write(&outside, &bytes).expect("outside fixture should exist");
        let digest = format!("sha256:{}", sha256_hex(&bytes));
        let stored_file_name = file_name_for("index.html", &digest);
        symlink(&outside, directory.join(&stored_file_name))
            .expect("resource fixture should be a symlink escape");
        let file = CachedFileMetadata {
            relative_path: "index.html".to_string(),
            digest: digest.clone(),
            byte_size: bytes.len(),
            stored_file_name: stored_file_name.clone(),
        };

        // Cache reads and custom-protocol serving must use the same confined
        // resource reader; otherwise either path could disclose a file outside
        // this Artifact's private cache directory.
        assert!(read_file_bytes(&directory, &file).is_err());

        let token = "hpat_test_token".to_string();
        let partition_id = format!("hpa_{}", "c".repeat(64));
        let registration = RegisteredArtifact {
            storage_partition_id: partition_id.clone(),
            storage: RegisteredArtifactStorage::Persistent {
                locator,
                resources: HashMap::from([(
                    "r0".to_string(),
                    HostedArtifactResource {
                        resource_id: "r0".to_string(),
                        stored_file_name,
                        digest,
                        byte_size: bytes.len(),
                    },
                )]),
            },
            policy_table: PolicyTable {
                routes: HashMap::from([(
                    "".to_string(),
                    PolicyOutcome::Content(PolicyContent {
                        resource_id: "r0".to_string(),
                        content_type: "text/html; charset=utf-8".to_string(),
                        headers: PolicyHeaders {
                            cache_control: "public, max-age=31536000, immutable".to_string(),
                            content_security_policy: "default-src 'none'".to_string(),
                            etag: "\"sha256:test\"".to_string(),
                            x_content_type_options: "nosniff".to_string(),
                        },
                    }),
                )]),
                path_fallback: None,
            },
        };
        let inner = Arc::new(RwLock::new(HostedArtifactInner {
            registrations: HashMap::from([(token.clone(), registration)]),
            views: HashMap::new(),
        }));
        let request = wry::http::Request::builder()
            .uri(format!("{ARTIFACT_SCHEME}://{partition_id}/"))
            .body(Vec::new())
            .expect("protocol request should be valid");
        let response =
            serve_artifact_protocol_request(&inner, &root, &token, &partition_id, request);

        assert_eq!(response.status().as_u16(), 404);
    }

    #[cfg(unix)]
    #[test]
    fn cache_rejects_an_account_component_symlink_before_read_protocol_or_delete() {
        use std::os::unix::fs::symlink;

        let temporary = tempfile::tempdir().expect("temporary cache root should exist");
        let root = temporary.path().join("cache");
        let locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "a".repeat(64),
            artifact_key_hash: "c".repeat(64),
        };
        let redirected_locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "b".repeat(64),
            artifact_key_hash: locator.artifact_key_hash.clone(),
        };
        let redirected_directory = artifact_directory(&root, &redirected_locator)
            .expect("redirected cache directory should resolve");
        fs::create_dir_all(&redirected_directory)
            .expect("redirected artifact cache directory should exist");
        let requested_directory =
            artifact_directory(&root, &locator).expect("requested cache directory should resolve");
        symlink(
            root.join(CACHE_NAMESPACE)
                .join(&redirected_locator.account_key_hash),
            root.join(CACHE_NAMESPACE).join(&locator.account_key_hash),
        )
        .expect("account component should be a symlink redirect");

        let bytes = b"other Account artifact bytes".to_vec();
        let digest = format!("sha256:{}", sha256_hex(&bytes));
        let stored_file_name = file_name_for("index.html", &digest);
        fs::write(redirected_directory.join(&stored_file_name), &bytes)
            .expect("redirected resource fixture should exist");

        let token = "hpat_test_token".to_string();
        let partition_id = format!("hpa_{}", "d".repeat(64));
        let registration = RegisteredArtifact {
            storage_partition_id: partition_id.clone(),
            storage: RegisteredArtifactStorage::Persistent {
                locator: locator.clone(),
                resources: HashMap::from([(
                    "r0".to_string(),
                    HostedArtifactResource {
                        resource_id: "r0".to_string(),
                        stored_file_name,
                        digest,
                        byte_size: bytes.len(),
                    },
                )]),
            },
            policy_table: PolicyTable {
                routes: HashMap::from([(
                    "".to_string(),
                    PolicyOutcome::Content(PolicyContent {
                        resource_id: "r0".to_string(),
                        content_type: "text/html; charset=utf-8".to_string(),
                        headers: PolicyHeaders {
                            cache_control: "public, max-age=31536000, immutable".to_string(),
                            content_security_policy: "default-src 'none'".to_string(),
                            etag: "\"sha256:test\"".to_string(),
                            x_content_type_options: "nosniff".to_string(),
                        },
                    }),
                )]),
                path_fallback: None,
            },
        };
        let inner = Arc::new(RwLock::new(HostedArtifactInner {
            registrations: HashMap::from([(token.clone(), registration)]),
            views: HashMap::new(),
        }));
        let request = wry::http::Request::builder()
            .uri(format!("{ARTIFACT_SCHEME}://{partition_id}/"))
            .body(Vec::new())
            .expect("protocol request should be valid");

        // The exact locator path must not be redirected to another Account
        // that happens to remain below the shared cache root. These three
        // consumers all rely on the same canonical resolver.
        let cache_lookup_rejected = resolve_existing_artifact_directory(&root, &locator).is_err();
        let protocol_response =
            serve_artifact_protocol_request(&inner, &root, &token, &partition_id, request);
        let deletion_rejected =
            remove_cache_directory_if_present_within(&root, &requested_directory).is_err();
        let redirected_directory_survived = redirected_directory.exists();

        assert!(cache_lookup_rejected);
        assert_eq!(protocol_response.status().as_u16(), 404);
        assert!(deletion_rejected);
        assert!(redirected_directory_survived);
    }

    #[test]
    fn cache_access_order_state_scans_disk_once_per_root_and_monotonically_increments() {
        let root_a = tempfile::tempdir().unwrap();
        let root_b = tempfile::tempdir().unwrap();
        let mut order_state = CacheAccessOrderState::default();
        let mut scans = 0usize;
        for expected in 11..=20u64 {
            let order = next_cache_access_order_in_state_with(&mut order_state, root_a.path(), |_| {
                scans += 1;
                Ok(10)
            })
            .unwrap();
            assert_eq!(order, expected);
        }
        assert_eq!(scans, 1, "same cache root must scan disk once and increment in O(1)");
        let other = next_cache_access_order_in_state_with(&mut order_state, root_b.path(), |_| {
            scans += 1;
            Ok(50)
        })
        .unwrap();
        assert_eq!(other, 51);
        assert_eq!(scans, 2, "a different cache root must rescan once");
    }

    #[test]
    fn w54d_metadata_verification_checks_confinement_and_size_without_reading_bodies() {
        let root = tempfile::tempdir().unwrap();
        let locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: "a".repeat(64),
            artifact_key_hash: "b".repeat(64),
        };
        let directory = prepare_artifact_parent_for_write(root.path(), &locator).unwrap();
        fs::create_dir_all(&directory).unwrap();
        let canonical = fs::canonicalize(&directory).unwrap();

        let payload = vec![0x5Au8; 256 * 1024];
        let digest = format!("sha256:{}", sha256_hex(&payload));
        let stored_name = file_name_for("bundle.js", &digest);
        fs::write(directory.join(&stored_name), &payload).unwrap();

        assert!(verify_confined_cache_file_in_canonical_dir(
            &canonical,
            &stored_name,
            payload.len()
        )
        .is_ok());
        // Size mismatch must fail closed.
        assert!(verify_confined_cache_file_in_canonical_dir(
            &canonical,
            &stored_name,
            payload.len() - 1
        )
        .is_err());
        // Traversal names must fail closed.
        assert!(
            verify_confined_cache_file_in_canonical_dir(&canonical, "../escape", 1).is_err()
        );
        #[cfg(unix)]
        {
            let outside = root.path().join("outside.bin");
            fs::write(&outside, &payload).unwrap();
            let link_name = file_name_for("link.js", &digest);
            std::os::unix::fs::symlink(&outside, directory.join(&link_name)).unwrap();
            assert!(verify_confined_cache_file_in_canonical_dir(
                &canonical,
                &link_name,
                payload.len()
            )
            .is_err());
        }
    }

    #[test]
    fn w54d_rwlock_allows_concurrent_protocol_reads_and_view_checks_while_retire_linearizes() {
        let inner = Arc::new(RwLock::new(HostedArtifactInner::default()));
        {
            let mut guard = inner.write().unwrap();
            guard.views.insert(
                "v1".to_string(),
                HostedArtifactView {
                    token: "hpat_rw".to_string(),
                    owner_window_label: "main".to_string(),
                },
            );
        }
        // Multiple shared readers (protocol asset reads + GUI view checks) do not block each other.
        let r1 = inner.read().unwrap();
        let r2 = inner.try_read().expect("second concurrent reader must not block");
        assert!(r1.views.contains_key("v1"));
        assert!(r2.views.contains_key("v1"));
        // Exclusive writer (unregister/close) cannot proceed while readers hold locks.
        assert!(inner.try_write().is_err());
        drop(r1);
        drop(r2);
        assert!(inner.try_write().is_ok());
    }

    #[test]
    fn register_accepts_raw_binary_current_load_frame_and_json_fallbacks_without_cache_lock_contention() {
        fn assert_raw_ipc_register<'a, F, Fut>(_: F)
        where
            F: Fn(AppHandle, State<'a, DesktopHostedArtifactState>, tauri::ipc::Request<'a>) -> Fut,
            Fut: std::future::Future<Output = Result<HostedArtifactRegistrationResult, String>> + 'a,
        {
        }
        assert_raw_ipc_register(desktop_hosted_artifact_register);

        let body_bytes = b"<!doctype html><html><body>raw-current-load</body></html>";
        let digest = format!("sha256:{}", sha256_hex(body_bytes));
        let token = "hpat_raw_frame_test_1";
        let partition = format!("hpa_{}", "a".repeat(64));
        let head = serde_json::to_vec(&json!({
            "token": token,
            "storagePartitionId": partition,
            "storage": {
                "kind": "currentLoad",
                "resources": [{
                    "resourceId": "r0",
                    "digest": digest,
                    "byteSize": body_bytes.len()
                }]
            },
            "policyTable": {
                "version": 1,
                "routes": [{
                    "path": "index.html",
                    "outcome": {
                        "kind": "content",
                        "resourceId": "r0",
                        "contentType": "text/html; charset=utf-8",
                        "headers": {
                            "Cache-Control": "no-store",
                            "Content-Security-Policy": "default-src 'self'",
                            "ETag": "\"etag-r0\"",
                            "X-Content-Type-Options": "nosniff"
                        }
                    }
                }]
            }
        }))
        .unwrap();
        let mut frame = Vec::with_capacity(4 + head.len() + body_bytes.len());
        frame.extend_from_slice(&(head.len() as u32).to_le_bytes());
        frame.extend_from_slice(&head);
        frame.extend_from_slice(body_bytes);

        let raw_decoded = decode_register_invoke_body(&tauri::ipc::InvokeBody::Raw(frame.clone())).unwrap();
        assert_eq!(raw_decoded.token, token);

        let array_decoded = decode_register_invoke_body(&tauri::ipc::InvokeBody::Json(
            serde_json::to_value(&frame).unwrap(),
        ))
        .unwrap();
        assert_eq!(array_decoded.token, token);

        assert!(decode_register_invoke_body(&tauri::ipc::InvokeBody::Raw(vec![1, 2])).is_err());
        assert!(decode_register_invoke_body(&tauri::ipc::InvokeBody::Raw(vec![99, 0, 0, 0, b'{'])).is_err());
        let mut trailing = frame.clone();
        trailing.push(0);
        assert!(decode_register_invoke_body(&tauri::ipc::InvokeBody::Raw(trailing)).is_err());

        let state = DesktopHostedArtifactState::default();
        let _held_cache_lock = state.cache_write_lock.lock().unwrap();
        let outcome = commit_hosted_artifact_registration(
            raw_decoded,
            HostedArtifactDesktopTransport::MacOsDirectWry,
            Err("persistent cache unavailable".to_string()),
            &state.cache_write_lock,
            &state.inner,
        );
        assert!(matches!(outcome, HostedArtifactRegistrationResult::Registered { .. }));
        assert!(state.inner.read().unwrap().registrations.contains_key(token));
    }

    #[test]
    fn cold_cache_miss_skips_full_access_order_scan_and_zero_alloc_ipc_classifier_matches_contract() {
        let dir = tempfile::tempdir().unwrap();
        let locator = StorageLocator {
            namespace: CACHE_NAMESPACE.to_string(),
            account_key_hash: format!("{:064x}", 1usize),
            artifact_key_hash: format!("{:064x}", 999usize),
        };
        let mut order_state = CacheAccessOrderState::default();
        let mut scan_calls = 0usize;
        let read_req = CacheReadRequest {
            locator: locator.clone(),
            identity_key_hash: locator.artifact_key_hash.clone(),
        };
        let read = read_cache_record_in_state_with(&mut order_state, dir.path(), &read_req, |_| {
            scan_calls += 1;
            Ok(42)
        })
        .unwrap();
        assert!(read.is_none());
        assert_eq!(scan_calls, 0, "cold cache read miss must not scan cache entries");

        let desc_req = CacheDescribeRequest {
            locator: locator.clone(),
            identity_key_hash: locator.artifact_key_hash.clone(),
            files: vec![CacheFileExpectation {
                relative_path: "index.html".into(),
                digest: format!("sha256:{}", sha256_hex(b"hi")),
                byte_size: 2,
            }],
        };
        let desc = describe_cache_resource_in_state_with(&mut order_state, dir.path(), &desc_req, |_| {
            scan_calls += 1;
            Ok(42)
        })
        .unwrap();
        assert!(desc.is_none());
        assert_eq!(scan_calls, 0, "cold cache describe miss must not scan cache entries");

        assert_eq!(classify_inbound_host_api_ipc(r#"{"a":1,"b":[true,null,"x"]}"#), InboundHostApiIpc::Deliver);
        assert_eq!(classify_inbound_host_api_ipc("{}"), InboundHostApiIpc::Deliver);
        assert_eq!(classify_inbound_host_api_ipc("[1,2,3]"), InboundHostApiIpc::FatalBridgeInvalid);
        assert_eq!(classify_inbound_host_api_ipc(r#""str""#), InboundHostApiIpc::FatalBridgeInvalid);
        assert_eq!(classify_inbound_host_api_ipc("null"), InboundHostApiIpc::FatalBridgeInvalid);
        assert_eq!(classify_inbound_host_api_ipc("123"), InboundHostApiIpc::FatalBridgeInvalid);
        assert_eq!(classify_inbound_host_api_ipc(r#"{"a":1} trailing"#), InboundHostApiIpc::FatalBridgeInvalid);
        assert_eq!(classify_inbound_host_api_ipc(r#"{"a":}"#), InboundHostApiIpc::FatalBridgeInvalid);
    }

    #[test]
    fn close_window_retires_only_destroyed_window_hosted_views_preserving_other_windows() {
        let state = DesktopHostedArtifactState::default();
        {
            let mut inner = state.inner.write().unwrap();
            inner.views.insert(
                "view-a".to_owned(),
                HostedArtifactView {
                    token: "hpat_a".to_owned(),
                    owner_window_label: "window-a".to_owned(),
                },
            );
            inner.views.insert(
                "view-b".to_owned(),
                HostedArtifactView {
                    token: "hpat_b".to_owned(),
                    owner_window_label: "window-b".to_owned(),
                },
            );
        }

        state.close_window("window-a");

        let inner = state.inner.read().unwrap();
        assert!(!inner.views.contains_key("view-a"), "destroyed window view must be retired");
        assert!(inner.views.contains_key("view-b"), "other window view must stay active");
        assert_eq!(inner.views.get("view-b").unwrap().token, "hpat_b");
    }

}
