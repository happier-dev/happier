use super::process::TaskProcess;
use super::protocol::{SystemTaskEvent, SystemTaskResult, SystemTaskSpec};
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::process::ChildStdout;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

pub(super) type SharedChild = Arc<TaskProcess>;

pub(super) struct TaskStart {
    pub task_id: String,
    pub spawned: Option<(SharedChild, ChildStdout)>,
}

#[derive(Debug)]
pub(super) struct TaskStartError {
    pub code: &'static str,
    pub message: String,
}

impl TaskStartError {
    fn executor(message: String) -> Self {
        Self { code: "executor_unavailable", message }
    }
}
const DEFAULT_MAX_COMPLETED_TASKS: usize = 64;
const DEFAULT_MAX_EVENTS_PER_TASK: usize = 200;
const DEFAULT_MAX_STDERR_PREVIEW_BYTES: usize = 4096;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemTaskSnapshot {
    pub events: Vec<SystemTaskEvent>,
    pub result: Option<SystemTaskResult>,
}

#[derive(Clone)]
pub struct SystemTasksState {
    inner: Arc<SystemTasksStateInner>,
}

struct SystemTasksStateInner {
    next_task_id: AtomicU64,
    max_completed_tasks: usize,
    max_events_per_task: usize,
    max_stderr_preview_bytes: usize,
    tasks: Mutex<TaskStore>,
    shared_start_lock: Mutex<()>,
    idle_changed: Notify,
}

#[derive(Default)]
struct TaskStore {
    tasks: HashMap<String, TaskRecord>,
    completed_task_ids: VecDeque<String>,
    component_removal: ComponentRemoval,
    starting_tasks: usize,
    exiting: bool,
}

#[derive(Default, PartialEq, Eq)]
enum ComponentRemoval {
    #[default]
    Idle,
    Running,
    Finished,
}

impl TaskStore {
    fn is_busy(&self) -> bool {
        self.component_removal == ComponentRemoval::Running
            || self.starting_tasks > 0
            || self.tasks.values().any(|task| task.child.is_some())
    }

    fn admit_start(&self) -> Result<(), TaskStartError> {
        if self.exiting {
            return Err(TaskStartError { code: "desktop_exiting", message: "Desktop is exiting.".to_string() });
        }
        if self.component_removal != ComponentRemoval::Idle {
            return Err(TaskStartError {
                code: "desktop_cleanup_in_progress",
                message: "Desktop component cleanup is in progress or complete. Quit the app before starting more system tasks.".to_string(),
            });
        }
        Ok(())
    }
}

pub(crate) struct TaskStartReservation(SystemTasksState);

impl Drop for TaskStartReservation {
    fn drop(&mut self) {
        if let Ok(mut store) = self.0.lock_tasks() {
            store.starting_tasks -= 1;
            drop(store);
            self.0.inner.idle_changed.notify_waiters();
        }
    }
}

struct TaskRecord {
    shared_spec: Option<SystemTaskSpec>,
    child: Option<SharedChild>,
    cancel_requested: bool,
    snapshot: SystemTaskSnapshot,
    stderr_preview: Vec<u8>,
    subscribers: HashSet<String>,
}

impl SystemTasksState {
    /// A result can arrive before the executor exits. Keep quit held until the real child
    /// is released, including synchronous component cleanup.
    pub(crate) fn is_busy(&self) -> Result<bool, String> {
        Ok(self.lock_tasks()?.is_busy())
    }

    pub(crate) async fn wait_until_idle(&self) -> Result<(), String> {
        loop {
            // Subscribe before checking: the last reservation may be released at any moment.
            let changed = self.inner.idle_changed.notified();
            if !self.is_busy()? {
                return Ok(());
            }
            changed.await;
        }
    }

    pub(crate) fn reserve_start(&self) -> Result<TaskStartReservation, String> {
        let mut store = self.lock_tasks()?;
        store.admit_start().map_err(|error| error.message)?;
        store.starting_tasks += 1;
        Ok(TaskStartReservation(self.clone()))
    }

