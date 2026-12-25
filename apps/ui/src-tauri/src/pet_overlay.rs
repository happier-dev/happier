pub(crate) mod diagnostics;
pub(crate) mod measured_layout;
pub(crate) mod placement;
pub(crate) mod storage;
pub(crate) mod window_lifecycle;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{App, AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

use self::diagnostics::DesktopPetOverlayPlacementDiagnosticsPayload;
use self::measured_layout::{
    resolve_desktop_pet_overlay_measured_layout, DesktopPetOverlayMeasuredContentMetricsPayload,
    DesktopPetOverlayMeasuredLayoutInput, DesktopPetOverlayMeasuredLayoutPayload,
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
    ensure_pet_overlay_window, park_pet_overlay_window_offscreen, resolve_inactive_pet_overlay_window_action,
    resolve_pet_overlay_available_monitor_rects, resolve_pet_overlay_ignore_cursor_events,
    resolve_pet_overlay_monitor_rect_with_id, set_pet_overlay_window_frame,
    show_pet_overlay_window_if_hidden, InactivePetOverlayWindowAction,
};

pub(crate) const PET_OVERLAY_WINDOW_LABEL: &str = "pet_overlay";
pub(crate) const PET_OVERLAY_WINDOW_ROUTE: &str = "/desktop/pet-overlay?desktopPetOverlayWindow=1";
pub(crate) const PET_OVERLAY_STATE_EVENT: &str = "desktop_pet_overlay_window_state_changed";
pub(crate) const PET_OVERLAY_INTERACTION_RESULT_EVENT: &str =
    "desktop_pet_overlay_interaction_result";
pub(crate) const PET_OVERLAY_SHOW_MAIN_WINDOW_REQUESTED_EVENT: &str =
    "desktop_pet_overlay_show_main_window_requested";
pub(crate) const PET_OVERLAY_NATIVE_MOUSE_EVENT: &str = "desktop_pet_overlay_native_mouse_changed";

#[tauri::command]
pub fn desktop_pet_overlay_pointer_enter<R: Runtime>(app: AppHandle<R>, caller_window: WebviewWindow<R>) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command("desktop_pet_overlay_pointer_enter", caller_window.label())?;
    crate::activity_overlay::pointer::enter(&app, PET_OVERLAY_WINDOW_LABEL)
}
pub(crate) const PET_MOMENTUM_TICK_MS: u64 = 16;
pub(crate) const PET_MOMENTUM_FRICTION: f64 = 0.88;
pub(crate) const PET_MOMENTUM_STOP_SPEED_PX_PER_S: f64 = 65.0;
pub(crate) const PET_MOMENTUM_MAX_DURATION_MS: u64 = 900;
const PET_VELOCITY_MAX_MAGNITUDE_PX_PER_S: f64 = 1_600.0;
const PET_OVERLAY_PLACEMENT_PADDING_PX: f64 = 0.0;
const PET_OVERLAY_MIN_WINDOW_SIZE_PX: f64 = 1.0;
const PET_OVERLAY_MAX_WINDOW_SIZE_PX: f64 = 2_048.0;
const MAIN_WINDOW_LABEL: &str = "main";

#[derive(Clone, Default)]
pub struct DesktopPetOverlayState(Arc<DesktopPetOverlayStateInner>);

#[derive(Default)]
struct DesktopPetOverlayStateInner {
    runtime: Mutex<DesktopPetOverlayRuntimeState>,
    window: Arc<crate::desktop_overlay_window::OverlayWindowOpener>,
    persist_io: Mutex<()>,
    persist_flush_running: AtomicBool,
}

#[derive(Clone, Debug, Default)]
struct DesktopPetOverlayRuntimeState {
    host_failure: Option<String>,
    last_sync_payload: Option<DesktopPetOverlaySyncPayload>,
    window_state: Option<DesktopPetOverlayWindowStatePayload>,
    element_metrics: Option<DesktopPetOverlayMeasuredContentMetricsPayload>,
    drag_offset: PersistedPetOverlayDragOffset,
    drag_offset_loaded: bool,
    persisted_drag_offset: Option<PersistedPetOverlayDragOffset>,
    persisted_revision: u64,
    written_revision: u64,
    active_pointer_id: Option<String>,
    momentum_generation: u64,
    momentum_remaining_ticks: usize,
    drag_monitors: Option<Vec<DesktopPetOverlayMonitorRect>>,
}

fn should_skip_unchanged_sync(
    state: &DesktopPetOverlayRuntimeState,
    payload: &DesktopPetOverlaySyncPayload,
) -> bool {
    state.last_sync_payload.as_ref() == Some(payload)
        && state.window_state.is_some()
        && state.host_failure.is_none()
}

fn should_skip_unchanged_element_metrics(
    state: &DesktopPetOverlayRuntimeState,
    payload: &DesktopPetOverlayMeasuredContentMetricsPayload,
) -> bool {
    state.element_metrics.as_ref() == Some(payload)
        && state.window_state.is_some()
        && state.host_failure.is_none()
}

fn settle_native_pointer_result(
    state: &mut DesktopPetOverlayRuntimeState,
    enabled: bool,
    result: &Result<(), String>,
) -> bool {
    let failure = match result {
        Err(error) => Some(error.clone()),
        Ok(()) if enabled => None,
        Ok(()) => return false,
    };
    let changed = state.host_failure != failure
        || (failure.is_some() && state.window_state.as_ref().is_some_and(|window| window.visible));
    if !changed { return false; }
    if failure.is_some() {
        if let Some(window) = state.window_state.as_mut() {
            window.visible = false;
        }
        state.active_pointer_id = None;
        state.momentum_generation = state.momentum_generation.wrapping_add(1);
    }
    state.host_failure = failure;
    true
}

