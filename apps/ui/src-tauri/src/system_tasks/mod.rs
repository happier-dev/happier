mod hsetup_command;
mod hsetup_path;
mod json_lines;
mod process;
mod protocol;
mod state;

pub use state::SystemTasksState;

use json_lines::{read_json_line, ReadJsonLine};
use protocol::{
    build_failure_result, parse_output_line, parse_system_task_spec_json, rewrite_event_task_id,
    rewrite_result_task_id, OutputPayload, SystemTaskResult,
};
use process::TaskProcess;
use serde::Serialize;
use crate::background_command::background_command;
use state::{SharedChild, SystemTaskSnapshot};
use std::io::{BufReader, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::thread;
use tauri::{AppHandle, Emitter, Manager, State};

/// R16 — tells hsetup which desktop app launched it (the bundle identifier), so the services it
/// installs for that app name it and macOS Login Items attributes them to Happier.
static DESKTOP_CONTEXT: std::sync::OnceLock<(String, PathBuf)> = std::sync::OnceLock::new();

/// Called once at app start with the app's identifier (`tauri.conf.json` `identifier`, which is
/// the macOS bundle identifier).
pub fn set_desktop_context(app: &AppHandle) -> Result<(), String> {
    let state_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    let _ = DESKTOP_CONTEXT.set((app.config().identifier.clone(), state_dir));
    Ok(())
}

/// Cleanup is a separate, explicit operation: it never participates in startup acquisition.
pub(crate) fn uninstall_desktop_components(app: &AppHandle) -> Result<(), String> {
    let hsetup_path = hsetup_path::resolve_hsetup_path(app)?;
    let state_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    hsetup_command::run_uninstall(&hsetup_path, &app.config().identifier, &state_dir)?;
    crate::autostart::remove_for_uninstall(app)
        .map_err(|error| format!("Unable to remove the desktop login item: {error}"))
}

#[tauri::command]
pub async fn desktop_uninstall_components(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        handle
            .state::<SystemTasksState>()
            .run_component_cleanup(|| {
                uninstall_desktop_components(&handle)?;
                crate::desktop_lifecycle::prepare_after_component_removal(&handle);
                Ok(())
            })
    })
    .await
    .map_err(|error| format!("Desktop component cleanup did not finish: {error}"))??;
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartSystemTaskResponse {
    task_id: String,
}

#[tauri::command]
pub async fn start_system_task(
    app: AppHandle,
    caller_window: tauri::WebviewWindow,
    state: State<'_, SystemTasksState>,
    spec_json: String,
) -> Result<StartSystemTaskResponse, String> {
    let spec = parse_system_task_spec_json(&spec_json)?;
    let share = matches!(spec.kind.as_str(), "relay.runtime.status.v1" | "daemon.service.status.v1")
        || (spec.kind == "relay.runtime.installOrUpdate.v1"
            && spec.params.pointer("/purpose/kind").and_then(serde_json::Value::as_str) == Some("personal-home"));

    let state = state.inner().clone();
    let spawn_app = app.clone();
    let spawn_state = state.clone();
    let subscriber_label = caller_window.label().to_owned();
    let start = tauri::async_runtime::spawn_blocking(move || {
        spawn_state.start_for_window(share.then_some(spec), Some(subscriber_label), || {
            let hsetup_path = hsetup_path::resolve_hsetup_path(&spawn_app)?;
            spawn_hsetup_child(&hsetup_path, &spec_json)
        })
    })
    .await
    .map_err(|error| format!("Failed to start system task: {error}"))?
    .map_err(|error| error.message)?;
    if let Some((child, stdout)) = start.spawned {
        monitor_child_output(app, state, start.task_id.clone(), child, stdout);
    }
    Ok(StartSystemTaskResponse { task_id: start.task_id })
}

/// How a task the native side ran for itself ended.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum NativeTaskOutcome {
    Succeeded(Option<serde_json::Value>),
    Failed { code: String, message: String },
}