    pub(crate) fn run_component_cleanup(
        &self,
        cleanup: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        {
            let mut store = self.lock_tasks()?;
            if store.component_removal != ComponentRemoval::Idle {
                return Err(
                    "Desktop component cleanup is already in progress or complete.".to_string(),
                );
            }
            if store.is_busy() {
                return Err("A system task is still running. Wait for it to finish, then retry desktop component cleanup.".to_string());
            }
            store.component_removal = ComponentRemoval::Running;
        }
        let result = cleanup();
        self.lock_tasks()?.component_removal = if result.is_ok() {
            ComponentRemoval::Finished
        } else {
            ComponentRemoval::Idle
        };
        self.inner.idle_changed.notify_waiters();
        result
    }

    pub fn new(max_completed_tasks: usize) -> Self {
        Self {
            inner: Arc::new(SystemTasksStateInner {
                next_task_id: AtomicU64::default(),
                max_completed_tasks,
                max_events_per_task: DEFAULT_MAX_EVENTS_PER_TASK,
                max_stderr_preview_bytes: DEFAULT_MAX_STDERR_PREVIEW_BYTES,
                tasks: Mutex::new(TaskStore::default()),
                shared_start_lock: Mutex::new(()),
                idle_changed: Notify::new(),
            }),
        }
    }

    pub fn allocate_task_id(&self) -> String {
        let sequence = self.inner.next_task_id.fetch_add(1, Ordering::SeqCst) + 1;
        format!("system_task_{sequence}")
    }

    pub(super) fn start(
        &self,
        shared_spec: Option<SystemTaskSpec>,
        spawn: impl FnOnce() -> Result<TaskProcess, String>,
    ) -> Result<TaskStart, TaskStartError> {
        self.start_for_window(shared_spec, None, spawn)
    }

    pub(super) fn start_for_window(
        &self,
        shared_spec: Option<SystemTaskSpec>,
        subscriber_window: Option<String>,
        spawn: impl FnOnce() -> Result<TaskProcess, String>,
    ) -> Result<TaskStart, TaskStartError> {
        // Serialize concurrent `shared_spec` starts on a dedicated lock (never touched by
        // snapshots, events, or cancels) while releasing the global `tasks` mutex across
        // `spawn()` so concurrent snapshots, events, and cancels never stall.
        let _shared_guard = if shared_spec.is_some() {
            Some(
                self.inner
                    .shared_start_lock
                    .lock()
                    .map_err(|_| TaskStartError::executor("System task start lock is poisoned.".to_string()))?,
            )
        } else {
            None
        };
        let reservation = {
            let mut store = self.lock_tasks().map_err(TaskStartError::executor)?;
            store.admit_start()?;
            if let Some(spec) = &shared_spec {
                if let Some((task_id, task)) = store.tasks.iter_mut().find(|(_, task)| {
                    task.child.is_some()
                        && task.snapshot.result.is_none()
                        && task.shared_spec.as_ref() == Some(spec)
                }) {
                    if let Some(label) = subscriber_window {
                        task.subscribers.insert(label);
                    }
                    return Ok(TaskStart {
                        task_id: task_id.clone(),
                        spawned: None,
                    });
                }
            }
            store.starting_tasks += 1;
            TaskStartReservation(self.clone())
        };

        let child = Arc::new(spawn().map_err(TaskStartError::executor)?);
        let stdout = child
            .lock()
            .expect("new task process is unshared")
            .stdout
            .take();
        let stdout = stdout.ok_or_else(|| {
            let _ = child.terminate(true);
            let _ = child.lock().expect("new task process is unshared").wait();
            TaskStartError::executor("Failed to capture system task stdout.".to_string())
        })?;

        let commit = {
            let mut store = self.lock_tasks().map_err(TaskStartError::executor)?;
            if let Err(err) = store.admit_start() {
                Err(err)
            } else if let Some(spec) = &shared_spec {
                if let Some((task_id, task)) = store.tasks.iter_mut().find(|(_, task)| {
                    task.child.is_some()
                        && task.snapshot.result.is_none()
                        && task.shared_spec.as_ref() == Some(spec)
                }) {
                    if let Some(label) = subscriber_window {
                        task.subscribers.insert(label);
                    }
                    Ok(TaskStart {
                        task_id: task_id.clone(),
                        spawned: None,
                    })
                } else {
                    let task_id = self.allocate_task_id();
                    let mut subscribers = HashSet::new();
                    if let Some(label) = subscriber_window {
                        subscribers.insert(label);
                    }
                    store.tasks.insert(
                        task_id.clone(),
                        TaskRecord {
                            shared_spec,
                            child: Some(child.clone()),
                            subscribers,
                            ..TaskRecord::default()
                        },
                    );
                    Ok(TaskStart {
                        task_id,
                        spawned: Some((child.clone(), stdout)),
                    })
                }
            } else {
                let task_id = self.allocate_task_id();
                let mut subscribers = HashSet::new();
                if let Some(label) = subscriber_window {
                    subscribers.insert(label);
                }
                store.tasks.insert(
                    task_id.clone(),
                    TaskRecord {
                        shared_spec,
                        child: Some(child.clone()),
                        subscribers,
                        ..TaskRecord::default()
                    },
                );
                Ok(TaskStart {
                    task_id,
                    spawned: Some((child.clone(), stdout)),
                })
            }
        };
        drop(reservation);
        match commit {
            Ok(started) if started.spawned.is_none() => {
                let _ = child.terminate(true);
                let _ = child.lock().expect("duplicate child is unshared").wait();
                Ok(started)
            }
            Ok(started) => Ok(started),
            Err(err) => {
                let _ = child.terminate(true);
                let _ = child.lock().expect("unregistered child is unshared").wait();
                Err(err)
            }
        }
    }

