use super::platform::{
    child_embedding_supported_for, native_devtools_supported, resolve_desktop_browser_strategy,
    resolve_desktop_browser_strategy_for_runtime, DesktopBrowserRuntimeSupport,
};
use super::types::{
    DesktopBrowserAvailability, DesktopBrowserBoundsPayload, DesktopBrowserBoundsRect,
    DesktopBrowserCaptureErrorCode,
    DesktopBrowserCaptureRecordingFrameRequest, DesktopBrowserCaptureSnapshotRequest,
    DesktopBrowserCapturedSnapshot, DesktopBrowserDisabledReason,
    DesktopBrowserDispatchNavigationRequest, DesktopBrowserEvalScriptRequest,
    DesktopBrowserNavigationDispatchKind, DesktopBrowserOpenViewRequest, DesktopBrowserPlatform,
    DesktopBrowserPrimitive, DesktopBrowserProducer, DesktopBrowserRenderEngine,
    DesktopBrowserSupport, DesktopBrowserViewCommandRequest, DesktopBrowserViewLoadingState,
};
use super::{
    write_recording_frame_file, DesktopBrowserPageLoadEvent, DesktopBrowserState,
    DesktopBrowserWebViewHandle, DesktopBrowserWebViewHost,
};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};

const DESKTOP_BROWSER_COMMANDS: &[&str] = &[
    "desktop_browser_get_availability",
    "desktop_browser_apply_login_cookies",
    "desktop_browser_get_native_passkey_availability",
    "desktop_browser_open_view",
    "desktop_browser_navigate",
    "desktop_browser_set_bounds",
    "desktop_browser_set_pointer_passthrough",
    "desktop_browser_close_view",
    "desktop_browser_open_devtools",
    "desktop_browser_get_page_info",
    "desktop_browser_capture_snapshot",
    "desktop_browser_capture_recording_frame",
    "desktop_browser_drain_diagnostics",
    "desktop_browser_eval_script",
    "desktop_browser_dispatch_navigation",
];

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn repo_root() -> PathBuf {
    manifest_dir()
        .ancestors()
        .nth(3)
        .expect("src-tauri should live under apps/ui")
        .to_path_buf()
}

fn read_capability_file(name: &str) -> Value {
    let path = manifest_dir().join("capabilities").join(name);
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("failed to read {}: {error}", path.display()));
    serde_json::from_str(&raw)
        .unwrap_or_else(|error| panic!("failed to parse {}: {error}", path.display()))
}

fn read_manifest_file(relative_path: &str) -> String {
    let path = manifest_dir().join(relative_path);
    fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("failed to read {}: {error}", path.display()))
}

fn repo_path_is_ignored(relative_path: &str) -> bool {
    let status = Command::new("git")
        .arg("-C")
        .arg(repo_root())
        .arg("check-ignore")
        .arg("--quiet")
        .arg(relative_path)
        .status()
        .expect("git check-ignore should run");

    status.success()
}

fn open_request(view_id: &str, profile_id: &str, url: &str) -> DesktopBrowserOpenViewRequest {
    DesktopBrowserOpenViewRequest {
        browser_session_id: "browser_session_1".to_string(),
        view_id: view_id.to_string(),
        profile_id: profile_id.to_string(),
        url: url.to_string(),
        local_preview: false,
        diagnostics_init_script: None,
    }
}

fn open_request_with_diagnostics(
    view_id: &str,
    profile_id: &str,
    url: &str,
    diagnostics_init_script: &str,
) -> DesktopBrowserOpenViewRequest {
    DesktopBrowserOpenViewRequest {
        diagnostics_init_script: Some(diagnostics_init_script.to_string()),
        ..open_request(view_id, profile_id, url)
    }
}

fn view_request(view_id: &str) -> DesktopBrowserViewCommandRequest {
    DesktopBrowserViewCommandRequest {
        browser_session_id: "browser_session_1".to_string(),
        view_id: view_id.to_string(),
        url: None,
    }
}

fn eval_request(view_id: &str, script: &str) -> DesktopBrowserEvalScriptRequest {
    DesktopBrowserEvalScriptRequest {
        browser_session_id: "browser_session_1".to_string(),
        view_id: view_id.to_string(),
        script: script.to_string(),
    }
}

fn dispatch_navigation_request(
    view_id: &str,
    kind: DesktopBrowserNavigationDispatchKind,
) -> DesktopBrowserDispatchNavigationRequest {
    DesktopBrowserDispatchNavigationRequest {
        browser_session_id: "browser_session_1".to_string(),
        view_id: view_id.to_string(),
        kind,
    }
}

fn capture_request(
    view_id: &str,
    navigation_generation: u64,
) -> DesktopBrowserCaptureSnapshotRequest {
    DesktopBrowserCaptureSnapshotRequest {
        browser_session_id: "browser_session_1".to_string(),
        view_id: view_id.to_string(),
        navigation_generation,
        capture_request_id: "capture_request_1".to_string(),
    }
}

fn recording_frame_request(
    view_id: &str,
    navigation_generation: u64,
    output_path: &str,
) -> DesktopBrowserCaptureRecordingFrameRequest {
    DesktopBrowserCaptureRecordingFrameRequest {
        browser_session_id: "browser_session_1".to_string(),
        view_id: view_id.to_string(),
        navigation_generation,
        capture_request_id: "capture_request_1".to_string(),
        output_path: output_path.to_string(),
    }
}

#[cfg(target_os = "macos")]
fn read_png_dimensions(bytes: &[u8]) -> (u32, u32) {
    assert!(
        bytes.len() >= 24,
        "PNG fixture should include IHDR dimensions"
    );
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    let width = u32::from_be_bytes(bytes[16..20].try_into().expect("PNG width bytes"));
    let height = u32::from_be_bytes(bytes[20..24].try_into().expect("PNG height bytes"));
    (width, height)
}

fn navigate_request(view_id: &str, url: &str) -> DesktopBrowserViewCommandRequest {
    DesktopBrowserViewCommandRequest {
        url: Some(url.to_string()),
        ..view_request(view_id)
    }
}

fn bounds_request(view_id: &str, visible: bool) -> DesktopBrowserBoundsPayload {
    DesktopBrowserBoundsPayload {
        browser_session_id: "browser_session_1".to_string(),
        view_id: view_id.to_string(),
        visible,
        rect: DesktopBrowserBoundsRect {
            x: 12.0,
            y: 24.0,
            width: 320.0,
            height: 180.0,
            scale_factor: 2.0,
        },
    }
}

fn passthrough_request(
    view_id: &str,
    ignore: bool,
) -> super::DesktopBrowserPointerPassthroughPayload {
    super::DesktopBrowserPointerPassthroughPayload {
        browser_session_id: "browser_session_1".to_string(),
        view_id: view_id.to_string(),
        ignore,
    }
}

fn available_test_availability() -> DesktopBrowserAvailability {
    DesktopBrowserAvailability::available(
        DesktopBrowserPlatform::Windows,
        DesktopBrowserPrimitive::WindowsHwndWebView2,
        DesktopBrowserSupport {
            navigation: true,
            page_info_diagnostics: true,
            ..DesktopBrowserSupport::default()
        },
    )
}

fn assert_native_child_view_available(
    availability: &DesktopBrowserAvailability,
    platform: DesktopBrowserPlatform,
    primitive: DesktopBrowserPrimitive,
    capture_supported: bool,
) {
    assert_eq!(availability.platform, platform);
    assert_eq!(availability.primitive, primitive);
    assert!(availability.available);
    assert_eq!(
        availability.render_engine,
        DesktopBrowserRenderEngine::DesktopWebView
    );
    assert_eq!(
        availability.producer,
        DesktopBrowserProducer::TauriWryNativeChildView
    );
    assert!(!availability.privileged_ipc);
    assert!(availability.supports.navigation);
    assert_eq!(
        availability.supports.native_devtools,
        native_devtools_supported()
    );
    assert!(availability.supports.go_back_forward);
    assert!(availability.supports.reload);
    assert!(availability.supports.stop);
    assert!(availability.supports.page_info_diagnostics);
    assert_eq!(availability.supports.capture, capture_supported);
    assert!(!availability.supports.recording);
    assert!(availability.supports.automation);
    assert!(availability.disabled_reasons.is_empty());
}

#[derive(Clone, Debug, PartialEq)]
enum FakeWebViewEvent {
    Cookie { view_id: String, cookie: serde_json::Value },
    Created {
        view_id: String,
        profile_dir: PathBuf,
        url: String,
    },
    Navigated {
        view_id: String,
        url: String,
    },
    Bounds {
        view_id: String,
        rect: DesktopBrowserBoundsRect,
        visible: bool,
    },
    PointerPassthrough {
        view_id: String,
        ignore: bool,
    },
    Devtools {
        view_id: String,
    },
    Captured {
        view_id: String,
    },
    EvalScript {
        view_id: String,
        script: String,
    },
    Dropped {
        view_id: String,
    },
}

#[derive(Clone, Debug)]
struct FakeWebViewLog {
    events: Arc<Mutex<Vec<FakeWebViewEvent>>>,
}