pub(crate) fn host_availability<R: Runtime>(app: &AppHandle<R>) -> Value {
    let failure = app.try_state::<DesktopPetOverlayState>()
        .and_then(|state| state.0.runtime.lock().ok().and_then(|state| state.host_failure.clone()));
    match failure {
        Some(reason) => serde_json::json!({ "kind": "unavailable", "reason": reason }),
        None => serde_json::json!({ "kind": "available" }),
    }
}

#[derive(Clone, Serialize)]
struct PetWindowStateEvent<'a> {
    #[serde(flatten)]
    window: &'a DesktopPetOverlayWindowStatePayload,
    availability: Value,
}

/// Routine pet state syncs & momentum ticks target only `pet_overlay`; `main` only consumes
/// host `availability`, which is delivered on transitions via `emit_pet_window_state_broadcast`.
fn emit_pet_window_state<R: Runtime>(app: &AppHandle<R>, window: &DesktopPetOverlayWindowStatePayload) -> Result<(), String> {
    if app.get_webview_window(PET_OVERLAY_WINDOW_LABEL).is_none() {
        return Ok(());
    }
    let payload = PetWindowStateEvent {
        window,
        availability: serde_json::json!({ "pet": host_availability(app) }),
    };
    app.emit_to(PET_OVERLAY_WINDOW_LABEL, PET_OVERLAY_STATE_EVENT, &payload)
        .map_err(|error| error.to_string())
}

/// Availability transitions (native pointer failure/recovery) broadcast to all windows so any
/// window observing `desktopHostAvailability` stays truthful.
fn emit_pet_window_state_broadcast<R: Runtime>(app: &AppHandle<R>, window: &DesktopPetOverlayWindowStatePayload) -> Result<(), String> {
    app.emit(PET_OVERLAY_STATE_EVENT, PetWindowStateEvent {
        window,
        availability: serde_json::json!({ "pet": host_availability(app) }),
    }).map_err(|error| error.to_string())
}

struct AppliedDesktopPetOverlayPayload {
    window_state: DesktopPetOverlayWindowStatePayload,
    drag_offset: PersistedPetOverlayDragOffset,
}

pub(crate) fn release_for_menu_bar(app: &AppHandle) {
    let Some(state) = app.try_state::<DesktopPetOverlayState>() else {
        return;
    };
    if let Err(error) = crate::activity_overlay::pointer::set_visible(app, PET_OVERLAY_WINDOW_LABEL, false) {
        log::warn!("Pet pointer release failed: {error}");
    }
    if let Ok(mut guard) = state.0.runtime.lock() {
        guard.last_sync_payload = None;
        guard.window_state = None;
        guard.element_metrics = None;
        guard.active_pointer_id = None;
        guard.momentum_generation = guard.momentum_generation.wrapping_add(1);
        guard.momentum_remaining_ticks = 0;
        guard.drag_monitors = None;
    };
}

fn configure_pet_overlay_native_pointer<R: Runtime>(
    app: &AppHandle<R>,
    enabled: bool,
) -> Result<(), String> {
    use crate::activity_overlay::pointer;
    let result = (|| {
        if enabled {
            let window = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL)
                .ok_or("Pet pointer window unavailable")?;
            pointer::install(app, &window, PET_OVERLAY_NATIVE_MOUSE_EVENT)?;
        }
        pointer::set_visible(app, PET_OVERLAY_WINDOW_LABEL, enabled)
    })();
    if result.is_err() {
        if let Some(window) = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL) {
            if let Err(error) = window.hide() {
                log::warn!("Failed pet host window could not hide: {error}");
            }
        }
        if let Err(error) = pointer::set_visible(app, PET_OVERLAY_WINDOW_LABEL, false) {
            log::warn!("Failed pet pointer resources could not release: {error}");
        }
    }
    let changed_window = app.try_state::<DesktopPetOverlayState>().and_then(|state| {
        let mut state = state.0.runtime.lock().ok()?;
        settle_native_pointer_result(&mut state, enabled, &result).then(|| state.window_state.clone()).flatten()
    });
    if let Some(window) = changed_window {
        if let Err(error) = emit_pet_window_state_broadcast(app, &window) {
            log::warn!("Pet availability publication failed: {error}");
        }
    }
    result
}

fn should_enable_pet_overlay_native_pointer(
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
    pub target_server_id: Option<String>,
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

/// Returns `false` when only `activity` changed on an already-materialized visible pet overlay,
/// allowing content-only syncs to update and emit without OS monitor enumeration or native reframing.
fn pet_sync_requires_reframe(
    guard: &DesktopPetOverlayRuntimeState,
    next: &DesktopPetOverlaySyncPayload,
) -> bool {
    let (Some(previous), Some(window_state)) = (guard.last_sync_payload.as_ref(), guard.window_state.as_ref()) else {
        return true;
    };
    if !next.visible || !next.policy.enabled || !window_state.visible {
        return true;
    }
    previous.visible != next.visible
        || previous.expanded != next.expanded
        || previous.window != next.window
        || previous.native_mouse_tracking_enabled != next.native_mouse_tracking_enabled
        || previous.policy != next.policy
}

#[tauri::command]
pub fn sync_desktop_pet_overlay_state<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    payload: DesktopPetOverlaySyncPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "sync_desktop_pet_overlay_state",
        caller_window.label(),
    )?;

    {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        ensure_drag_offset_loaded(&app, &mut guard);
        if should_skip_unchanged_sync(&guard, &payload) {
            return Ok(());
        }
        if !pet_sync_requires_reframe(&guard, &payload) {
            guard.last_sync_payload = Some(payload.clone());
            if let Some(window_state) = guard.window_state.as_mut() {
                window_state.activity = payload.activity;
                let updated = window_state.clone();
                drop(guard);
                emit_pet_window_state(&app, &updated)?;
                return Ok(());
            }
        }
        guard.last_sync_payload = Some(payload.clone());
        guard.drag_monitors = None;
        if !payload.visible || !payload.policy.enabled {
            guard.momentum_remaining_ticks = 0;
        }
    }
    apply_latest_pet_overlay_state(&app, state.inner())
}