    pub(super) fn subscriber_windows(&self, task_id: &str) -> Vec<String> {
        self.lock_tasks()
            .ok()
            .and_then(|store| {
                store
                    .tasks
                    .get(task_id)
                    .map(|record| record.subscribers.iter().cloned().collect())
            })
            .unwrap_or_default()
    }

    pub(super) fn retire_native_task(&self, task_id: &str) -> Result<(), String> {
        self.lock_tasks()?.tasks.remove(task_id);
        self.inner.idle_changed.notify_waiters();
        Ok(())
    }

    pub(crate) fn terminate_for_exit(&self) {
        if let Ok(mut store) = self.lock_tasks() {
            store.exiting = true;
            for child in store.tasks.values().filter_map(|task| task.child.as_ref()) {
                if let Err(error) = child.terminate(true) {
                    log::warn!("Failed to terminate system task on exit: {error}");
                }
            }
        }
    }

    #[cfg(test)]
    pub(super) fn insert_running_task(&self, task_id: &str, child: SharedChild) -> Result<(), String> {
        self.lock_tasks()?.tasks.insert(task_id.to_string(), TaskRecord {
            child: Some(child),
            ..TaskRecord::default()
        });
        Ok(())
    }

    pub fn append_event(&self, task_id: &str, event: SystemTaskEvent) -> Result<(), String> {
        let mut task_store = self.lock_tasks()?;
        let Some(record) = task_store.tasks.get_mut(task_id) else {
            return Ok(());
        };
        if record.snapshot.result.is_none() {
            // Transfer counters replace samples from the same phase, while milestones and
            // intervening prompts remain available to reconnecting UI subscribers.
            if let Some(index) = record
                .snapshot
                .events
                .iter()
                .rposition(|previous| previous.event_type == "cli.acquisition.progress")
            {
                if replaceable_acquisition_sample(&record.snapshot.events[index], &event) {
                    record.snapshot.events.remove(index);
                }
            }
            record.snapshot.events.push(event);
            let max_events = self.inner.max_events_per_task;
            if record.snapshot.events.len() > max_events {
                let overflow = record.snapshot.events.len() - max_events;
                record.snapshot.events.drain(0..overflow);
            }
        }
        Ok(())
    }