impl FakeWebViewLog {
    fn new() -> Self {
        Self {
            events: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn push(&self, event: FakeWebViewEvent) {
        self.events
            .lock()
            .expect("fake log lock poisoned")
            .push(event);
    }

    fn events(&self) -> Vec<FakeWebViewEvent> {
        self.events.lock().expect("fake log lock poisoned").clone()
    }
}

#[derive(Clone)]
struct FakeWebViewHost {
    window_label: String,
    history_error: Arc<Mutex<Option<String>>>,
    current_url_override: Arc<Mutex<Option<String>>>,
    log: FakeWebViewLog,
    devtools_supported: bool,
    capture_result: Arc<Mutex<Result<DesktopBrowserCapturedSnapshot, String>>>,
    on_capture: Option<Arc<dyn Fn() + Send + Sync>>,
    deferred_capture: Option<Arc<Mutex<Option<super::NativeSnapshotCompletion>>>>,
    cookie_completion: Arc<Mutex<Option<super::login_cookies::CookieCompletion>>>,
    privacy_result: Arc<Mutex<String>>,
    on_privacy_probe: Option<Arc<dyn Fn() + Send + Sync>>,
    deferred_privacy: Option<Arc<Mutex<Option<super::NativeScriptCompletion>>>>,
    page_info_by_view_id: Arc<Mutex<HashMap<String, super::DesktopBrowserPageInfoSink>>>,
    diagnostics_by_view_id: Arc<Mutex<HashMap<String, super::DesktopBrowserDiagnosticsSink>>>,
    /// Last script each view received via `eval_script`, recorded by the fake handle so an eval
    /// test can assert the exact JS that reached the webview.
    last_script_by_view_id: Arc<Mutex<HashMap<String, String>>>,
}

impl FakeWebViewHost {
    fn new(devtools_supported: bool) -> Self {
        Self {
            window_label: "main".to_string(),
            history_error: Arc::new(Mutex::new(None)),
            current_url_override: Arc::new(Mutex::new(None)),
            log: FakeWebViewLog::new(),
            devtools_supported,
            capture_result: Arc::new(Mutex::new(Ok(DesktopBrowserCapturedSnapshot {
                browser_session_id: "native_placeholder".to_string(),
                view_id: "native_placeholder".to_string(),
                navigation_generation: 999,
                capture_request_id: "native_placeholder".to_string(),
                captured_at_ms: 123_456,
                mime_type: "image/png".to_string(),
                width: 4,
                height: 3,
                scale_factor: 2.0,
                size_bytes: 4,
                bytes: vec![1, 2, 3, 4],
            }))),
            on_capture: None,
            deferred_capture: None,
            cookie_completion: Arc::new(Mutex::new(None)),
            privacy_result: Arc::new(Mutex::new("false".to_string())),
            on_privacy_probe: None,
            deferred_privacy: None,
            page_info_by_view_id: Arc::new(Mutex::new(HashMap::new())),
            diagnostics_by_view_id: Arc::new(Mutex::new(HashMap::new())),
            last_script_by_view_id: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn last_script(&self, view_id: &str) -> Option<String> {
        self.last_script_by_view_id
            .lock()
            .expect("fake eval-script lock poisoned")
            .get(view_id)
            .cloned()
    }

    /// Mirror the Wry IPC handler: drive the captured diagnostics sink for a view the same way a
    /// page's `window.ipc.postMessage(string)` would, so the buffering + drain path is exercised
    /// end-to-end without a real WebView.
    fn simulate_diagnostics_post(&self, view_id: &str, message: &str) {
        let sink = self
            .diagnostics_by_view_id
            .lock()
            .expect("fake diagnostics lock poisoned")
            .get(view_id)
            .unwrap_or_else(|| panic!("missing fake diagnostics sink for {view_id}"))
            .clone();
        sink.record_message(message.to_string());
    }

    fn with_window_label(mut self, window_label: &str) -> Self {
        self.window_label = window_label.to_string();
        self
    }

    fn with_capture_hook(on_capture: impl Fn() + Send + Sync + 'static) -> Self {
        Self {
            on_capture: Some(Arc::new(on_capture)),
            ..Self::new(false)
        }
    }

    fn simulate_native_navigation(&self, view_id: &str, url: &str) {
        let page_info = self
            .page_info_by_view_id
            .lock()
            .expect("fake page-info lock poisoned")
            .get(view_id)
            .unwrap_or_else(|| panic!("missing fake page-info sink for {view_id}"))
            .clone();
        page_info.record_requested_navigation(url.to_string());
        page_info.record_page_load(DesktopBrowserPageLoadEvent::Started, url.to_string());
        page_info.record_title(format!("Loaded {url}"));
        page_info.record_page_load(DesktopBrowserPageLoadEvent::Finished, url.to_string());
    }

    /// Mirror the macOS `with_on_web_content_process_terminate_handler` callback (the only
    /// platform with a native crash signal in the vendored Wry) so the crashed loading-state
    /// can be exercised without a real WebKit content-process kill.
    fn simulate_native_render_process_crash(&self, view_id: &str) {
        let page_info = self
            .page_info_by_view_id
            .lock()
            .expect("fake page-info lock poisoned")
            .get(view_id)
            .unwrap_or_else(|| panic!("missing fake page-info sink for {view_id}"))
            .clone();
        page_info.record_crash();
    }
}

impl DesktopBrowserWebViewHost for FakeWebViewHost {
    fn owner_window_label(&self) -> &str {
        &self.window_label
    }

    fn create_webview(
        &self,
        view_id: &str,
        profile_dir: &Path,
        url: &str,
        page_info: super::DesktopBrowserPageInfoSink,
        diagnostics: super::DesktopBrowserDiagnosticsSink,
    ) -> Result<Box<dyn DesktopBrowserWebViewHandle>, String> {
        self.log.push(FakeWebViewEvent::Created {
            view_id: view_id.to_string(),
            profile_dir: profile_dir.to_path_buf(),
            url: url.to_string(),
        });
        self.diagnostics_by_view_id
            .lock()
            .expect("fake diagnostics lock poisoned")
            .insert(view_id.to_string(), diagnostics);
        self.page_info_by_view_id
            .lock()
            .expect("fake page-info lock poisoned")
            .insert(view_id.to_string(), page_info.clone());
        page_info.record_page_load(DesktopBrowserPageLoadEvent::Started, url.to_string());
        page_info.record_title(format!("Loaded {url}"));
        page_info.record_page_load(DesktopBrowserPageLoadEvent::Finished, url.to_string());
        Ok(Box::new(FakeWebViewHandle {
            history_error: self.history_error.clone(),
            current_url_override: self.current_url_override.clone(),
            view_id: view_id.to_string(),
            history: std::cell::RefCell::new((vec![url.to_string()], 0)),
            log: self.log.clone(),
            page_info,
            capture_result: self.capture_result.clone(),
            on_capture: self.on_capture.clone(),
            deferred_capture: self.deferred_capture.clone(),
            cookie_completion: self.cookie_completion.clone(),
            privacy_result: self.privacy_result.clone(),
            on_privacy_probe: self.on_privacy_probe.clone(),
            deferred_privacy: self.deferred_privacy.clone(),
            last_script_by_view_id: self.last_script_by_view_id.clone(),
        }))
    }

    fn supports_devtools(&self) -> bool {
        self.devtools_supported
    }
}

struct FakeWebViewHandle {
    history_error: Arc<Mutex<Option<String>>>,
    current_url_override: Arc<Mutex<Option<String>>>,
    view_id: String,
    // Native engine boundary: models the browser-owned history, never a host URL projection.
    history: std::cell::RefCell<(Vec<String>, usize)>,
    log: FakeWebViewLog,
    page_info: super::DesktopBrowserPageInfoSink,
    capture_result: Arc<Mutex<Result<DesktopBrowserCapturedSnapshot, String>>>,
    on_capture: Option<Arc<dyn Fn() + Send + Sync>>,
    deferred_capture: Option<Arc<Mutex<Option<super::NativeSnapshotCompletion>>>>,
    cookie_completion: Arc<Mutex<Option<super::login_cookies::CookieCompletion>>>,
    privacy_result: Arc<Mutex<String>>,
    on_privacy_probe: Option<Arc<dyn Fn() + Send + Sync>>,
    deferred_privacy: Option<Arc<Mutex<Option<super::NativeScriptCompletion>>>>,
    last_script_by_view_id: Arc<Mutex<HashMap<String, String>>>,
}

impl DesktopBrowserWebViewHandle for FakeWebViewHandle {
    fn login_cookies_available(&self) -> Result<(), super::login_cookies::LoginImportCode> { Ok(()) }

    fn set_login_cookie(&self, cookie: &super::login_cookies::LoginCookie, completion: super::login_cookies::CookieCompletion) -> Result<(), super::login_cookies::LoginImportCode> {
        self.log.push(FakeWebViewEvent::Cookie { view_id: self.view_id.clone(), cookie: serde_json::to_value(cookie).unwrap() });
        if cookie.name == "pending" {
            *self.cookie_completion.lock().unwrap() = Some(completion);
            return Ok(());
        }
        if cookie.name == "unknown" { return Ok(()); }
        completion(if cookie.name == "refused" { Err(super::login_cookies::LoginImportCode::ImportFailed) } else { Ok(()) });
        Ok(())
    }

    fn current_url(&self) -> Result<Option<String>, String> {
        Ok(self.current_url_override.lock().unwrap().clone())
    }
    fn navigation_state(&self) -> Result<(bool, bool), String> {
        if let Some(error) = self.history_error.lock().unwrap().clone() {
            return Err(error);
        }
        let history = self.history.borrow();
        Ok((history.1 > 0, history.1 + 1 < history.0.len()))
    }

    fn go_back(&self) -> Result<bool, String> {
        if !self.navigation_state()?.0 {
            return Ok(false);
        }
        self.history.borrow_mut().1 -= 1;
        self.publish_history_navigation();
        Ok(true)
    }

    fn go_forward(&self) -> Result<bool, String> {
        if !self.navigation_state()?.1 {
            return Ok(false);
        }
        self.history.borrow_mut().1 += 1;
        self.publish_history_navigation();
        Ok(true)
    }

    fn load_url(&self, url: &str) -> Result<(), String> {
        {
            let mut history = self.history.borrow_mut();
            let next = history.1 + 1;
            history.0.truncate(next);
            history.0.push(url.to_string());
            history.1 = next;
        }
        self.log.push(FakeWebViewEvent::Navigated {
            view_id: self.view_id.clone(),
            url: url.to_string(),
        });
        self.page_info
            .record_page_load(DesktopBrowserPageLoadEvent::Started, url.to_string());
        self.page_info.record_title(format!("Loaded {url}"));
        self.page_info
            .record_page_load(DesktopBrowserPageLoadEvent::Finished, url.to_string());
        Ok(())
    }

    fn set_bounds(&self, rect: DesktopBrowserBoundsRect, visible: bool) -> Result<(), String> {
        self.log.push(FakeWebViewEvent::Bounds {
            view_id: self.view_id.clone(),
            rect,
            visible,
        });
        Ok(())
    }

    fn set_pointer_passthrough(&self, ignore: bool) -> Result<(), String> {
        self.log.push(FakeWebViewEvent::PointerPassthrough {
            view_id: self.view_id.clone(),
            ignore,
        });
        Ok(())
    }

    fn open_devtools(&self) -> Result<(), String> {
        self.log.push(FakeWebViewEvent::Devtools {
            view_id: self.view_id.clone(),
        });
        Ok(())
    }

    fn capture_snapshot(&self, completion: super::NativeSnapshotCompletion) -> Result<(), String> {
        self.log.push(FakeWebViewEvent::Captured {
            view_id: self.view_id.clone(),
        });
        if let Some(on_capture) = &self.on_capture {
            on_capture();
        }
        if let Some(deferred) = &self.deferred_capture {
            *deferred.lock().expect("deferred capture lock") = Some(completion);
        } else {
            completion(
                self.capture_result
                    .lock()
                    .expect("fake capture lock poisoned")
                    .clone(),
            );
        }
        Ok(())
    }

    fn eval_script(&self, script: &str) -> Result<(), String> {
        self.log.push(FakeWebViewEvent::EvalScript {
            view_id: self.view_id.clone(),
            script: script.to_string(),
        });
        self.last_script_by_view_id
            .lock()
            .expect("fake eval-script lock poisoned")
            .insert(self.view_id.clone(), script.to_string());
        Ok(())
    }

    fn eval_script_with_callback(
        &self,
        _script: &str,
        completion: super::NativeScriptCompletion,
    ) -> Result<(), String> {
        if let Some(on_probe) = &self.on_privacy_probe {
            on_probe();
        }
        if let Some(deferred) = &self.deferred_privacy {
            *deferred.lock().expect("deferred privacy lock") = Some(completion);
        } else {
            completion(
                self.privacy_result
                    .lock()
                    .expect("fake privacy lock")
                    .clone(),
            );
        }
        Ok(())
    }
}

impl FakeWebViewHandle {
    fn publish_history_navigation(&self) {
        let url = {
            let history = self.history.borrow();
            history.0[history.1].clone()
        };
        self.page_info
            .record_page_load(DesktopBrowserPageLoadEvent::Started, url.clone());
        self.page_info
            .record_page_load(DesktopBrowserPageLoadEvent::Finished, url);
    }
}

impl Drop for FakeWebViewHandle {
    fn drop(&mut self) {
        self.log.push(FakeWebViewEvent::Dropped {
            view_id: self.view_id.clone(),
        });
    }
}

fn permission_name_for_command(command: &str) -> String {
    format!("allow-{}", command.replace('_', "-"))
}

fn native_child_embedding_runtime_support() -> DesktopBrowserRuntimeSupport {
    DesktopBrowserRuntimeSupport {
        macos_custom_data_store_identifiers: true,
    }
}

#[test]
fn windows_and_x11_use_supported_child_embedding_without_qa_gate() {
    for (platform, primitive) in [
        (
            DesktopBrowserPlatform::Windows,
            DesktopBrowserPrimitive::WindowsHwndWebView2,
        ),
        (
            DesktopBrowserPlatform::LinuxX11,
            DesktopBrowserPrimitive::LinuxX11ChildEmbedding,
        ),
    ] {
        let availability = resolve_desktop_browser_strategy_for_runtime(
            platform,
            DesktopBrowserRuntimeSupport {
                macos_custom_data_store_identifiers: false,
            },
        );
        assert!(
            availability.available,
            "{platform:?} must use its implemented child view without a QA-status gate",
        );
        assert!(availability.disabled_reasons.is_empty());
        assert_native_child_view_available(&availability, platform, primitive, false);
    }
}

#[test]
fn child_embedding_primitive_support_is_derived_from_the_implemented_wry_path() {
    // Structural fact only: does this shell link a `build_as_child` implementation for the
    // platform. macOS (NSView subview), Windows (child HWND + WebView2) and Linux/X11 (native
    // X11 container window) all have one; Wayland does not — the same webkitgtk constructor
    // returns `UnsupportedWindowHandle` for a non-Xlib parent handle.
    for platform in [
        DesktopBrowserPlatform::MacOs,
        DesktopBrowserPlatform::Windows,
        DesktopBrowserPlatform::LinuxX11,
    ] {
        assert!(
            child_embedding_supported_for(platform),
            "{platform:?} links an implemented Wry child-embedding path",
        );
    }
    for platform in [
        DesktopBrowserPlatform::LinuxWayland,
        DesktopBrowserPlatform::LinuxUnknown,
        DesktopBrowserPlatform::Unsupported,
    ] {
        assert!(
            !child_embedding_supported_for(platform),
            "{platform:?} has no implemented Wry child-embedding path",
        );
    }
}

#[test]
fn no_desktop_browser_platform_reports_available_without_the_embedding_primitive() {
    // OS API availability cannot make an unsupported embedding primitive available.
    for platform in [
        DesktopBrowserPlatform::MacOs,
        DesktopBrowserPlatform::Windows,
        DesktopBrowserPlatform::LinuxX11,
        DesktopBrowserPlatform::LinuxWayland,
        DesktopBrowserPlatform::LinuxUnknown,
        DesktopBrowserPlatform::Unsupported,
    ] {
        for runtime_support in [
            native_child_embedding_runtime_support(),
            DesktopBrowserRuntimeSupport {
                macos_custom_data_store_identifiers: false,
            },
        ] {
            let availability =
                resolve_desktop_browser_strategy_for_runtime(platform, runtime_support);
            assert!(
                !availability.available || child_embedding_supported_for(platform),
                "{platform:?} advertised a browser without an implemented embedding primitive",
            );
        }
    }
}

#[test]
fn macos_strategy_requires_custom_wk_data_store_identifier_support() {
    let available = resolve_desktop_browser_strategy_for_runtime(
        DesktopBrowserPlatform::MacOs,
        DesktopBrowserRuntimeSupport {
            macos_custom_data_store_identifiers: true,
        },
    );
    assert_native_child_view_available(
        &available,
        DesktopBrowserPlatform::MacOs,
        DesktopBrowserPrimitive::MacOsNsViewWebKit,
        true,
    );

    let unavailable = resolve_desktop_browser_strategy_for_runtime(
        DesktopBrowserPlatform::MacOs,
        DesktopBrowserRuntimeSupport {
            macos_custom_data_store_identifiers: false,
        },
    );
    assert!(!unavailable.available);
    assert_eq!(
        unavailable.disabled_reasons,
        vec![DesktopBrowserDisabledReason::NativeChildViewUnverified]
    );
    assert!(!unavailable.supports.navigation);
    assert!(!unavailable.privileged_ipc);
}

#[test]
fn macos_strategy_advertises_capture_only_when_wk_snapshot_is_backed() {
    let macos = resolve_desktop_browser_strategy_for_runtime(
        DesktopBrowserPlatform::MacOs,
        DesktopBrowserRuntimeSupport {
            macos_custom_data_store_identifiers: true,
        },
    );
    assert!(macos.available);
    assert!(macos.supports.capture);
    assert!(!macos.supports.recording);

    for availability in [
        resolve_desktop_browser_strategy_for_runtime(
            DesktopBrowserPlatform::Windows,
            native_child_embedding_runtime_support(),
        ),
        resolve_desktop_browser_strategy_for_runtime(
            DesktopBrowserPlatform::LinuxX11,
            native_child_embedding_runtime_support(),
        ),
        resolve_desktop_browser_strategy(DesktopBrowserPlatform::LinuxWayland),
    ] {
        assert!(!availability.supports.capture);
        assert!(!availability.supports.recording);
    }
}

#[test]
fn linux_strategy_keeps_wayland_unavailable_until_gtk_container_embedding_is_proven() {
    let x11 = resolve_desktop_browser_strategy_for_runtime(
        DesktopBrowserPlatform::LinuxX11,
        native_child_embedding_runtime_support(),
    );
    assert_native_child_view_available(
        &x11,
        DesktopBrowserPlatform::LinuxX11,
        DesktopBrowserPrimitive::LinuxX11ChildEmbedding,
        false,
    );

    let wayland = resolve_desktop_browser_strategy(DesktopBrowserPlatform::LinuxWayland);
    assert_eq!(
        wayland.primitive,
        DesktopBrowserPrimitive::LinuxWaylandGtkEmbedding
    );
    assert!(!wayland.available);
    assert_eq!(
        wayland.disabled_reasons,
        vec![DesktopBrowserDisabledReason::LinuxWaylandGtkEmbeddingUnimplemented]
    );
    assert_ne!(x11.primitive, wayland.primitive);
}

#[test]
fn native_state_calls_host_when_platform_strategy_is_available() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        resolve_desktop_browser_strategy_for_runtime(
            DesktopBrowserPlatform::Windows,
            native_child_embedding_runtime_support(),
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    let result = state.open_view(open_request(
        "view_1",
        "profile_1",
        "https://example.test/start",
    ));

    assert!(result.ok);
    let events = host.log.events();
    assert_eq!(events.len(), 1);
    let FakeWebViewEvent::Created {
        view_id,
        profile_dir,
        url,
    } = &events[0]
    else {
        panic!("expected created event");
    };
    assert_eq!(view_id, "view_1");
    assert_eq!(url, "https://example.test/start");
    assert!(profile_dir.starts_with(temp_dir.path().join("profiles")));
    assert!(!profile_dir.ends_with("profile_1"));
}

#[test]
fn native_state_does_not_call_host_for_unavailable_platform_strategy() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        resolve_desktop_browser_strategy(DesktopBrowserPlatform::LinuxWayland),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    let result = state.open_view(open_request(
        "view_1",
        "profile_1",
        "https://example.test/start",
    ));

    assert!(!result.ok);
    assert!(host.log.events().is_empty());
}

#[test]
fn desktop_browser_commands_have_generated_tauri_acl_permissions() {
    // Inspect the ACL manifest consumed by this build. The generator's ignored source
    // TOMLs can disappear when a development checkout is synchronized after compilation.
    let manifests: Value = serde_json::from_str(include_str!(concat!(
        env!("OUT_DIR"),
        "/acl-manifests.json"
    )))
    .expect("build ACL manifest should be valid JSON");
    let permissions = &manifests["__app-acl__"]["permissions"];
    for command in DESKTOP_BROWSER_COMMANDS {
        let identifier = permission_name_for_command(command);
        let permission = &permissions[&identifier];
        assert_eq!(permission["identifier"], identifier);
        assert_eq!(permission["commands"]["allow"], serde_json::json!([command]));
    }
}

#[test]
fn default_capability_allows_desktop_browser_bridge_commands_for_app_windows() {
    let default_capability = read_capability_file("default.json");
    assert_eq!(default_capability["windows"], serde_json::json!(["main", "destination_*"]));

    let permissions = default_capability["permissions"]
        .as_array()
        .expect("default capability permissions should be an array");

    for command in DESKTOP_BROWSER_COMMANDS {
        let permission = permission_name_for_command(command);
        assert!(
            permissions.contains(&Value::String(permission.clone())),
            "default capability should include {permission}",
        );
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_snapshot_encoder_outputs_canonical_png_bytes_for_appkit_image() {
    use super::encode_macos_snapshot_image_as_png;
    use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
    use objc2::AnyThread;
    use objc2_app_kit::NSImage;
    use objc2_foundation::NSData;
    use std::ffi::c_void;

    let source_png = BASE64_STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=")
        .expect("fixture PNG should decode");
    let data = unsafe {
        NSData::dataWithBytes_length(source_png.as_ptr().cast::<c_void>(), source_png.len())
    };
    let image = NSImage::initWithData(NSImage::alloc(), &data).expect("fixture PNG should load");

    let encoded =
        encode_macos_snapshot_image_as_png(&image).expect("AppKit image should encode as PNG");

    assert_eq!(&encoded.bytes[..8], b"\x89PNG\r\n\x1a\n");
    assert!(encoded.bytes.len() > 8);
}

#[cfg(target_os = "macos")]
#[test]
fn macos_snapshot_encoder_reports_encoded_pixel_dimensions_not_point_size() {
    use super::{encode_macos_snapshot_image_as_png, encode_rgba_png};
    use objc2::AnyThread;
    use objc2_app_kit::NSImage;
    use objc2_foundation::{NSData, NSSize};
    use std::ffi::c_void;

    let source_png = encode_rgba_png(
        2,
        2,
        &[
            255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ],
    )
    .expect("fixture PNG should encode");
    let data = unsafe {
        NSData::dataWithBytes_length(source_png.as_ptr().cast::<c_void>(), source_png.len())
    };
    let image = NSImage::initWithData(NSImage::alloc(), &data).expect("fixture PNG should load");
    unsafe {
        image.setSize(NSSize::new(1.0, 1.0));
    }

    let encoded =
        encode_macos_snapshot_image_as_png(&image).expect("AppKit image should encode as PNG");

    assert_eq!(encoded.width, 2);
    assert_eq!(encoded.height, 2);
    assert_eq!(read_png_dimensions(&encoded.bytes), (2, 2));
}

#[test]
fn wry_path_patch_exposes_only_the_small_durable_fork() {
    let cargo_toml = read_manifest_file("Cargo.toml");
    assert!(cargo_toml.contains(r#"wry = { path = "vendor/wry" }"#));

    for path in [
        "apps/ui/src-tauri/vendor/wry/Cargo.toml",
        "apps/ui/src-tauri/vendor/wry/src/wkwebview/mod.rs",
        "apps/ui/src-tauri/vendor/wry/src/webview2/mod.rs",
        "apps/ui/src-tauri/vendor/wry/src/webkitgtk/mod.rs",
    ] {
        assert!(!repo_path_is_ignored(path), "{path} must be repo-visible");
    }

    assert!(
        repo_path_is_ignored("apps/ui/src-tauri/vendor/tauri-plugin-mcp-bridge/Cargo.toml"),
        "the huge MCP bridge vendor tree must stay ignored"
    );
}

#[test]
fn vendored_wry_ipc_bridge_is_only_registered_when_a_handler_exists() {
    let webview2 = read_manifest_file("vendor/wry/src/webview2/mod.rs");
    assert!(webview2.contains(
        "if attributes.ipc_handler.is_some() {\n      unsafe { Self::attach_ipc_handler"
    ));

    let webkitgtk = read_manifest_file("vendor/wry/src/webkitgtk/mod.rs");
    assert!(
        webkitgtk.contains("if attributes.ipc_handler.is_some() {\n      Self::attach_ipc_handler")
    );

    let wkwebview = read_manifest_file("vendor/wry/src/wkwebview/mod.rs");
    assert!(wkwebview.contains("let should_initialize_ipc = ipc_handler_delegate.is_some();"));
    assert!(wkwebview.contains("if should_initialize_ipc {\n        w.init("));
}

#[test]
fn native_state_opens_views_with_isolated_sanitized_profile_directories() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    let result = state.open_view(open_request(
        "view/../../raw",
        "profile/../../secret",
        "https://example.test/start",
    ));

    assert!(result.ok);
    assert_eq!(state.view_count(), 1);
    assert_eq!(state.profile_count(), 1);

    let events = host.log.events();
    let FakeWebViewEvent::Created {
        profile_dir, url, ..
    } = &events[0]
    else {
        panic!("expected created event");
    };
    assert_eq!(url, "https://example.test/start");
    assert!(profile_dir.starts_with(temp_dir.path()));
    assert!(!profile_dir.components().any(|component| {
        component.as_os_str() == "profile"
            || component.as_os_str() == ".."
            || component.as_os_str() == "secret"
    }));
}

#[test]
fn native_state_rejects_invalid_and_privileged_url_schemes() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    for url in [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "happier://internal",
        "nota url",
    ] {
        let result = state.open_view(open_request("view_1", "profile_1", url));
        assert!(!result.ok, "{url} should be rejected");
    }

    assert_eq!(state.view_count(), 0);
    assert!(host.log.events().is_empty());
}

#[test]
fn native_state_navigates_and_updates_bounds_for_existing_view() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );
    assert!(
        state
            .navigate(navigate_request("view_1", "https://example.test/next"))
            .ok
    );
    assert!(state.set_bounds(bounds_request("view_1", true)).ok);

    assert!(host.log.events().contains(&FakeWebViewEvent::Navigated {
        view_id: "view_1".to_string(),
        url: "https://example.test/next".to_string(),
    }));
    assert!(host.log.events().contains(&FakeWebViewEvent::Bounds {
        view_id: "view_1".to_string(),
        rect: bounds_request("view_1", true).rect,
        visible: true,
    }));
}

#[test]
fn native_state_toggles_pointer_passthrough_for_existing_view() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );
    assert!(state.set_bounds(bounds_request("view_1", true)).ok);

    assert!(
        state
            .set_pointer_passthrough(passthrough_request("view_1", true))
            .ok
    );
    assert!(
        state
            .set_pointer_passthrough(passthrough_request("view_1", false))
            .ok
    );

    let events = host.log.events();
    assert!(events.contains(&FakeWebViewEvent::PointerPassthrough {
        view_id: "view_1".to_string(),
        ignore: true,
    }));
    assert!(events.contains(&FakeWebViewEvent::PointerPassthrough {
        view_id: "view_1".to_string(),
        ignore: false,
    }));
}

#[test]
fn native_state_pointer_restore_cannot_show_a_hidden_guest() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(), temp_dir.path().to_path_buf(), Box::new(host.clone()),
    );
    assert!(state.open_view(open_request("view_1", "profile_1", "https://example.test")).ok);
    assert!(state.set_pointer_passthrough(passthrough_request("view_1", false)).ok);
    assert_eq!(host.log.events().last(), Some(&FakeWebViewEvent::PointerPassthrough {
        view_id: "view_1".to_string(), ignore: true,
    }));
    assert!(state.set_bounds(bounds_request("view_1", false)).ok);
    assert!(state.set_pointer_passthrough(passthrough_request("view_1", true)).ok);
    assert!(state.set_pointer_passthrough(passthrough_request("view_1", false)).ok);
    assert_eq!(host.log.events().last(), Some(&FakeWebViewEvent::PointerPassthrough {
        view_id: "view_1".to_string(), ignore: true,
    }));
    assert!(state.set_bounds(bounds_request("view_1", true)).ok);
    assert!(state.set_pointer_passthrough(passthrough_request("view_1", true)).ok);
    assert!(state.set_bounds(bounds_request("view_1", true)).ok);
    assert_eq!(host.log.events().last(), Some(&FakeWebViewEvent::Bounds {
        view_id: "view_1".to_string(), rect: bounds_request("view_1", true).rect, visible: false,
    }));
}