/// Runs one system task for the native side itself (the tray in menu-bar mode, where no web UI
/// exists to start it), through the same hsetup executor and output protocol as
/// [`start_system_task`], and blocks the calling thread until its result. It is only ever used for
/// tasks that never prompt: stdin is closed after the spec, so a prompt would read end-of-input
/// and fail by name instead of waiting for an answer nobody can give.
pub(crate) fn run_system_task_for_native(app: &AppHandle, spec_json: &str) -> NativeTaskOutcome {
    let failed = |code: &str, message: String| NativeTaskOutcome::Failed {
        code: code.to_string(),
        message,
    };
    if let Err(message) = parse_system_task_spec_json(spec_json) {
        return failed("invalid_spec", message);
    }
    let state = app.state::<SystemTasksState>();
    let start = state.start(None, || {
        let hsetup_path = hsetup_path::resolve_hsetup_path(app)?;
        let child = spawn_hsetup_child(&hsetup_path, spec_json)?;
        drop(child.lock().expect("new task process is unshared").stdin.take());
        Ok(child)
    });
    let start = match start {
        Ok(start) => start,
        Err(error) => return failed(error.code, error.message),
    };
    let (child, stdout) = start.spawned.expect("native task starts a new process");
    // Drain the real child boundary: a piped stderr must not block hsetup before its result.
    let stderr = child.lock().ok().and_then(|mut child| child.stderr.take()).map(|mut stderr| {
        thread::spawn(move || {
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        })
    });
    let outcome = read_native_task_outcome(&mut BufReader::new(stdout));
    if outcome.is_none() {
        let _ = child.terminate(true);
    }
    if let Some(stderr) = stderr {
        let _ = stderr.join();
    }
    wait_for_child(&child);
    if let Err(error) = state.retire_native_task(&start.task_id) {
        log::warn!("Failed to retire native system task: {error}");
    }
    outcome.unwrap_or_else(|| {
        failed(
            "executor_ended_without_result",
            "System task executor exited without a final result.".to_string(),
        )
    })
}

fn read_native_task_outcome<R: std::io::BufRead>(reader: &mut R) -> Option<NativeTaskOutcome> {
    let mut buffer = Vec::new();
    loop {
        match read_json_line(reader, &mut buffer) {
            Ok(ReadJsonLine::Line(line)) => match parse_output_line(&line) {
                Some(OutputPayload::Result(SystemTaskResult::Success(result))) => {
                    return Some(NativeTaskOutcome::Succeeded(result.data));
                }
                Some(OutputPayload::Result(SystemTaskResult::Failure(result))) => {
                    return Some(NativeTaskOutcome::Failed {
                        code: result.error.code,
                        message: result.error.message,
                    });
                }
                _ => {}
            },
            Ok(ReadJsonLine::Eof) | Err(_) => return None,
        }
    }
}

#[tauri::command]
pub async fn cancel_system_task(
    task_id: String,
    state: State<'_, SystemTasksState>,
) -> Result<(), String> {
    let Some(child) = state.request_cancel(&task_id)? else {
        return Ok(());
    };

    tauri::async_runtime::spawn_blocking(move || {
        child
            .terminate(false)
            .map_err(|error| format!("Failed to cancel system task: {error}"))
    })
    .await
    .map_err(|error| format!("Failed to cancel system task: {error}"))?
}

#[tauri::command]
pub async fn get_system_task_snapshot(
    task_id: String,
    state: State<'_, SystemTasksState>,
) -> Result<SystemTaskSnapshot, String> {
    state.snapshot(&task_id)
}

#[tauri::command]
pub async fn system_tasks_open_log_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = normalize_system_task_log_path(&path)?;
        open_system_task_log_path(&path)
    })
    .await
    .map_err(|error| format!("Failed to open log path: {error}"))?
}

#[tauri::command]
pub async fn system_tasks_reveal_output_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = normalize_system_task_output_path(&path)?;
        reveal_system_task_output_path(&path)
    })
    .await
    .map_err(|error| format!("Failed to reveal system task output: {error}"))?
}

#[tauri::command]
pub async fn respond_system_task_prompt(
    task_id: String,
    answer_json: String,
    state: State<'_, SystemTasksState>,
) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        send_prompt_answer_to_task(&state, &task_id, &answer_json)
    })
    .await
    .map_err(|error| format!("Failed to send system task prompt response: {error}"))?
}

fn send_prompt_answer_to_task(
    state: &SystemTasksState,
    task_id: &str,
    answer_json: &str,
) -> Result<(), String> {
    let Some(child) = state.running_child(task_id)? else {
        return Ok(());
    };

    let mut child_guard = child
        .lock()
        .map_err(|_| "System task process mutex poisoned.".to_string())?;
    let Some(stdin) = child_guard.stdin.as_mut() else {
        return Ok(());
    };

    let write_result = stdin
        .write_all(answer_json.as_bytes())
        .and_then(|_| stdin.write_all(b"\n"))
        .and_then(|_| stdin.flush());

    match write_result {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::BrokenPipe => Ok(()),
        Err(error) if error.kind() == ErrorKind::InvalidInput => Ok(()),
        Err(error) => Err(format!(
            "Failed to send system task prompt response: {error}"
        )),
    }
}

