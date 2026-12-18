//! Native surface hosting. The renderer owns the surface contents and when to present them.
#[cfg(any(target_os = "macos", test))]
mod contract;
#[cfg(target_os = "macos")]
mod macos;

use serde::Serialize;
use tauri::WebviewWindow;

#[derive(Debug, Serialize)]
#[serde(tag = "code", content = "detail", rename_all = "snake_case")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum OverlayError {
    #[cfg(not(target_os = "macos"))]
    UnsupportedPlatform,
    InvalidBounds,
    InvalidRoute,
    InvalidInput,
    AlreadyOpen,
    SurfaceUnavailable,
    NotReady,
    InvalidShortcut,
    ShortcutUnavailable,
    ShortcutRegistrationFailed(String),
    ShortcutRemovalFailed(String),
    NativeFailure(String),
}

#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub(crate) async fn desktop_native_overlay_open(
    window: WebviewWindow,
    route: String,
    bounds: [f64; 4],
    release_shortcut: String,
) -> Result<(), OverlayError> {
    #[cfg(target_os = "macos")]
    return macos::open(window, route, bounds, release_shortcut).await;
    #[cfg(not(target_os = "macos"))]
    Err(OverlayError::UnsupportedPlatform)
}

#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub(crate) async fn desktop_native_overlay_set_bounds(
    window: WebviewWindow,
    bounds: [f64; 4],
) -> Result<(), OverlayError> {
    #[cfg(target_os = "macos")]
    return macos::set_bounds(window, bounds).await;
    #[cfg(not(target_os = "macos"))]
    Err(OverlayError::UnsupportedPlatform)
}

/// Called by the surface webview after its first transparent frame is painted.
#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub(crate) async fn desktop_native_overlay_ready(
    window: WebviewWindow,
) -> Result<(), OverlayError> {
    #[cfg(target_os = "macos")]
    return macos::ready(window).await;
    #[cfg(not(target_os = "macos"))]
    Err(OverlayError::UnsupportedPlatform)
}

#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub(crate) async fn desktop_native_overlay_set_input(
    window: WebviewWindow,
    input: String,
) -> Result<(), OverlayError> {
    #[cfg(target_os = "macos")]
    return macos::set_input(window, input).await;
    #[cfg(not(target_os = "macos"))]
    Err(OverlayError::UnsupportedPlatform)
}

#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub(crate) async fn desktop_native_overlay_close(
    window: WebviewWindow,
) -> Result<(), OverlayError> {
    #[cfg(target_os = "macos")]
    return macos::close(window).await;
    #[cfg(not(target_os = "macos"))]
    Err(OverlayError::UnsupportedPlatform)
}

#[cfg(target_os = "macos")]
pub(crate) use macos::{owner_destroyed, OverlayState};
