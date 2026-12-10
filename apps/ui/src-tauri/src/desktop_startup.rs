//! Native setup ordering, first-paint deferral, and the distinction between optional integrations and a usable shell.

use std::sync::{Arc, Mutex};

use crate::tray::model::MenuPlatform as Platform;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Log,
    MainWindow,
    AppMenu,
    Tray,
    Autostart,
    Shortcuts,
    ActivityOverlay,
    Updater,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Unavailable {
    pub capability: Step,
    pub reason: String,
}

/// Splits startup into the minimal critical-path phase (creating the main window first)
/// and non-window subsystems deferred until `desktop_main_window_content_rendered`.
#[derive(Debug, PartialEq, Eq)]
pub struct StartupPlan {
    pub immediate: Vec<Step>,
    pub deferred: Vec<Step>,
}

pub fn plan(platform: Platform, menu_bar_launch: bool, creates_main_window: bool) -> StartupPlan {
    if menu_bar_launch || !creates_main_window {
        let mut immediate = vec![Step::Log, Step::MainWindow];
        if platform == Platform::MacOs {
            immediate.push(Step::AppMenu);
        }
        immediate.extend([
            Step::Tray,
            Step::Autostart,
            Step::Shortcuts,
            Step::ActivityOverlay,
            Step::Updater,
        ]);
        return StartupPlan {
            immediate,
            deferred: Vec::new(),
        };
    }

    match platform {
        Platform::MacOs => StartupPlan {
            immediate: vec![Step::Log, Step::MainWindow],
            deferred: vec![
                Step::AppMenu,
                Step::Tray,
                Step::Autostart,
                Step::Shortcuts,
                Step::ActivityOverlay,
                Step::Updater,
            ],
        },
        Platform::Windows | Platform::Linux => StartupPlan {
            // MainWindow still starts first; Tray remains immediate on Windows/Linux so a missing
            // Quit surface still fails closed during setup.
            immediate: vec![Step::Log, Step::MainWindow, Step::Tray],
            deferred: vec![
                Step::Autostart,
                Step::Shortcuts,
                Step::ActivityOverlay,
                Step::Updater,
            ],
        },
    }
}

/// Runs a specific ordered slice of startup steps under the shared fail-closed/optional contract.
pub fn run_steps<E: std::fmt::Display>(
    platform: Platform,
    menu_bar_launch: bool,
    steps: &[Step],
    mut register: impl FnMut(Step) -> Result<(), E>,
) -> Result<Vec<Unavailable>, E> {
    let mut unavailable = Vec::new();
    for &step in steps {
        if let Err(error) = register(step) {
            // Windows/Linux have no app menu; a tray-only login has no window either.
            // Those trays and actual window creation are required to keep Quit reachable.
            if step == Step::MainWindow
                || (step == Step::Tray && (platform != Platform::MacOs || menu_bar_launch))
            {
                return Err(error);
            }
            unavailable.push(Unavailable {
                capability: step,
                reason: error.to_string(),
            });
        }
    }
    Ok(unavailable)
}

/// Runs the full startup sequence (MainWindow-first) in one pass.
#[cfg_attr(not(test), allow(dead_code))]
pub fn setup<E: std::fmt::Display>(
    platform: Platform,
    menu_bar_launch: bool,
    register: impl FnMut(Step) -> Result<(), E>,
) -> Result<Vec<Unavailable>, E> {
    let full = plan(platform, menu_bar_launch, false);
    run_steps(platform, menu_bar_launch, &full.immediate, register)
}

#[derive(Default)]
struct DeferredStartupInner {
    pending: Option<Vec<Step>>,
    scheduled: bool,
    completed: bool,
}

/// Owns once-only post-first-paint startup execution with event-driven completion signaling.
pub struct DeferredStartupState {
    inner: Mutex<DeferredStartupInner>,
    completed_notify: Arc<tokio::sync::Notify>,
}

impl Default for DeferredStartupState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(DeferredStartupInner::default()),
            completed_notify: Arc::new(tokio::sync::Notify::new()),
        }
    }
}

impl DeferredStartupState {
    pub fn set_deferred(&self, steps: Vec<Step>) {
        let mut guard = self.inner.lock().unwrap();
        if steps.is_empty() {
            guard.pending = None;
            guard.scheduled = true;
            guard.completed = true;
            drop(guard);
            self.completed_notify.notify_waiters();
        } else {
            guard.pending = Some(steps);
            guard.scheduled = false;
            guard.completed = false;
        }
    }

    pub fn take_if_ready_to_schedule(&self) -> Option<Vec<Step>> {
        let mut guard = self.inner.lock().unwrap();
        if guard.scheduled || guard.completed {
            return None;
        }
        guard.scheduled = true;
        guard.pending.take()
    }

    pub fn mark_completed(&self) {
        let mut guard = self.inner.lock().unwrap();
        guard.pending = None;
        guard.scheduled = true;
        guard.completed = true;
        drop(guard);
        self.completed_notify.notify_waiters();
    }

    pub fn is_completed(&self) -> bool {
        self.inner.lock().unwrap().completed
    }
}

struct CompletionGuard<'a>(&'a DeferredStartupState);

impl Drop for CompletionGuard<'_> {
    fn drop(&mut self) {
        self.0.mark_completed();
    }
}

/// Schedules deferred startup steps onto the main thread at most once, without blocking the caller.
#[cfg(desktop)]
pub fn schedule_deferred(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Some(state) = app.try_state::<DeferredStartupState>() else {
        return;
    };
    let Some(steps) = state.take_if_ready_to_schedule() else {
        return;
    };
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let state = handle.state::<DeferredStartupState>();
        let _complete = CompletionGuard(state.inner());
        crate::run_deferred_startup_steps(&handle, &steps);
    }) {
        log::warn!("failed to schedule deferred desktop startup on main thread: {error}");
        state.mark_completed();
    }
}