#[test]
fn native_state_rejects_pointer_passthrough_for_unknown_view() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    let result = state.set_pointer_passthrough(passthrough_request("missing_view", true));

    assert!(!result.ok);
    assert!(host
        .log
        .events()
        .iter()
        .all(|event| !matches!(event, FakeWebViewEvent::PointerPassthrough { .. })));
}

#[test]
fn native_state_dispatches_reload_navigation_with_derived_script_for_existing_view() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let reload = state.dispatch_view_navigation(dispatch_navigation_request(
        "view_1",
        DesktopBrowserNavigationDispatchKind::Reload,
    ));
    assert!(reload.ok);

    let stop = state.dispatch_view_navigation(dispatch_navigation_request(
        "view_1",
        DesktopBrowserNavigationDispatchKind::Stop,
    ));
    assert!(stop.ok);

    let events = host.log.events();
    // The injected script is derived from the kind, never an arbitrary caller-provided string.
    assert!(events.contains(&FakeWebViewEvent::EvalScript {
        view_id: "view_1".to_string(),
        script: "location.reload()".to_string(),
    }));
    assert!(events.contains(&FakeWebViewEvent::EvalScript {
        view_id: "view_1".to_string(),
        script: "window.stop()".to_string(),
    }));
}

#[test]
fn native_state_rejects_navigation_dispatch_for_unknown_view() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    let result = state.dispatch_view_navigation(dispatch_navigation_request(
        "missing_view",
        DesktopBrowserNavigationDispatchKind::Reload,
    ));

    assert!(!result.ok);
    assert!(host
        .log
        .events()
        .iter()
        .all(|event| !matches!(event, FakeWebViewEvent::EvalScript { .. })));
}

