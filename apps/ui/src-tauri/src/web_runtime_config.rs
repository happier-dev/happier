use serde::Serialize;

use crate::desktop_window::MAIN_WINDOW_LABEL;

#[path = "organization_policy.rs"]
mod organization_policy;
use organization_policy::{ManagedPolicyObservation, PolicyFileObservation};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopWebRuntimeConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    server_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    server_context: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    organization_policy_file: Option<PolicyFileObservation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    organization_policy_managed: Option<ManagedPolicyObservation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    first_open_candidate: Option<crate::first_open::Candidate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    home_client_certificates: Option<bool>,
}

fn read_non_empty_env_with<F>(read_env: &F, key: &str) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    read_env(key)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn has_explicit_runtime_override_with<F>(read_env: &F) -> bool
where
    F: Fn(&str) -> Option<String>,
{
    read_non_empty_env_with(read_env, "HAPPIER_TAURI_WEB_RUNTIME_SERVER_URL").is_some()
        || read_non_empty_env_with(read_env, "HAPPIER_TAURI_WEB_RUNTIME_SERVER_CONTEXT").is_some()
}

fn has_stack_runtime_hint_with<F>(read_env: &F) -> bool
where
    F: Fn(&str) -> Option<String>,
{
    if has_explicit_runtime_override_with(read_env) {
        return true;
    }

    if read_non_empty_env_with(read_env, "HAPPIER_SERVER_URL").is_some() {
        return true;
    }

    if read_non_empty_env_with(read_env, "HAPPIER_STACK_STACK").is_some() {
        return true;
    }

    read_non_empty_env_with(read_env, "HAPPIER_STACK_TAURI_IDENTIFIER")
        .map(|identifier| identifier.starts_with("com.happier.stack."))
        .unwrap_or(false)
}

fn resolve_runtime_server_url_with<F>(read_env: &F) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    read_non_empty_env_with(read_env, "HAPPIER_TAURI_WEB_RUNTIME_SERVER_URL")
        .or_else(|| read_non_empty_env_with(read_env, "HAPPIER_STACK_TAURI_SERVER_URL"))
        .or_else(|| read_non_empty_env_with(read_env, "HAPPIER_SERVER_URL"))
        .or_else(|| {
            read_non_empty_env_with(read_env, "HAPPIER_STACK_SERVER_PORT").and_then(|port| {
                port.parse::<u16>()
                    .ok()
                    .filter(|value| *value > 0)
                    .map(|value| format!("http://127.0.0.1:{value}"))
            })
        })
        .or_else(|| read_non_empty_env_with(read_env, "HAPPIER_PUBLIC_SERVER_URL"))
        .or_else(|| read_non_empty_env_with(read_env, "HAPPIER_STACK_SERVER_URL"))
}

fn resolve_runtime_server_context_with<F>(read_env: &F) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    read_non_empty_env_with(read_env, "HAPPIER_TAURI_WEB_RUNTIME_SERVER_CONTEXT")
        .or_else(|| read_non_empty_env_with(read_env, "EXPO_PUBLIC_HAPPY_SERVER_CONTEXT"))
        .or_else(|| {
            if has_stack_runtime_hint_with(read_env) {
                Some("stack".to_string())
            } else {
                None
            }
        })
}

fn resolve_desktop_web_runtime_config_with<F>(
    read_env: F,
    policy: Option<PolicyFileObservation>,
    managed: Option<ManagedPolicyObservation>,
) -> Option<DesktopWebRuntimeConfig>
where
    F: Fn(&str) -> Option<String>,
{
    let mut config = if has_stack_runtime_hint_with(&read_env) {
        DesktopWebRuntimeConfig {
            server_url: resolve_runtime_server_url_with(&read_env),
            server_context: resolve_runtime_server_context_with(&read_env),
            ..Default::default()
        }
    } else {
        DesktopWebRuntimeConfig::default()
    };

    config.organization_policy_file = policy;
    config.organization_policy_managed = managed;

    if config == DesktopWebRuntimeConfig::default() {
        return None;
    }

    Some(config)
}