fn monitor_child_output(
    app: AppHandle,
    state: SystemTasksState,
    task_id: String,
    child: SharedChild,
    stdout: std::process::ChildStdout,
) {
    let app_for_events = app.clone();
    let state_for_events = state.clone();
    let app_for_results = app;
    let state_for_results = state.clone();

    let emit_event_fn = Arc::new(move |task_id: &str, event: &protocol::SystemTaskEvent| {
        emit_event(&app_for_events, &state_for_events, task_id, event);
    });
    let emit_result_fn = Arc::new(move |task_id: &str, result: &SystemTaskResult| {
        emit_result(&app_for_results, &state_for_results, task_id, result);
    });

    monitor_child_output_with_emitters(
        state,
        task_id,
        child,
        stdout,
        emit_event_fn,
        emit_result_fn,
    );
}

fn monitor_child_output_with_emitters(
    state: SystemTasksState,
    task_id: String,
    child: SharedChild,
    stdout: std::process::ChildStdout,
    emit_event: Arc<dyn Fn(&str, &protocol::SystemTaskEvent) + Send + Sync>,
    emit_result: Arc<dyn Fn(&str, &SystemTaskResult) + Send + Sync>,
) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut buffer = Vec::new();
        let mut emitted_final_result = false;
        let stderr_handle = spawn_stderr_collector(&state, &task_id, &child);

        loop {
            match read_json_line(&mut reader, &mut buffer) {
                Ok(ReadJsonLine::Eof) => break,
                Ok(ReadJsonLine::Line(line)) => {
                    if line.trim().is_empty() {
                        continue;
                    }

                    match parse_output_line(&line) {
                        Some(OutputPayload::Event(event)) => {
                            let event = rewrite_event_task_id(event, &task_id);
                            let _ = state.append_event(&task_id, event.clone());
                            (emit_event)(&task_id, &event);
                        }
                        Some(OutputPayload::Result(result)) => {
                            let result = rewrite_result_task_id(result, &task_id);
                            emitted_final_result = complete_task_and_emit_result(
                                &state,
                                &task_id,
                                result,
                                &emit_result,
                            );
                            break;
                        }
                        None => {}
                    }
                }
                Err(_) => break,
            }
        }

        if !emitted_final_result {
            let _ = child.terminate(true);
        }
        if let Some(handle) = stderr_handle {
            let _ = handle.join();
        }
        wait_for_child(&child);
        let _ = state.mark_finished(&task_id);

        if !emitted_final_result {
            let fallback = build_fallback_result(&state, &task_id);
            let _ = complete_task_and_emit_result(&state, &task_id, fallback, &emit_result);
        }
    });
}

fn spawn_stderr_collector(
    state: &SystemTasksState,
    task_id: &str,
    child: &SharedChild,
) -> Option<thread::JoinHandle<()>> {
    let stderr = {
        let mut child_guard = child.lock().ok()?;
        child_guard.stderr.take()
    }?;

    let state = state.clone();
    let task_id = task_id.to_string();

    Some(thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut chunk = [0u8; 1024];

        loop {
            match reader.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    let _ = state.append_stderr_preview_bytes(&task_id, &chunk[..n]);
                }
                Err(_) => break,
            }
        }
    }))
}

fn sanitize_stderr_preview(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }

    let mut filtered = String::new();
    for ch in String::from_utf8_lossy(bytes).chars() {
        if ch == '\n' || ch == '\r' || ch == '\t' {
            filtered.push(ch);
            continue;
        }
        if ch.is_control() {
            continue;
        }
        filtered.push(ch);
    }

    let trimmed = filtered.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    const MAX_CHARS: usize = 800;
    let char_count = trimmed.chars().count();
    if char_count <= MAX_CHARS {
        return trimmed.to_string();
    }

    trimmed
        .chars()
        .skip(char_count - MAX_CHARS)
        .collect::<String>()
        .trim()
        .to_string()
}

fn build_fallback_result(
    state: &SystemTasksState,
    task_id: &str,
) -> SystemTaskResult {
    if state.is_cancel_requested(task_id).unwrap_or(false) {
        return build_failure_result(task_id, "cancelled", "Task cancelled.");
    }

    let stderr_preview = state.read_stderr_preview_bytes(task_id).unwrap_or_default();
    let stderr_preview = sanitize_stderr_preview(&stderr_preview);
    if !stderr_preview.is_empty() {
        let message = format!(
            "System task executor exited without a final result.\n\nStderr (tail):\n{stderr_preview}"
        );
        return build_failure_result(task_id, "executor_ended_without_result", &message);
    }

    build_failure_result(
        task_id,
        "executor_ended_without_result",
        "System task executor exited without a final result.",
    )
}

