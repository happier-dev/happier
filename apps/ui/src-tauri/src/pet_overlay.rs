pub(crate) mod diagnostics;
pub(crate) mod measured_layout;
pub(crate) mod native_mouse;
pub(crate) mod placement;
pub(crate) mod storage;
pub(crate) mod window_lifecycle;

use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "macos")]
use std::sync::Condvar;
use std::sync::{Arc, Mutex};
#[cfg(target_os = "macos")]
use std::time::Duration;
use tauri::{App, AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

use self::diagnostics::DesktopPetOverlayPlacementDiagnosticsPayload;
use self::measured_layout::{
    resolve_desktop_pet_overlay_measured_layout, DesktopPetOverlayMeasuredContentMetricsPayload,
    DesktopPetOverlayMeasuredLayoutInput, DesktopPetOverlayMeasuredLayoutPayload,
};
#[cfg(target_os = "macos")]
use self::native_mouse::{
    resolve_pet_overlay_native_mouse_payload, DesktopPetOverlayNativeMousePayload,
    DesktopPetOverlayNativeMousePoint, DesktopPetOverlayNativeWindowFrame,
};
use self::placement::{
    normalize_pet_overlay_drag_offset, resolve_pet_overlay_monitor_for_position,
    resolve_pet_overlay_offset_from_position, resolve_pet_overlay_placement,
    DesktopPetOverlayMonitorRect, DesktopPetOverlayPosition, Rect, Size,
};
use self::storage::{
    clear_persisted_drag_offset_path, persist_drag_offset_to_path, read_persisted_drag_offset,
    resolve_pet_overlay_drag_offset_path, sanitize_drag_offset, PersistedPetOverlayDragOffset,
};
use self::window_lifecycle::{
    configure_visible_pet_overlay_window_on_main_thread, discard_unapplied_pet_overlay_window,
    ensure_pet_overlay_window, park_pet_overlay_window_offscreen,
    resolve_pet_overlay_available_monitor_rects, resolve_pet_overlay_ignore_cursor_events,
    resolve_pet_overlay_monitor_rect_with_id, set_pet_overlay_window_frame,
    show_pet_overlay_window_if_hidden,
};

pub(crate) const PET_OVERLAY_WINDOW_LABEL: &str = "pet_overlay";
pub(crate) const PET_OVERLAY_WINDOW_ROUTE: &str = "/desktop/pet-overlay?desktopPetOverlayWindow=1";
pub(crate) const PET_OVERLAY_STATE_EVENT: &str = "desktop_pet_overlay_window_state_changed";
pub(crate) const PET_OVERLAY_INTERACTION_RESULT_EVENT: &str =
    "desktop_pet_overlay_interaction_result";
pub(crate) const PET_OVERLAY_SHOW_MAIN_WINDOW_REQUESTED_EVENT: &str =
    "desktop_pet_overlay_show_main_window_requested";
pub(crate) const PET_OVERLAY_NATIVE_MOUSE_EVENT: &str = "desktop_pet_overlay_native_mouse_changed";
pub(crate) const PET_MOMENTUM_TICK_MS: u64 = 16;
pub(crate) const PET_MOMENTUM_FRICTION: f64 = 0.88;
pub(crate) const PET_MOMENTUM_STOP_SPEED_PX_PER_S: f64 = 65.0;
pub(crate) const PET_MOMENTUM_MAX_DURATION_MS: u64 = 900;
const PET_VELOCITY_MAX_MAGNITUDE_PX_PER_S: f64 = 1_600.0;
const PET_OVERLAY_PLACEMENT_PADDING_PX: f64 = 0.0;
const PET_OVERLAY_MIN_WINDOW_SIZE_PX: f64 = 1.0;
const PET_OVERLAY_MAX_WINDOW_SIZE_PX: f64 = 2_048.0;
#[cfg(target_os = "macos")]
const PET_OVERLAY_NATIVE_MOUSE_POLL_INTERVAL_MS: u64 = 50;
const MAIN_WINDOW_LABEL: &str = "main";

#[derive(Clone)]
pub struct DesktopPetOverlayState(
    Arc<Mutex<DesktopPetOverlayRuntimeState>>,
    // Serializes async overlay mutations across worker threads without holding the sync state mutex across `.await` or window calls.
    Arc<tokio::sync::Mutex<()>>,
    #[cfg(target_os = "macos")] Arc<NativeMousePollController>,
);

#[cfg(target_os = "macos")]
#[derive(Default)]
struct NativeMousePollController {
    gate: Mutex<NativeMousePollGateState>,
    condvar: Condvar,
}

#[cfg(target_os = "macos")]
#[derive(Default)]
struct NativeMousePollGateState {
    enabled: bool,
    started: bool,
}

#[cfg(target_os = "macos")]
impl NativeMousePollController {
    fn mark_started(&self) -> bool {
        let Ok(mut gate) = self.gate.lock() else {
            return false;
        };
        if gate.started {
            return false;
        }
        gate.started = true;
        true
    }

    fn set_enabled(&self, enabled: bool) {
        let Ok(mut gate) = self.gate.lock() else {
            return;
        };
        if gate.enabled == enabled {
            return;
        }
        gate.enabled = enabled;
        if enabled {
            self.condvar.notify_one();
        }
    }

    fn wait_until_enabled(&self) -> bool {
        let Ok(mut gate) = self.gate.lock() else {
            return false;
        };
        while !gate.enabled {
            let Ok(next_gate) = self.condvar.wait(gate) else {
                return false;
            };
            gate = next_gate;
        }
        true
    }

    fn is_enabled(&self) -> bool {
        self.gate.lock().map(|gate| gate.enabled).unwrap_or(false)
    }
}

#[derive(Clone, Debug, Default)]
struct DesktopPetOverlayRuntimeState {
    last_sync_payload: Option<DesktopPetOverlaySyncPayload>,
    window_state: Option<DesktopPetOverlayWindowStatePayload>,
    element_metrics: Option<DesktopPetOverlayMeasuredContentMetricsPayload>,
    drag_offset: PersistedPetOverlayDragOffset,
    drag_offset_loaded: bool,
    active_pointer_id: Option<String>,
    momentum_generation: u64,
    teardown_generation: u64,
    suspended: bool,
    #[cfg(target_os = "macos")]
    last_native_mouse_payload: Option<DesktopPetOverlayNativeMousePayload>,
}

impl DesktopPetOverlayRuntimeState {
    fn active_teardown_generation(&self) -> Option<u64> {
        (!self.suspended).then_some(self.teardown_generation)
    }

    fn can_apply(&self, generation: u64) -> bool {
        self.active_teardown_generation() == Some(generation)
    }
}

impl DesktopPetOverlayState {
    fn runtime(&self) -> Result<std::sync::MutexGuard<'_, DesktopPetOverlayRuntimeState>, String> {
        self.0
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())
    }
}

struct AppliedDesktopPetOverlayPayload {
    window_state: DesktopPetOverlayWindowStatePayload,
    drag_offset: PersistedPetOverlayDragOffset,
}

impl Default for DesktopPetOverlayState {
    fn default() -> Self {
        Self(
            Arc::new(Mutex::new(DesktopPetOverlayRuntimeState::default())),
            Arc::new(tokio::sync::Mutex::new(())),
            #[cfg(target_os = "macos")]
            Arc::new(NativeMousePollController::default()),
        )
    }
}

pub fn register<R: Runtime + 'static>(app: &mut App<R>) -> tauri::Result<()> {
    let _ = app;
    Ok(())
}

/// Menu-bar mode releases the overlay window together with the web UI (R16 a): its hover polling
/// must stop with it, or it would keep waking a tray-only process for a window that is gone. Marking
/// the overlay suspended also prevents queued or in-flight async commands from recreating the window
/// or restarting polling after tray-only teardown.
pub(crate) fn release_for_menu_bar(app: &AppHandle) {
    if let Some(state) = app.try_state::<DesktopPetOverlayState>() {
        suspend_overlay_state(state.inner());
    }
}

pub(crate) fn resume_from_menu_bar(app: &AppHandle) {
    if let Some(state) = app.try_state::<DesktopPetOverlayState>() {
        resume_overlay_state(state.inner());
    }
}

fn suspend_overlay_state(state: &DesktopPetOverlayState) {
    if let Ok(mut guard) = state.0.lock() {
        guard.suspended = true;
        guard.last_sync_payload = None;
        guard.window_state = None;
        guard.element_metrics = None;
        guard.active_pointer_id = None;
        guard.momentum_generation = guard.momentum_generation.wrapping_add(1);
        guard.teardown_generation = guard.teardown_generation.wrapping_add(1);
        #[cfg(target_os = "macos")]
        {
            guard.last_native_mouse_payload = None;
            state.2.set_enabled(false);
        }
    }
}

fn resume_overlay_state(state: &DesktopPetOverlayState) {
    if let Ok(mut guard) = state.0.lock() {
        guard.suspended = false;
    }
}

#[derive(Clone, Copy)]
enum OverlayPresentation {
    Publish,
    Silent,
    Momentum(u64),
}