fn build_desktop_web_runtime_config_init_script(
    config: &DesktopWebRuntimeConfig,
) -> Option<String> {
    let payload = serde_json::to_string(config).ok()?;
    let main_window = serde_json::to_string(MAIN_WINDOW_LABEL).ok()?;
    let apply = include_str!("desktop_web_runtime_config.js");
    Some(format!(";({apply})({payload}, {main_window});"))
}

pub(crate) fn build_desktop_web_runtime_config_init_script_from_env() -> Option<String> {
    let mut config = resolve_desktop_web_runtime_config_with(
        |key| std::env::var(key).ok(),
        organization_policy::read_machine_policy(),
        organization_policy::read_machine_managed_policy(),
    )
    .unwrap_or_default();
    // An App served to an older installed shell must not ask it for commands it lacks.
    config.home_client_certificates = Some(true);
    build_desktop_web_runtime_config_init_script(&config)
}

pub(crate) fn build_first_open_candidate_script(candidate: crate::first_open::Candidate) -> Option<String> {
    build_desktop_web_runtime_config_init_script(&DesktopWebRuntimeConfig {
        first_open_candidate: Some(candidate),
        ..Default::default()
    })
}

const PERSONAL_HOME_QA_OBSERVER_ENV: &str = "HAPPIER_TAURI_PERSONAL_HOME_QA_OBSERVE_NO_WELCOME";

fn build_personal_home_qa_observer_init_script_with<F>(read_env: F) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    if read_non_empty_env_with(&read_env, PERSONAL_HOME_QA_OBSERVER_ENV).as_deref() != Some("1") {
        return None;
    }

    Some(
        r#";(function(){try{const key="__happierPersonalHomeQaForbiddenSurface";const storageKey="__happierPersonalHomeQaForbiddenSurfaceSeen";const selector='[data-testid="onboarding-wizard-welcome-auth"]';const previous=window[key];if(previous&&previous.observer){previous.observer.disconnect();}let retained=false;try{retained=sessionStorage.getItem(storageKey)==="1";}catch(_storageReadError){}const state={seen:retained,observations:1,documentStart:true};const mark=function(){if(document.querySelector(selector)){state.seen=true;try{sessionStorage.setItem(storageKey,"1");}catch(_storageWriteError){}}};mark();const observer=new MutationObserver(function(){state.observations+=1;mark();});observer.observe(document,{childList:true,subtree:true,attributes:true});window[key]={observer:observer,state:state};}catch(_error){}})();"#
            .to_string(),
    )
}

pub(crate) fn build_personal_home_qa_observer_init_script_from_env() -> Option<String> {
    build_personal_home_qa_observer_init_script_with(|key| std::env::var(key).ok())
}

#[cfg(test)]
mod tests {
    use super::{
        build_desktop_web_runtime_config_init_script,
        build_personal_home_qa_observer_init_script_with, resolve_desktop_web_runtime_config_with,
        DesktopWebRuntimeConfig,
    };
    use std::collections::HashMap;

    #[test]
    fn resolves_stack_runtime_config_from_stack_port_env() {
        let env = HashMap::from([
            ("HAPPIER_STACK_STACK", "activity-surfaces-qa"),
            ("HAPPIER_STACK_SERVER_PORT", "3009"),
            (
                "HAPPIER_STACK_TAURI_IDENTIFIER",
                "com.happier.stack.activity-surfaces-qa",
            ),
        ]);

        let resolved = resolve_desktop_web_runtime_config_with(
            |key| env.get(key).map(|value| (*value).to_string()),
            None,
            None,
        );

        assert_eq!(
            resolved,
            Some(DesktopWebRuntimeConfig {
                server_url: Some("http://127.0.0.1:3009".to_string()),
                server_context: Some("stack".to_string()),
                ..Default::default()
            })
        );
    }