    pub fn complete_task(&self, task_id: &str, result: SystemTaskResult) -> Result<bool, String> {
        let mut task_store = self.lock_tasks()?;
        let record = task_store
            .tasks
            .entry(task_id.to_string())
            .or_insert_with(TaskRecord::default);
        if record.snapshot.result.is_some() {
            return Ok(false);
        }
        record.shared_spec = None;
        record.snapshot.result = Some(result);
        task_store.completed_task_ids.push_back(task_id.to_string());
        evict_completed_tasks(&mut task_store, self.inner.max_completed_tasks);
        Ok(true)
    }

    pub fn append_stderr_preview_bytes(&self, task_id: &str, bytes: &[u8]) -> Result<(), String> {
        if bytes.is_empty() {
            return Ok(());
        }

        let mut task_store = self.lock_tasks()?;
        let Some(record) = task_store.tasks.get_mut(task_id) else {
            return Ok(());
        };
        if record.snapshot.result.is_some() {
            return Ok(());
        }

        record.stderr_preview.extend_from_slice(bytes);

        let max_bytes = self.inner.max_stderr_preview_bytes;
        if record.stderr_preview.len() > max_bytes {
            let overflow = record.stderr_preview.len() - max_bytes;
            record.stderr_preview.drain(0..overflow);
        }

        Ok(())
    }

    pub fn read_stderr_preview_bytes(&self, task_id: &str) -> Result<Vec<u8>, String> {
        let task_store = self.lock_tasks()?;
        Ok(task_store
            .tasks
            .get(task_id)
            .map(|record| record.stderr_preview.clone())
            .unwrap_or_default())
    }

    pub(super) fn request_cancel(&self, task_id: &str) -> Result<Option<SharedChild>, String> {
        let mut task_store = self.lock_tasks()?;
        let Some(record) = task_store.tasks.get_mut(task_id) else {
            return Ok(None);
        };
        record.cancel_requested = true;
        Ok(record.child.clone())
    }

    pub(super) fn running_child(&self, task_id: &str) -> Result<Option<SharedChild>, String> {
        let task_store = self.lock_tasks()?;
        Ok(task_store
            .tasks
            .get(task_id)
            .and_then(|record| record.child.clone()))
    }

    pub fn is_cancel_requested(&self, task_id: &str) -> Result<bool, String> {
        let task_store = self.lock_tasks()?;
        Ok(task_store
            .tasks
            .get(task_id)
            .map(|record| record.cancel_requested)
            .unwrap_or(false))
    }

    pub fn mark_finished(&self, task_id: &str) -> Result<(), String> {
        let mut task_store = self.lock_tasks()?;
        if let Some(record) = task_store.tasks.get_mut(task_id) {
            record.child = None;
        }
        evict_completed_tasks(&mut task_store, self.inner.max_completed_tasks);
        drop(task_store);
        self.inner.idle_changed.notify_waiters();
        Ok(())
    }

    pub fn snapshot(&self, task_id: &str) -> Result<SystemTaskSnapshot, String> {
        let task_store = self.lock_tasks()?;
        Ok(task_store
            .tasks
            .get(task_id)
            .map(|record| record.snapshot.clone())
            .unwrap_or_default())
    }

    fn lock_tasks(&self) -> Result<std::sync::MutexGuard<'_, TaskStore>, String> {
        self.inner
            .tasks
            .lock()
            .map_err(|_| "SystemTasksState poisoned.".to_string())
    }
}

fn replaceable_acquisition_sample(previous: &SystemTaskEvent, next: &SystemTaskEvent) -> bool {
    if next.event_type != "cli.acquisition.progress" || previous.step_id != next.step_id {
        return false;
    }
    let (Some(previous_data), Some(next_data)) = (previous.data.as_ref(), next.data.as_ref())
    else {
        return false;
    };
    previous_data
        .get("receivedBytes")
        .and_then(|value| value.as_u64())
        .is_some()
        && next_data
            .get("receivedBytes")
            .and_then(|value| value.as_u64())
            .is_some()
        && previous_data.get("failure").is_none()
        && next_data.get("failure").is_none()
        && previous_data
            .get("phase")
            .and_then(|value| value.as_str())
            .is_some()
        && previous_data.get("phase") == next_data.get("phase")
}