fn complete_task_and_emit_result(
    state: &SystemTasksState,
    task_id: &str,
    result: SystemTaskResult,
    emit_result: &Arc<dyn Fn(&str, &SystemTaskResult) + Send + Sync>,
) -> bool {
    match state.complete_task(task_id, result.clone()) {
        Ok(true) => {
            (emit_result)(task_id, &result);
            true
        }
        _ => false,
    }
}

fn emit_event(
    app: &AppHandle,
    state: &SystemTasksState,
    task_id: &str,
    event: &protocol::SystemTaskEvent,
) {
    let channel = format!("systemTasks://task/{task_id}/event");
    let targets = state.subscriber_windows(task_id);
    if targets.is_empty() {
        let _ = app.emit(&channel, event.clone());
        return;
    }
    for label in targets {
        let _ = app.emit_to(&label, &channel, event);
    }
}

fn emit_result(
    app: &AppHandle,
    state: &SystemTasksState,
    task_id: &str,
    result: &SystemTaskResult,
) {
    let channel = format!("systemTasks://task/{task_id}/result");
    let targets = state.subscriber_windows(task_id);
    if targets.is_empty() {
        let _ = app.emit(&channel, result.clone());
        return;
    }
    for label in targets {
        let _ = app.emit_to(&label, &channel, result);
    }
}

fn normalize_system_task_log_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Log path is required.".to_string());
    }

    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("Log path must be an absolute path.".to_string());
    }

    let path = std::fs::canonicalize(&path)
        .map_err(|error| format!("Log path does not exist: {error}"))?;

    let allowed_root = resolve_happier_log_root_dir().ok_or_else(|| {
        "Unable to resolve the Happier log root directory for this platform.".to_string()
    })?;
    let allowed_root = std::fs::canonicalize(&allowed_root).unwrap_or(allowed_root);

    if !path.starts_with(&allowed_root) {
        return Err(format!(
            "Log path is outside the allowed root: {}",
            allowed_root.display()
        ));
    }

    if !path.exists() {
        return Err(format!("Log path does not exist: {}", path.display()));
    }

    Ok(path)
}

fn resolve_happier_log_root_dir() -> Option<PathBuf> {
    resolve_home_dir().map(|home_dir| home_dir.join(".happier"))
}

fn normalize_system_task_output_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("System task output path is required.".to_string());
    }

    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("System task output path must be an absolute path.".to_string());
    }

    std::fs::canonicalize(&path)
        .map_err(|error| format!("System task output path does not exist: {error}"))
}

fn resolve_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Some(user_profile) = std::env::var_os("USERPROFILE") {
            return Some(PathBuf::from(user_profile));
        }
        let drive = std::env::var_os("HOMEDRIVE");
        let path = std::env::var_os("HOMEPATH");
        if let (Some(drive), Some(path)) = (drive, path) {
            return Some(PathBuf::from(drive).join(PathBuf::from(path)));
        }
        return None;
    }

    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

fn open_system_task_log_path(path: &Path) -> Result<(), String> {
    let status = background_command(resolve_open_log_path_program())
        .arg(path)
        .status()
        .map_err(|error| format!("Failed to open log path: {error}"))?;

    if status.success() {
        Ok(())
    } else {
        Err(format!("Failed to open log path: {status}"))
    }
}

fn resolve_open_log_path_program() -> &'static str {
    if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(target_os = "windows") {
        "explorer"
    } else {
        "xdg-open"
    }
}

fn reveal_system_task_output_path(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let status = background_command("open").arg("-R").arg(path).status();

    #[cfg(target_os = "windows")]
    let status = background_command("explorer")
        .arg(format!("/select,{}", path.display()))
        .status();

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let status = background_command("xdg-open")
        .arg(if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        })
        .status();

    let status = status.map_err(|error| format!("Failed to reveal system task output: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("Failed to reveal system task output: {status}"))
    }
}

fn wait_for_child(child: &SharedChild) {
    if let Ok(mut child_guard) = child.lock() {
        let _ = child_guard.wait();
    }
}