    #[test]
    fn skips_runtime_injection_without_stack_or_explicit_runtime_hints() {
        let env = HashMap::<&str, &str>::new();

        let resolved = resolve_desktop_web_runtime_config_with(
            |key| env.get(key).map(|value| (*value).to_string()),
            None,
            None,
        );

        assert_eq!(resolved, None);
    }

    #[test]
    fn resolves_runtime_config_from_the_launched_server_url_even_without_stack_hints() {
        let env = HashMap::from([("HAPPIER_SERVER_URL", "http://127.0.0.1:3009")]);

        let resolved = resolve_desktop_web_runtime_config_with(
            |key| env.get(key).map(|value| (*value).to_string()),
            None,
            None,
        );

        assert_eq!(
            resolved,
            Some(DesktopWebRuntimeConfig {
                server_url: Some("http://127.0.0.1:3009".to_string()),
                server_context: Some("stack".to_string()),
                ..Default::default()
            })
        );
    }

    #[test]
    fn builds_initialization_script_that_merges_runtime_config() {
        let script = build_desktop_web_runtime_config_init_script(&DesktopWebRuntimeConfig {
            server_url: Some("http://127.0.0.1:3009".to_string()),
            server_context: Some("stack".to_string()),
            ..Default::default()
        })
        .expect("expected runtime init script");

        assert!(script.starts_with(";("));
        assert!(script.contains("__HAPPIER_WEB_RUNTIME_CONFIG__"));
        assert!(script.contains("\"serverUrl\":\"http://127.0.0.1:3009\""));
        assert!(script.contains("\"serverContext\":\"stack\""));
        assert!(script.contains("history.replaceState"));
        assert!(script.contains("searchParams.set("));
        assert!(script.contains("'server'"));
    }

    #[test]
    fn injects_raw_policy_file_bytes_without_stack_hints() {
        let raw = vec![0xff];
        let path = "/etc/happier/policy.json".to_string();
        let observation = super::PolicyFileObservation::Present { raw: raw.clone(), path: path.clone() };
        let config = resolve_desktop_web_runtime_config_with(|_| None, Some(observation), None)
            .expect("ordinary production desktop must inject organization policy");
        let serialized = serde_json::to_value(config).unwrap();
        assert_eq!(
            serialized,
            serde_json::json!({"organizationPolicyFile": {"status": "present", "raw": raw, "path": path}})
        );
    }

    #[test]
    fn injects_typed_file_error_without_stack_hints() {
        let observation = super::PolicyFileObservation::Unreadable {
            path: "/etc/happier/policy.json".to_string(),
        };
        let config = resolve_desktop_web_runtime_config_with(|_| None, Some(observation), None)
            .expect("a present unreadable policy must reach the UI diagnostic owner");
        assert_eq!(
            serde_json::to_value(config).unwrap(),
            serde_json::json!({
                "organizationPolicyFile": {
                    "status": "unreadable", "path": "/etc/happier/policy.json"
                }
            })
        );
    }

    #[test]
    fn personal_home_qa_observer_is_document_start_only_and_fail_closed() {
        let disabled = HashMap::<&str, &str>::new();
        assert_eq!(
            build_personal_home_qa_observer_init_script_with(|key| {
                disabled.get(key).map(|value| (*value).to_string())
            }),
            None
        );

        let enabled = HashMap::from([("HAPPIER_TAURI_PERSONAL_HOME_QA_OBSERVE_NO_WELCOME", "1")]);
        let script = build_personal_home_qa_observer_init_script_with(|key| {
            enabled.get(key).map(|value| (*value).to_string())
        })
        .expect("expected the dedicated QA observer");
        assert!(script.contains("__happierPersonalHomeQaForbiddenSurface"));
        assert!(script.contains("onboarding-wizard-welcome-auth"));
        assert!(script.contains("documentStart:true"));
        assert!(script.contains("observer.observe(document"));
        assert!(script.contains("sessionStorage"));
    }
}