fn evict_completed_tasks(task_store: &mut TaskStore, max_completed_tasks: usize) {
    while task_store.completed_task_ids.len() > max_completed_tasks {
        let Some(task_id) = task_store.completed_task_ids.pop_front() else {
            break;
        };
        let should_remove = task_store
            .tasks
            .get(&task_id)
            .map(|record| record.snapshot.result.is_some() && record.child.is_none())
            .unwrap_or(false);
        if should_remove {
            task_store.tasks.remove(&task_id);
        } else if task_store.tasks.contains_key(&task_id) {
            // A result can precede process exit. Keep its retention entry until
            // mark_finished releases the child, then retry the existing eviction.
            task_store.completed_task_ids.push_front(task_id);
            break;
        }
    }
}

impl Default for TaskRecord {
    fn default() -> Self {
        Self {
            shared_spec: None,
            child: None,
            cancel_requested: false,
            snapshot: SystemTaskSnapshot::default(),
            stderr_preview: Vec::new(),
            subscribers: HashSet::new(),
        }
    }
}

impl Default for SystemTasksState {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_COMPLETED_TASKS)
    }
}

#[cfg(test)]
mod tests {
    use super::{SharedChild, SystemTasksState, TaskProcess};
    use crate::system_tasks::protocol::{
        build_failure_result, SystemTaskEvent, SystemTaskResult, SystemTaskSuccessResult,
        SYSTEM_TASK_PROTOCOL_VERSION,
    };
    use std::process::{Command, Stdio};
    use std::sync::Arc;

    use std::future::Future;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::task::{Context, Poll, Wake, Waker};

    #[derive(Default)]
    struct WakeSignal(AtomicBool);

    impl Wake for WakeSignal {
        fn wake(self: Arc<Self>) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    #[test]
    fn pending_quit_resumes_only_after_the_executor_releases_its_last_task() {
        let state = SystemTasksState::default();
        let reservation = state.reserve_start().unwrap();
        let signal = Arc::new(WakeSignal::default());
        let waker = Waker::from(signal.clone());
        let mut context = Context::from_waker(&waker);
        let mut waiting = std::pin::pin!(state.wait_until_idle());
        assert!(waiting.as_mut().poll(&mut context).is_pending());

        let child = spawn_test_child();
        state.insert_running_task("task", child.clone()).unwrap();
        drop(reservation);
        assert!(waiting.as_mut().poll(&mut context).is_pending());
        signal.0.store(false, Ordering::SeqCst);
        state
            .complete_task("task", build_failure_result("task", "failed", "done"))
            .unwrap();
        assert!(!signal.0.load(Ordering::SeqCst));
        kill_test_child(child);
        state.mark_finished("task").unwrap();
        assert!(signal.0.load(Ordering::SeqCst));
        assert_eq!(waiting.as_mut().poll(&mut context), Poll::Ready(Ok(())));
    }

    #[test]
    fn pending_quit_wakes_after_a_native_task_or_component_cleanup_settles() {
        let state = SystemTasksState::default();
        let signal = Arc::new(WakeSignal::default());
        let waker = Waker::from(signal.clone());
        let mut context = Context::from_waker(&waker);
        let mut waiting = std::pin::pin!(state.wait_until_idle());
        let child = spawn_test_child();
        state.insert_running_task("native", child.clone()).unwrap();
        assert!(waiting.as_mut().poll(&mut context).is_pending());
        kill_test_child(child);
        state.retire_native_task("native").unwrap();
        assert!(signal.0.swap(false, Ordering::SeqCst));
        assert_eq!(waiting.as_mut().poll(&mut context), Poll::Ready(Ok(())));

        for cleanup in [Err("cleanup failed".to_string()), Ok(())] {
            let mut waiting = std::pin::pin!(state.wait_until_idle());
            assert_eq!(
                state.run_component_cleanup(|| {
                    assert!(waiting.as_mut().poll(&mut context).is_pending());
                    cleanup.clone()
                }),
                cleanup
            );
            assert!(signal.0.swap(false, Ordering::SeqCst));
            assert_eq!(waiting.as_mut().poll(&mut context), Poll::Ready(Ok(())));
        }
        assert_eq!(
            std::pin::pin!(state.wait_until_idle()).poll(&mut context),
            Poll::Ready(Ok(()))
        );
    }