#[test]
fn native_history_dispatch_and_page_info_follow_the_engine_history() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host),
    );
    assert!(
        state
            .open_view(open_request(
                "view_1",
                "profile_1",
                "https://example.test/first"
            ))
            .ok
    );
    let info = serde_json::to_value(state.get_page_info(view_request("view_1"))).unwrap();
    assert_eq!(info["pageInfo"]["canGoBack"], false);
    assert_eq!(info["pageInfo"]["canGoForward"], false);
    assert!(
        !state
            .dispatch_view_navigation(dispatch_navigation_request(
                "view_1",
                DesktopBrowserNavigationDispatchKind::GoBack,
            ))
            .ok
    );
    assert!(
        state
            .navigate(DesktopBrowserViewCommandRequest {
                url: Some("https://example.test/second".to_string()),
                ..view_request("view_1")
            })
            .ok
    );
    let info = serde_json::to_value(state.get_page_info(view_request("view_1"))).unwrap();
    assert_eq!(info["pageInfo"]["canGoBack"], true);
    assert_eq!(info["pageInfo"]["canGoForward"], false);

    for (kind, url, back, forward) in [
        ("goBack", "https://example.test/first", false, true),
        ("goForward", "https://example.test/second", true, false),
    ] {
        let request = serde_json::from_value(serde_json::json!({
            "browserSessionId": "browser_session_1", "viewId": "view_1", "kind": kind,
        }))
        .expect("native history command");
        assert!(state.dispatch_view_navigation(request).ok);
        let info = serde_json::to_value(state.get_page_info(view_request("view_1"))).unwrap();
        assert_eq!(info["pageInfo"]["currentUrl"], url);
        assert_eq!(info["pageInfo"]["canGoBack"], back);
        assert_eq!(info["pageInfo"]["canGoForward"], forward);
    }
    assert!(
        !state
            .dispatch_view_navigation(dispatch_navigation_request(
                "view_1",
                DesktopBrowserNavigationDispatchKind::GoForward,
            ))
            .ok
    );
    assert!(
        state
            .dispatch_view_navigation(dispatch_navigation_request(
                "view_1",
                DesktopBrowserNavigationDispatchKind::GoBack,
            ))
            .ok
    );
    assert!(
        state
            .navigate(DesktopBrowserViewCommandRequest {
                url: Some("https://example.test/third".to_string()),
                ..view_request("view_1")
            })
            .ok
    );
    let info = serde_json::to_value(state.get_page_info(view_request("view_1"))).unwrap();
    assert_eq!(info["pageInfo"]["canGoBack"], true);
    assert_eq!(info["pageInfo"]["canGoForward"], false);
}

#[test]
fn native_state_tracks_page_info_from_native_callbacks() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let opened = state.get_page_info(view_request("view_1"));
    assert!(opened.ok);
    assert_eq!(
        opened
            .page_info
            .as_ref()
            .map(|page| page.requested_url.as_str()),
        Some("https://example.test")
    );
    assert_eq!(
        opened
            .page_info
            .as_ref()
            .map(|page| page.current_url.as_deref()),
        Some(Some("https://example.test"))
    );
    assert_eq!(
        opened.page_info.as_ref().map(|page| page.loading_state),
        Some(DesktopBrowserViewLoadingState::Finished)
    );

    assert!(
        state
            .navigate(navigate_request("view_1", "https://example.test/next"))
            .ok
    );
    let navigated = state.get_page_info(view_request("view_1"));
    let page = navigated.page_info.expect("page info should be available");
    assert_eq!(page.requested_url, "https://example.test/next");
    assert_eq!(
        page.current_url.as_deref(),
        Some("https://example.test/next")
    );
    assert_eq!(
        page.title.as_deref(),
        Some("Loaded https://example.test/next")
    );
    assert_eq!(page.loading_state, DesktopBrowserViewLoadingState::Finished);
    assert!(page.last_error.is_none());
    assert!(page.last_rejected_navigation.is_none());
}

#[test]
fn native_page_info_publishes_only_changed_facts() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );
    let events = Arc::new(Mutex::new(Vec::new()));
    let observed = events.clone();
    state.inner.lock().unwrap().event_senders.insert(
        super::view_key("browser_session_1", "view_1"),
        super::DesktopBrowserEventSender(Arc::new(move |event| {
            observed.lock().unwrap().push(event);
        })),
    );
    assert!(
        state
            .open_view(open_request_with_diagnostics(
                "view_1",
                "profile_1",
                "https://example.test",
                "true;"
            ))
            .ok
    );
    let sink = host
        .page_info_by_view_id
        .lock()
        .unwrap()
        .get("view_1")
        .unwrap()
        .clone();
    events.lock().unwrap().clear();
    for _ in 0..30 {
        sink.record_title("Loaded https://example.test".to_string());
        sink.record_page_load(
            DesktopBrowserPageLoadEvent::Finished,
            "https://example.test".to_string(),
        );
    }
    assert_eq!(events.lock().unwrap().len(), 0);
    let first_url = state
        .get_page_info(view_request("view_1"))
        .page_info
        .unwrap()
        .current_url
        .unwrap();
    let mut next_url = url::Url::parse(&first_url).unwrap();
    next_url.set_path("/next");
    let next_url = next_url.to_string();
    assert!(state.navigate(navigate_request("view_1", &next_url)).ok);
    // Observe the pushed facts before any explicit page-info read can refresh them.
    let publication = serde_json::to_value(events.lock().unwrap().last().unwrap()).unwrap();
    assert_eq!(publication["pageInfo"]["currentUrl"], next_url);
    assert_eq!(
        publication["pageInfo"]["title"],
        format!("Loaded {next_url}")
    );
    assert_eq!(publication["pageInfo"]["canGoBack"], true);
    assert_eq!(publication["pageInfo"]["canGoForward"], false);
    for (kind, expected_url, back, forward) in [
        (
            DesktopBrowserNavigationDispatchKind::GoBack,
            &first_url,
            false,
            true,
        ),
        (
            DesktopBrowserNavigationDispatchKind::GoForward,
            &next_url,
            true,
            false,
        ),
    ] {
        events.lock().unwrap().clear();
        assert!(
            state
                .dispatch_view_navigation(dispatch_navigation_request("view_1", kind))
                .ok
        );
        let publication = serde_json::to_value(events.lock().unwrap().last().unwrap()).unwrap();
        assert_eq!(publication["pageInfo"]["currentUrl"], *expected_url);
        assert_eq!(publication["pageInfo"]["canGoBack"], back);
        assert_eq!(publication["pageInfo"]["canGoForward"], forward);
    }
    let navigation_generation = serde_json::to_value(events.lock().unwrap().last().unwrap())
        .unwrap()["navigationGeneration"]
        .clone();
    events.lock().unwrap().clear();
    for _ in 0..30 {
        sink.record_title(format!("Loaded {next_url}"));
        sink.record_page_load(DesktopBrowserPageLoadEvent::Finished, next_url.clone());
    }
    assert_eq!(events.lock().unwrap().len(), 0);
    *host.current_url_override.lock().unwrap() =
        Some("https://example.test/same-document".to_string());
    sink.record_title("Changed title".to_string());
    assert_eq!(events.lock().unwrap().len(), 1);
    let publication = serde_json::to_value(&events.lock().unwrap()[0]).unwrap();
    assert_eq!(publication["kind"], "pageInfoChanged");
    assert_eq!(publication["lifecycleChanged"], false);
    assert_eq!(publication["navigationGeneration"], navigation_generation);
    assert_eq!(publication["pageInfo"]["title"], "Changed title");
    events.lock().unwrap().clear();
    host.diagnostics_by_view_id
        .lock()
        .unwrap()
        .get("view_1")
        .unwrap()
        .record_message("command-reply".to_string());
    let publication = serde_json::to_value(&events.lock().unwrap()[0]).unwrap();
    assert_eq!(publication["kind"], "diagnosticsAvailable");
    assert_eq!(publication["viewId"], "view_1");
    assert_eq!(
        state.drain_diagnostics(view_request("view_1")).messages,
        vec!["command-reply"]
    );
    events.lock().unwrap().clear();
    *host.history_error.lock().unwrap() = Some("render process terminated".to_string());
    *host.current_url_override.lock().unwrap() = None;
    sink.record_crash();
    let publication = serde_json::to_value(&events.lock().unwrap()[0]).unwrap();
    assert_eq!(publication["pageInfo"]["loadingState"], "crashed");
    assert_eq!(
        publication["pageInfo"]["currentUrl"],
        "https://example.test/same-document"
    );
}

#[test]
fn native_preview_proxy_http_failure_is_a_load_failure_not_a_finished_document() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(), temp_dir.path().to_path_buf(), Box::new(host.clone()),
    );
    let marker = vec![("X-Happier-Preview-Transport-Unavailable".to_string(), "1".to_string())];
    for local_preview in [false, true] {
        let request = DesktopBrowserOpenViewRequest {
            local_preview, ..open_request("view_1", "profile_1", "https://example.test")
        };
        assert!(state.open_view(request).ok);
        let sink = host.page_info_by_view_id.lock().unwrap().get("view_1").unwrap().clone();
        assert!(sink.allow_navigation_response(503, &[]));
        assert!(sink.allow_navigation_response(200, &marker));
        assert_eq!(sink.allow_navigation_response(503, &marker), !local_preview);
        let page = state.get_page_info(view_request("view_1")).page_info.unwrap();
        assert_eq!(page.loading_state, if local_preview { DesktopBrowserViewLoadingState::Failed } else { DesktopBrowserViewLoadingState::Finished });
        if local_preview {
            assert_eq!(page.last_error.unwrap().reason, "webview_load_failed");
        }
        assert!(state.close_view(view_request("view_1")).ok);
    }
}

#[test]
fn native_load_failure_publishes_once_and_recovers_on_navigation() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );
    let events = Arc::new(Mutex::new(Vec::new()));
    let observed = events.clone();
    state.inner.lock().unwrap().event_senders.insert(
        super::view_key("browser_session_1", "view_1"),
        super::DesktopBrowserEventSender(Arc::new(move |event| {
            observed.lock().unwrap().push(event);
        })),
    );
    assert!(state
        .open_view(open_request("view_1", "profile_1", "https://example.test"))
        .ok);
    let sink = host
        .page_info_by_view_id
        .lock()
        .unwrap()
        .get("view_1")
        .unwrap()
        .clone();
    sink.record_requested_navigation("https://example.test/next".to_string());
    events.lock().unwrap().clear();
    for _ in 0..30 {
        sink.record_load_failure();
    }
    let publications = events.lock().unwrap();
    assert_eq!(publications.len(), 1);
    let publication = serde_json::to_value(&publications[0]).unwrap();
    assert_eq!(publication["pageInfo"]["loadingState"], "failed");
    assert_eq!(
        publication["pageInfo"]["lastError"]["reason"],
        "webview_load_failed"
    );
    assert_eq!(
        publication["pageInfo"]["lastError"]["url"],
        "https://example.test/next"
    );
    assert_eq!(publication["pageInfo"]["currentUrl"], "https://example.test");
    drop(publications);
    assert!(state
        .navigate(navigate_request("view_1", "https://example.test/next"))
        .ok);
    let recovered = state
        .get_page_info(view_request("view_1"))
        .page_info
        .unwrap();
    assert_eq!(
        recovered.loading_state,
        DesktopBrowserViewLoadingState::Finished
    );
    assert!(recovered.last_error.is_none());
}