/// Ensures deferred startup steps have finished before a command reads deferred plugin/tray state.
#[cfg(desktop)]
pub async fn ensure_deferred_ready(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Some(state) = app.try_state::<DeferredStartupState>() else {
        return;
    };
    if state.is_completed() {
        return;
    }
    let notify = Arc::clone(&state.completed_notify);
    let notified = notify.notified();
    tokio::pin!(notified);
    notified.as_mut().enable();
    if state.is_completed() {
        return;
    }
    schedule_deferred(app);
    if state.is_completed() {
        return;
    }
    notified.await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optional_native_failures_settle_with_reasons_and_still_create_the_main_window() {
        for platform in [Platform::MacOs, Platform::Windows, Platform::Linux] {
            let mut reached = Vec::new();
            let result = setup(platform, false, |step| {
                reached.push(step);
                match step {
                    Step::Log | Step::Autostart | Step::Updater => {
                        Err("native integration unavailable")
                    }
                    _ => Ok(()),
                }
            })
            .expect("optional failures must allow Ready");
            let mut expected = vec![Step::Log, Step::MainWindow];
            if platform == Platform::MacOs {
                expected.push(Step::AppMenu);
            }
            expected.extend([
                Step::Tray,
                Step::Autostart,
                Step::Shortcuts,
                Step::ActivityOverlay,
                Step::Updater,
            ]);
            assert_eq!(reached, expected);
            assert_eq!(
                result,
                [Step::Log, Step::Autostart, Step::Updater].map(|capability| Unavailable {
                    capability,
                    reason: "native integration unavailable".into(),
                })
            );
        }
    }

    #[test]
    fn macos_app_menu_keeps_quit_reachable_when_optional_tray_setup_fails() {
        let mut window_created = false;
        let result = setup(Platform::MacOs, false, |step| {
            if step == Step::MainWindow {
                window_created = true;
            }
            if step == Step::Tray {
                Err("tray unavailable")
            } else {
                Ok(())
            }
        })
        .expect("the macOS app menu owns Quit independently of the tray");
        assert!(window_created);
        assert_eq!(
            result,
            vec![Unavailable {
                capability: Step::Tray,
                reason: "tray unavailable".into()
            }]
        );
    }

    #[test]
    fn a_required_quit_surface_or_main_window_failure_remains_fatal() {
        for (platform, menu_bar) in [
            (Platform::Windows, false),
            (Platform::Linux, false),
            (Platform::MacOs, true),
        ] {
            assert!(setup(platform, menu_bar, |step| {
                if step == Step::Tray {
                    Err("no Quit surface")
                } else {
                    Ok(())
                }
            })
            .is_err());
        }
        for platform in [Platform::MacOs, Platform::Windows, Platform::Linux] {
            assert!(setup(platform, false, |step| {
                if step == Step::MainWindow {
                    Err("window creation failed")
                } else {
                    Ok(())
                }
            })
            .is_err());
        }
    }

    #[test]
    fn macos_ordinary_launch_creates_main_window_first_and_defers_non_window_subsystems() {
        let plan = plan(Platform::MacOs, false, true);
        assert_eq!(plan.immediate, vec![Step::Log, Step::MainWindow]);
        assert_eq!(
            plan.deferred,
            vec![
                Step::AppMenu,
                Step::Tray,
                Step::Autostart,
                Step::Shortcuts,
                Step::ActivityOverlay,
                Step::Updater,
            ]
        );
    }

    #[test]
    fn windows_and_linux_ordinary_launch_create_main_window_first_keep_required_tray_and_defer_optional_steps() {
        for platform in [Platform::Windows, Platform::Linux] {
            let plan = plan(platform, false, true);
            assert_eq!(plan.immediate, vec![Step::Log, Step::MainWindow, Step::Tray]);
            assert_eq!(
                plan.deferred,
                vec![Step::Autostart, Step::Shortcuts, Step::ActivityOverlay, Step::Updater]
            );
        }
    }

    #[test]
    fn headless_menu_bar_or_capture_only_launches_run_all_steps_immediately_with_no_deferred_phase() {
        for (platform, menu_bar, creates_main_window) in [
            (Platform::MacOs, true, false),
            (Platform::MacOs, false, false),
            (Platform::Windows, true, false),
            (Platform::Linux, true, false),
        ] {
            let plan = plan(platform, menu_bar, creates_main_window);
            assert!(plan.deferred.is_empty());
            assert!(plan.immediate.contains(&Step::MainWindow));
            assert!(plan.immediate.contains(&Step::Tray));
            assert!(plan.immediate.contains(&Step::Autostart));
            assert!(plan.immediate.contains(&Step::Shortcuts));
            assert!(plan.immediate.contains(&Step::ActivityOverlay));
            assert!(plan.immediate.contains(&Step::Updater));
        }
    }

    #[test]
    fn deferred_startup_state_claims_deferred_steps_at_most_once() {
        let state = DeferredStartupState::default();
        state.set_deferred(vec![Step::AppMenu, Step::Tray, Step::Updater]);
        assert!(!state.is_completed());
        assert_eq!(
            state.take_if_ready_to_schedule(),
            Some(vec![Step::AppMenu, Step::Tray, Step::Updater])
        );
        assert_eq!(state.take_if_ready_to_schedule(), None);
        state.mark_completed();
        assert!(state.is_completed());
        assert_eq!(state.take_if_ready_to_schedule(), None);
    }
}