    fn spawn_test_child() -> SharedChild {
        let child = TaskProcess::spawn(Command::new("node")
            .arg("-e")
            .arg("setTimeout(() => {}, 60_000)")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null()))
            .expect("test child should spawn");
        Arc::new(child)
    }

    fn kill_test_child(child: SharedChild) {
        if let Ok(mut guard) = child.lock() {
            let _ = guard.kill();
            let _ = guard.wait();
        }
    }

    fn build_event(task_id: &str, message: &str) -> SystemTaskEvent {
        SystemTaskEvent {
            protocol_version: SYSTEM_TASK_PROTOCOL_VERSION,
            task_id: task_id.to_string(),
            ts_ms: 1,
            event_type: "progress".to_string(),
            step_id: Some("install.runtime".to_string()),
            message: Some(message.to_string()),
            data: None,
        }
    }

    #[test]
    fn component_cleanup_excludes_task_starts_and_keeps_success_closed() {
        let state = SystemTasksState::default();
        assert!(!state.is_busy().unwrap());
        state.run_component_cleanup(|| {
            assert!(state.start(None, || panic!("cleanup must exclude task starts")).is_err());
            assert!(state.is_busy().unwrap(), "quit must wait for component cleanup");
            Ok(())
        }).unwrap();
        assert!(!state.is_busy().unwrap(), "completed cleanup must allow quit");
        assert!(state.start(None, || panic!("successful cleanup must block reacquisition until exit")).is_err());
    }

    #[test]
    fn component_cleanup_rejects_running_tasks_and_allows_retry_after_failure() {
        let state = SystemTasksState::default();
        let child = spawn_test_child();
        state.insert_running_task("busy", child.clone()).unwrap();
        let result = state.run_component_cleanup(|| panic!("busy cleanup must have no side effects"));
        kill_test_child(child);
        assert!(result.is_err());
        state.mark_finished("busy").unwrap();
        assert!(state.run_component_cleanup(|| Err("retry".to_string())).is_err());
        assert!(!state.is_busy().unwrap(), "failed cleanup must allow quit after its executor returns");
        let error = state.start(None, || Err("spawn attempted".to_string())).err().unwrap();
        assert_eq!(error.message, "spawn attempted");
    }

    #[test]
    fn component_cleanup_waits_for_real_process_exit() {
        let state = SystemTasksState::default();
        let child = spawn_test_child();
        state.insert_running_task("finishing", child.clone()).unwrap();
        state.complete_task("finishing", build_failure_result("finishing", "failed", "done")).unwrap();
        assert!(state.is_busy().unwrap(), "a result must not allow quit before process exit");
        let result = state.run_component_cleanup(|| panic!("result precedes actual process exit"));
        kill_test_child(child);
        assert!(result.is_err());
        state.mark_finished("finishing").unwrap();
        assert!(!state.is_busy().unwrap(), "real process exit must permit quit");
        state.run_component_cleanup(|| Ok(())).unwrap();
    }

    #[test]
    fn completed_snapshot_retention_waits_for_real_process_exit() {
        let state = SystemTasksState::new(0);
        let child = spawn_test_child();
        state.insert_running_task("finishing", child.clone()).unwrap();
        state.complete_task("finishing", build_failure_result("finishing", "failed", "done")).unwrap();
        assert!(state.snapshot("finishing").unwrap().result.is_some());
        kill_test_child(child);
        state.mark_finished("finishing").unwrap();
        assert!(state.snapshot("finishing").unwrap().result.is_none());
    }