#[test]
fn native_state_records_render_process_crash_as_recoverable_crashed_state() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );
    let opened = state.get_page_info(view_request("view_1"));
    assert_eq!(
        opened.page_info.as_ref().map(|page| page.loading_state),
        Some(DesktopBrowserViewLoadingState::Finished)
    );

    host.simulate_native_render_process_crash("view_1");

    let crashed = state.get_page_info(view_request("view_1"));
    let page = crashed.page_info.expect("page info should survive a crash");
    // Crash surfaces a recoverable Crashed state; the last good URL is preserved so the engine can
    // reload it in place rather than freezing on a dead page.
    assert_eq!(page.loading_state, DesktopBrowserViewLoadingState::Crashed);
    assert_eq!(page.current_url.as_deref(), Some("https://example.test"));
    assert_eq!(page.requested_url, "https://example.test");

    // Reloading the last good URL clears the crashed state and the view becomes interactive again.
    assert!(
        state
            .navigate(navigate_request("view_1", "https://example.test"))
            .ok
    );
    let reloaded = state
        .get_page_info(view_request("view_1"))
        .page_info
        .expect("page info should remain readable after reload");
    assert_eq!(
        reloaded.loading_state,
        DesktopBrowserViewLoadingState::Finished
    );
}

#[test]
fn native_state_captures_snapshot_for_matching_view_generation() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        DesktopBrowserAvailability::available(
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPrimitive::MacOsNsViewWebKit,
            DesktopBrowserSupport {
                navigation: true,
                page_info_diagnostics: true,
                capture: true,
                ..DesktopBrowserSupport::default()
            },
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let result = state.capture_snapshot(capture_request("view_1", 0));

    assert!(result.ok);
    let snapshot = result.snapshot.expect("snapshot should be present");
    assert_eq!(snapshot.browser_session_id, "browser_session_1");
    assert_eq!(snapshot.view_id, "view_1");
    assert_eq!(snapshot.navigation_generation, 0);
    assert_eq!(snapshot.capture_request_id, "capture_request_1");
    assert_eq!(snapshot.mime_type, "image/png");
    assert_eq!(snapshot.width, 4);
    assert_eq!(snapshot.height, 3);
    assert_eq!(snapshot.scale_factor, 2.0);
    assert_eq!(snapshot.size_bytes, 4);
    assert_eq!(snapshot.bytes, vec![1, 2, 3, 4]);
    assert!(result.error_code.is_none());
    assert!(host.log.events().contains(&FakeWebViewEvent::Captured {
        view_id: "view_1".to_string(),
    }));
}

#[test]
fn native_state_refuses_sensitive_or_unknown_source_privacy_before_pixels() {
    for privacy in ["true", "null", "\"false\"", "not-json", ""] {
        let temp_dir = tempfile::tempdir().expect("temp directory");
        let host = FakeWebViewHost::new(false);
        *host.privacy_result.lock().expect("privacy lock") = privacy.to_string();
        let state = DesktopBrowserState::for_test(
            DesktopBrowserAvailability::available(
                DesktopBrowserPlatform::MacOs,
                DesktopBrowserPrimitive::MacOsNsViewWebKit,
                DesktopBrowserSupport {
                    navigation: true,
                    capture: true,
                    ..DesktopBrowserSupport::default()
                },
            ),
            temp_dir.path().to_path_buf(),
            Box::new(host.clone()),
        );
        assert!(
            state
                .open_view(open_request("view_1", "profile_1", "https://example.test"))
                .ok
        );
        let result = state.capture_snapshot(capture_request("view_1", 0));
        assert!(!result.ok, "source privacy {privacy} must refuse capture");
        let expected_error = if privacy == "true" {
            DesktopBrowserCaptureErrorCode::SensitiveFieldsPresent
        } else {
            DesktopBrowserCaptureErrorCode::CaptureFailed
        };
        assert_eq!(result.error_code, Some(expected_error));
        let recording = state.capture_recording_frame(recording_frame_request(
            "view_1",
            0,
            "recordings/private.png",
        ));
        assert!(
            !recording.ok,
            "source privacy {privacy} must refuse recording pixels"
        );
        assert_eq!(recording.error_code, Some(expected_error));
        assert!(!temp_dir
            .path()
            .join(".happier/tmp/browser-recordings/recordings/private.png")
            .exists());
        assert!(!host.log.events().contains(&FakeWebViewEvent::Captured {
            view_id: "view_1".to_string()
        }));
    }
}

#[test]
fn native_state_rejects_navigation_during_source_privacy_probe_before_pixels() {
    let temp_dir = tempfile::tempdir().expect("temp directory");
    let mut host = FakeWebViewHost::new(false);
    let navigation_host = host.clone();
    host.on_privacy_probe = Some(Arc::new(move || {
        navigation_host.simulate_native_navigation("view_1", "https://example.test/next");
    }));
    let state = DesktopBrowserState::for_test(
        DesktopBrowserAvailability::available(
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPrimitive::MacOsNsViewWebKit,
            DesktopBrowserSupport {
                navigation: true,
                capture: true,
                ..DesktopBrowserSupport::default()
            },
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );
    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );
    let result = state.capture_snapshot(capture_request("view_1", 0));
    assert!(!result.ok);
    assert_eq!(
        result.error_code,
        Some(DesktopBrowserCaptureErrorCode::StaleNavigation)
    );
    assert!(!host.log.events().contains(&FakeWebViewEvent::Captured {
        view_id: "view_1".to_string()
    }));
}

#[test]
fn native_state_writes_recording_frame_reference_only() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let output_path = "recordings/frame_1.png";
    let expected_output_path = temp_dir
        .path()
        .join(".happier")
        .join("tmp")
        .join("browser-recordings")
        .join(output_path);
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        DesktopBrowserAvailability::available(
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPrimitive::MacOsNsViewWebKit,
            DesktopBrowserSupport {
                navigation: true,
                page_info_diagnostics: true,
                capture: true,
                ..DesktopBrowserSupport::default()
            },
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let result = state.capture_recording_frame(recording_frame_request(
        "view_1",
        0,
        output_path,
    ));

    assert!(result.ok);
    let frame = result.frame.expect("frame should be present");
    let expected_output_path = expected_output_path
        .canonicalize()
        .expect("recording frame output path should exist");
    assert_eq!(frame.mime_type, "image/png");
    assert_eq!(frame.size_bytes, 4);
    assert_eq!(
        frame.path,
        expected_output_path.to_string_lossy().to_string()
    );
    assert!(result.error_code.is_none());
    // Reference-only: the captured bytes live on disk, never inline in the result.
    let written =
        fs::read(&expected_output_path).expect("recording frame should be written to disk");
    assert_eq!(written, vec![0x01, 0x02, 0x03, 0x04]);
    // No leftover partial file.
    assert!(!expected_output_path.with_extension("png.partial").exists());
}

#[test]
fn recording_frame_writer_rejects_traversal_out_of_recording_root() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let recording_root = temp_dir.path().join("recording-root");
    fs::create_dir_all(&recording_root).expect("recording root");
    let outside_path = temp_dir.path().join("escape.png");

    let result = write_recording_frame_file(&recording_root, "../escape.png", &[1, 2, 3, 4]);

    assert!(result.is_err());
    assert!(!outside_path.exists());
}

#[cfg(unix)]
#[test]
fn recording_frame_writer_rejects_symlink_escape_out_of_recording_root() {
    use std::os::unix::fs as unix_fs;

    let temp_dir = tempfile::tempdir().expect("tempdir");
    let recording_root = temp_dir.path().join("recording-root");
    let outside_dir = temp_dir.path().join("outside");
    fs::create_dir_all(&recording_root).expect("recording root");
    fs::create_dir_all(&outside_dir).expect("outside dir");
    unix_fs::symlink(&outside_dir, recording_root.join("linked-out")).expect("symlink");

    let result = write_recording_frame_file(&recording_root, "linked-out/frame.png", &[1, 2, 3, 4]);

    assert!(result.is_err());
    assert!(!outside_dir.join("frame.png").exists());
}

#[test]
fn recording_frame_writer_rejects_absolute_paths_outside_recording_root() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let recording_root = temp_dir.path().join("recording-root");
    let outside_path = temp_dir.path().join("outside.png");
    fs::create_dir_all(&recording_root).expect("recording root");

    let result = write_recording_frame_file(
        &recording_root,
        outside_path.to_string_lossy().as_ref(),
        &[1, 2, 3, 4],
    );

    assert!(result.is_err());
    assert!(!outside_path.exists());
}

#[test]
fn recording_frame_writer_writes_valid_relative_artifacts_inside_recording_root() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let recording_root = temp_dir.path().join("recording-root");
    fs::create_dir_all(&recording_root).expect("recording root");

    let output_path =
        write_recording_frame_file(&recording_root, "nested/frame.png", &[1, 2, 3, 4])
            .expect("valid in-root write");

    let canonical_root = recording_root.canonicalize().expect("canonical root");
    assert!(output_path.starts_with(&canonical_root));
    assert_eq!(
        fs::read(&output_path).expect("written frame"),
        vec![1, 2, 3, 4]
    );
    assert!(!output_path.with_extension("png.partial").exists());
}

#[test]
fn native_state_rejects_recording_frame_when_capture_unsupported() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let output_path = "frame_unsupported.png";
    let expected_output_path = temp_dir
        .path()
        .join(".happier")
        .join("tmp")
        .join("browser-recordings")
        .join(output_path);
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        DesktopBrowserAvailability::available(
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPrimitive::MacOsNsViewWebKit,
            DesktopBrowserSupport {
                navigation: true,
                capture: false,
                ..DesktopBrowserSupport::default()
            },
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    let result = state.capture_recording_frame(recording_frame_request(
        "view_1",
        0,
        output_path,
    ));

    assert!(!result.ok);
    assert_eq!(
        result.error_code,
        Some(DesktopBrowserCaptureErrorCode::CaptureUnsupported)
    );
    assert!(!expected_output_path.exists());
}

#[test]
fn native_state_rejects_capture_for_closed_view() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        DesktopBrowserAvailability::available(
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPrimitive::MacOsNsViewWebKit,
            DesktopBrowserSupport {
                navigation: true,
                capture: true,
                ..DesktopBrowserSupport::default()
            },
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    let result = state.capture_snapshot(capture_request("missing_view", 0));

    assert!(!result.ok);
    assert_eq!(
        result.error_code,
        Some(DesktopBrowserCaptureErrorCode::ViewUnavailable)
    );
    assert!(result.snapshot.is_none());
    assert!(host.log.events().is_empty());
}

#[test]
fn native_state_rejects_capture_when_navigation_generation_is_stale() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        DesktopBrowserAvailability::available(
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPrimitive::MacOsNsViewWebKit,
            DesktopBrowserSupport {
                navigation: true,
                capture: true,
                ..DesktopBrowserSupport::default()
            },
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );
    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );
    assert!(
        state
            .navigate(navigate_request("view_1", "https://example.test/next"))
            .ok
    );

    let result = state.capture_snapshot(capture_request("view_1", 0));

    assert!(!result.ok);
    assert_eq!(
        result.error_code,
        Some(DesktopBrowserCaptureErrorCode::StaleNavigation)
    );
    assert!(result.snapshot.is_none());
    assert!(host
        .log
        .events()
        .iter()
        .all(|event| !matches!(event, FakeWebViewEvent::Captured { .. })));
}

#[test]
fn native_state_rejects_capture_when_native_callbacks_change_page_before_capture() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        DesktopBrowserAvailability::available(
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPrimitive::MacOsNsViewWebKit,
            DesktopBrowserSupport {
                navigation: true,
                capture: true,
                ..DesktopBrowserSupport::default()
            },
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );
    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    host.simulate_native_navigation("view_1", "https://example.test/native-link");
    let result = state.capture_snapshot(capture_request("view_1", 0));

    assert!(!result.ok);
    assert_eq!(
        result.error_code,
        Some(DesktopBrowserCaptureErrorCode::StaleNavigation)
    );
    assert!(result.snapshot.is_none());
    assert!(host
        .log
        .events()
        .iter()
        .all(|event| !matches!(event, FakeWebViewEvent::Captured { .. })));
}

#[test]
fn native_state_rejects_capture_when_view_navigates_while_capture_is_pending() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let state_holder: Arc<Mutex<Option<Arc<DesktopBrowserState>>>> = Arc::new(Mutex::new(None));
    let state_for_hook = state_holder.clone();
    let host = FakeWebViewHost::with_capture_hook(move || {
        let state = state_for_hook
            .lock()
            .expect("state holder lock poisoned")
            .as_ref()
            .expect("state should be installed before capture")
            .clone();
        assert!(
            state
                .navigate(navigate_request(
                    "view_1",
                    "https://example.test/during-capture"
                ))
                .ok
        );
    });
    let state = Arc::new(DesktopBrowserState::for_test(
        DesktopBrowserAvailability::available(
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPrimitive::MacOsNsViewWebKit,
            DesktopBrowserSupport {
                navigation: true,
                capture: true,
                ..DesktopBrowserSupport::default()
            },
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    ));
    *state_holder.lock().expect("state holder lock poisoned") = Some(state.clone());
    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let result = state.capture_snapshot(capture_request("view_1", 0));

    assert!(!result.ok);
    assert_eq!(
        result.error_code,
        Some(DesktopBrowserCaptureErrorCode::StaleNavigation)
    );
    assert!(result.snapshot.is_none());
    assert!(host.log.events().contains(&FakeWebViewEvent::Captured {
        view_id: "view_1".to_string(),
    }));
}