/// Applies the newest recorded state. A window that is still opening applies it when it exists.
fn apply_latest_pet_overlay_state<R: Runtime>(
    app: &AppHandle<R>,
    state: &DesktopPetOverlayState,
) -> Result<(), String> {
    let (payload, drag_offset, element_metrics) = {
        let guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        let Some(payload) = guard.last_sync_payload.clone() else {
            return Ok(());
        };
        (payload, guard.drag_offset.clone(), guard.element_metrics.clone())
    };

    let Some(applied) = apply_desktop_pet_overlay_payload_with_monitor(
        app,
        &payload,
        drag_offset,
        element_metrics.as_ref(),
        None,
    )? else {
        return Ok(());
    };

    let (window_state, should_persist, window_state_changed) = {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        apply_runtime_overlay_payload_result(&mut guard, applied)
    };
    if should_persist {
        schedule_drag_offset_persist(app, state);
    }
    configure_pet_overlay_native_pointer(
        app,
        should_enable_pet_overlay_native_pointer(Some(&payload)),
    )?;

    if window_state_changed {
        emit_pet_window_state(app, &window_state)?;
    }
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
        .runtime
        .lock()
        .map(|guard| guard.window_state.clone())
        .map_err(|_| "DesktopPetOverlayState poisoned".to_string())
}

#[tauri::command]
pub fn desktop_pet_overlay_sync_element_metrics<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    payload: DesktopPetOverlayMeasuredContentMetricsPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_sync_element_metrics",
        caller_window.label(),
    )?;

    {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        ensure_drag_offset_loaded(&app, &mut guard);
        if should_skip_unchanged_element_metrics(&guard, &payload) {
            return Ok(());
        }
        guard.element_metrics = Some(payload);
    }
    apply_latest_pet_overlay_state(&app, state.inner())
}

#[tauri::command]
pub fn desktop_pet_overlay_set_input_locked<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    input: DesktopPetOverlayInputLockedPayload,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_set_input_locked",
        caller_window.label(),
    )?;

    let (native_pointer_enabled, should_persist) = {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        require_visible_enabled_overlay_state(&guard)?;
        if let Some(window_state) = guard.window_state.as_mut() {
            window_state.input_locked = input.locked;
        }
        if let Some(payload) = guard.last_sync_payload.as_mut() {
            payload.policy.input_locked = input.locked;
        }
        let mut should_persist = false;
        if input.locked {
            guard.active_pointer_id = None;
            guard.momentum_generation = guard.momentum_generation.wrapping_add(1);
            guard.drag_monitors = None;
            should_persist = mark_drag_offset_dirty_if_needed(&mut guard);
        }
        (
            should_enable_pet_overlay_native_pointer(guard.last_sync_payload.as_ref()),
            should_persist,
        )
    };
    if should_persist {
        schedule_drag_offset_persist(&app, state.inner());
    }
    if let Some(window) = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL) {
        let _ =
            window.set_ignore_cursor_events(resolve_pet_overlay_ignore_cursor_events(input.locked));
    }
    configure_pet_overlay_native_pointer(&app, native_pointer_enabled)?;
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
        .runtime
        .lock()
        .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
    require_enabled_overlay_interaction(&guard)?;
    guard.active_pointer_id = Some(payload.pointer_id);
    guard.momentum_generation = guard.momentum_generation.wrapping_add(1);
    guard.momentum_remaining_ticks = 0;
    guard.drag_monitors = None;
    Ok(())
}

#[tauri::command]
pub fn desktop_pet_overlay_apply_drag_delta<R: Runtime>(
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

    let (sync_payload, drag_offset, resolved_monitor, element_metrics) = {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        ensure_drag_offset_loaded(&app, &mut guard);
        require_enabled_overlay_interaction(&guard)?;
        require_active_pointer(&guard, &payload.pointer_id)?;
        let current_drag_offset = guard
            .last_sync_payload
            .as_ref()
            .map(|sync_payload| {
                normalize_drag_offset_from_window_state(
                    sync_payload,
                    guard.window_state.as_ref(),
                    guard.drag_offset.clone(),
                )
            })
            .unwrap_or_else(|| guard.drag_offset.clone());
        let sync_for_delta = guard.last_sync_payload.clone();
        let window_for_delta = guard.window_state.clone();
        let (next_offset, resolved_monitor) = sync_for_delta
            .as_ref()
            .map(|sync_payload| {
                resolve_drag_offset_after_window_delta_cached(
                    &app,
                    &mut guard.drag_monitors,
                    sync_payload,
                    window_for_delta.as_ref(),
                    current_drag_offset.clone(),
                    payload.dx,
                    payload.dy,
                )
            })
            .unwrap_or_else(|| {
                (
                    sanitize_drag_offset(PersistedPetOverlayDragOffset {
                        x: current_drag_offset.x + payload.dx,
                        y: current_drag_offset.y + payload.dy,
                        monitor_id: current_drag_offset.monitor_id,
                    }),
                    None,
                )
            });
        guard.drag_offset = next_offset;
        (
            guard.last_sync_payload.clone(),
            guard.drag_offset.clone(),
            resolved_monitor,
            guard.element_metrics.clone(),
        )
    };

    if let Some(payload) = sync_payload {
        let Some(applied) = apply_desktop_pet_overlay_payload_with_monitor(
            &app,
            &payload,
            drag_offset,
            element_metrics.as_ref(),
            resolved_monitor,
        )? else {
            return Ok(());
        };
        let should_persist = {
            let mut guard = state
                .0
                .runtime
                .lock()
                .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
            apply_runtime_overlay_payload_result(&mut guard, applied).1
        };
        if should_persist {
            schedule_drag_offset_persist(&app, state.inner());
        }
    }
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

    let plan = {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        ensure_drag_offset_loaded(&app, &mut guard);
        require_enabled_overlay_interaction(&guard)?;
        require_active_pointer(&guard, &payload.pointer_id)?;
        guard.momentum_generation = guard.momentum_generation.wrapping_add(1);
        let generation = guard.momentum_generation;
        let velocity = cap_velocity(payload.vx, payload.vy);
        let plan = resolve_pet_overlay_momentum_plan(generation, velocity);
        guard.momentum_remaining_ticks = plan.deltas.len();
        plan
    };
    Ok(plan)
}

