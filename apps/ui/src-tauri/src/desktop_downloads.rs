use std::{
    collections::HashMap,
    fs::File,
    io::Write,
    path::Path,
    sync::{Arc, Mutex},
};

struct DownloadFile {
    file: Option<File>,
    // The OS handler can keep reading after openPath resolves. The app owns the
    // temp directory until shutdown; failed/canceled transfers remove it early.
    _directory: tempfile::TempDir,
}

/// Map lock guards handle lookup/insert/remove only (nanoseconds); every download
/// owns its own per-file mutex so concurrent downloads never serialize on disk I/O.
#[derive(Clone, Default)]
pub struct DesktopDownloadsState(Arc<Mutex<HashMap<String, Arc<Mutex<DownloadFile>>>>>);

impl DesktopDownloadsState {
    fn create(&self, root: &Path, name: &str) -> Result<String, String> {
        if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\', '\0']) {
            return Err("Invalid download filename".into());
        }
        std::fs::create_dir_all(root).map_err(|error| error.to_string())?;
        let directory = tempfile::Builder::new()
            .prefix("file-")
            .tempdir_in(root)
            .map_err(|error| error.to_string())?;
        let path = directory.path().join(name);
        let file = File::create_new(&path).map_err(|error| error.to_string())?;
        let path = path
            .to_str()
            .ok_or("Download path is not UTF-8")?
            .to_owned();
        self.0.lock().map_err(|error| error.to_string())?.insert(
            path.clone(),
            Arc::new(Mutex::new(DownloadFile {
                file: Some(file),
                _directory: directory,
            })),
        );
        Ok(path)
    }

    fn lookup(&self, path: &str) -> Result<Arc<Mutex<DownloadFile>>, String> {
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .get(path)
            .cloned()
            .ok_or_else(|| "Download file is not owned by this app".to_owned())
    }

    fn write(&self, path: &str, bytes: &[u8]) -> Result<(), String> {
        let entry = self.lookup(path)?;
        let mut download = entry.lock().map_err(|error| error.to_string())?;
        download
            .file
            .as_mut()
            .ok_or("Download file is closed")?
            .write_all(bytes)
            .map_err(|error| error.to_string())
    }

    fn close(&self, path: &str) -> Result<(), String> {
        let entry = self.lookup(path)?;
        let mut download = entry.lock().map_err(|error| error.to_string())?;
        if let Some(file) = download.file.as_mut() {
            file.flush().map_err(|error| error.to_string())?;
        }
        drop(download.file.take());
        Ok(())
    }

    fn remove(&self, path: &str) -> Result<(), String> {
        let entry = self
            .0
            .lock()
            .map_err(|error| error.to_string())?
            .get(path)
            .cloned();
        if let Some(entry) = entry {
            let mut download = entry.lock().map_err(|error| error.to_string())?;
            drop(download.file.take());
            // TempDir::close consumes custody even on failure. Keep the guard
            // until removal succeeds so a reported failure remains retryable.
            std::fs::remove_dir_all(download._directory.path())
                .map_err(|error| error.to_string())?;
            self.0
                .lock()
                .map_err(|error| error.to_string())?
                .remove(path);
        }
        Ok(())
    }
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_download_cache_create(
    state: tauri::State<'_, DesktopDownloadsState>,
    name: String,
) -> Result<String, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.create(&std::env::temp_dir().join("happier-downloads"), &name)
    })
    .await
    .map_err(|error| format!("desktop_download_cache_create failed: {error}"))?
}

/// Decodes `[u32 LE path_utf8_len][path UTF-8 bytes][raw payload bytes]` without copying payload bytes.
#[cfg(desktop)]
fn decode_write_frame(frame: &[u8]) -> Result<(&str, &[u8]), String> {
    let malformed = || "desktop_download_cache_write received a malformed write frame".to_owned();
    let path_len = frame
        .get(..4)
        .and_then(|bytes| <[u8; 4]>::try_from(bytes).ok())
        .map(|bytes| u32::from_le_bytes(bytes) as usize)
        .ok_or_else(malformed)?;
    let body_start = 4_usize.checked_add(path_len).ok_or_else(malformed)?;
    let path_bytes = frame.get(4..body_start).ok_or_else(malformed)?;
    let path = std::str::from_utf8(path_bytes).map_err(|_| malformed())?;
    Ok((path, &frame[body_start..]))
}

#[cfg(desktop)]
fn extract_owned_write_parts(body: &tauri::ipc::InvokeBody) -> Result<(String, Vec<u8>), String> {
    match body {
        tauri::ipc::InvokeBody::Raw(frame) => {
            let (path, payload) = decode_write_frame(frame)?;
            Ok((path.to_owned(), payload.to_vec()))
        }
        tauri::ipc::InvokeBody::Json(value) => {
            if value.is_array() {
                let frame: Vec<u8> = serde_json::from_value(value.clone())
                    .map_err(|error| format!("desktop_download_cache_write expects a write frame: {error}"))?;
                let (path, payload) = decode_write_frame(&frame)?;
                Ok((path.to_owned(), payload.to_vec()))
            } else {
                #[derive(serde::Deserialize)]
                struct LegacyWritePayload {
                    path: String,
                    bytes: Vec<u8>,
                }
                let legacy: LegacyWritePayload = serde_json::from_value(value.clone())
                    .map_err(|error| format!("desktop_download_cache_write expects a write frame: {error}"))?;
                Ok((legacy.path, legacy.bytes))
            }
        }
    }
}