#[test]
fn native_state_rejects_capture_when_native_callbacks_change_page_during_capture() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host_holder: Arc<Mutex<Option<FakeWebViewHost>>> = Arc::new(Mutex::new(None));
    let host_for_hook = host_holder.clone();
    let host = FakeWebViewHost::with_capture_hook(move || {
        let host = host_for_hook
            .lock()
            .expect("host holder lock poisoned")
            .as_ref()
            .expect("host should be installed before capture")
            .clone();
        host.simulate_native_navigation("view_1", "https://example.test/native-during-capture");
    });
    *host_holder.lock().expect("host holder lock poisoned") = Some(host.clone());
    let state = DesktopBrowserState::for_test(
        DesktopBrowserAvailability::available(
            DesktopBrowserPlatform::MacOs,
            DesktopBrowserPrimitive::MacOsNsViewWebKit,
            DesktopBrowserSupport {
                navigation: true,
                capture: true,
                ..DesktopBrowserSupport::default()
            },
        ),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );
    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let result = state.capture_snapshot(capture_request("view_1", 0));

    assert!(!result.ok);
    assert_eq!(
        result.error_code,
        Some(DesktopBrowserCaptureErrorCode::StaleNavigation)
    );
    assert!(result.snapshot.is_none());
    assert!(host.log.events().contains(&FakeWebViewEvent::Captured {
        view_id: "view_1".to_string(),
    }));
}

#[test]
fn native_state_records_rejected_navigation_without_loading_privileged_url() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let result = state.navigate(navigate_request("view_1", "file:///etc/passwd"));

    assert!(!result.ok);
    let page = state
        .get_page_info(view_request("view_1"))
        .page_info
        .expect("page info should remain readable for existing view");
    assert_eq!(page.requested_url, "https://example.test");
    assert_eq!(page.current_url.as_deref(), Some("https://example.test"));
    assert_eq!(
        page.last_rejected_navigation
            .as_ref()
            .map(|event| event.url.as_str()),
        Some("file:///etc/passwd")
    );
    assert!(host
        .log
        .events()
        .iter()
        .all(|event| !matches!(event, FakeWebViewEvent::Navigated { url, .. } if url == "file:///etc/passwd")));
}

#[test]
fn native_state_closes_views_and_releases_unused_profiles() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );
    assert!(state.close_view(view_request("view_1")).ok);

    assert_eq!(state.view_count(), 0);
    assert_eq!(state.profile_count(), 0);
    assert!(host.log.events().contains(&FakeWebViewEvent::Dropped {
        view_id: "view_1".to_string(),
    }));
}

#[test]
fn duplicate_open_replaces_the_existing_view_deterministically() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request(
                "view_1",
                "profile_1",
                "https://example.test/one"
            ))
            .ok
    );
    assert!(
        state
            .open_view(open_request(
                "view_1",
                "profile_2",
                "https://example.test/two"
            ))
            .ok
    );

    assert_eq!(state.view_count(), 1);
    assert_eq!(state.profile_count(), 1);
    let events = host.log.events();
    assert_eq!(events.len(), 3);
    assert!(matches!(
        events[0],
        FakeWebViewEvent::Created {
            ref view_id,
            ref url,
            ..
        } if view_id == "view_1" && url == "https://example.test/one"
    ));
    assert_eq!(
        events[1],
        FakeWebViewEvent::Dropped {
            view_id: "view_1".to_string(),
        }
    );
    assert!(matches!(
        events[2],
        FakeWebViewEvent::Created {
            ref view_id,
            ref url,
            ..
        } if view_id == "view_1" && url == "https://example.test/two"
    ));
    let first_profile_dir = match &events[0] {
        FakeWebViewEvent::Created { profile_dir, .. } => profile_dir,
        _ => panic!("expected created event"),
    };
    let second_profile_dir = match &events[2] {
        FakeWebViewEvent::Created { profile_dir, .. } => profile_dir,
        _ => panic!("expected created event"),
    };
    assert_ne!(first_profile_dir, second_profile_dir);
    assert!(!first_profile_dir.ends_with("profile_1"));
    assert!(!second_profile_dir.ends_with("profile_2"));
}

#[test]
fn native_state_keeps_devtools_fail_closed_when_unsupported() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let result = state.open_devtools(view_request("view_1"));

    assert!(!result.ok);
    assert!(!host
        .log
        .events()
        .iter()
        .any(|event| matches!(event, FakeWebViewEvent::Devtools { .. })));
}

#[test]
fn availability_for_native_platforms_advertises_only_implemented_browser_families() {
    for (availability, capture_supported) in [
        (
            resolve_desktop_browser_strategy_for_runtime(
                DesktopBrowserPlatform::MacOs,
                DesktopBrowserRuntimeSupport {
                    macos_custom_data_store_identifiers: true,
                },
            ),
            true,
        ),
        (
            resolve_desktop_browser_strategy_for_runtime(
                DesktopBrowserPlatform::Windows,
                native_child_embedding_runtime_support(),
            ),
            false,
        ),
        (
            resolve_desktop_browser_strategy_for_runtime(
                DesktopBrowserPlatform::LinuxX11,
                native_child_embedding_runtime_support(),
            ),
            false,
        ),
    ] {
        assert!(availability.available);
        assert!(availability.supports.navigation);
        assert!(!availability.privileged_ipc);
        assert_eq!(availability.supports.capture, capture_supported);
        assert!(!availability.supports.recording);
        assert!(availability.supports.automation);
        assert!(availability.supports.go_back_forward);
        assert!(availability.supports.reload);
        assert!(availability.supports.stop);
    }

    let wayland = resolve_desktop_browser_strategy(DesktopBrowserPlatform::LinuxWayland);
    assert!(!wayland.available);
    assert_eq!(
        wayland.disabled_reasons,
        vec![DesktopBrowserDisabledReason::LinuxWaylandGtkEmbeddingUnimplemented]
    );
}

#[test]
fn native_state_buffers_and_drains_injected_diagnostics_messages() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request_with_diagnostics(
                "view_1",
                "profile_1",
                "https://example.test",
                "window.__happierDiagnostics__ = true;",
            ))
            .ok
    );

    host.simulate_diagnostics_post("view_1", "{\"batch\":1}");
    host.simulate_diagnostics_post("view_1", "{\"batch\":2}");

    let drained = state.drain_diagnostics(view_request("view_1"));
    assert!(drained.ok);
    // The native side forwards the raw posted strings verbatim, in order, without parsing them.
    assert_eq!(drained.messages, vec!["{\"batch\":1}", "{\"batch\":2}"]);

    // Drain clears the buffer: a second drain on an idle view returns no messages but stays ok.
    let drained_again = state.drain_diagnostics(view_request("view_1"));
    assert!(drained_again.ok);
    assert!(drained_again.messages.is_empty());
}

#[test]
fn native_state_drain_diagnostics_reports_not_found_for_views_without_diagnostics() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    // A view opened without a diagnostics init script has no buffer: drain returns ok:false with no
    // messages rather than erroring, so the bridge can poll uniformly. Parity with today's path.
    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );
    let no_diagnostics = state.drain_diagnostics(view_request("view_1"));
    assert!(!no_diagnostics.ok);
    assert!(no_diagnostics.messages.is_empty());

    // An entirely unknown view is likewise a non-erroring ok:false with empty messages.
    let missing = state.drain_diagnostics(view_request("missing_view"));
    assert!(!missing.ok);
    assert!(missing.messages.is_empty());
}

#[test]
fn native_state_treats_blank_diagnostics_init_script_as_disabled() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    // A whitespace-only script is treated as absent, so no diagnostics wiring is attached.
    assert!(
        state
            .open_view(open_request_with_diagnostics(
                "view_1",
                "profile_1",
                "https://example.test",
                "   \n  ",
            ))
            .ok
    );

    let drained = state.drain_diagnostics(view_request("view_1"));
    assert!(!drained.ok);
    assert!(drained.messages.is_empty());
}

#[test]
fn native_state_caps_buffered_diagnostics_by_dropping_oldest() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request_with_diagnostics(
                "view_1",
                "profile_1",
                "https://example.test",
                "window.__happierDiagnostics__ = true;",
            ))
            .ok
    );

    let overflow = super::DESKTOP_BROWSER_DIAGNOSTICS_BUFFER_CAP + 5;
    for index in 0..overflow {
        host.simulate_diagnostics_post("view_1", &format!("msg-{index}"));
    }

    let drained = state.drain_diagnostics(view_request("view_1"));
    assert!(drained.ok);
    assert_eq!(
        drained.messages.len(),
        super::DESKTOP_BROWSER_DIAGNOSTICS_BUFFER_CAP
    );
    // The oldest 5 were dropped; the buffer retains the most recent cap entries in order.
    assert_eq!(serde_json::to_value(&drained).unwrap()["droppedMessageCount"], 5);
    assert_eq!(drained.messages.first().map(String::as_str), Some("msg-5"));
    assert_eq!(
        drained.messages.last().map(String::as_str),
        Some(format!("msg-{}", overflow - 1).as_str())
    );
}

#[test]
fn native_state_caps_buffered_diagnostics_by_aggregate_bytes() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request_with_diagnostics(
                "view_1",
                "profile_1",
                "https://example.test",
                "window.__happierDiagnostics__ = true;",
            ))
            .ok
    );

    // Each envelope is 512 KiB; the aggregate byte cap is 8 MiB. Posting 32 of them is 16 MiB of
    // raw payload, double the budget, while staying far under the 2000-entry count cap. The byte
    // budget must do the bounding here, not the count cap.
    let envelope_bytes = 512 * 1024;
    let envelope = "a".repeat(envelope_bytes);
    let posts = 32;
    for _ in 0..posts {
        host.simulate_diagnostics_post("view_1", &envelope);
    }

    let drained = state.drain_diagnostics(view_request("view_1"));
    assert!(drained.ok);
    let buffered_bytes: usize = drained.messages.iter().map(String::len).sum();
    assert!(
        buffered_bytes <= super::DESKTOP_BROWSER_DIAGNOSTICS_BYTES_CAP,
        "buffered diagnostics ({buffered_bytes} bytes) must stay under the aggregate byte cap",
    );
    // The count cap was never the binding constraint: far fewer than the count cap survive once the
    // byte budget evicts the oldest envelopes.
    assert!(drained.messages.len() < posts);
    assert_eq!(
        serde_json::to_value(&drained).unwrap()["droppedMessageCount"],
        posts - drained.messages.len()
    );
    host.simulate_diagnostics_post("view_1", &envelope);
    let next = state.drain_diagnostics(view_request("view_1"));
    assert_eq!(next.messages.len(), 1);
    assert_eq!(serde_json::to_value(next).unwrap()["droppedMessageCount"], 0);
}

#[test]
fn native_state_drops_oversized_diagnostics_envelope() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );
    let events = Arc::new(Mutex::new(Vec::new()));
    let observed = events.clone();
    state.inner.lock().unwrap().event_senders.insert(
        super::view_key("browser_session_1", "view_1"),
        super::DesktopBrowserEventSender(Arc::new(move |event| {
            observed.lock().unwrap().push(event);
        })),
    );

    assert!(
        state
            .open_view(open_request_with_diagnostics(
                "view_1",
                "profile_1",
                "https://example.test",
                "window.__happierDiagnostics__ = true;",
            ))
            .ok
    );

    // A single multi-MB envelope exceeds the per-message ceiling and is dropped outright so it can
    // never evict the rest of the buffer or pin unbounded heap.
    let oversized = "b".repeat(super::DESKTOP_BROWSER_DIAGNOSTICS_MAX_MESSAGE_BYTES + 1);
    events.lock().unwrap().clear();
    host.simulate_diagnostics_post("view_1", &oversized);
    assert!(matches!(
        events.lock().unwrap().as_slice(),
        [super::DesktopBrowserViewEvent::DiagnosticsAvailable { .. }]
    ));
    host.simulate_diagnostics_post("view_1", "{\"kept\":true}");

    let drained = state.drain_diagnostics(view_request("view_1"));
    assert!(drained.ok);
    assert_eq!(drained.messages.len(), 1);
    assert_eq!(serde_json::to_value(&drained).unwrap()["droppedMessageCount"], 1);
    assert_eq!(
        drained.messages.first().map(String::as_str),
        Some("{\"kept\":true}")
    );
    let next = state.drain_diagnostics(view_request("view_1"));
    assert_eq!(serde_json::to_value(&next).unwrap()["droppedMessageCount"], 0);
}