#[tauri::command]
pub fn desktop_pet_overlay_apply_momentum_delta<R: Runtime>(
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

    apply_pet_overlay_momentum_delta(&app, payload.generation, payload.dx, payload.dy)?;
    Ok(())
}

#[tauri::command]
pub fn desktop_pet_overlay_end_drag_session<R: Runtime>(
    app: AppHandle<R>,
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

    let should_persist = {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        require_enabled_overlay_interaction(&guard)?;
        require_active_pointer(&guard, &payload.pointer_id)?;
        guard.active_pointer_id = None;
        mark_drag_offset_dirty_if_needed(&mut guard)
    };
    if should_persist {
        schedule_drag_offset_persist(&app, state.inner());
    }
    Ok(())
}

#[tauri::command]
pub fn desktop_pet_overlay_reset_position<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DesktopPetOverlayState>,
    caller_window: WebviewWindow<R>,
) -> Result<(), String> {
    validate_pet_overlay_command_caller_for_command(
        "desktop_pet_overlay_reset_position",
        caller_window.label(),
    )?;

    let (payload, element_metrics) = {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        guard.drag_offset = PersistedPetOverlayDragOffset::default();
        guard.drag_offset_loaded = true;
        guard.persisted_drag_offset = Some(PersistedPetOverlayDragOffset::default());
        guard.written_revision = guard.persisted_revision;
        guard.momentum_remaining_ticks = 0;
        guard.drag_monitors = None;
        (
            guard.last_sync_payload.clone(),
            guard.element_metrics.clone(),
        )
    };
    if let Ok(path) = resolve_pet_overlay_drag_offset_path(&app) {
        let _io_guard = state
            .0
            .persist_io
            .lock()
            .map_err(|_| "DesktopPetOverlayState persist lock poisoned".to_string())?;
        clear_persisted_drag_offset_path(&path).map_err(|error| error.to_string())?;
    }

    if let Some(payload) = payload {
        let Some(applied) = apply_desktop_pet_overlay_payload_with_monitor(
            &app,
            &payload,
            PersistedPetOverlayDragOffset::default(),
            element_metrics.as_ref(),
            None,
        )? else {
            return Ok(());
        };
        let should_persist = {
            let mut guard = state
                .0
                .runtime
                .lock()
                .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
            apply_runtime_overlay_payload_result(&mut guard, applied).1
        };
        if should_persist {
            schedule_drag_offset_persist(&app, state.inner());
        }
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
        .runtime
        .lock()
        .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
    require_visible_enabled_overlay_state(&guard)?;
    drop(guard);
    app.emit_to(
        PET_OVERLAY_WINDOW_LABEL,
        PET_OVERLAY_INTERACTION_RESULT_EVENT,
        payload,
    )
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

    let loaded = sanitize_drag_offset(read_persisted_drag_offset(
        resolve_pet_overlay_drag_offset_path(app).ok().as_deref(),
    ));
    state.drag_offset = loaded.clone();
    state.persisted_drag_offset = Some(loaded);
    state.drag_offset_loaded = true;
}

/// Marks the drag offset for background persistence only when it actually changed and no
/// interactive pointer drag is currently in flight (moves live, writes once on commit).
fn mark_drag_offset_dirty_if_needed(state: &mut DesktopPetOverlayRuntimeState) -> bool {
    if state.active_pointer_id.is_some() || state.momentum_remaining_ticks > 0 {
        return false;
    }
    if state.persisted_drag_offset.as_ref() == Some(&state.drag_offset) {
        return false;
    }
    state.persisted_drag_offset = Some(state.drag_offset.clone());
    state.persisted_revision = state.persisted_revision.wrapping_add(1);
    true
}

fn flush_drag_offset_with(
    state: &DesktopPetOverlayState,
    mut write: impl FnMut(PersistedPetOverlayDragOffset),
) {
    let Ok(_io_guard) = state.0.persist_io.lock() else {
        return;
    };
    loop {
        let pending = {
            let Ok(runtime) = state.0.runtime.lock() else {
                return;
            };
            if runtime.written_revision == runtime.persisted_revision {
                return;
            }
            (runtime.drag_offset.clone(), runtime.persisted_revision)
        };
        let (snapshot, revision) = pending;
        write(snapshot);
        let Ok(mut runtime) = state.0.runtime.lock() else {
            return;
        };
        runtime.written_revision = runtime.written_revision.max(revision);
        if runtime.written_revision == runtime.persisted_revision {
            return;
        }
    }
}

fn drain_drag_offset_persist_with(
    state: &DesktopPetOverlayState,
    mut write: impl FnMut(PersistedPetOverlayDragOffset),
) {
    loop {
        flush_drag_offset_with(state, &mut write);
        state.0.persist_flush_running.store(false, Ordering::Release);
        let still_dirty = state
            .0
            .runtime
            .lock()
            .map(|runtime| runtime.written_revision != runtime.persisted_revision)
            .unwrap_or(false);
        if !still_dirty
            || state
                .0
                .persist_flush_running
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
        {
            return;
        }
    }
}

fn schedule_drag_offset_persist<R: Runtime>(app: &AppHandle<R>, state: &DesktopPetOverlayState) {
    let Ok(path) = resolve_pet_overlay_drag_offset_path(app) else {
        return;
    };
    if state
        .0
        .persist_flush_running
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let state = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        drain_drag_offset_persist_with(&state, |offset| {
            persist_drag_offset_to_path(&path, offset);
        });
    });
}