/// Dispatches raw binary IPC frames directly, while keeping postMessage JSON-array and legacy object fallbacks.
#[cfg(all(desktop, test))]
fn dispatch_write_body(
    state: &DesktopDownloadsState,
    body: &tauri::ipc::InvokeBody,
) -> Result<(), String> {
    let (path, payload) = extract_owned_write_parts(body)?;
    state.write(&path, &payload)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_download_cache_write(
    state: tauri::State<'_, DesktopDownloadsState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let (path, payload) = extract_owned_write_parts(request.body())?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.write(&path, &payload))
        .await
        .map_err(|error| format!("desktop_download_cache_write failed: {error}"))?
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_download_cache_close(
    state: tauri::State<'_, DesktopDownloadsState>,
    path: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.close(&path))
        .await
        .map_err(|error| format!("desktop_download_cache_close failed: {error}"))?
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_download_cache_remove(
    state: tauri::State<'_, DesktopDownloadsState>,
    path: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.remove(&path))
        .await
        .map_err(|error| format!("desktop_download_cache_remove failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streams_only_owned_files_and_removes_them_on_cleanup_or_shutdown() {
        let root = tempfile::tempdir().unwrap();
        let state = DesktopDownloadsState::default();
        let path = state.create(root.path(), "report.pdf").unwrap();
        assert!(Path::new(&path).starts_with(root.path()));
        state.write(&path, &[0, 255]).unwrap();
        state.write(&path, &[42]).unwrap();
        state.close(&path).unwrap();
        assert!(state.write(&path, &[12]).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), [0, 255, 42]);
        assert!(state
            .write(root.path().join("other.pdf").to_str().unwrap(), &[1])
            .is_err());
        assert!(state.create(root.path(), "../escape.pdf").is_err());
        assert!(state.create(root.path(), "..\\escape.pdf").is_err());
        state.remove(&path).unwrap();
        assert!(!Path::new(&path).exists());
        state.remove(&path).unwrap();
        let retained = state.create(root.path(), "report.pdf").unwrap();
        drop(state);
        assert!(!Path::new(&retained).exists());
    }

    #[cfg(unix)]
    #[test]
    fn retries_the_exact_owned_directory_when_cleanup_fails() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let state = DesktopDownloadsState::default();
        let path = state.create(root.path(), "report.pdf").unwrap();
        let directory = Path::new(&path).parent().unwrap();
        std::fs::set_permissions(directory, std::fs::Permissions::from_mode(0o500)).unwrap();
        // Root-owned test environments can bypass directory permissions.
        if File::create_new(directory.join("permission-probe")).is_ok() {
            std::fs::set_permissions(directory, std::fs::Permissions::from_mode(0o700)).unwrap();
            state.remove(&path).unwrap();
            return;
        }
        assert!(state.remove(&path).is_err());
        std::fs::set_permissions(directory, std::fs::Permissions::from_mode(0o700)).unwrap();
        state.remove(&path).unwrap();
        assert!(!Path::new(&path).exists());
    }

    #[cfg(desktop)]
    #[test]
    fn writes_raw_binary_frame_and_json_fallbacks_and_rejects_malformed_frames() {
        let root = tempfile::tempdir().unwrap();
        let state = DesktopDownloadsState::default();
        let path = state.create(root.path(), "report-ü.pdf").unwrap();
        let mut frame = Vec::new();
        frame.extend_from_slice(&(path.len() as u32).to_le_bytes());
        frame.extend_from_slice(path.as_bytes());
        frame.extend_from_slice(&[0, 127, 255]);
        dispatch_write_body(&state, &tauri::ipc::InvokeBody::Raw(frame.clone())).unwrap();
        // macOS postMessage fallback serializes Uint8Array as a JSON number array.
        let array_body = serde_json::Value::Array(frame.iter().map(|&b| serde_json::Value::from(b)).collect());
        dispatch_write_body(&state, &tauri::ipc::InvokeBody::Json(array_body)).unwrap();
        // Legacy object payload stays compatible.
        dispatch_write_body(
            &state,
            &tauri::ipc::InvokeBody::Json(serde_json::json!({ "path": path, "bytes": [42] })),
        )
        .unwrap();
        state.close(&path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), [0, 127, 255, 0, 127, 255, 42]);
        // Malformed frames fail closed.
        assert!(dispatch_write_body(&state, &tauri::ipc::InvokeBody::Raw(vec![1, 2])).is_err());
        assert!(dispatch_write_body(&state, &tauri::ipc::InvokeBody::Raw(vec![99, 0, 0, 0, b'a'])).is_err());
        assert!(dispatch_write_body(&state, &tauri::ipc::InvokeBody::Raw(vec![2, 0, 0, 0, 0xff, 0xfe])).is_err());
        state.remove(&path).unwrap();
    }

    #[test]
    fn per_file_locks_allow_concurrent_downloads_without_holding_map_lock() {
        let root = tempfile::tempdir().unwrap();
        let state = DesktopDownloadsState::default();
        let first = state.create(root.path(), "first.bin").unwrap();
        let second = state.create(root.path(), "second.bin").unwrap();

        let first_entry = state.lookup(&first).unwrap();
        let _first_guard = first_entry.lock().unwrap();
        // While download 1 holds its own file lock during disk I/O, download 2 writes freely.
        state.write(&second, b"parallel-chunk").unwrap();
        state.close(&second).unwrap();
        assert_eq!(std::fs::read(&second).unwrap(), b"parallel-chunk");

        drop(_first_guard);
        state.write(&first, b"first-chunk").unwrap();
        state.close(&first).unwrap();
        assert_eq!(std::fs::read(&first).unwrap(), b"first-chunk");
        state.remove(&first).unwrap();
        state.remove(&second).unwrap();
    }
}