#[test]
fn native_state_drops_diagnostics_buffer_when_view_closes() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request_with_diagnostics(
                "view_1",
                "profile_1",
                "https://example.test",
                "window.__happierDiagnostics__ = true;",
            ))
            .ok
    );
    host.simulate_diagnostics_post("view_1", "{\"batch\":1}");
    assert!(state.close_view(view_request("view_1")).ok);

    // After close the buffer is gone, so drain falls back to the non-erroring not-found result.
    let drained = state.drain_diagnostics(view_request("view_1"));
    assert!(!drained.ok);
    assert!(drained.messages.is_empty());
}

#[test]
fn native_state_eval_script_pushes_script_to_known_view() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let result = state.eval_script(eval_request("view_1", "window.__happierEval__(1 + 1);"));
    assert!(result.ok);

    // The exact JS reached the webview fire-and-forget; the fake handle recorded it.
    assert_eq!(
        host.last_script("view_1").as_deref(),
        Some("window.__happierEval__(1 + 1);")
    );
}

#[test]
fn native_state_eval_script_reports_not_found_for_unknown_view() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    // Eval on a view that was never opened is a non-erroring ok:false; nothing is dispatched.
    let result = state.eval_script(eval_request("missing_view", "window.noop();"));
    assert!(!result.ok);
    assert!(host.last_script("missing_view").is_none());
}

#[test]
fn native_state_eval_script_reports_not_found_for_blank_script() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    // A whitespace-only script is a no-op request: ok:false without reaching the webview.
    let result = state.eval_script(eval_request("view_1", "   \n  "));
    assert!(!result.ok);
    assert!(host.last_script("view_1").is_none());
}

#[test]
fn native_state_eval_script_gated_off_when_diagnostics_unsupported() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let host = FakeWebViewHost::new(false);
    // Diagnostics-channel support is the parity gate: without it, eval returns ok:false even for a
    // known view because the result round-trip has nowhere to land.
    let availability = DesktopBrowserAvailability::available(
        DesktopBrowserPlatform::Windows,
        DesktopBrowserPrimitive::WindowsHwndWebView2,
        DesktopBrowserSupport {
            navigation: true,
            page_info_diagnostics: false,
            ..DesktopBrowserSupport::default()
        },
    );
    let state = DesktopBrowserState::for_test(
        availability,
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );

    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );

    let result = state.eval_script(eval_request("view_1", "window.noop();"));
    assert!(!result.ok);
    assert!(host.last_script("view_1").is_none());
}

#[test]
fn native_snapshot_completion_accepts_callback_after_one_second() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let pending = Arc::new(Mutex::new(None));
    let host = FakeWebViewHost {
        deferred_capture: Some(pending.clone()),
        ..FakeWebViewHost::new(false)
    };
    let mut availability = available_test_availability();
    availability.supports.capture = true;
    let state = DesktopBrowserState::for_test(
        availability,
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );
    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );
    let mut receiver = state
        .start_view_capture(super::view_key("browser_session_1", "view_1"), 0)
        .expect("scheduled capture");
    assert!(matches!(
        receiver.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Empty)
    ));
    // The owner returns while native completion is pending, allowing other view commands.
    assert!(state.set_view_bounds(bounds_request("view_1", true)).ok);
    std::thread::sleep(std::time::Duration::from_secs(3));
    pending
        .lock()
        .expect("pending callback")
        .take()
        .expect("native completion")(
        host.capture_result.lock().expect("capture result").clone()
    );
    let capture = tauri::async_runtime::block_on(super::await_native_capture(Ok(receiver)));
    let result = state.finish_view_snapshot(capture_request("view_1", 0), capture);
    assert!(result.ok);
    assert_eq!(
        result
            .snapshot
            .expect("completed snapshot")
            .capture_request_id,
        "capture_request_1"
    );
}

#[test]
fn native_snapshot_pending_completion_preserves_navigation_and_channel_errors() {
    for action in ["navigate", "close", "drop"] {
        let temp_dir = tempfile::tempdir().expect("tempdir");
        let pending = Arc::new(Mutex::new(None));
        let host = FakeWebViewHost {
            deferred_capture: Some(pending.clone()),
            ..FakeWebViewHost::new(false)
        };
        let mut availability = available_test_availability();
        availability.supports.capture = true;
        let state = DesktopBrowserState::for_test(
            availability,
            temp_dir.path().to_path_buf(),
            Box::new(host.clone()),
        );
        assert!(
            state
                .open_view(open_request("view_1", "profile_1", "https://example.test"))
                .ok
        );
        let receiver = state
            .start_view_capture(super::view_key("browser_session_1", "view_1"), 0)
            .expect("scheduled capture");
        let expected = match action {
            "navigate" => {
                assert!(
                    state
                        .navigate(navigate_request("view_1", "https://example.test/next"))
                        .ok
                );
                DesktopBrowserCaptureErrorCode::StaleNavigation
            }
            "close" => {
                assert!(state.close_view_by_id(view_request("view_1")).ok);
                DesktopBrowserCaptureErrorCode::ViewUnavailable
            }
            _ => DesktopBrowserCaptureErrorCode::CaptureFailed,
        };
        let completion = pending
            .lock()
            .expect("pending callback")
            .take()
            .expect("native completion");
        if action == "drop" {
            drop(completion);
        } else {
            completion(host.capture_result.lock().expect("capture result").clone());
        }
        let capture = tauri::async_runtime::block_on(super::await_native_capture(Ok(receiver)));
        let result = state.finish_view_snapshot(capture_request("view_1", 0), capture);
        assert!(!result.ok);
        assert!(result.snapshot.is_none());
        assert_eq!(result.error_code, Some(expected));
    }
}

#[test]
fn native_state_pending_source_privacy_handles_closed_view_and_dropped_callback() {
    for close_view in [true, false] {
        let temp_dir = tempfile::tempdir().expect("tempdir");
        let pending = Arc::new(Mutex::new(None));
        let host = FakeWebViewHost {
            deferred_privacy: Some(pending.clone()),
            ..FakeWebViewHost::new(false)
        };
        let mut availability = available_test_availability();
        availability.supports.capture = true;
        let state = DesktopBrowserState::for_test(
            availability,
            temp_dir.path().to_path_buf(),
            Box::new(host.clone()),
        );
        assert!(
            state
                .open_view(open_request("view_1", "profile_1", "https://example.test"))
                .ok
        );
        let receiver = state
            .start_view_capture(super::view_key("browser_session_1", "view_1"), 0)
            .expect("scheduled probe");
        let completion = pending
            .lock()
            .expect("pending probe")
            .take()
            .expect("native evaluation completion");
        let expected = if close_view {
            assert!(state.close_view_by_id(view_request("view_1")).ok);
            completion("false".to_string());
            DesktopBrowserCaptureErrorCode::ViewUnavailable
        } else {
            // Wry drops the evaluation callback when it queues a pending document's script.
            drop(completion);
            DesktopBrowserCaptureErrorCode::CaptureFailed
        };
        let capture = tauri::async_runtime::block_on(super::await_native_capture(Ok(receiver)));
        let result = state.finish_view_snapshot(capture_request("view_1", 0), capture);
        assert!(!result.ok);
        assert_eq!(result.error_code, Some(expected));
        assert!(host
            .log
            .events()
            .iter()
            .all(|event| !matches!(event, FakeWebViewEvent::Captured { .. })));
    }
}

#[test]
fn native_state_pending_source_privacy_cannot_admit_reopened_view_pixels() {
    let temp_dir = tempfile::tempdir().expect("tempdir");
    let pending = Arc::new(Mutex::new(None));
    let host = FakeWebViewHost {
        deferred_privacy: Some(pending.clone()),
        ..FakeWebViewHost::new(false)
    };
    let mut availability = available_test_availability();
    availability.supports.capture = true;
    let state = DesktopBrowserState::for_test(
        availability,
        temp_dir.path().to_path_buf(),
        Box::new(host.clone()),
    );
    assert!(
        state
            .open_view(open_request("view_1", "profile_1", "https://example.test"))
            .ok
    );
    let receiver = state
        .start_view_capture(super::view_key("browser_session_1", "view_1"), 0)
        .expect("scheduled original probe");
    let completion = pending
        .lock()
        .expect("pending probe")
        .take()
        .expect("original evaluation completion");
    assert!(state.close_view_by_id(view_request("view_1")).ok);
    *host.privacy_result.lock().expect("source privacy") = "true".to_string();
    assert!(
        state
            .open_view(open_request(
                "view_1",
                "profile_1",
                "https://example.test/sensitive"
            ))
            .ok
    );
    completion("false".to_string());
    let capture = tauri::async_runtime::block_on(super::await_native_capture(Ok(receiver)));
    let result = state.finish_view_recording_frame(
        recording_frame_request("view_1", 0, "recordings/replaced.png"),
        capture,
    );
    assert!(
        !result.ok,
        "original page's privacy result cannot admit replacement pixels"
    );
    assert!(host
        .log
        .events()
        .iter()
        .all(|event| !matches!(event, FakeWebViewEvent::Captured { .. })));
}

#[test]
fn native_snapshot_completion_cannot_survive_source_replacement() {
    for replace_after_completion in [false, true] {
        let temp_dir = tempfile::tempdir().expect("tempdir");
        let pending = Arc::new(Mutex::new(None));
        let host = FakeWebViewHost {
            deferred_capture: Some(pending.clone()),
            ..FakeWebViewHost::new(false)
        };
        let mut availability = available_test_availability();
        availability.supports.capture = true;
        let state = DesktopBrowserState::for_test(
            availability,
            temp_dir.path().to_path_buf(),
            Box::new(host.clone()),
        );
        assert!(
            state
                .open_view(open_request("view_1", "profile_1", "https://example.test"))
                .ok
        );
        let receiver = state
            .start_view_capture(super::view_key("browser_session_1", "view_1"), 0)
            .expect("scheduled capture");
        let completion = pending
            .lock()
            .expect("pending capture")
            .take()
            .expect("native completion");
        let replace = || {
            assert!(state.close_view_by_id(view_request("view_1")).ok);
            assert!(
                state
                    .open_view(open_request(
                        "view_1",
                        "profile_1",
                        "https://example.test/replacement"
                    ))
                    .ok
            );
        };
        if !replace_after_completion {
            replace();
        }
        completion(host.capture_result.lock().expect("capture result").clone());
        if replace_after_completion {
            replace();
        }
        let capture = tauri::async_runtime::block_on(super::await_native_capture(Ok(receiver)));
        let result = state.finish_view_snapshot(capture_request("view_1", 0), capture);
        assert!(
            !result.ok,
            "a replacement cannot inherit the original capture"
        );
        assert!(result.snapshot.is_none());
    }
}

#[test]
fn native_login_cookie_import_keeps_attributes_partial_results_and_exact_destination() {
    use super::login_cookies::{CookieApplyRequest, CookieApplyResult};
    let host = FakeWebViewHost::new(false);
    let log = host.log.clone();
    let root = tempfile::tempdir().unwrap();
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        root.path().to_path_buf(),
        Box::new(host),
    );
    assert!(
        state
            .open_view(open_request("view_1", "selected", "https://example.test"))
            .ok
    );
    assert!(
        state
            .open_view(open_request("view_2", "other", "https://example.test"))
            .ok
    );
    let operand = serde_json::json!({"browserSessionId":"browser_session_1", "viewId":"view_1", "profileId":"selected", "cookies":[
        {"name":"session", "value":"private-cookie-sentinel", "domain":".example.test", "path":"/account", "secure":true, "httpOnly":true, "sameSite":"Strict", "expires":2000000000.0},
        {"name":"refused", "value":"private-cookie-sentinel", "domain":"example.test", "path":"/", "secure":false, "httpOnly":false, "sameSite":"Lax"}
    ]});
    let result = tauri::async_runtime::block_on(state.apply_login_cookies_for_test(
        serde_json::from_value::<CookieApplyRequest>(operand.clone()).unwrap(),
    ));
    let json = serde_json::to_value(&result).unwrap();
    assert_eq!(
        json,
        serde_json::json!({"status":"completed", "records":[
            {"domain":".example.test", "name":"session", "status":"imported"},
            {"domain":"example.test", "name":"refused", "status":"failed", "code":"import_failed"}
        ]})
    );
    assert!(!json.to_string().contains("private-cookie-sentinel"));
    let written: Vec<_> = log
        .events()
        .into_iter()
        .filter_map(|event| match event {
            FakeWebViewEvent::Cookie { view_id, cookie } => Some((view_id, cookie)),
            _ => None,
        })
        .collect();
    assert_eq!(written.len(), 2);
    for (view_id, cookie) in &written {
        assert_eq!(view_id, "view_1");
        assert!(operand["cookies"].as_array().unwrap().contains(cookie));
    }
    for (field, value, code) in [
        ("profileId", "other", "profile_mismatch"),
        ("browserSessionId", "other", "destination_unavailable"),
        ("viewId", "missing", "destination_unavailable"),
    ] {
        let mut wrong = operand.clone();
        wrong[field] = value.into();
        let result = tauri::async_runtime::block_on(
            state.apply_login_cookies_for_test(serde_json::from_value(wrong).unwrap()),
        );
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::json!({"status":"unavailable","code":code})
        );
    }
    let mut probe = operand;
    probe["cookies"] = serde_json::json!([]);
    assert_eq!(
        tauri::async_runtime::block_on(
            state.apply_login_cookies_for_test(serde_json::from_value(probe).unwrap())
        ),
        CookieApplyResult::Completed { records: vec![] }
    );
    assert_eq!(
        log.events()
            .iter()
            .filter(|e| matches!(e, FakeWebViewEvent::Cookie { .. }))
            .count(),
        2
    );
}