fn spawn_hsetup_child(hsetup_path: &Path, spec_json: &str) -> Result<TaskProcess, String> {
    let child = TaskProcess::spawn(&mut create_hsetup_run_command(hsetup_path))
        .map_err(|error| format!("Failed to start hsetup: {error}"))?;
    let sent = child.lock().expect("new task process is unshared").stdin.as_mut()
        .ok_or_else(|| "Failed to open hsetup stdin.".to_string())
        .and_then(|stdin| stdin
            .write_all(spec_json.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .map_err(|error| format!("Failed to write task spec to hsetup stdin: {error}")));
    if let Err(error) = sent {
        let _ = child.terminate(true);
        let _ = child.lock().expect("new task process is unshared").wait();
        return Err(error);
    }
    Ok(child)
}

fn create_hsetup_run_command(hsetup_path: &Path) -> Command {
    let mut command = hsetup_command::hsetup_command(
        hsetup_path,
        DESKTOP_CONTEXT
            .get()
            .map(|(bundle_id, state_dir)| (bundle_id.as_str(), state_dir.as_path())),
    );
    command
        .arg("system-tasks")
        .arg("run")
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .stdout(Stdio::piped());
    command
}

#[cfg(test)]
mod tests {
    use super::{
        monitor_child_output_with_emitters, read_native_task_outcome, TaskProcess,
        send_prompt_answer_to_task, spawn_hsetup_child, NativeTaskOutcome,
    };
    use crate::system_tasks::SystemTasksState;
    use std::fs;
    use std::io::Read;
    use std::io::{BufRead, BufReader};
    use std::path::PathBuf;
    use std::sync::{Mutex, MutexGuard, OnceLock};
    use std::thread;
    use std::time::Duration;
    use std::time::Instant;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[cfg(unix)]
    #[test]
    fn spawned_hsetup_receives_spec_over_stdin_without_putting_it_in_argv() {
        let _env_guard = env_lock();
        let temp_dir = create_temp_dir("system-task-stdin");
        let script_path = temp_dir.join("inspect-hsetup.sh");
        fs::write(
            &script_path,
            "#!/bin/sh\nprintf 'ARG:%s\\n' \"$@\"\nIFS= read -r stdin_payload\nprintf 'STDIN:%s\\n' \"$stdin_payload\"\n",
        )
        .expect("script should write");

        let permissions = fs::Permissions::from_mode(0o755);
        fs::set_permissions(&script_path, permissions).expect("script should be executable");

        let spec_json =
            r#"{"protocolVersion":1,"kind":"system.ping.v1","params":{"secret":"token"}}"#;
        let child =
            spawn_hsetup_child(&script_path, spec_json).expect("child should start successfully");
        let mut stdout = String::new();
        child.lock().unwrap()
            .stdout
            .take()
            .expect("stdout should be piped")
            .read_to_string(&mut stdout)
            .expect("stdout should read");
        let status = child.lock().unwrap().wait().expect("child should exit");

        assert!(status.success());
        assert!(stdout.contains("ARG:system-tasks\n"));
        assert!(stdout.contains("ARG:run\n"));
        assert!(!stdout.contains("ARG:--spec-json\n"));
        assert!(stdout.contains(&format!("STDIN:{spec_json}")));

        let _ = fs::remove_dir_all(temp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn request_child_cancel_does_not_depend_on_shell_path_resolution() {
        let _env_guard = env_lock();
        let temp_dir = create_temp_dir("system-task-cancel");
        let script_path = temp_dir.join("trap-term.sh");
        fs::write(&script_path, "#!/bin/sh\nwhile :; do :; done\n").expect("script should write");

        let permissions = fs::Permissions::from_mode(0o755);
        fs::set_permissions(&script_path, permissions).expect("script should be executable");

        let previous_path = std::env::var("PATH").ok();
        std::env::set_var("PATH", "");

        let child = TaskProcess::spawn(&mut std::process::Command::new(&script_path))
            .expect("child should spawn");
        thread::sleep(Duration::from_millis(100));

        let cancel_result = child.terminate(false);

        match previous_path {
            Some(value) => std::env::set_var("PATH", value),
            None => std::env::remove_var("PATH"),
        }

        assert!(cancel_result.is_ok());
        let _status = child.lock().unwrap().wait().expect("child should exit");

        let _ = fs::remove_dir_all(temp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn cancellation_reaches_a_descendant_of_the_spawned_hsetup() {
        use std::io::BufRead;

        let temp = tempfile::tempdir().unwrap();
        let script = temp.path().join("hsetup");
        fs::write(&script, "#!/bin/sh\nIFS= read -r spec\nsleep 60 &\necho $!\nwait\n").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let child = spawn_hsetup_child(&script, "{}").unwrap();
        let mut line = String::new();
        std::io::BufReader::new(child.lock().unwrap().stdout.take().unwrap()).read_line(&mut line).unwrap();
        let descendant: libc::pid_t = line.trim().parse().unwrap();
        let group = unsafe { libc::getpgid(descendant) };
        let pid = child.lock().unwrap().id() as libc::pid_t;
        child.terminate(false).unwrap();
        child.lock().unwrap().wait().unwrap();
        if group != pid {
            unsafe { libc::kill(descendant, libc::SIGKILL); }
        }
        assert_eq!(group, pid, "hsetup and its descendants must have their own process group");
    }

    #[cfg(unix)]
    #[test]
    fn parallel_personal_home_starts_share_one_executor_and_snapshot_reads_spawn_none() {
        use super::parse_system_task_spec_json;
        use std::sync::atomic::{AtomicUsize, Ordering};

        let state = SystemTasksState::default();
        let spec = r#"{"protocolVersion":1,"kind":"relay.runtime.installOrUpdate.v1","params":{"purpose":{"kind":"personal-home","canonicalServerUrl":"http://127.0.0.1:3005"}}}"#;
        let temp = tempfile::tempdir().unwrap();
        let script = temp.path().join("hsetup");
        fs::write(&script, "#!/bin/sh\nIFS= read -r spec\nIFS= read -r answer\n").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let spawns = AtomicUsize::new(0);
        let start = || state.start(Some(parse_system_task_spec_json(spec).unwrap()), || {
            let child = spawn_hsetup_child(&script, spec)?;
            spawns.fetch_add(1, Ordering::Relaxed);
            Ok(child)
        }).unwrap();
        let starts = thread::scope(|scope| {
            let threads: Vec<_> = (0..12).map(|_| scope.spawn(start)).collect();
            threads.into_iter().map(|worker| worker.join().unwrap()).collect::<Vec<_>>()
        });
        let first_id = &starts[0].task_id;
        for _ in 0..50 {
            assert!(state.snapshot(first_id).unwrap().result.is_none());
        }
        state.terminate_for_exit();
        for (child, _) in starts.iter().filter_map(|start| start.spawned.as_ref()) {
            assert!(!child.lock().unwrap().wait().unwrap().success());
        }
        assert!(starts.iter().all(|start| start.task_id == *first_id));
        assert_eq!(spawns.load(Ordering::Relaxed), 1);
    }

    fn env_lock() -> MutexGuard<'static, ()> {
        static ENV_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        // This mutex only serializes environment access; a failed test cannot corrupt ().
        ENV_LOCK
            .get_or_init(|| Mutex::new(()))
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[test]
    fn env_serialization_survives_a_panicking_test() {
        let failure = std::panic::catch_unwind(|| {
            let _env_guard = env_lock();
            panic!("simulate a failed assertion while holding the environment lock");
        });
        assert!(failure.is_err());

        let _env_guard = env_lock();
    }

    fn create_temp_dir(prefix: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be valid")
            .as_nanos();
        let path = std::env::temp_dir().join(format!("{prefix}-{unique}"));
        fs::create_dir_all(&path).expect("temp dir should create");
        path
    }

    #[cfg(unix)]
    #[test]
    fn prompt_answers_can_be_sent_to_running_hsetup_tasks_over_stdin() {
        let _env_guard = env_lock();
        let temp_dir = create_temp_dir("system-task-prompt-answer");
        let script_path = temp_dir.join("prompt.sh");
        fs::write(
            &script_path,
            "#!/bin/sh\nIFS= read -r spec || exit 2\n# Emit a prompt event\nprintf '{\"protocolVersion\":1,\"taskId\":\"child-task\",\"tsMs\":1,\"type\":\"prompt\",\"stepId\":\"ssh.hostTrust\",\"message\":\"Trust?\",\"data\":{\"kind\":\"ssh.trustHost\"}}\\n'\n# Block until an answer arrives\nIFS= read -r answer || exit 3\n# Emit a completion result once the answer is received\nprintf '{\"protocolVersion\":1,\"taskId\":\"child-task\",\"ok\":true,\"data\":{\"received\":true}}\\n'\n",
        )
        .expect("script should write");

        let permissions = fs::Permissions::from_mode(0o755);
        fs::set_permissions(&script_path, permissions).expect("script should be executable");

        let spec_json =
            r#"{"protocolVersion":1,"kind":"remote.ssh.bootstrapMachine.v1","params":{}}"#;
        let child =
            spawn_hsetup_child(&script_path, spec_json).expect("child should start successfully");

        let stdout = child.lock().unwrap().stdout.take().expect("stdout should be piped");
        let mut lines = BufReader::new(stdout).lines();

        let child = std::sync::Arc::new(child);
        let state = SystemTasksState::default();
        state
            .insert_running_task("task_1", child.clone())
            .expect("task should insert");

        // Wait for protocol output, not a wall-clock assumption about child scheduling.
        let first_line = lines
            .next()
            .expect("stdout should remain open until the prompt")
            .expect("should receive prompt event");
        assert!(first_line.contains("\"type\":\"prompt\""));
        assert!(
            child
                .lock()
                .expect("child mutex should not be poisoned")
                .try_wait()
                .expect("child state should be readable")
                .is_none(),
            "child should still be waiting for the answer"
        );

        send_prompt_answer_to_task(&state, "task_1", r#"{"trusted":true}"#)
            .expect("answer should be sent");

        let second_line = lines
            .next()
            .expect("stdout should remain open until the result")
            .expect("should receive completion result after answering");
        assert!(second_line.contains("\"ok\":true"));
        assert!(second_line.contains("\"received\":true"));

        let status = child
            .lock()
            .expect("child mutex should not be poisoned")
            .wait()
            .expect("child should exit");
        assert!(status.success());

        let _ = fs::remove_dir_all(temp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn spawned_hsetup_exposes_stderr_pipe() {
        let temp_dir = create_temp_dir("system-task-stderr");
        let script_path = temp_dir.join("stderr.sh");
        fs::write(
            &script_path,
            "#!/bin/sh\nIFS= read -r _spec || exit 2\nprintf 'boom\\n' 1>&2\nexit 7\n",
        )
        .expect("script should write");

        let permissions = fs::Permissions::from_mode(0o755);
        fs::set_permissions(&script_path, permissions).expect("script should be executable");

        let spec_json = r#"{"protocolVersion":1,"kind":"system.ping.v1","params":{}}"#;
        let child = spawn_hsetup_child(&script_path, spec_json).expect("child should start");

        let mut stderr = String::new();
        child.lock().unwrap()
            .stderr
            .take()
            .expect("stderr should be piped")
            .read_to_string(&mut stderr)
            .expect("stderr should read");

        let status = child.lock().unwrap().wait().expect("child should exit");
        assert_eq!(status.code(), Some(7));
        assert!(stderr.contains("boom"));

        let _ = fs::remove_dir_all(temp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn fallback_result_includes_stderr_preview_when_executor_exits_without_result() {
        let temp_dir = create_temp_dir("system-task-fallback-stderr");
        let script_path = temp_dir.join("no-result.sh");
        fs::write(
            &script_path,
            "#!/bin/sh\nIFS= read -r _spec || exit 2\nprintf 'stderr-preview: boom\\n' 1>&2\nexit 1\n",
        )
        .expect("script should write");

        let permissions = fs::Permissions::from_mode(0o755);
        fs::set_permissions(&script_path, permissions).expect("script should be executable");

        let spec_json = r#"{"protocolVersion":1,"kind":"system.ping.v1","params":{}}"#;
        let child = spawn_hsetup_child(&script_path, spec_json).expect("child should start");
        let stdout = child.lock().unwrap().stdout.take().expect("stdout should be piped");

        let child = std::sync::Arc::new(child);
        let state = SystemTasksState::default();
        state
            .insert_running_task("task_1", child.clone())
            .expect("task should insert");

        let emit_event = std::sync::Arc::new(
            |_task_id: &str, _event: &crate::system_tasks::protocol::SystemTaskEvent| {},
        );
        let emit_result = std::sync::Arc::new(
            |_task_id: &str, _result: &crate::system_tasks::protocol::SystemTaskResult| {},
        );
        monitor_child_output_with_emitters(
            state.clone(),
            "task_1".to_string(),
            child,
            stdout,
            emit_event,
            emit_result,
        );

        let start = Instant::now();
        loop {
            let snapshot = state.snapshot("task_1").expect("snapshot should load");
            if let Some(result) = snapshot.result {
                match result {
                    crate::system_tasks::protocol::SystemTaskResult::Failure(failure) => {
                        assert_eq!(failure.error.code, "executor_ended_without_result");
                        assert!(
                            failure.error.message.contains("stderr-preview: boom"),
                            "expected stderr preview in failure message, got: {}",
                            failure.error.message
                        );
                    }
                    _ => panic!("expected failure result"),
                }
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(2),
                "timed out waiting for fallback result"
            );
            thread::sleep(Duration::from_millis(20));
        }

        let _ = fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn resolve_open_log_path_program_uses_the_platform_file_manager() {
        let program = super::resolve_open_log_path_program();

        #[cfg(target_os = "macos")]
        assert_eq!(program, "open");

        #[cfg(target_os = "windows")]
        assert_eq!(program, "explorer");

        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        assert_eq!(program, "xdg-open");
    }

    #[test]
    fn normalize_system_task_log_path_rejects_blank_paths() {
        let error = super::normalize_system_task_log_path("   ")
            .expect_err("blank log paths should be rejected");
        assert!(error.contains("required"));
    }

    #[test]
    fn normalize_system_task_log_path_rejects_relative_paths() {
        let error = super::normalize_system_task_log_path("logs/output.log")
            .expect_err("relative log paths should be rejected");
        assert!(error.contains("absolute"));
    }

    #[test]
    fn normalize_system_task_log_path_accepts_paths_inside_happier_root() {
        let _env_guard = env_lock();
        let temp_dir = create_temp_dir("system-task-log-path");
        let home_dir = temp_dir.join("home");
        let allowed_root = home_dir.join(".happier");
        let log_dir = allowed_root.join("logs");
        fs::create_dir_all(&log_dir).expect("log dir should create");
        let log_path = log_dir.join("daemon.log");
        fs::write(&log_path, "log").expect("log file should write");

        let previous_home = std::env::var_os("HOME");
        std::env::set_var("HOME", &home_dir);

        let normalized = super::normalize_system_task_log_path(&log_path.display().to_string())
            .expect("allowed log path should normalize");

        match previous_home {
            Some(value) => std::env::set_var("HOME", value),
            None => std::env::remove_var("HOME"),
        }

        assert_eq!(
            normalized,
            std::fs::canonicalize(&log_path).expect("canonicalize should work")
        );
        let _ = fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn normalize_system_task_log_path_rejects_paths_outside_happier_root() {
        let _env_guard = env_lock();
        let temp_dir = create_temp_dir("system-task-log-path-outside");
        let home_dir = temp_dir.join("home");
        let allowed_root = home_dir.join(".happier");
        fs::create_dir_all(&allowed_root).expect("allowed root should create");
        let outside_path = temp_dir.join("outside.log");
        fs::write(&outside_path, "log").expect("outside log file should write");

        let previous_home = std::env::var_os("HOME");
        std::env::set_var("HOME", &home_dir);

        let error = super::normalize_system_task_log_path(&outside_path.display().to_string())
            .expect_err("outside log path should be rejected");

        match previous_home {
            Some(value) => std::env::set_var("HOME", value),
            None => std::env::remove_var("HOME"),
        }

        assert!(error.contains("outside the allowed root"));
        let _ = fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn normalize_system_task_output_path_accepts_an_existing_external_path() {
        let temp_dir = create_temp_dir("system-task-output-path");
        let output_path = temp_dir.join("personal-home-backup.tar");
        fs::write(&output_path, "backup").expect("output file should write");

        let normalized =
            super::normalize_system_task_output_path(&output_path.display().to_string())
                .expect("existing external output should normalize");

        assert_eq!(
            normalized,
            std::fs::canonicalize(&output_path).expect("canonicalize should work")
        );
        let _ = fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn normalize_system_task_output_path_rejects_relative_paths() {
        let error = super::normalize_system_task_output_path("backups/personal-home.tar")
            .expect_err("relative output paths should be rejected");
        assert!(error.contains("absolute"));
    }

    #[test]
    fn normalize_system_task_output_path_rejects_missing_paths() {
        let temp_dir = create_temp_dir("missing-system-task-output-path");
        let missing_path = temp_dir.join("missing.tar");

        let error = super::normalize_system_task_output_path(&missing_path.display().to_string())
            .expect_err("missing output paths should be rejected");

        assert!(error.contains("does not exist"));
        let _ = fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn a_native_run_skips_events_and_returns_the_final_result() {
        let output = concat!(
            r#"{"protocolVersion":1,"taskId":"t","tsMs":1,"type":"progress","stepId":"s","message":null,"data":null}"#,
            "\n",
            r#"{"protocolVersion":1,"taskId":"t","ok":true,"data":{"serviceInstalled":true}}"#,
            "\n",
        );
        let outcome = read_native_task_outcome(&mut std::io::Cursor::new(output.as_bytes()));
        assert_eq!(
            outcome,
            Some(NativeTaskOutcome::Succeeded(Some(
                serde_json::json!({ "serviceInstalled": true })
            )))
        );

        let failed = r#"{"protocolVersion":1,"taskId":"t","ok":false,"error":{"code":"service_user_owned","message":"left as it is"}}"#;
        assert_eq!(
            read_native_task_outcome(&mut std::io::Cursor::new(failed.as_bytes())),
            Some(NativeTaskOutcome::Failed {
                code: "service_user_owned".to_string(),
                message: "left as it is".to_string(),
            })
        );
        assert_eq!(
            read_native_task_outcome(&mut std::io::Cursor::new(b"not json\n".as_slice())),
            None
        );
    }
}