fn apply_runtime_overlay_payload_result(
    state: &mut DesktopPetOverlayRuntimeState,
    applied: AppliedDesktopPetOverlayPayload,
) -> (DesktopPetOverlayWindowStatePayload, bool, bool) {
    state.drag_offset = applied.drag_offset;
    let should_persist = mark_drag_offset_dirty_if_needed(state);
    let window_state_changed = state.window_state.as_ref() != Some(&applied.window_state);
    if window_state_changed {
        state.window_state = Some(applied.window_state.clone());
    }
    (applied.window_state, should_persist, window_state_changed)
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

fn resolve_drag_offset_and_monitor_for_monitors(
    monitors: &[DesktopPetOverlayMonitorRect],
    payload: &DesktopPetOverlaySyncPayload,
    window_state: Option<&DesktopPetOverlayWindowStatePayload>,
    dx: f64,
    dy: f64,
) -> Option<(PersistedPetOverlayDragOffset, DesktopPetOverlayMonitorRect)> {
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

    Some((
        sanitize_drag_offset(PersistedPetOverlayDragOffset {
            x: offset.x,
            y: offset.y,
            monitor_id: Some(target_monitor.id.clone()),
        }),
        target_monitor.clone(),
    ))
}

#[cfg(test)]
fn resolve_drag_offset_after_window_delta_for_monitors(
    monitors: &[DesktopPetOverlayMonitorRect],
    payload: &DesktopPetOverlaySyncPayload,
    window_state: Option<&DesktopPetOverlayWindowStatePayload>,
    dx: f64,
    dy: f64,
) -> Option<PersistedPetOverlayDragOffset> {
    resolve_drag_offset_and_monitor_for_monitors(monitors, payload, window_state, dx, dy)
        .map(|(offset, _)| offset)
}

fn resolve_drag_offset_with_cached_monitors(
    cached_monitors: &mut Option<Vec<DesktopPetOverlayMonitorRect>>,
    enumerate_monitors: impl FnOnce() -> Option<Vec<DesktopPetOverlayMonitorRect>>,
    payload: &DesktopPetOverlaySyncPayload,
    window_state: Option<&DesktopPetOverlayWindowStatePayload>,
    current_drag_offset: PersistedPetOverlayDragOffset,
    dx: f64,
    dy: f64,
) -> (
    PersistedPetOverlayDragOffset,
    Option<DesktopPetOverlayMonitorRect>,
) {
    if cached_monitors.is_none() {
        *cached_monitors = enumerate_monitors();
    }
    cached_monitors
        .as_deref()
        .and_then(|monitors| {
            resolve_drag_offset_and_monitor_for_monitors(monitors, payload, window_state, dx, dy)
        })
        .map(|(offset, monitor)| (offset, Some(monitor)))
        .unwrap_or_else(|| {
            (
                sanitize_drag_offset(PersistedPetOverlayDragOffset {
                    x: current_drag_offset.x + dx,
                    y: current_drag_offset.y + dy,
                    monitor_id: current_drag_offset.monitor_id,
                }),
                None,
            )
        })
}

fn resolve_drag_offset_after_window_delta_cached<R: Runtime>(
    app: &AppHandle<R>,
    cached_monitors: &mut Option<Vec<DesktopPetOverlayMonitorRect>>,
    payload: &DesktopPetOverlaySyncPayload,
    window_state: Option<&DesktopPetOverlayWindowStatePayload>,
    current_drag_offset: PersistedPetOverlayDragOffset,
    dx: f64,
    dy: f64,
) -> (
    PersistedPetOverlayDragOffset,
    Option<DesktopPetOverlayMonitorRect>,
) {
    resolve_drag_offset_with_cached_monitors(
        cached_monitors,
        || {
            let window = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL)?;
            Some(resolve_pet_overlay_available_monitor_rects(app, &window))
        },
        payload,
        window_state,
        current_drag_offset,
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
        | "desktop_pet_overlay_pointer_enter"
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
) -> Result<(), String> {
    let payload = require_visible_enabled_overlay_state(state)?;
    if payload.policy.input_locked {
        return Err("Desktop pet overlay drag interaction is locked".to_string());
    }
    Ok(())
}

fn require_visible_enabled_overlay_state(
    state: &DesktopPetOverlayRuntimeState,
) -> Result<&DesktopPetOverlaySyncPayload, String> {
    match state.last_sync_payload.as_ref() {
        Some(payload) if payload.visible && payload.policy.enabled => Ok(payload),
        _ => Err("Desktop pet overlay is disabled".to_string()),
    }
}

#[cfg(test)]
fn apply_desktop_pet_overlay_payload<R: Runtime>(
    app: &AppHandle<R>,
    payload: &DesktopPetOverlaySyncPayload,
    drag_offset: PersistedPetOverlayDragOffset,
    element_metrics: Option<&DesktopPetOverlayMeasuredContentMetricsPayload>,
) -> Result<Option<AppliedDesktopPetOverlayPayload>, String> {
    apply_desktop_pet_overlay_payload_with_monitor(app, payload, drag_offset, element_metrics, None)
}

/// `None` while the overlay window is still opening: nothing was applied yet.
fn apply_desktop_pet_overlay_payload_with_monitor<R: Runtime>(
    app: &AppHandle<R>,
    payload: &DesktopPetOverlaySyncPayload,
    drag_offset: PersistedPetOverlayDragOffset,
    element_metrics: Option<&DesktopPetOverlayMeasuredContentMetricsPayload>,
    resolved_monitor: Option<DesktopPetOverlayMonitorRect>,
) -> Result<Option<AppliedDesktopPetOverlayPayload>, String> {
    let window_size = sanitize_pet_overlay_window_size(payload.window.clone());
    if !payload.visible || !payload.policy.enabled {
        if let Some(window) = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL) {
            match resolve_inactive_pet_overlay_window_action(payload.policy.enabled) {
                InactivePetOverlayWindowAction::Park => {
                    park_pet_overlay_window_offscreen(app, &window)?;
                }
                // Release the pointer monitors first; the Destroyed handler drops their adapter.
                // The next enabled payload recreates the window through `ensure_pet_overlay_window`.
                InactivePetOverlayWindowAction::Close => {
                    crate::activity_overlay::pointer::set_visible(
                        app, PET_OVERLAY_WINDOW_LABEL, false,
                    )?;
                    window.destroy().map_err(|error| error.to_string())?;
                }
            }
        }
        return Ok(Some(AppliedDesktopPetOverlayPayload {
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
        }));
    }

    let Some(window) = ensure_pet_overlay_window(app, payload.policy.always_on_top)? else {
        return Ok(None);
    };
    let target_monitor = resolved_monitor.unwrap_or_else(|| {
        resolve_pet_overlay_monitor_rect_with_id(app, &window, drag_offset.monitor_id.as_deref())
    });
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
        &window,
        position,
        effective_window_size.width,
        effective_window_size.height,
        target_monitor.scale,
    )?;
    let _ = window.set_always_on_top(payload.policy.always_on_top);
    let _ = window.set_ignore_cursor_events(resolve_pet_overlay_ignore_cursor_events(
        payload.policy.input_locked,
    ));
    show_pet_overlay_window_if_hidden(&window)?;

    Ok(Some(AppliedDesktopPetOverlayPayload {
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
    }))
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