async fn apply_current_overlay<R: Runtime>(
    app: &AppHandle<R>,
    state: &DesktopPetOverlayState,
    generation: u64,
    payload: DesktopPetOverlaySyncPayload,
    offset: PersistedPetOverlayDragOffset,
    metrics: Option<DesktopPetOverlayMeasuredContentMetricsPayload>,
    presentation: OverlayPresentation,
) -> Result<bool, String> {
    // The builder must run off the Windows UI thread. A new window stays hidden until
    // the same event loop that runs menu-bar teardown admits its native presentation.
    let (window, created) = if payload.visible && payload.policy.enabled {
        let (window, created) = ensure_pet_overlay_window(app, payload.policy.always_on_top)?;
        (Some(window), created)
    } else {
        (app.get_webview_window(PET_OVERLAY_WINDOW_LABEL), false)
    };
    let handle = app.clone();
    let runtime = state.clone();
    let cleanup = if created { window.clone() } else { None };
    let (send, receive) = tokio::sync::oneshot::channel();
    if let Err(error) = app.run_on_main_thread(move || {
        let result = commit_overlay_presentation(
            &handle,
            &runtime,
            generation,
            window.as_ref(),
            created,
            &payload,
            offset,
            metrics.as_ref(),
            presentation,
        );
        let result = result.map(|applied| {
            applied.map(|applied| {
                configure_pet_overlay_native_mouse_polling(
                    handle.clone(),
                    &runtime,
                    generation,
                    should_enable_pet_overlay_native_mouse_polling(Some(&payload)),
                );
                let emitted = if matches!(
                    presentation,
                    OverlayPresentation::Publish | OverlayPresentation::Momentum(_)
                ) {
                    handle
                        .emit(PET_OVERLAY_STATE_EVENT, applied.window_state)
                        .map_err(|error| error.to_string())
                } else {
                    Ok(())
                };
                (applied.drag_offset, emitted)
            })
        });
        let _ = send.send(result);
    }) {
        if let Some(window) = cleanup.as_ref() {
            discard_unapplied_pet_overlay_window(window);
        }
        return Err(error.to_string());
    }
    if let Some((offset, emitted)) = receive.await.map_err(|error| error.to_string())?? {
        persist_drag_offset_if_possible(app, offset);
        emitted?;
        return Ok(true);
    }
    Ok(false)
}

fn commit_overlay_presentation<R: Runtime>(
    app: &AppHandle<R>,
    state: &DesktopPetOverlayState,
    generation: u64,
    window: Option<&WebviewWindow<R>>,
    created: bool,
    payload: &DesktopPetOverlaySyncPayload,
    offset: PersistedPetOverlayDragOffset,
    metrics: Option<&DesktopPetOverlayMeasuredContentMetricsPayload>,
    presentation: OverlayPresentation,
) -> Result<Option<AppliedDesktopPetOverlayPayload>, String> {
    let result = (|| {
        // Suspension and resumption run on this event loop too. Keep the state lock
        // out of native window calls, which can dispatch platform callbacks.
        {
            let guard = state.runtime()?;
            if !guard.can_apply(generation) {
                return Ok(None);
            }
            if let OverlayPresentation::Momentum(expected) = presentation {
                if guard.momentum_generation != expected {
                    return Ok(None);
                }
            }
        }
        let applied =
            apply_desktop_pet_overlay_payload(app, window, created, payload, offset, metrics)?;
        if let Some(window) = window {
            show_pet_overlay_window_if_hidden(window)?;
        }
        let mut guard = state.runtime()?;
        guard.drag_offset = applied.drag_offset.clone();
        guard.window_state = Some(applied.window_state.clone());
        Ok(Some(applied))
    })();
    if created && !matches!(&result, Ok(Some(_))) {
        if let Some(window) = window {
            discard_unapplied_pet_overlay_window(window);
        }
    }
    result
}

#[cfg(target_os = "macos")]
fn configure_pet_overlay_native_mouse_polling<R: Runtime + 'static>(
    app: AppHandle<R>,
    state: &DesktopPetOverlayState,
    expected_teardown_generation: u64,
    enabled: bool,
) {
    let effective = match state.0.lock() {
        Ok(guard) => {
            if !guard.can_apply(expected_teardown_generation) {
                false
            } else {
                state.2.set_enabled(enabled);
                enabled
            }
        }
        Err(_) => {
            state.2.set_enabled(false);
            false
        }
    };
    if effective {
        start_pet_overlay_native_mouse_poll_loop(app, state.clone());
    }
}

#[cfg(not(target_os = "macos"))]
fn configure_pet_overlay_native_mouse_polling<R: Runtime + 'static>(
    _app: AppHandle<R>,
    _state: &DesktopPetOverlayState,
    _expected_teardown_generation: u64,
    _enabled: bool,
) {
}