#[test]
fn native_login_cookie_import_waits_for_os_completion_and_reports_lost_completion() {
    use std::{
        future::Future,
        pin::pin,
        task::{Context, Poll, Waker},
    };
    let host = FakeWebViewHost::new(false);
    let completion = host.cookie_completion.clone();
    let root = tempfile::tempdir().unwrap();
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        root.path().to_path_buf(),
        Box::new(host),
    );
    assert!(
        state
            .open_view(open_request("view_1", "selected", "https://example.test"))
            .ok
    );
    let request = serde_json::from_value(serde_json::json!({"browserSessionId":"browser_session_1","viewId":"view_1","profileId":"selected","cookies":[
        {"name":"pending","value":"private-cookie-sentinel","domain":"example.test","path":"/","secure":true,"httpOnly":true},
        {"name":"unknown","value":"private-cookie-sentinel","domain":"example.test","path":"/","secure":true,"httpOnly":true}
    ]})).unwrap();
    let mut future = pin!(state.apply_login_cookies_for_test(request));
    let mut context = Context::from_waker(Waker::noop());
    assert!(future.as_mut().poll(&mut context).is_pending());
    completion.lock().unwrap().take().unwrap()(Ok(()));
    let Poll::Ready(result) = future.as_mut().poll(&mut context) else {
        panic!("native completion must settle import")
    };
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        serde_json::json!({"status":"completed","records":[
            {"domain":"example.test","name":"pending","status":"imported"},
            {"domain":"example.test","name":"unknown","status":"failed","code":"import_unknown"}
        ]})
    );
}

#[test]
fn native_login_passkey_availability_uses_os_provider_and_exact_profile_binding() {
    use super::login_cookies::{native_passkeys_for_platform, NativeLoginDestination};
    for (platform, expected) in [
        (
            DesktopBrowserPlatform::Windows,
            serde_json::json!({"status":"available"}),
        ),
        (
            DesktopBrowserPlatform::MacOs,
            serde_json::json!({"status":"unavailable","code":"passkey_import_unavailable"}),
        ),
        (
            DesktopBrowserPlatform::LinuxX11,
            serde_json::json!({"status":"unavailable","code":"engine_unsupported"}),
        ),
        (
            DesktopBrowserPlatform::LinuxWayland,
            serde_json::json!({"status":"unavailable","code":"engine_unsupported"}),
        ),
    ] {
        assert_eq!(
            serde_json::to_value(native_passkeys_for_platform(platform)).unwrap(),
            expected
        );
    }
    let root = tempfile::tempdir().unwrap();
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        root.path().to_path_buf(),
        Box::new(FakeWebViewHost::new(false)),
    );
    assert!(
        state
            .open_view(open_request("view_1", "selected", "https://example.test"))
            .ok
    );
    for (session, profile, expected) in [
        (
            "browser_session_1",
            "selected",
            serde_json::json!({"status":"available"}),
        ),
        (
            "browser_session_1",
            "other",
            serde_json::json!({"status":"unavailable","code":"profile_mismatch"}),
        ),
        (
            "other",
            "selected",
            serde_json::json!({"status":"unavailable","code":"destination_unavailable"}),
        ),
    ] {
        assert_eq!(
            serde_json::to_value(state.native_passkey_availability(NativeLoginDestination {
                browser_session_id: session.into(),
                view_id: "view_1".into(),
                profile_id: profile.into()
            }))
            .unwrap(),
            expected
        );
    }
}
#[test]
fn native_login_cookie_import_close_invalidates_binding_and_reopen_preserves_local_profile() {
    let host = FakeWebViewHost::new(false);
    let log = host.log.clone();
    let root = tempfile::tempdir().unwrap();
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        root.path().to_path_buf(),
        Box::new(host),
    );
    let profile_id = "browser_profile_local";
    let profile_dir = state.profile_dir_for_id(profile_id);
    fs::create_dir_all(&profile_dir).unwrap();
    let persisted = profile_dir.join("persisted-cookie-store-fixture");
    fs::write(&persisted, b"persistent-profile-fixture").unwrap();
    assert!(
        state
            .open_view(open_request("view_1", profile_id, "https://example.test"))
            .ok
    );
    let request = serde_json::json!({
        "browserSessionId":"browser_session_1", "viewId":"view_1", "profileId":profile_id,
        "cookies":[{"name":"session", "value":"private-cookie-sentinel", "domain":"example.test", "path":"/", "secure":true, "httpOnly":true}]
    });
    assert!(state.close_view_by_id(view_request("view_1")).ok);
    let result = tauri::async_runtime::block_on(
        state.apply_login_cookies_for_test(serde_json::from_value(request.clone()).unwrap()),
    );
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        serde_json::json!({"status":"unavailable", "code":"destination_unavailable"})
    );
    assert!(!log
        .events()
        .iter()
        .any(|event| matches!(event, FakeWebViewEvent::Cookie { .. })));
    assert_eq!(fs::read(&persisted).unwrap(), b"persistent-profile-fixture");
    assert!(
        state
            .open_view(open_request("view_1", profile_id, "https://example.test"))
            .ok
    );
    assert_eq!(state.profile_dir_for_id(profile_id), profile_dir);
    let result = tauri::async_runtime::block_on(
        state.apply_login_cookies_for_test(serde_json::from_value(request).unwrap()),
    );
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        serde_json::json!({"status":"completed", "records":[{"domain":"example.test", "name":"session", "status":"imported"}]})
    );
    assert_eq!(fs::read(&persisted).unwrap(), b"persistent-profile-fixture");
}

#[test]
fn browser_snapshot_ipc_frame_transfers_raw_png_bytes_without_base64_bloat() {
    let raw_png: Vec<u8> = (0..(512 * 1024))
        .map(|i| ((i * 31 + 17) & 0xff) as u8)
        .collect();
    let snap = DesktopBrowserCapturedSnapshot {
        browser_session_id: "browser_session_1".into(),
        view_id: "view_1".into(),
        navigation_generation: 7,
        capture_request_id: "capture_request_1".into(),
        captured_at_ms: 123_456,
        mime_type: "image/png".into(),
        width: 1440,
        height: 900,
        scale_factor: 2.0,
        size_bytes: raw_png.len(),
        bytes: raw_png.clone(),
    };
    let result = super::DesktopBrowserCaptureSnapshotResult::success(
        available_test_availability(),
        snap,
    );
    let frame = super::encode_snapshot_ipc_frame(&result).expect("encode binary IPC frame");

    let head_len = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
    let head_json: serde_json::Value =
        serde_json::from_slice(&frame[4..4 + head_len]).expect("valid JSON head");
    let body = &frame[4 + head_len..];


    assert_eq!(head_json["ok"], true);
    assert_eq!(head_json["snapshot"]["sizeBytes"], raw_png.len());
    assert!(
        head_json["snapshot"].get("bytesBase64").is_none(),
        "binary IPC head must not carry base64 bytes"
    );
    assert!(
        head_json["snapshot"].get("bytes").is_none(),
        "binary IPC head must not JSON-serialize raw bytes"
    );
    assert_eq!(body, raw_png.as_slice());
    assert!(
        frame.len() < raw_png.len() + 1024,
        "binary frame overhead must stay under 1 KiB (got {} overhead bytes)",
        frame.len() - raw_png.len()
    );

    // Error frames carry JSON head + 0 body bytes.
    let err_result = super::DesktopBrowserCaptureSnapshotResult::unavailable(
        available_test_availability(),
        super::DesktopBrowserCaptureErrorCode::StaleNavigation,
    );
    let err_frame = super::encode_snapshot_ipc_frame(&err_result).expect("encode error frame");
    let err_head_len = u32::from_le_bytes(err_frame[..4].try_into().unwrap()) as usize;
    assert_eq!(err_frame.len(), 4 + err_head_len);
    let err_head: serde_json::Value =
        serde_json::from_slice(&err_frame[4..4 + err_head_len]).unwrap();
    assert_eq!(err_head["ok"], false);
    assert_eq!(err_head["errorCode"], "staleNavigation");
}


#[test]
fn diagnostics_sink_coalesces_burst_notifications_until_drained_and_rearms_after_drain() {
    use std::sync::Arc;
    let events = Arc::new(Mutex::new(Vec::new()));
    let observed = events.clone();
    let buffer = Arc::new(Mutex::new(super::diagnostics::DiagnosticsQueue::default()));
    let key = super::DesktopBrowserViewKey {
        browser_session_id: "sess_1".into(),
        view_id: "view_1".into(),
    };
    let sink = super::DesktopBrowserDiagnosticsSink::Enabled {
        init_script: String::new(),
        buffer: buffer.clone(),
        notifier: Some((
            key,
            super::DesktopBrowserEventSender(Arc::new(move |ev| {
                observed.lock().unwrap().push(ev);
            })),
        )),
    };
    for i in 0..50 {
        sink.record_message(format!("{{\"seq\":{i}}}"));
    }
    assert_eq!(events.lock().unwrap().len(), 1, "burst before drain must emit exactly 1 notification");
    let (drained, dropped) = buffer.lock().unwrap().drain();
    assert_eq!(drained.len(), 50);
    assert_eq!(dropped, 0);

    sink.record_message("{\"seq\":50}".to_string());
    assert_eq!(events.lock().unwrap().len(), 2, "drain must re-arm edge-triggered notification");
}

#[test]
fn encode_rgba_png_produces_valid_png_with_fast_compression() {
    let rgba = vec![255u8; 4 * 4 * 4];
    let png = super::encode_rgba_png(4, 4, &rgba).expect("png encode succeeds");
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    assert_eq!((u32::from_be_bytes(png[16..20].try_into().unwrap()), u32::from_be_bytes(png[20..24].try_into().unwrap())), (4, 4));
}

#[test]
fn close_window_disposes_only_destroyed_window_views_and_native_handles() {
    let dir = tempfile::tempdir().expect("tempdir");
    let host_a = FakeWebViewHost::new(false).with_window_label("window-a");
    let host_b = FakeWebViewHost::new(false).with_window_label("window-b");
    let state = DesktopBrowserState::for_test(
        available_test_availability(),
        dir.path().to_path_buf(),
        Box::new(host_a.clone()),
    );

    assert!(
        state
            .open_view_with_host(open_request("view_a_private", "prof_a", "https://example.com/a"), &host_a)
            .ok,
        "window-a private-profile view should open"
    );
    assert!(
        state
            .open_view_with_host(open_request("view_a_shared", "prof_shared", "https://example.com/a2"), &host_a)
            .ok,
        "window-a shared-profile view should open"
    );
    assert!(
        state
            .open_view_with_host(open_request("view_b_shared", "prof_shared", "https://example.com/b"), &host_b)
            .ok,
        "window-b shared-profile view should open"
    );
    assert_eq!(state.view_count(), 3);
    assert_eq!(state.profile_count(), 2);

    let key_a_private = super::view_key("browser_session_1", "view_a_private");
    let key_a_shared = super::view_key("browser_session_1", "view_a_shared");
    let key_b_shared = super::view_key("browser_session_1", "view_b_shared");
    assert!(super::native_capture_source(&key_a_private).is_ok());
    assert!(super::native_capture_source(&key_a_shared).is_ok());
    assert!(super::native_capture_source(&key_b_shared).is_ok());

    state.close_window("window-a");

    // Window A's views, private profile, and native handles are disposed; shared profile survives for Window B.
    assert_eq!(state.view_count(), 1);
    assert_eq!(state.profile_count(), 1);
    assert!(super::native_capture_source(&key_a_private).is_err());
    assert!(super::native_capture_source(&key_a_shared).is_err());
    assert!(!state.read_view_page_info(view_request("view_a_private")).ok);
    assert!(!state.read_view_page_info(view_request("view_a_shared")).ok);

    // Window B's view and native handle stay alive and operational.
    assert!(super::native_capture_source(&key_b_shared).is_ok());
    assert!(state.read_view_page_info(view_request("view_b_shared")).ok);
    assert!(state.navigate_view(navigate_request("view_b_shared", "https://example.com/b2")).ok);

    // Clean up thread-local native handle for window-b.
    state.close_window("window-b");
    assert_eq!(state.view_count(), 0);
    assert_eq!(state.profile_count(), 0);
    assert!(super::native_capture_source(&key_b_shared).is_err());
}