fn apply_pet_overlay_momentum_delta<R: Runtime>(
    app: &AppHandle<R>,
    generation: u64,
    dx: f64,
    dy: f64,
) -> Result<bool, String> {
    let state = app.state::<DesktopPetOverlayState>();
    let (payload, drag_offset, resolved_monitor, element_metrics) = {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        if guard.momentum_generation != generation {
            return Ok(false);
        }
        ensure_drag_offset_loaded(app, &mut guard);
        if require_enabled_overlay_interaction(&guard).is_err() {
            return Ok(false);
        }
        let current_drag_offset = guard
            .last_sync_payload
            .as_ref()
            .map(|sync_payload| {
                normalize_drag_offset_from_window_state(
                    sync_payload,
                    guard.window_state.as_ref(),
                    guard.drag_offset.clone(),
                )
            })
            .unwrap_or_else(|| guard.drag_offset.clone());
        let sync_for_delta = guard.last_sync_payload.clone();
        let window_for_delta = guard.window_state.clone();
        let (next_offset, resolved_monitor) = sync_for_delta
            .as_ref()
            .map(|sync_payload| {
                resolve_drag_offset_after_window_delta_cached(
                    app,
                    &mut guard.drag_monitors,
                    sync_payload,
                    window_for_delta.as_ref(),
                    current_drag_offset.clone(),
                    dx,
                    dy,
                )
            })
            .unwrap_or_else(|| {
                (
                    sanitize_drag_offset(PersistedPetOverlayDragOffset {
                        x: current_drag_offset.x + dx,
                        y: current_drag_offset.y + dy,
                        monitor_id: current_drag_offset.monitor_id,
                    }),
                    None,
                )
            });
        guard.drag_offset = next_offset;
        guard.momentum_remaining_ticks = guard.momentum_remaining_ticks.saturating_sub(1);
        (
            guard.last_sync_payload.clone(),
            guard.drag_offset.clone(),
            resolved_monitor,
            guard.element_metrics.clone(),
        )
    };
    let Some(payload) = payload else {
        return Ok(false);
    };
    let Some(applied) = apply_desktop_pet_overlay_payload_with_monitor(
        app,
        &payload,
        drag_offset,
        element_metrics.as_ref(),
        resolved_monitor,
    )? else {
        return Ok(false);
    };
    let (window_state, should_persist, window_state_changed) = {
        let mut guard = state
            .0
            .runtime
            .lock()
            .map_err(|_| "DesktopPetOverlayState poisoned".to_string())?;
        apply_runtime_overlay_payload_result(&mut guard, applied)
    };
    if should_persist {
        schedule_drag_offset_persist(app, state.inner());
    }
    if window_state_changed {
        let _ = emit_pet_window_state(app, &window_state);
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::{fs, path::PathBuf};

    #[test]
    fn pointer_failure_survives_source_cleanup_until_native_tracking_recovers() {
        let mut state = DesktopPetOverlayRuntimeState::default();
        state.window_state = Some(DesktopPetOverlayWindowStatePayload {
            visible: true,
            input_locked: false,
            monitor_id: None,
            logical_position: LogicalPointPayload { x: 0.0, y: 0.0 },
            logical_size: DesktopPetOverlaySizePayload { width: 100.0, height: 100.0 },
            scale_factor: 1.0,
            last_placement_recovery_code: None,
            placement_diagnostics: None,
            activity: None,
            layout: None,
        });
        settle_native_pointer_result(&mut state, true, &Err("tracking_area_unavailable".into()));
        assert_eq!(state.host_failure.as_deref(), Some("tracking_area_unavailable"));
        assert!(!state.window_state.as_ref().unwrap().visible,
            "failed native resources publish the hidden pet state without needing JS cleanup");
        settle_native_pointer_result(&mut state, false, &Ok(()));
        assert_eq!(state.host_failure.as_deref(), Some("tracking_area_unavailable"),
            "hiding the source after failure cannot readmit it as available");
        settle_native_pointer_result(&mut state, true, &Ok(()));
        assert_eq!(state.host_failure, None);
    }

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

    fn pet_app() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .manage(DesktopPetOverlayState::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap()
    }

    #[cfg(not(target_os = "macos"))]
    fn opened_window_state(app: &tauri::App<tauri::test::MockRuntime>) -> DesktopPetOverlayWindowStatePayload {
        let started = std::time::Instant::now();
        loop {
            if let Some(state) = app.state::<DesktopPetOverlayState>().0.runtime.lock().unwrap().window_state.clone() {
                return state;
            }
            assert!(started.elapsed() < std::time::Duration::from_secs(30), "the opened window applied no state");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    #[test]
    fn repeated_disabled_payloads_do_not_create_a_pet_window() {
        let app = pet_app();
        let mut payload = sync_payload_with_input_lock(false);
        payload.policy.enabled = false;
        // A renderer can still report visible during the disable transition.
        for _ in 0..2 {
            let applied = apply_desktop_pet_overlay_payload(
                app.handle(),
                &payload,
                PersistedPetOverlayDragOffset::default(),
                None,
            ).unwrap().unwrap();
            assert!(!applied.window_state.visible);
            assert!(app.get_webview_window(PET_OVERLAY_WINDOW_LABEL).is_none());
            configure_pet_overlay_native_pointer(app.handle(), false).unwrap();
        }
        // MockRuntime cannot deliver Destroyed, but the next payload must be able to
        // create from the absent-window state that native destruction leaves behind.
        #[cfg(not(target_os = "macos"))]
        {
            payload.policy.enabled = true;
            let state = app.state::<DesktopPetOverlayState>();
            state.0.runtime.lock().unwrap().last_sync_payload = Some(payload);
            apply_latest_pet_overlay_state(app.handle(), state.inner()).unwrap();
            assert!(opened_window_state(&app).visible);
            assert!(app.get_webview_window(PET_OVERLAY_WINDOW_LABEL).is_some());
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn a_hide_sent_while_the_pet_window_opens_wins_and_keeps_the_window() {
        let app = pet_app();
        let state = app.state::<DesktopPetOverlayState>();
        let mut payload = sync_payload_with_input_lock(false);
        payload.visible = false;
        {
            // Holding the state keeps the opened window waiting until the hide is recorded.
            let mut guard = state.0.runtime.lock().unwrap();
            assert!(ensure_pet_overlay_window(app.handle(), true).unwrap().is_none());
            guard.last_sync_payload = Some(payload);
        }
        assert!(!opened_window_state(&app).visible);
        assert!(app.get_webview_window(PET_OVERLAY_WINDOW_LABEL).is_some());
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
        assert!(validate_pet_overlay_command_caller_for_command("desktop_pet_overlay_pointer_enter", PET_OVERLAY_WINDOW_LABEL).is_ok());
        assert!(validate_pet_overlay_command_caller_for_command("desktop_pet_overlay_pointer_enter", MAIN_WINDOW_LABEL).is_err());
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
        let default_windows = default_capability["windows"].as_array().unwrap();
        assert!(default_windows.contains(&json!("main")));
        assert!(!default_windows.contains(&json!("pet_overlay")));
        assert!(!default_windows.contains(&json!("activity_overlay")));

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
            "allow-desktop-finish-shutdown",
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
            "allow-desktop-finish-shutdown",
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
            "allow-desktop-finish-shutdown",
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
        assert_eq!(require_enabled_overlay_interaction(&runtime_state), Ok(()));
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
                scale: 1.0,
                rect: Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 800.0,
                    height: 600.0,
                },
            },
            DesktopPetOverlayMonitorRect {
                id: "right".to_string(),
                scale: 1.0,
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
        assert_eq!(require_enabled_overlay_interaction(&runtime_state), Ok(()));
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
    fn unchanged_syncs_and_active_drag_frames_skip_disk_writes_and_flush_once_without_holding_runtime_lock() {
        let state = DesktopPetOverlayState::default();
        {
            let mut runtime = state.0.runtime.lock().unwrap();
            runtime.drag_offset = PersistedPetOverlayDragOffset {
                x: 10.0,
                y: 20.0,
                monitor_id: Some("display-1".to_string()),
            };
            runtime.persisted_drag_offset = Some(runtime.drag_offset.clone());
            runtime.drag_offset_loaded = true;
        }

        // 50 unchanged activity syncs must never schedule a disk write.
        for _ in 0..50 {
            let mut runtime = state.0.runtime.lock().unwrap();
            assert!(!mark_drag_offset_dirty_if_needed(&mut runtime));
        }

        // 120 active drag frames keep offsets in memory without writing mid-drag.
        {
            let mut runtime = state.0.runtime.lock().unwrap();
            runtime.active_pointer_id = Some("ptr-1".to_string());
            for step in 1..=120 {
                runtime.drag_offset.x = 10.0 + step as f64;
                assert!(!mark_drag_offset_dirty_if_needed(&mut runtime));
            }
            // Releasing the drag commits one dirty revision.
            runtime.active_pointer_id = None;
            assert!(mark_drag_offset_dirty_if_needed(&mut runtime));
        }

        // Flushing must NOT hold `runtime` mutex during disk write.
        let mut writes = Vec::new();
        drain_drag_offset_persist_with(&state, |offset| {
            let lock_attempt = state.0.runtime.try_lock();
            assert!(
                lock_attempt.is_ok(),
                "pet overlay runtime mutex must not be held during drag-offset disk write",
            );
            drop(lock_attempt);
            writes.push(offset);
        });
        assert_eq!(writes.len(), 1);
        assert_eq!(writes[0].x, 130.0);
    }

    #[test]
    fn unchanged_sync_and_metrics_short_circuit_and_drag_caches_monitors() {
        let payload = DesktopPetOverlaySyncPayload {
            visible: true,
            expanded: false,
            window: DesktopPetOverlaySizePayload { width: 120.0, height: 120.0 },
            native_mouse_tracking_enabled: false,
            activity: None,
            policy: DesktopPetOverlayPolicyPayload {
                enabled: true,
                always_on_top: true,
                anchor: placement::DesktopPetOverlayAnchor::BottomRight,
                input_locked: false,
            },
        };
        let window_state = DesktopPetOverlayWindowStatePayload {
            visible: true,
            input_locked: false,
            monitor_id: Some("display-1".into()),
            logical_position: LogicalPointPayload { x: 1000.0, y: 700.0 },
            logical_size: DesktopPetOverlaySizePayload { width: 120.0, height: 120.0 },
            scale_factor: 2.0,
            last_placement_recovery_code: None,
            placement_diagnostics: None,
            activity: None,
            layout: None,
        };
        let mut runtime = DesktopPetOverlayRuntimeState::default();
        assert!(!should_skip_unchanged_sync(&runtime, &payload));
        runtime.last_sync_payload = Some(payload.clone());
        assert!(!should_skip_unchanged_sync(&runtime, &payload), "must not skip before initial window_state exists");
        let (_, _, first_changed) = apply_runtime_overlay_payload_result(
            &mut runtime,
            AppliedDesktopPetOverlayPayload {
                window_state: window_state.clone(),
                drag_offset: PersistedPetOverlayDragOffset::default(),
            },
        );
        assert!(first_changed);
        assert!(should_skip_unchanged_sync(&runtime, &payload));
        let (_, _, second_changed) = apply_runtime_overlay_payload_result(
            &mut runtime,
            AppliedDesktopPetOverlayPayload {
                window_state: window_state.clone(),
                drag_offset: PersistedPetOverlayDragOffset::default(),
            },
        );
        assert!(!second_changed);
        runtime.host_failure = Some("pointer_unavailable".into());
        assert!(!should_skip_unchanged_sync(&runtime, &payload));
        runtime.host_failure = None;

        let mut enumerations = 0usize;
        let monitor = DesktopPetOverlayMonitorRect {
            id: "display-1".into(),
            rect: Rect { x: 0.0, y: 0.0, width: 1440.0, height: 900.0 },
            scale: 2.0,
        };
        let mut cached = None;
        let mut offset = PersistedPetOverlayDragOffset::default();
        for _ in 0..120 {
            let (next_offset, resolved) = resolve_drag_offset_with_cached_monitors(
                &mut cached,
                || {
                    enumerations += 1;
                    Some(vec![monitor.clone()])
                },
                &payload,
                Some(&window_state),
                offset,
                1.0,
                -1.0,
            );
            offset = next_offset;
            assert_eq!(resolved.as_ref().map(|m| m.id.as_str()), Some("display-1"));
        }
        assert_eq!(enumerations, 1, "120 drag frames must enumerate OS monitors once, not 120 times");
    }

    #[test]
    fn momentum_glide_persists_once_on_final_tick_and_content_only_sync_skips_reframe() {
        let mut rt = DesktopPetOverlayRuntimeState::default();
        rt.drag_offset_loaded = true;
        rt.persisted_drag_offset = Some(PersistedPetOverlayDragOffset::default());
        rt.momentum_remaining_ticks = 56;
        let mut persist_triggers = 0usize;
        for tick in 1..=56 {
            rt.drag_offset = PersistedPetOverlayDragOffset {
                x: tick as f64 * 2.0,
                y: tick as f64,
                monitor_id: Some("m1".into()),
            };
            rt.momentum_remaining_ticks = rt.momentum_remaining_ticks.saturating_sub(1);
            if mark_drag_offset_dirty_if_needed(&mut rt) {
                persist_triggers += 1;
            }
        }
        assert_eq!(persist_triggers, 1, "56 momentum ticks must persist exactly once on final tick");

        let mut base = sync_payload_with_input_lock(false);
        base.activity = Some(json!({"state": "idle"}));
        rt.last_sync_payload = Some(base.clone());
        rt.window_state = Some(DesktopPetOverlayWindowStatePayload {
            visible: true,
            input_locked: false,
            monitor_id: Some("m1".into()),
            logical_position: LogicalPointPayload { x: 10.0, y: 10.0 },
            logical_size: base.window.clone(),
            scale_factor: 1.0,
            last_placement_recovery_code: None,
            placement_diagnostics: None,
            activity: base.activity.clone(),
            layout: None,
        });
        let mut activity_only = base.clone();
        activity_only.activity = Some(json!({"state": "working", "count": 3}));
        assert!(!pet_sync_requires_reframe(&rt, &activity_only));

        let mut expanded_change = base.clone();
        expanded_change.expanded = true;
        assert!(pet_sync_requires_reframe(&rt, &expanded_change));
    }

}