    #[test]
    fn preserves_event_order_in_snapshots() {
        let state = SystemTasksState::default();
        let child = spawn_test_child();
        state
            .insert_running_task("task_1", child.clone())
            .expect("task should insert");
        state
            .append_event("task_1", build_event("task_1", "first"))
            .expect("event should append");
        state
            .append_event("task_1", build_event("task_1", "second"))
            .expect("event should append");

        let snapshot = state.snapshot("task_1").expect("snapshot should load");

        assert_eq!(snapshot.events.len(), 2);
        assert_eq!(snapshot.events[0].message.as_deref(), Some("first"));
        assert_eq!(snapshot.events[1].message.as_deref(), Some("second"));
        kill_test_child(child);
    }

    #[test]
    fn acquisition_byte_samples_replace_each_other_without_evicting_milestones() {
        let state = SystemTasksState::default();
        let child = spawn_test_child();
        state.insert_running_task("task_1", child.clone()).unwrap();
        state
            .append_event("task_1", build_event("task_1", "prepare"))
            .unwrap();
        for received in 0..1000 {
            let mut event = build_event("task_1", "download");
            event.event_type = "cli.acquisition.progress".to_string();
            event.data =
                Some(serde_json::json!({"phase": "downloading", "receivedBytes": received}));
            state.append_event("task_1", event).unwrap();
        }
        state
            .append_event("task_1", build_event("task_1", "unpack"))
            .unwrap();
        let snapshot = state.snapshot("task_1").unwrap();
        kill_test_child(child);
        assert_eq!(snapshot.events.len(), 3);
        assert_eq!(snapshot.events[0].message.as_deref(), Some("prepare"));
        assert_eq!(
            snapshot.events[1].data.as_ref().unwrap()["receivedBytes"],
            999
        );
        assert_eq!(snapshot.events[2].message.as_deref(), Some("unpack"));
    }

    #[test]
    fn ignores_late_events_after_completion() {
        let state = SystemTasksState::default();
        let child = spawn_test_child();
        state
            .insert_running_task("task_1", child.clone())
            .expect("task should insert");
        let result = SystemTaskResult::Success(SystemTaskSuccessResult {
            protocol_version: SYSTEM_TASK_PROTOCOL_VERSION,
            task_id: "task_1".to_string(),
            ok: true,
            data: None,
        });

        state
            .complete_task("task_1", result)
            .expect("task should complete");
        state
            .append_event("task_1", build_event("task_1", "late"))
            .expect("event append should not fail");

        let snapshot = state.snapshot("task_1").expect("snapshot should load");
        assert!(snapshot.events.is_empty());
        kill_test_child(child);
    }

    #[test]
    fn returns_stable_snapshot_for_failed_tasks() {
        let state = SystemTasksState::default();

        state
            .complete_task(
                "task_1",
                build_failure_result("task_1", "cancelled", "Task cancelled."),
            )
            .expect("task should complete");

        let snapshot = state.snapshot("task_1").expect("snapshot should load");

        match snapshot.result.expect("result should exist") {
            SystemTaskResult::Failure(failure) => assert_eq!(failure.error.code, "cancelled"),
            _ => panic!("expected failure result"),
        }
    }

    #[test]
    fn ignores_events_for_unknown_task_ids() {
        let state = SystemTasksState::default();
        state
            .append_event("unknown_task", build_event("unknown_task", "ignored"))
            .expect("append should not fail");

        let snapshot = state
            .snapshot("unknown_task")
            .expect("snapshot should load");
        assert!(snapshot.events.is_empty());
        assert!(snapshot.result.is_none());
    }

    #[test]
    fn caps_event_history_per_task() {
        const EXPECTED_MAX_EVENTS: usize = 200;

        let state = SystemTasksState::default();
        let child = spawn_test_child();
        state
            .insert_running_task("task_1", child.clone())
            .expect("task should insert");

        for idx in 0..(EXPECTED_MAX_EVENTS + 25) {
            state
                .append_event("task_1", build_event("task_1", &format!("event-{idx}")))
                .expect("event should append");
        }

        let snapshot = state.snapshot("task_1").expect("snapshot should load");
        assert_eq!(snapshot.events.len(), EXPECTED_MAX_EVENTS);
        assert_eq!(
            snapshot.events[0].message.as_deref(),
            Some("event-25"),
            "oldest events should be truncated"
        );
        let expected_last = format!("event-{}", EXPECTED_MAX_EVENTS + 24);
        assert_eq!(
            snapshot.events[EXPECTED_MAX_EVENTS - 1].message.as_deref(),
            Some(expected_last.as_str()),
            "newest events should be retained"
        );
        kill_test_child(child);
    }