fn should_enable_pet_overlay_native_mouse_polling(
    payload: Option<&DesktopPetOverlaySyncPayload>,
) -> bool {
    payload
        .map(|payload| {
            payload.visible
                && payload.policy.enabled
                && !payload.policy.input_locked
                && payload.native_mouse_tracking_enabled
        })
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn start_pet_overlay_native_mouse_poll_loop<R: Runtime + 'static>(
    app: AppHandle<R>,
    state: DesktopPetOverlayState,
) {
    if !state.2.mark_started() {
        return;
    }
    let pending = std::sync::Arc::new(AtomicBool::new(false));
    std::thread::spawn(move || loop {
        if !state.2.wait_until_enabled() {
            break;
        }
        std::thread::sleep(Duration::from_millis(
            PET_OVERLAY_NATIVE_MOUSE_POLL_INTERVAL_MS,
        ));
        if !state.2.is_enabled() {
            continue;
        }
        if pending.swap(true, Ordering::AcqRel) {
            continue;
        }
        let dispatch_app = app.clone();
        let task_app = app.clone();
        let task_state = state.clone();
        let task_pending = pending.clone();
        let result = dispatch_app.run_on_main_thread(move || {
            if task_state.2.is_enabled() {
                let _ = publish_pet_overlay_native_mouse_payload(&task_app, &task_state);
            }
            task_pending.store(false, Ordering::Release);
        });
        if result.is_err() {
            break;
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn start_pet_overlay_native_mouse_poll_loop<R: Runtime + 'static>(
    _app: AppHandle<R>,
    _state: DesktopPetOverlayState,
) {
}

#[cfg(target_os = "macos")]
fn publish_pet_overlay_native_mouse_payload<R: Runtime>(
    app: &AppHandle<R>,
    state: &DesktopPetOverlayState,
) -> Result<(), String> {
    let payload = read_pet_overlay_native_mouse_payload_on_main_thread(app, state)?;
    let should_emit = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        if guard.last_native_mouse_payload == Some(payload) {
            false
        } else {
            guard.last_native_mouse_payload = Some(payload);
            true
        }
    };
    if should_emit {
        app.emit_to(
            PET_OVERLAY_WINDOW_LABEL,
            PET_OVERLAY_NATIVE_MOUSE_EVENT,
            payload,
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn read_pet_overlay_native_mouse_payload_on_main_thread<R: Runtime>(
    app: &AppHandle<R>,
    state: &DesktopPetOverlayState,
) -> Result<DesktopPetOverlayNativeMousePayload, String> {
    let visible_and_interactive = {
        let guard = state
            .0
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        guard
            .window_state
            .as_ref()
            .map(|window_state| window_state.visible && !window_state.input_locked)
            .unwrap_or(false)
    };
    if !visible_and_interactive {
        return Ok(DesktopPetOverlayNativeMousePayload {
            inside: false,
            x: 0.0,
            y: 0.0,
        });
    }

    let Some(window) = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL) else {
        return Ok(DesktopPetOverlayNativeMousePayload {
            inside: false,
            x: 0.0,
            y: 0.0,
        });
    };
    let ns_window_ptr = window.ns_window().map_err(|error| error.to_string())?;
    let ns_window: &objc2_app_kit::NSWindow = unsafe { &*ns_window_ptr.cast() };
    let frame = ns_window.frame();
    let location = unsafe { objc2_app_kit::NSEvent::mouseLocation() };

    Ok(resolve_pet_overlay_native_mouse_payload(
        DesktopPetOverlayNativeWindowFrame {
            x: frame.origin.x,
            y: frame.origin.y,
            width: frame.size.width,
            height: frame.size.height,
        },
        DesktopPetOverlayNativeMousePoint {
            x: location.x,
            y: location.y,
        },
    ))
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlaySizePayload {
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayPolicyPayload {
    pub enabled: bool,
    pub always_on_top: bool,
    pub anchor: placement::DesktopPetOverlayAnchor,
    pub input_locked: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlaySyncPayload {
    pub visible: bool,
    pub expanded: bool,
    pub window: DesktopPetOverlaySizePayload,
    #[serde(default)]
    pub native_mouse_tracking_enabled: bool,
    #[serde(default)]
    pub activity: Option<Value>,
    pub policy: DesktopPetOverlayPolicyPayload,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayWindowStatePayload {
    pub visible: bool,
    pub input_locked: bool,
    pub monitor_id: Option<String>,
    pub logical_position: LogicalPointPayload,
    pub logical_size: DesktopPetOverlaySizePayload,
    pub scale_factor: f64,
    pub last_placement_recovery_code: Option<String>,
    pub placement_diagnostics: Option<DesktopPetOverlayPlacementDiagnosticsPayload>,
    pub activity: Option<Value>,
    pub layout: Option<DesktopPetOverlayMeasuredLayoutPayload>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogicalPointPayload {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayInputLockedPayload {
    pub locked: bool,
    pub reason: DesktopPetOverlayInputLockReason,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DesktopPetOverlayInputLockReason {
    Disabled,
    Hidden,
    Dragging,
    TrayOpen,
    RouteUnmount,
    FeatureDisabled,
    Shutdown,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayDragStartPayload {
    pub pointer_id: String,
    pub screen_x: f64,
    pub screen_y: f64,
    pub started_at_ms: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayDragDeltaPayload {
    pub pointer_id: String,
    pub dx: f64,
    pub dy: f64,
    pub coordinate_space: DesktopPetOverlayCoordinateSpace,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayDragEndPayload {
    pub pointer_id: String,
    pub cancelled: bool,
    pub screen_x: f64,
    pub screen_y: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayDragVelocityPayload {
    pub pointer_id: String,
    pub vx: f64,
    pub vy: f64,
    pub sample_window_ms: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayMomentumDeltaPayload {
    pub generation: u64,
    pub dx: f64,
    pub dy: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayScheduledMomentumDeltaPayload {
    pub dx: f64,
    pub dy: f64,
    pub delay_ms: u64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayMomentumPlanPayload {
    pub generation: u64,
    pub tick_ms: u64,
    pub deltas: Vec<DesktopPetOverlayScheduledMomentumDeltaPayload>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DesktopPetOverlayCoordinateSpace {
    Screen,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayShowMainWindowPayload {
    pub reason: DesktopPetOverlayShowMainWindowReason,
    pub target_session_id: Option<String>,
    pub target_thread_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DesktopPetOverlayShowMainWindowReason {
    MascotClick,
    TrayAction,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPetOverlayInteractionResultPayload {
    pub request_id: String,
    pub ok: bool,
    pub error_code: Option<String>,
    pub error: Option<String>,
}

// Overlay-mutating commands are async so WebView2 creation runs off the Windows main UI thread.
#[tauri::command]
pub async fn sync_desktop_pet_overlay_state<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    payload: DesktopPetOverlaySyncPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "sync_desktop_pet_overlay_state",
        caller_window.label(),
    )?;

    let Some(generation) = state.runtime()?.active_teardown_generation() else {
        return Ok(());
    };
    let _apply_guard = state.1.lock().await;
    let (drag_offset, element_metrics) = {
        let mut guard = state.runtime()?;
        if !guard.can_apply(generation) {
            return Ok(());
        }
        ensure_drag_offset_loaded(&app, &mut guard);
        guard.last_sync_payload = Some(payload.clone());
        (guard.drag_offset.clone(), guard.element_metrics.clone())
    };

    apply_current_overlay(
        &app,
        state.inner(),
        generation,
        payload,
        drag_offset,
        element_metrics,
        OverlayPresentation::Publish,
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub fn desktop_pet_overlay_read_window_state<R: Runtime>(
    state: State<'_, DesktopPetOverlayState>,
    caller_window: WebviewWindow<R>,
) -> Result<Option<DesktopPetOverlayWindowStatePayload>, String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_read_window_state",
        caller_window.label(),
    )?;

    state
        .0
        .lock()
        .map(|guard| guard.window_state.clone())
        .map_err(|_| "DesktopPetOverlayState poisoned".to_string())
}

#[tauri::command]
pub async fn desktop_pet_overlay_sync_element_metrics<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    payload: DesktopPetOverlayMeasuredContentMetricsPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_sync_element_metrics",
        caller_window.label(),
    )?;

    let Some(generation) = state.runtime()?.active_teardown_generation() else {
        return Ok(());
    };
    let _apply_guard = state.1.lock().await;
    let (sync_payload, drag_offset, element_metrics) = {
        let mut guard = state.runtime()?;
        if !guard.can_apply(generation) {
            return Ok(());
        }
        ensure_drag_offset_loaded(&app, &mut guard);
        guard.element_metrics = Some(payload);
        (
            guard.last_sync_payload.clone(),
            guard.drag_offset.clone(),
            guard.element_metrics.clone(),
        )
    };

    let Some(sync_payload) = sync_payload else {
        return Ok(());
    };

    apply_current_overlay(
        &app,
        state.inner(),
        generation,
        sync_payload,
        drag_offset,
        element_metrics,
        OverlayPresentation::Publish,
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn desktop_pet_overlay_set_input_locked<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    input: DesktopPetOverlayInputLockedPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_set_input_locked",
        caller_window.label(),
    )?;

    let Some(generation) = state.runtime()?.active_teardown_generation() else {
        return Ok(());
    };
    let _apply_guard = state.1.lock().await;
    let (window, native_mouse_polling_enabled) = {
        let mut guard = state.runtime()?;
        if !guard.can_apply(generation) {
            return Ok(());
        }
        require_visible_enabled_overlay_state(&guard)?;
        if let Some(window_state) = guard.window_state.as_mut() {
            window_state.input_locked = input.locked;
        }
        if let Some(payload) = guard.last_sync_payload.as_mut() {
            payload.policy.input_locked = input.locked;
        }
        if input.locked {
            guard.active_pointer_id = None;
            guard.momentum_generation = guard.momentum_generation.wrapping_add(1);
        }
        (
            app.get_webview_window(PET_OVERLAY_WINDOW_LABEL),
            should_enable_pet_overlay_native_mouse_polling(guard.last_sync_payload.as_ref()),
        )
    };
    if let Some(window) = window {
        window
            .set_ignore_cursor_events(resolve_pet_overlay_ignore_cursor_events(input.locked))
            .map_err(|error| error.to_string())?;
    }
    configure_pet_overlay_native_mouse_polling(
        app,
        state.inner(),
        generation,
        native_mouse_polling_enabled,
    );
    Ok(())
}

#[tauri::command]
pub fn desktop_pet_overlay_start_drag_session<R: Runtime>(
    state: State<'_, DesktopPetOverlayState>,
    payload: DesktopPetOverlayDragStartPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_start_drag_session",
        caller_window.label(),
    )?;
    validate_pointer_id(&payload.pointer_id)?;
    validate_finite("screenX", payload.screen_x)?;
    validate_finite("screenY", payload.screen_y)?;
    validate_finite("startedAtMs", payload.started_at_ms)?;

    let mut guard = state
        .0
        .lock()
        .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
    require_enabled_overlay_interaction(&guard)?;
    guard.active_pointer_id = Some(payload.pointer_id);
    guard.momentum_generation = guard.momentum_generation.wrapping_add(1);
    Ok(())
}

#[tauri::command]
pub async fn desktop_pet_overlay_apply_drag_delta<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    payload: DesktopPetOverlayDragDeltaPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_apply_drag_delta",
        caller_window.label(),
    )?;

    validate_pointer_id(&payload.pointer_id)?;
    validate_finite("dx", payload.dx)?;
    validate_finite("dy", payload.dy)?;

    let Some(generation) = state.runtime()?.active_teardown_generation() else {
        return Ok(());
    };
    let _apply_guard = state.1.lock().await;
    let available_monitors = resolve_pet_overlay_available_monitors(&app);
    let (payload, drag_offset, element_metrics) = {
        let mut guard = state.runtime()?;
        if !guard.can_apply(generation) {
            return Ok(());
        }
        ensure_drag_offset_loaded(&app, &mut guard);
        let sync = require_enabled_overlay_interaction(&guard)?;
        require_active_pointer(&guard, &payload.pointer_id)?;
        (
            sync.clone(),
            drag_offset_for_delta(
                &guard,
                sync,
                available_monitors.as_deref(),
                payload.dx,
                payload.dy,
            ),
            guard.element_metrics.clone(),
        )
    };

    apply_current_overlay(
        &app,
        state.inner(),
        generation,
        payload,
        drag_offset,
        element_metrics,
        OverlayPresentation::Silent,
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub fn desktop_pet_overlay_release_drag_velocity<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    payload: DesktopPetOverlayDragVelocityPayload,
    caller_window: WebviewWindow<R>,
) -> Result<DesktopPetOverlayMomentumPlanPayload, String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_release_drag_velocity",
        caller_window.label(),
    )?;
    validate_pointer_id(&payload.pointer_id)?;
    validate_finite("vx", payload.vx)?;
    validate_finite("vy", payload.vy)?;
    validate_finite("sampleWindowMs", payload.sample_window_ms)?;
    if payload.sample_window_ms <= 0.0 {
        return Err("Desktop pet overlay velocity sample window must be positive".to_string());
    }

    let (generation, velocity) = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        ensure_drag_offset_loaded(&app, &mut guard);
        require_enabled_overlay_interaction(&guard)?;
        require_active_pointer(&guard, &payload.pointer_id)?;
        guard.momentum_generation = guard.momentum_generation.wrapping_add(1);
        (
            guard.momentum_generation,
            cap_velocity(payload.vx, payload.vy),
        )
    };
    Ok(resolve_pet_overlay_momentum_plan(generation, velocity))
}

#[tauri::command]
pub async fn desktop_pet_overlay_apply_momentum_delta<R: Runtime>(
    app: AppHandle<R>,
    payload: DesktopPetOverlayMomentumDeltaPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_apply_momentum_delta",
        caller_window.label(),
    )?;
    validate_finite("dx", payload.dx)?;
    validate_finite("dy", payload.dy)?;

    apply_pet_overlay_momentum_delta(&app, payload.generation, payload.dx, payload.dy).await?;
    Ok(())
}

#[tauri::command]
pub fn desktop_pet_overlay_end_drag_session<R: Runtime>(
    state: State<'_, DesktopPetOverlayState>,
    payload: DesktopPetOverlayDragEndPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_end_drag_session",
        caller_window.label(),
    )?;
    validate_pointer_id(&payload.pointer_id)?;
    validate_finite("screenX", payload.screen_x)?;
    validate_finite("screenY", payload.screen_y)?;

    let mut guard = state
        .0
        .lock()
        .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
    require_enabled_overlay_interaction(&guard)?;
    require_active_pointer(&guard, &payload.pointer_id)?;
    guard.active_pointer_id = None;
    Ok(())
}

#[tauri::command]
pub async fn desktop_pet_overlay_reset_position<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_reset_position",
        caller_window.label(),
    )?;

    let _apply_guard = state.1.lock().await;
    let (expected_teardown_generation, payload, element_metrics) = {
        let mut guard = state.runtime()?;
        guard.drag_offset = PersistedPetOverlayDragOffset::default();
        guard.drag_offset_loaded = true;
        if let Ok(path) = resolve_pet_overlay_drag_offset_path(&app) {
            clear_persisted_drag_offset_path(&path).map_err(|error| error.to_string())?;
        }
        (
            guard.teardown_generation,
            guard.last_sync_payload.clone(),
            guard.element_metrics.clone(),
        )
    };

    if let Some(payload) = payload {
        apply_current_overlay(
            &app,
            state.inner(),
            expected_teardown_generation,
            payload,
            PersistedPetOverlayDragOffset::default(),
            element_metrics,
            OverlayPresentation::Silent,
        )
        .await?;
    }
    Ok(())
}

#[tauri::command]
pub fn emit_desktop_pet_overlay_interaction_result<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    payload: DesktopPetOverlayInteractionResultPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "emit_desktop_pet_overlay_interaction_result",
        caller_window.label(),
    )?;

    let guard = state
        .0
        .lock()
        .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
    require_visible_enabled_overlay_state(&guard)?;
    app.emit(PET_OVERLAY_INTERACTION_RESULT_EVENT, payload)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn desktop_pet_overlay_show_main_window<R: Runtime>(
    app: AppHandle<R>,
    payload: DesktopPetOverlayShowMainWindowPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_show_main_window",
        caller_window.label(),
    )?;
    if let Some(window) = app.get_webview_window("main") {
        window
            .emit(
                PET_OVERLAY_SHOW_MAIN_WINDOW_REQUESTED_EVENT,
                payload.clone(),
            )
            .map_err(|error| error.to_string())?;
        window.unminimize().map_err(|error| error.to_string())?;
        window.show().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn ensure_drag_offset_loaded<R: Runtime>(
    app: &AppHandle<R>,
    state: &mut DesktopPetOverlayRuntimeState,
) {
    if state.drag_offset_loaded {
        return;
    }

    state.drag_offset = sanitize_drag_offset(read_persisted_drag_offset(
        resolve_pet_overlay_drag_offset_path(app).ok().as_deref(),
    ));
    state.drag_offset_loaded = true;
}

fn persist_drag_offset_if_possible<R: Runtime>(
    app: &AppHandle<R>,
    offset: PersistedPetOverlayDragOffset,
) {
    if let Ok(path) = resolve_pet_overlay_drag_offset_path(app) {
        persist_drag_offset_to_path(&path, offset);
    }
}

fn normalize_drag_offset_from_window_state(
    payload: &DesktopPetOverlaySyncPayload,
    window_state: Option<&DesktopPetOverlayWindowStatePayload>,
    drag_offset: PersistedPetOverlayDragOffset,
) -> PersistedPetOverlayDragOffset {
    let Some(window_state) = window_state else {
        return drag_offset;
    };
    let Some(diagnostics) = window_state.placement_diagnostics.as_ref() else {
        return drag_offset;
    };
    let normalized = normalize_pet_overlay_drag_offset(
        Rect {
            x: diagnostics.effective_monitor.x,
            y: diagnostics.effective_monitor.y,
            width: diagnostics.effective_monitor.width,
            height: diagnostics.effective_monitor.height,
        },
        Size {
            width: window_state.logical_size.width,
            height: window_state.logical_size.height,
        },
        payload.policy.anchor,
        drag_offset.x,
        drag_offset.y,
        PET_OVERLAY_PLACEMENT_PADDING_PX,
    );
    PersistedPetOverlayDragOffset {
        x: normalized.x,
        y: normalized.y,
        monitor_id: window_state.monitor_id.clone(),
    }
}

fn resolve_drag_offset_after_window_delta_for_monitors(
    monitors: &[DesktopPetOverlayMonitorRect],
    payload: &DesktopPetOverlaySyncPayload,
    window_state: Option<&DesktopPetOverlayWindowStatePayload>,
    dx: f64,
    dy: f64,
) -> Option<PersistedPetOverlayDragOffset> {
    let window_state = window_state?;
    let window = Size {
        width: window_state.logical_size.width,
        height: window_state.logical_size.height,
    };
    let desired_position = DesktopPetOverlayPosition {
        x: window_state.logical_position.x + dx,
        y: window_state.logical_position.y + dy,
    };
    let target_monitor =
        resolve_pet_overlay_monitor_for_position(monitors, None, desired_position, window)?;
    let offset = resolve_pet_overlay_offset_from_position(
        target_monitor.rect,
        window,
        payload.policy.anchor,
        desired_position,
        PET_OVERLAY_PLACEMENT_PADDING_PX,
    );

    Some(sanitize_drag_offset(PersistedPetOverlayDragOffset {
        x: offset.x,
        y: offset.y,
        monitor_id: Some(target_monitor.id.clone()),
    }))
}

fn resolve_pet_overlay_available_monitors<R: Runtime>(
    app: &AppHandle<R>,
) -> Option<Vec<DesktopPetOverlayMonitorRect>> {
    let window = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL)?;
    Some(resolve_pet_overlay_available_monitor_rects(app, &window))
}

fn resolve_drag_offset_after_window_delta(
    available_monitors: Option<&[DesktopPetOverlayMonitorRect]>,
    payload: &DesktopPetOverlaySyncPayload,
    window_state: Option<&DesktopPetOverlayWindowStatePayload>,
    current_drag_offset: PersistedPetOverlayDragOffset,
    dx: f64,
    dy: f64,
) -> PersistedPetOverlayDragOffset {
    available_monitors
        .and_then(|monitors| {
            resolve_drag_offset_after_window_delta_for_monitors(
                monitors,
                payload,
                window_state,
                dx,
                dy,
            )
        })
        .unwrap_or_else(|| {
            sanitize_drag_offset(PersistedPetOverlayDragOffset {
                x: current_drag_offset.x + dx,
                y: current_drag_offset.y + dy,
                monitor_id: current_drag_offset.monitor_id,
            })
        })
}

fn drag_offset_for_delta(
    state: &DesktopPetOverlayRuntimeState,
    payload: &DesktopPetOverlaySyncPayload,
    monitors: Option<&[DesktopPetOverlayMonitorRect]>,
    dx: f64,
    dy: f64,
) -> PersistedPetOverlayDragOffset {
    resolve_drag_offset_after_window_delta(
        monitors,
        payload,
        state.window_state.as_ref(),
        normalize_drag_offset_from_window_state(
            payload,
            state.window_state.as_ref(),
            state.drag_offset.clone(),
        ),
        dx,
        dy,
    )
}

fn validate_pet_overlay_command_caller(
    command_name: &str,
    caller_label: &str,
    allowed_labels: &[&str],
) -> Result<(), String> {
    if allowed_labels.iter().any(|label| *label == caller_label) {
        return Ok(());
    }
    Err(format!(
        "Command `{command_name}` is not allowed from window `{caller_label}`"
    ))
}

fn validate_pet_overlay_command_caller_for_command(
    command_name: &str,
    caller_label: &str,
) -> Result<(), String> {
    let allowed_labels: &[&str] = match command_name {
        "sync_desktop_pet_overlay_state"
        | "desktop_pet_overlay_set_input_locked"
        | "desktop_pet_overlay_reset_position"
        | "emit_desktop_pet_overlay_interaction_result" => &[MAIN_WINDOW_LABEL],
        "desktop_pet_overlay_start_drag_session"
        | "desktop_pet_overlay_apply_drag_delta"
        | "desktop_pet_overlay_release_drag_velocity"
        | "desktop_pet_overlay_apply_momentum_delta"
        | "desktop_pet_overlay_end_drag_session"
        | "desktop_pet_overlay_sync_element_metrics"
        | "desktop_pet_overlay_show_main_window" => &[PET_OVERLAY_WINDOW_LABEL],
        "desktop_pet_overlay_read_window_state" => &[MAIN_WINDOW_LABEL, PET_OVERLAY_WINDOW_LABEL],
        _ => {
            return Err(format!(
                "Unknown desktop pet overlay command `{command_name}`"
            ))
        }
    };

    validate_pet_overlay_command_caller(command_name, caller_label, allowed_labels)
}

fn validate_pointer_id(pointer_id: &str) -> Result<(), String> {
    if pointer_id.trim().is_empty() {
        return Err("Desktop pet overlay pointer id must be non-empty".to_string());
    }
    Ok(())
}

fn validate_finite(name: &str, value: f64) -> Result<(), String> {
    if value.is_finite() {
        return Ok(());
    }
    Err(format!("Desktop pet overlay `{name}` must be finite"))
}

fn require_active_pointer(
    state: &DesktopPetOverlayRuntimeState,
    pointer_id: &str,
) -> Result<(), String> {
    match state.active_pointer_id.as_deref() {
        Some(active_pointer_id) if active_pointer_id == pointer_id => Ok(()),
        _ => Err("Desktop pet overlay drag pointer is not active".to_string()),
    }
}

fn require_enabled_overlay_interaction(
    state: &DesktopPetOverlayRuntimeState,
) -> Result<&DesktopPetOverlaySyncPayload, String> {
    let payload = require_visible_enabled_overlay_state(state)?;
    if payload.policy.input_locked {
        return Err("Desktop pet overlay drag interaction is locked".to_string());
    }
    Ok(payload)
}

fn require_visible_enabled_overlay_state(
    state: &DesktopPetOverlayRuntimeState,
) -> Result<&DesktopPetOverlaySyncPayload, String> {
    match state.last_sync_payload.as_ref() {
        Some(payload) if payload.visible && payload.policy.enabled => Ok(payload),
        _ => Err("Desktop pet overlay is disabled".to_string()),
    }
}

fn apply_desktop_pet_overlay_payload<R: Runtime>(
    app: &AppHandle<R>,
    window: Option<&WebviewWindow<R>>,
    created: bool,
    payload: &DesktopPetOverlaySyncPayload,
    drag_offset: PersistedPetOverlayDragOffset,
    element_metrics: Option<&DesktopPetOverlayMeasuredContentMetricsPayload>,
) -> Result<AppliedDesktopPetOverlayPayload, String> {
    let window_size = sanitize_pet_overlay_window_size(payload.window.clone());
    if !payload.visible || !payload.policy.enabled {
        if let Some(window) = window {
            park_pet_overlay_window_offscreen(app, window)?;
        }
        return Ok(AppliedDesktopPetOverlayPayload {
            drag_offset,
            window_state: DesktopPetOverlayWindowStatePayload {
                visible: false,
                input_locked: payload.policy.input_locked,
                monitor_id: None,
                logical_position: LogicalPointPayload { x: 0.0, y: 0.0 },
                logical_size: window_size,
                scale_factor: 1.0,
                last_placement_recovery_code: None,
                placement_diagnostics: None,
                activity: payload.activity.clone(),
                layout: None,
            },
        });
    }

    let window = window.ok_or_else(|| "No pet overlay window to present".to_string())?;
    configure_visible_pet_overlay_window_on_main_thread(window, created)?;
    let target_monitor =
        resolve_pet_overlay_monitor_rect_with_id(app, window, drag_offset.monitor_id.as_deref());
    let monitor = target_monitor.rect;
    let normalized_drag_offset = if let Some(metrics) = element_metrics {
        let layout =
            resolve_desktop_pet_overlay_measured_layout(DesktopPetOverlayMeasuredLayoutInput {
                expanded: payload.expanded,
                anchor: payload.policy.anchor,
                monitor,
                drag_offset: drag_offset.clone(),
                placement_padding: PET_OVERLAY_PLACEMENT_PADDING_PX,
                metrics: metrics.clone(),
            });
        let normalized = normalize_pet_overlay_drag_offset(
            monitor,
            Size {
                width: layout.window.width,
                height: layout.window.height,
            },
            payload.policy.anchor,
            drag_offset.x,
            drag_offset.y,
            PET_OVERLAY_PLACEMENT_PADDING_PX,
        );
        PersistedPetOverlayDragOffset {
            x: normalized.x,
            y: normalized.y,
            monitor_id: Some(target_monitor.id.clone()),
        }
    } else {
        let normalized = normalize_pet_overlay_drag_offset(
            monitor,
            Size {
                width: window_size.width,
                height: window_size.height,
            },
            payload.policy.anchor,
            drag_offset.x,
            drag_offset.y,
            PET_OVERLAY_PLACEMENT_PADDING_PX,
        );
        PersistedPetOverlayDragOffset {
            x: normalized.x,
            y: normalized.y,
            monitor_id: Some(target_monitor.id.clone()),
        }
    };
    let layout = element_metrics.map(|metrics| {
        resolve_desktop_pet_overlay_measured_layout(DesktopPetOverlayMeasuredLayoutInput {
            expanded: payload.expanded,
            anchor: payload.policy.anchor,
            monitor,
            drag_offset: normalized_drag_offset.clone(),
            placement_padding: PET_OVERLAY_PLACEMENT_PADDING_PX,
            metrics: metrics.clone(),
        })
    });
    let (position, effective_window_size) = if let Some(layout) = layout.as_ref() {
        (
            placement::DesktopPetOverlayPosition {
                x: layout.window.x,
                y: layout.window.y,
            },
            DesktopPetOverlaySizePayload {
                width: layout.window.width,
                height: layout.window.height,
            },
        )
    } else {
        (
            resolve_pet_overlay_placement(
                monitor,
                Size {
                    width: window_size.width,
                    height: window_size.height,
                },
                payload.policy.anchor,
                normalized_drag_offset.x,
                normalized_drag_offset.y,
                PET_OVERLAY_PLACEMENT_PADDING_PX,
            ),
            window_size,
        )
    };

    set_pet_overlay_window_frame(
        window,
        position,
        effective_window_size.width,
        effective_window_size.height,
    )?;
    let _ = window.set_always_on_top(payload.policy.always_on_top);
    let _ = window.set_ignore_cursor_events(resolve_pet_overlay_ignore_cursor_events(
        payload.policy.input_locked,
    ));
    Ok(AppliedDesktopPetOverlayPayload {
        drag_offset: normalized_drag_offset,
        window_state: DesktopPetOverlayWindowStatePayload {
            visible: true,
            input_locked: payload.policy.input_locked,
            monitor_id: Some(target_monitor.id),
            logical_position: LogicalPointPayload {
                x: position.x,
                y: position.y,
            },
            logical_size: effective_window_size,
            scale_factor: window.scale_factor().unwrap_or(1.0).max(0.000_1),
            last_placement_recovery_code: None,
            placement_diagnostics: Some(diagnostics::build_pet_overlay_placement_diagnostics(
                monitor,
                payload.policy.anchor,
                position,
            )),
            activity: payload.activity.clone(),
            layout,
        },
    })
}

fn sanitize_pet_overlay_window_size(
    size: DesktopPetOverlaySizePayload,
) -> DesktopPetOverlaySizePayload {
    DesktopPetOverlaySizePayload {
        width: sanitize_pet_overlay_window_axis(size.width),
        height: sanitize_pet_overlay_window_axis(size.height),
    }
}

fn sanitize_pet_overlay_window_axis(value: f64) -> f64 {
    if !value.is_finite() {
        return PET_OVERLAY_MIN_WINDOW_SIZE_PX;
    }
    value.clamp(
        PET_OVERLAY_MIN_WINDOW_SIZE_PX,
        PET_OVERLAY_MAX_WINDOW_SIZE_PX,
    )
}

fn cap_velocity(vx: f64, vy: f64) -> (f64, f64) {
    let magnitude = vx.hypot(vy);
    if magnitude <= PET_VELOCITY_MAX_MAGNITUDE_PX_PER_S || magnitude <= 0.0 {
        return (vx, vy);
    }
    let scale = PET_VELOCITY_MAX_MAGNITUDE_PX_PER_S / magnitude;
    (vx * scale, vy * scale)
}

fn resolve_pet_overlay_momentum_deltas(vx: f64, vy: f64) -> Vec<(f64, f64)> {
    let (mut vx, mut vy) = cap_velocity(vx, vy);
    let mut elapsed_ms = 0;
    let mut deltas = Vec::new();
    while elapsed_ms < PET_MOMENTUM_MAX_DURATION_MS
        && vx.hypot(vy) >= PET_MOMENTUM_STOP_SPEED_PX_PER_S
    {
        let seconds = PET_MOMENTUM_TICK_MS as f64 / 1_000.0;
        deltas.push((vx * seconds, vy * seconds));
        vx *= PET_MOMENTUM_FRICTION;
        vy *= PET_MOMENTUM_FRICTION;
        elapsed_ms += PET_MOMENTUM_TICK_MS;
    }
    deltas
}

fn resolve_pet_overlay_momentum_plan(
    generation: u64,
    velocity: (f64, f64),
) -> DesktopPetOverlayMomentumPlanPayload {
    DesktopPetOverlayMomentumPlanPayload {
        generation,
        tick_ms: PET_MOMENTUM_TICK_MS,
        deltas: resolve_pet_overlay_momentum_deltas(velocity.0, velocity.1)
            .into_iter()
            .map(|(dx, dy)| DesktopPetOverlayScheduledMomentumDeltaPayload {
                dx,
                dy,
                delay_ms: PET_MOMENTUM_TICK_MS,
            })
            .collect(),
    }
}

async fn apply_pet_overlay_momentum_delta<R: Runtime>(
    app: &AppHandle<R>,
    generation: u64,
    dx: f64,
    dy: f64,
) -> Result<bool, String> {
    let state = app.state::<DesktopPetOverlayState>();
    let _apply_guard = state.1.lock().await;
    let available_monitors = resolve_pet_overlay_available_monitors(app);
    let (teardown_generation, payload, drag_offset, element_metrics) = {
        let mut guard = state.runtime()?;
        let Some(teardown_generation) = guard.active_teardown_generation() else {
            return Ok(false);
        };
        if guard.momentum_generation != generation {
            return Ok(false);
        }
        ensure_drag_offset_loaded(app, &mut guard);
        let Ok(payload) = require_enabled_overlay_interaction(&guard) else {
            return Ok(false);
        };
        (
            teardown_generation,
            payload.clone(),
            drag_offset_for_delta(&guard, payload, available_monitors.as_deref(), dx, dy),
            guard.element_metrics.clone(),
        )
    };
    apply_current_overlay(
        app,
        state.inner(),
        teardown_generation,
        payload,
        drag_offset,
        element_metrics,
        OverlayPresentation::Momentum(generation),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::{fs, path::PathBuf};

    fn read_capability_file(name: &str) -> Value {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("capabilities")
            .join(name);
        let contents = fs::read_to_string(&path).unwrap_or_else(|error| {
            panic!("failed to read capability {}: {error}", path.display())
        });
        serde_json::from_str(&contents).unwrap_or_else(|error| {
            panic!("failed to parse capability {}: {error}", path.display())
        })
    }

    fn read_tauri_config_file(name: &str) -> Value {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(name);
        let contents = fs::read_to_string(&path).unwrap_or_else(|error| {
            panic!("failed to read tauri config {}: {error}", path.display())
        });
        serde_json::from_str(&contents).unwrap_or_else(|error| {
            panic!("failed to parse tauri config {}: {error}", path.display())
        })
    }

    fn read_pet_overlay_source_file() -> String {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay.rs");
        fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read pet overlay source {}: {error}",
                source_path.display()
            )
        })
    }

    fn read_generated_acl_manifest_file() -> Value {
        let path = PathBuf::from(env!("OUT_DIR")).join("acl-manifests.json");
        let contents = fs::read_to_string(&path).unwrap_or_else(|error| {
            panic!(
                "failed to read generated acl manifest {}: {error}",
                path.display()
            )
        });
        serde_json::from_str(&contents).unwrap_or_else(|error| {
            panic!(
                "failed to parse generated acl manifest {}: {error}",
                path.display()
            )
        })
    }

    fn sync_payload_with_input_lock(input_locked: bool) -> DesktopPetOverlaySyncPayload {
        DesktopPetOverlaySyncPayload {
            visible: true,
            expanded: false,
            window: DesktopPetOverlaySizePayload {
                width: 192.0,
                height: 208.0,
            },
            native_mouse_tracking_enabled: false,
            activity: None,
            policy: DesktopPetOverlayPolicyPayload {
                enabled: true,
                always_on_top: true,
                anchor: placement::DesktopPetOverlayAnchor::BottomRight,
                input_locked,
            },
        }
    }

    #[test]
    fn serializes_sync_payload_with_camel_case_policy_fields() {
        let payload = DesktopPetOverlaySyncPayload {
            visible: true,
            expanded: false,
            window: DesktopPetOverlaySizePayload {
                width: 192.0,
                height: 208.0,
            },
            native_mouse_tracking_enabled: false,
            activity: None,
            policy: DesktopPetOverlayPolicyPayload {
                enabled: true,
                always_on_top: true,
                anchor: placement::DesktopPetOverlayAnchor::BottomRight,
                input_locked: false,
            },
        };

        let json = serde_json::to_value(payload).expect("payload should serialize");

        assert_eq!(json["policy"]["alwaysOnTop"], true);
        assert_eq!(json["policy"]["inputLocked"], false);
        assert_eq!(json["window"]["width"], 192.0);
    }

    #[test]
    fn sanitizes_overlay_window_size_before_native_placement() {
        assert_eq!(
            sanitize_pet_overlay_window_size(DesktopPetOverlaySizePayload {
                width: 0.0,
                height: -20.0,
            }),
            DesktopPetOverlaySizePayload {
                width: 1.0,
                height: 1.0,
            },
        );
        assert_eq!(
            sanitize_pet_overlay_window_size(DesktopPetOverlaySizePayload {
                width: 4_096.0,
                height: f64::INFINITY,
            }),
            DesktopPetOverlaySizePayload {
                width: 2_048.0,
                height: 1.0,
            },
        );
    }

    #[test]
    fn desktop_pet_overlay_places_the_visual_window_flush_to_the_monitor_edge() {
        assert_eq!(PET_OVERLAY_PLACEMENT_PADDING_PX, 0.0);
    }

    #[test]
    fn declares_expected_pet_overlay_event_names() {
        assert_eq!(
            PET_OVERLAY_STATE_EVENT,
            "desktop_pet_overlay_window_state_changed",
        );
        assert_eq!(
            PET_OVERLAY_INTERACTION_RESULT_EVENT,
            "desktop_pet_overlay_interaction_result",
        );
        assert_eq!(
            PET_OVERLAY_SHOW_MAIN_WINDOW_REQUESTED_EVENT,
            "desktop_pet_overlay_show_main_window_requested",
        );
        assert_eq!(
            PET_OVERLAY_NATIVE_MOUSE_EVENT,
            "desktop_pet_overlay_native_mouse_changed",
        );
    }

    #[test]
    fn validates_pet_overlay_command_caller_against_allowed_labels() {
        let command_name = "sync_desktop_pet_overlay_state";

        assert!(validate_pet_overlay_command_caller(command_name, "main", &["main"]).is_ok());
        assert!(validate_pet_overlay_command_caller(
            command_name,
            PET_OVERLAY_WINDOW_LABEL,
            &["main"]
        )
        .is_err());
    }

    #[test]
    fn validates_pet_overlay_commands_against_their_owner_windows() {
        assert!(validate_pet_overlay_command_caller_for_command(
            "sync_desktop_pet_overlay_state",
            "main",
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "sync_desktop_pet_overlay_state",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_err());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_set_input_locked",
            "main",
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_set_input_locked",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_err());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_sync_element_metrics",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_sync_element_metrics",
            "main",
        )
        .is_err());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_start_drag_session",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_start_drag_session",
            "main",
        )
        .is_err());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_apply_drag_delta",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_apply_drag_delta",
            "main",
        )
        .is_err());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_release_drag_velocity",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_apply_momentum_delta",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_apply_momentum_delta",
            "main",
        )
        .is_err());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_end_drag_session",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_reset_position",
            "main",
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_reset_position",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_err());
        assert!(validate_pet_overlay_command_caller_for_command(
            "emit_desktop_pet_overlay_interaction_result",
            "main",
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "emit_desktop_pet_overlay_interaction_result",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_err());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_show_main_window",
            PET_OVERLAY_WINDOW_LABEL,
        )
        .is_ok());
        assert!(validate_pet_overlay_command_caller_for_command(
            "desktop_pet_overlay_show_main_window",
            "main",
        )
        .is_err());
    }

    #[test]
    fn pet_overlay_uses_a_dedicated_capability_instead_of_the_main_default_scope() {
        let default_capability = read_capability_file("default.json");
        assert_eq!(default_capability["windows"], json!(["main"]));

        let overlay_capability = read_capability_file("pet_overlay.json");
        assert_eq!(overlay_capability["windows"], json!(["pet_overlay"]));

        let permissions = overlay_capability["permissions"]
            .as_array()
            .expect("overlay capability permissions should be an array");

        assert!(permissions.contains(&Value::String("core:default".to_string())));
        for required_permission in [
            "allow-desktop-pet-overlay-read-window-state",
            "allow-desktop-pet-overlay-start-drag-session",
            "allow-desktop-pet-overlay-apply-drag-delta",
            "allow-desktop-pet-overlay-release-drag-velocity",
            "allow-desktop-pet-overlay-apply-momentum-delta",
            "allow-desktop-pet-overlay-end-drag-session",
            "allow-desktop-pet-overlay-sync-element-metrics",
            "allow-desktop-pet-overlay-show-main-window",
        ] {
            assert!(
                permissions.contains(&Value::String(required_permission.to_string())),
                "overlay capability should include {required_permission}",
            );
        }
        for forbidden_permission in [
            "http:default",
            "notification:default",
            "dialog:allow-open",
            "core:window:allow-set-badge-count",
            "core:window:allow-set-badge-label",
            "allow-desktop-install-update",
            "allow-desktop-pick-ssh-identity-file",
            "allow-start-system-task",
            "allow-cancel-system-task",
            "allow-respond-system-task-prompt",
        ] {
            assert!(
                !permissions.contains(&Value::String(forbidden_permission.to_string())),
                "overlay capability should not include {forbidden_permission}",
            );
        }

        let default_permissions = default_capability["permissions"]
            .as_array()
            .expect("default capability permissions should be an array");

        for required_permission in [
            "allow-desktop-fetch-update",
            "allow-desktop-install-update",
            "allow-desktop-pick-ssh-identity-file",
            "allow-desktop-set-tray-state",
            "allow-sync-desktop-pet-overlay-state",
            "allow-desktop-pet-overlay-read-window-state",
            "allow-desktop-pet-overlay-set-input-locked",
            "allow-desktop-pet-overlay-reset-position",
            "allow-emit-desktop-pet-overlay-interaction-result",
            "allow-start-system-task",
            "allow-cancel-system-task",
            "allow-get-system-task-snapshot",
            "allow-system-tasks-open-log-path",
            "allow-respond-system-task-prompt",
        ] {
            assert!(
                default_permissions.contains(&Value::String(required_permission.to_string())),
                "default capability should include {required_permission}",
            );
        }
    }

    #[test]
    fn generated_acl_manifest_includes_app_command_permissions_for_overlay_partition() {
        let manifest = read_generated_acl_manifest_file();
        let app_acl = manifest["__app-acl__"]
            .as_object()
            .expect("generated acl manifest should include the app command manifest");
        let permissions = app_acl["permissions"]
            .as_object()
            .expect("generated app acl manifest should include app command permissions");

        for permission in [
            "allow-desktop-fetch-update",
            "allow-desktop-install-update",
            "allow-desktop-pick-ssh-identity-file",
            "allow-desktop-set-tray-state",
            "allow-sync-desktop-pet-overlay-state",
            "allow-desktop-pet-overlay-sync-element-metrics",
            "allow-desktop-pet-overlay-apply-momentum-delta",
            "allow-desktop-pet-overlay-show-main-window",
            "allow-start-system-task",
            "allow-respond-system-task-prompt",
        ] {
            assert!(
                permissions.contains_key(permission),
                "generated app acl manifest should include {permission}",
            );
        }
    }

    #[test]
    fn stable_and_publicdev_tauri_configs_include_the_pet_overlay_capability() {
        for config_name in ["tauri.conf.json", "tauri.publicdev.conf.json"] {
            let config = read_tauri_config_file(config_name);
            assert_eq!(
                config["app"]["macOSPrivateApi"], true,
                "{config_name} should keep macOSPrivateApi enabled for overlay transparency",
            );

            let capabilities = config["app"]["security"]["capabilities"]
                .as_array()
                .unwrap_or_else(|| {
                    panic!("{config_name} should declare app.security.capabilities")
                });

            assert!(
                capabilities.contains(&Value::String("default".to_string())),
                "{config_name} should keep the default capability",
            );
            assert!(
                capabilities.contains(&Value::String("pet_overlay".to_string())),
                "{config_name} should include the pet_overlay capability for the overlay window",
            );
        }
    }

    #[test]
    fn caps_release_velocity_to_the_native_momentum_limit() {
        let (vx, vy) = cap_velocity(3_200.0, 0.0);

        assert_eq!(vx, PET_VELOCITY_MAX_MAGNITUDE_PX_PER_S);
        assert_eq!(vy, 0.0);
    }

    #[test]
    fn resolves_bounded_momentum_deltas_from_the_native_constants() {
        let deltas = resolve_pet_overlay_momentum_deltas(3_200.0, 0.0);
        let max_ticks = PET_MOMENTUM_MAX_DURATION_MS / PET_MOMENTUM_TICK_MS;

        assert!(!deltas.is_empty());
        assert!(deltas.len() as u64 <= max_ticks);
        assert_eq!(
            deltas[0].0,
            PET_VELOCITY_MAX_MAGNITUDE_PX_PER_S * (PET_MOMENTUM_TICK_MS as f64 / 1_000.0),
        );
        assert_eq!(deltas[0].1, 0.0);
        assert!(deltas
            .windows(2)
            .all(|window| { window[1].0 <= (window[0].0 * PET_MOMENTUM_FRICTION) + 0.000_001 }));
    }

    #[test]
    fn resolves_momentum_plan_from_the_native_constants() {
        let plan = resolve_pet_overlay_momentum_plan(17, (3_200.0, 0.0));

        assert_eq!(plan.generation, 17);
        assert_eq!(plan.tick_ms, PET_MOMENTUM_TICK_MS);
        assert!(!plan.deltas.is_empty());
        assert!(plan
            .deltas
            .iter()
            .all(|delta| delta.delay_ms == PET_MOMENTUM_TICK_MS));
    }

    #[test]
    fn release_velocity_returns_momentum_plan_instead_of_applying_all_ticks_synchronously() {
        let source = read_pet_overlay_source_file();
        let production_source = source
            .split("#[cfg(test)]")
            .next()
            .expect("pet overlay source should contain production code before tests");

        assert!(
            production_source.contains("resolve_pet_overlay_momentum_plan(generation, velocity)"),
            "release velocity should return a scheduled momentum plan",
        );
        assert!(
            !production_source.contains("spawn_pet_overlay_momentum"),
            "release velocity must not spawn native momentum work with non-Send Tauri handles",
        );
    }

    #[test]
    fn overlay_interaction_commands_require_a_visible_enabled_payload() {
        let mut runtime_state = DesktopPetOverlayRuntimeState::default();

        runtime_state.last_sync_payload = Some(DesktopPetOverlaySyncPayload {
            visible: false,
            expanded: false,
            window: DesktopPetOverlaySizePayload {
                width: 192.0,
                height: 208.0,
            },
            native_mouse_tracking_enabled: false,
            activity: None,
            policy: DesktopPetOverlayPolicyPayload {
                enabled: true,
                always_on_top: true,
                anchor: placement::DesktopPetOverlayAnchor::BottomRight,
                input_locked: false,
            },
        });
        assert_eq!(
            require_enabled_overlay_interaction(&runtime_state),
            Err("Desktop pet overlay is disabled".to_string()),
        );

        runtime_state.last_sync_payload = Some(DesktopPetOverlaySyncPayload {
            visible: true,
            expanded: false,
            window: DesktopPetOverlaySizePayload {
                width: 192.0,
                height: 208.0,
            },
            native_mouse_tracking_enabled: false,
            activity: None,
            policy: DesktopPetOverlayPolicyPayload {
                enabled: false,
                always_on_top: true,
                anchor: placement::DesktopPetOverlayAnchor::BottomRight,
                input_locked: false,
            },
        });
        assert_eq!(
            require_enabled_overlay_interaction(&runtime_state),
            Err("Desktop pet overlay is disabled".to_string()),
        );

        runtime_state.last_sync_payload = Some(DesktopPetOverlaySyncPayload {
            visible: true,
            expanded: false,
            window: DesktopPetOverlaySizePayload {
                width: 192.0,
                height: 208.0,
            },
            native_mouse_tracking_enabled: false,
            activity: None,
            policy: DesktopPetOverlayPolicyPayload {
                enabled: true,
                always_on_top: true,
                anchor: placement::DesktopPetOverlayAnchor::BottomRight,
                input_locked: false,
            },
        });
        assert!(require_enabled_overlay_interaction(&runtime_state).is_ok());
    }

    #[test]
    fn native_mouse_polling_is_not_started_from_registration() {
        let source = include_str!("pet_overlay.rs");
        let register_body = source
            .split("pub fn register")
            .nth(1)
            .and_then(|tail| tail.split("#[cfg(target_os = \"macos\")]").next())
            .unwrap_or_default();

        assert!(
            !register_body.contains("start_pet_overlay_native_mouse_poll_loop"),
            "native mouse polling should start only when a visible interactive overlay needs hover data",
        );
    }

    #[test]
    fn drag_delta_retargets_monitor_from_desired_window_position() {
        let payload = sync_payload_with_input_lock(false);
        let window_state = DesktopPetOverlayWindowStatePayload {
            visible: true,
            input_locked: false,
            monitor_id: Some("left".to_string()),
            logical_position: LogicalPointPayload { x: 688.0, y: 488.0 },
            logical_size: DesktopPetOverlaySizePayload {
                width: 100.0,
                height: 100.0,
            },
            scale_factor: 1.0,
            last_placement_recovery_code: None,
            placement_diagnostics: None,
            activity: None,
            layout: None,
        };
        let monitors = vec![
            DesktopPetOverlayMonitorRect {
                id: "left".to_string(),
                rect: Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 800.0,
                    height: 600.0,
                },
            },
            DesktopPetOverlayMonitorRect {
                id: "right".to_string(),
                rect: Rect {
                    x: 800.0,
                    y: 0.0,
                    width: 800.0,
                    height: 600.0,
                },
            },
        ];

        let next = resolve_drag_offset_after_window_delta_for_monitors(
            &monitors,
            &payload,
            Some(&window_state),
            160.0,
            -108.0,
        )
        .expect("drag should resolve a target monitor");

        assert_eq!(next.monitor_id, Some("right".to_string()));
        assert_eq!(next.x, -652.0);
        assert_eq!(next.y, -120.0);
    }

    #[test]
    fn drag_interaction_commands_reject_locked_overlay_input() {
        let mut runtime_state = DesktopPetOverlayRuntimeState::default();
        runtime_state.last_sync_payload = Some(sync_payload_with_input_lock(true));

        assert_eq!(
            require_enabled_overlay_interaction(&runtime_state),
            Err("Desktop pet overlay drag interaction is locked".to_string()),
        );

        runtime_state.last_sync_payload = Some(sync_payload_with_input_lock(false));
        assert!(require_enabled_overlay_interaction(&runtime_state).is_ok());
    }

    #[test]
    fn show_main_window_preserves_focus_payload_through_the_native_layer() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay.rs");
        let source = fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read pet overlay source {}: {error}",
                source_path.display()
            )
        });

        assert!(
            source.contains("desktop_pet_overlay_show_main_window_requested"),
            "native show-main-window handler should expose a dedicated focus-request event for the main window",
        );
        assert!(
            source.contains(".emit(PET_OVERLAY_SHOW_MAIN_WINDOW_REQUESTED_EVENT, payload.clone())")
                || source.contains(".emit(\"desktop_pet_overlay_show_main_window_requested\", payload.clone())")
                || source.contains(".emit_to(MAIN_WINDOW_LABEL, \"desktop_pet_overlay_show_main_window_requested\", payload.clone())"),
            "native show-main-window handler should forward the original payload instead of discarding it",
        );
    }

    #[test]
    fn hidden_window_created_during_teardown_is_discarded_after_reopen() {
        let app = tauri::test::mock_builder()
            .manage(DesktopPetOverlayState::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let handle = app.handle().clone();
        let state = handle.state::<DesktopPetOverlayState>().inner().clone();
        let generation = state.runtime().unwrap().teardown_generation;
        suspend_overlay_state(&state);
        let window =
            tauri::WebviewWindowBuilder::new(&app, PET_OVERLAY_WINDOW_LABEL, Default::default())
                .visible(false)
                .build()
                .unwrap();
        resume_overlay_state(&state);

        let destroyed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let destroyed_in_loop = destroyed.clone();
        app.run(move |handle, event| match event {
            tauri::RunEvent::Ready => {
                let result = commit_overlay_presentation(
                    handle,
                    &state,
                    generation,
                    Some(&window),
                    true,
                    &sync_payload_with_input_lock(false),
                    PersistedPetOverlayDragOffset::default(),
                    None,
                    OverlayPresentation::Publish,
                )
                .unwrap();
                assert!(result.is_none());
                assert!(state.runtime().unwrap().window_state.is_none());
            }
            tauri::RunEvent::ExitRequested { code: None, .. } => {
                destroyed_in_loop.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            tauri::RunEvent::MainEventsCleared => {
                panic!("the hidden stale overlay was not destroyed");
            }
            _ => {}
        });
        assert!(destroyed.load(std::sync::atomic::Ordering::Relaxed));
    }

    #[test]
    fn cancelled_momentum_does_not_commit_its_offset() {
        let app = tauri::test::mock_app();
        let state = DesktopPetOverlayState::default();
        let mut payload = sync_payload_with_input_lock(false);
        payload.visible = false;
        let offset = PersistedPetOverlayDragOffset {
            x: 25.0,
            ..Default::default()
        };
        let (teardown_generation, momentum_generation) = {
            let mut runtime = state.runtime().unwrap();
            let previous = runtime.momentum_generation;
            runtime.momentum_generation = previous.wrapping_add(1);
            (runtime.teardown_generation, previous)
        };

        assert!(commit_overlay_presentation(
            app.handle(),
            &state,
            teardown_generation,
            None,
            false,
            &payload,
            offset,
            None,
            OverlayPresentation::Momentum(momentum_generation),
        )
        .unwrap()
        .is_none());
        let runtime = state.runtime().unwrap();
        assert_eq!(
            runtime.drag_offset,
            PersistedPetOverlayDragOffset::default()
        );
        assert!(runtime.window_state.is_none());
    }

    fn assert_send_cmd<F: std::future::Future<Output = Result<(), String>> + Send>(future: F) -> F {
        future
    }

    #[test]
    fn sync_from_released_renderer_cannot_apply_after_reopen() {
        let temp = tempfile::tempdir().unwrap();
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier = temp.path().to_str().unwrap().to_string();
        let app = tauri::test::mock_builder()
            .manage(DesktopPetOverlayState::default())
            .build(context)
            .unwrap();
        let main = tauri::WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let handle = app.handle();
        let state = handle.state::<DesktopPetOverlayState>();
        state.0.lock().unwrap().drag_offset_loaded = true;
        let mut payload = sync_payload_with_input_lock(false);
        payload.visible = false;

        tauri::async_runtime::block_on(async {
            for first_polled_in_tray in [false, true] {
                let held = state.1.lock().await;
                if first_polled_in_tray {
                    suspend_overlay_state(state.inner());
                }
                let mut sync = std::pin::pin!(assert_send_cmd(sync_desktop_pet_overlay_state(
                    handle.clone(),
                    state.clone(),
                    payload.clone(),
                    main.clone(),
                )));
                let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
                let poll = std::future::Future::poll(sync.as_mut(), &mut cx);
                if !first_polled_in_tray {
                    assert!(poll.is_pending());
                    suspend_overlay_state(state.inner());
                }
                resume_overlay_state(state.inner());
                drop(held);
                match poll {
                    std::task::Poll::Ready(result) => result.unwrap(),
                    std::task::Poll::Pending => sync.await.unwrap(),
                }
                assert!(
                    desktop_pet_overlay_read_window_state(state.clone(), main.clone())
                        .unwrap()
                        .is_none(),
                    "renderer was first polled in tray: {first_polled_in_tray}"
                );
            }
        });
    }

    #[test]
    fn reset_position_clears_the_saved_offset_during_tray_teardown() {
        let temp = tempfile::tempdir().unwrap();
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier = temp.path().to_str().unwrap().to_string();
        let app = tauri::test::mock_builder()
            .manage(DesktopPetOverlayState::default())
            .build(context)
            .unwrap();
        let main = tauri::WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let handle = app.handle();
        let state = handle.state::<DesktopPetOverlayState>();
        let path = resolve_pet_overlay_drag_offset_path(handle).unwrap();
        assert!(path.starts_with(temp.path()));
        let offset = PersistedPetOverlayDragOffset {
            x: 25.0,
            ..Default::default()
        };
        persist_drag_offset_to_path(&path, offset.clone());
        assert_eq!(read_persisted_drag_offset(Some(&path)), offset);
        suspend_overlay_state(state.inner());

        tauri::async_runtime::block_on(desktop_pet_overlay_reset_position(
            handle.clone(),
            state.clone(),
            main,
        ))
        .unwrap();

        assert!(!path.exists());
        assert!(state.0.lock().unwrap().window_state.is_none());
    }

    // Tauri MockRuntime does not provide an AppKit NSView for the visible overlay path.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn overlay_mutating_commands_are_send_and_serialize_without_blocking_sync_reads() {
        let app = tauri::test::mock_builder()
            .manage(DesktopPetOverlayState::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let main = tauri::WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let overlay =
            tauri::WebviewWindowBuilder::new(&app, PET_OVERLAY_WINDOW_LABEL, Default::default())
                .build()
                .unwrap();
        let handle = app.handle().clone();

        tauri::async_runtime::block_on(async {
            let state = handle.state::<DesktopPetOverlayState>();
            let sync = |width, visible, enabled| {
                let mut payload = sync_payload_with_input_lock(false);
                payload.visible = visible;
                payload.policy.enabled = enabled;
                payload.window.width = width;
                sync_desktop_pet_overlay_state(handle.clone(), state.clone(), payload, main.clone())
            };
            let read_window_state =
                || desktop_pet_overlay_read_window_state(state.clone(), main.clone()).unwrap();
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());

            async fn assert_waits_for_apply_lock<F>(
                state: &DesktopPetOverlayState,
                cx: &mut std::task::Context<'_>,
                future: F,
            ) -> Result<(), String>
            where
                F: std::future::Future<Output = Result<(), String>> + Send,
            {
                let held_guard = state.1.lock().await;
                let mut pending = std::pin::pin!(assert_send_cmd(future));
                assert!(std::future::Future::poll(pending.as_mut(), cx).is_pending());
                drop(held_guard);
                pending.await
            }

            // Seed visible enabled overlay state so all interaction commands exercise real paths.
            assert_send_cmd(sync(192.0, true, true)).await.unwrap();
            assert_eq!(read_window_state().unwrap().logical_size.width, 192.0);

            // 1. sync_desktop_pet_overlay_state waits for state.1 while sync reads stay unblocked.
            {
                let held_guard = state.1.lock().await;
                let mut pending = std::pin::pin!(assert_send_cmd(sync(240.0, true, true)));
                assert!(std::future::Future::poll(pending.as_mut(), &mut cx).is_pending());
                assert_eq!(read_window_state().unwrap().logical_size.width, 192.0);
                drop(held_guard);
                pending.await.unwrap();
                assert_eq!(read_window_state().unwrap().logical_size.width, 240.0);
            }

            // 2. desktop_pet_overlay_sync_element_metrics waits for state.1 and succeeds.
            let metrics = serde_json::from_value(json!({
                "isTrayVisible": false,
                "mascot": { "x": 0.0, "y": 0.0, "width": 64.0, "height": 64.0 }
            }))
            .unwrap();
            assert_waits_for_apply_lock(
                state.inner(),
                &mut cx,
                desktop_pet_overlay_sync_element_metrics(
                    handle.clone(),
                    state.clone(),
                    metrics,
                    overlay.clone(),
                ),
            )
            .await
            .unwrap();

            // 3. desktop_pet_overlay_apply_drag_delta waits for state.1 and succeeds.
            desktop_pet_overlay_start_drag_session(
                state.clone(),
                DesktopPetOverlayDragStartPayload {
                    pointer_id: "ptr-1".to_string(),
                    screen_x: 100.0,
                    screen_y: 100.0,
                    started_at_ms: 1.0,
                },
                overlay.clone(),
            )
            .unwrap();
            assert_waits_for_apply_lock(
                state.inner(),
                &mut cx,
                desktop_pet_overlay_apply_drag_delta(
                    handle.clone(),
                    state.clone(),
                    DesktopPetOverlayDragDeltaPayload {
                        pointer_id: "ptr-1".to_string(),
                        dx: 10.0,
                        dy: 5.0,
                        coordinate_space: DesktopPetOverlayCoordinateSpace::Screen,
                    },
                    overlay.clone(),
                ),
            )
            .await
            .unwrap();

            // 4. desktop_pet_overlay_apply_momentum_delta waits for state.1 and succeeds.
            let generation = state.0.lock().unwrap().momentum_generation;
            assert_waits_for_apply_lock(
                state.inner(),
                &mut cx,
                desktop_pet_overlay_apply_momentum_delta(
                    handle.clone(),
                    DesktopPetOverlayMomentumDeltaPayload {
                        generation,
                        dx: 4.0,
                        dy: 2.0,
                    },
                    overlay.clone(),
                ),
            )
            .await
            .unwrap();

            // 5. desktop_pet_overlay_set_input_locked waits for state.1 and updates input_locked.
            assert_waits_for_apply_lock(
                state.inner(),
                &mut cx,
                desktop_pet_overlay_set_input_locked(
                    handle.clone(),
                    state.clone(),
                    DesktopPetOverlayInputLockedPayload {
                        locked: true,
                        reason: DesktopPetOverlayInputLockReason::Disabled,
                    },
                    main.clone(),
                ),
            )
            .await
            .unwrap();
            assert!(read_window_state().unwrap().input_locked);

            // 6. desktop_pet_overlay_reset_position waits for state.1 and succeeds.
            assert_waits_for_apply_lock(
                state.inner(),
                &mut cx,
                desktop_pet_overlay_reset_position(handle.clone(), state.clone(), main.clone()),
            )
            .await
            .unwrap();

            // 7. Queued sync woken after menu-bar teardown must not recreate or update overlay.
            {
                let held_guard = state.1.lock().await;
                let mut pending = std::pin::pin!(assert_send_cmd(sync(280.0, true, true)));
                assert!(std::future::Future::poll(pending.as_mut(), &mut cx).is_pending());
                suspend_overlay_state(state.inner());
                drop(held_guard);
                pending.await.unwrap();
                assert!(read_window_state().is_none());
            }

            // Resuming from menu-bar mode allows subsequent overlay syncs again.
            resume_overlay_state(state.inner());
            assert_send_cmd(sync(220.0, true, true)).await.unwrap();
            assert_eq!(read_window_state().unwrap().logical_size.width, 220.0);
        });
    }
}