    #[test]
    fn evicts_oldest_completed_snapshots_when_retention_limit_is_reached() {
        let state = SystemTasksState::new(1);

        state
            .complete_task(
                "task_1",
                SystemTaskResult::Success(SystemTaskSuccessResult {
                    protocol_version: SYSTEM_TASK_PROTOCOL_VERSION,
                    task_id: "task_1".to_string(),
                    ok: true,
                    data: None,
                }),
            )
            .expect("first task should complete");
        state
            .complete_task(
                "task_2",
                SystemTaskResult::Success(SystemTaskSuccessResult {
                    protocol_version: SYSTEM_TASK_PROTOCOL_VERSION,
                    task_id: "task_2".to_string(),
                    ok: true,
                    data: None,
                }),
            )
            .expect("second task should complete");

        let evicted_snapshot = state.snapshot("task_1").expect("snapshot should load");
        let retained_snapshot = state.snapshot("task_2").expect("snapshot should load");

        assert!(evicted_snapshot.events.is_empty());
        assert!(evicted_snapshot.result.is_none());
        assert!(retained_snapshot.result.is_some());
    }

    #[test]
    fn shared_tasks_track_all_subscribed_windows_and_exclude_unrelated_windows() {
        let state = SystemTasksState::new(8);
        let spec = super::SystemTaskSpec {
            protocol_version: SYSTEM_TASK_PROTOCOL_VERSION,
            kind: "daemon.service.status.v1".to_string(),
            params: serde_json::json!({}),
        };
        let start_a = state
            .start_for_window(Some(spec.clone()), Some("main".to_string()), || {
                let mut cmd = if cfg!(windows) {
                    let mut c = std::process::Command::new("cmd");
                    c.args(["/C", "echo ok"]);
                    c
                } else {
                    let mut c = std::process::Command::new("sh");
                    c.args(["-c", "sleep 0.2"]);
                    c
                };
                cmd.stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::piped())
                    .stdin(std::process::Stdio::piped());
                TaskProcess::spawn(&mut cmd).map_err(|e| e.to_string())
            })
            .expect("first window starts shared task");
        let start_b = state
            .start_for_window(
                Some(spec),
                Some("destination_abc".to_string()),
                || unreachable!("shared task should reuse running process"),
            )
            .expect("second window joins shared task");
        assert_eq!(start_a.task_id, start_b.task_id);
        let mut subscribers = state.subscriber_windows(&start_a.task_id);
        subscribers.sort();
        assert_eq!(
            subscribers,
            vec!["destination_abc".to_string(), "main".to_string()]
        );
        if let Some((child, _)) = start_a.spawned {
            kill_test_child(child);
        }
        let _ = state.mark_finished(&start_a.task_id);
    }

    #[test]
    fn start_for_window_releases_tasks_mutex_during_spawn() {
        use std::sync::{Arc, Barrier};
        use std::time::{Duration, Instant};
        let state = SystemTasksState::new(32);
        let entered = Arc::new(Barrier::new(2));
        let entered_spawn = entered.clone();
        let state_spawn = state.clone();
        let handle = std::thread::spawn(move || {
            let _ = state_spawn.start(None, move || {
                entered_spawn.wait();
                std::thread::sleep(Duration::from_millis(40));
                Err("simulated_spawn_err".to_string())
            });
        });
        entered.wait();
        let start = Instant::now();
        let busy = state.is_busy().unwrap();
        let elapsed = start.elapsed();
        assert!(busy, "in-flight spawn reservation must keep state busy");
        assert!(
            elapsed < Duration::from_millis(15),
            "is_busy stalled for {elapsed:?} waiting on global tasks mutex during spawn"
        );
        handle.join().unwrap();
        assert!(!state.is_busy().unwrap());
    }

}
