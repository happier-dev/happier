use std::sync::Arc;

use jni::objects::{GlobalRef, JByteArray, JClass, JIntArray, JObject, JObjectArray, JString, JValue};
use jni::sys::{jboolean, jlong, jstring};
use jni::{JNIEnv, JavaVM};
use serde_json::json;

#[no_mangle]
pub extern "system" fn Java_dev_happier_homecertificate_HomeCertificateForwarder_initializeNative<'local>(
    mut env: jni_verifier::EnvUnowned<'local>,
    _class: jni_verifier::objects::JClass<'local>,
    context: jni_verifier::objects::JObject<'local>,
) -> jboolean {
    env.with_env(|env| {
        rustls_platform_verifier::android::init_with_env(env, context).map(|()| 1)
    }).resolve::<jni_verifier::errors::LogErrorAndDefault>()
}

struct PlatformSigner {
    vm: JavaVM,
    object: GlobalRef,
}

impl PlatformSigner {
    fn sign(&self, scheme: rustls::SignatureScheme, transcript: &[u8]) -> Option<Vec<u8>> {
        let mut env = self.vm.attach_current_thread().ok()?;
        env.with_local_frame(4, |env| {
            let message = JObject::from(env.byte_array_from_slice(transcript)?);
            let args = [JValue::Object(&message), JValue::Int(i32::from(u16::from(scheme)))];
            let signature = env.call_method(self.object.as_obj(), "sign", "([BI)[B", &args)?.l()?;
            if signature.is_null() { return Ok(None); }
            Ok(Some(env.convert_byte_array(JByteArray::from(signature))?))
        }).map_err(|_: jni::errors::Error| {
            let _ = env.exception_clear();
        }).ok().flatten()
    }

    fn endpoint_closed(&self, handle: &str) {
        let Ok(mut env) = self.vm.attach_current_thread() else { return; };
        let result = env.with_local_frame(4, |env| {
            let handle = JObject::from(env.new_string(handle)?);
            env.call_method(self.object.as_obj(), "endpointClosed", "(Ljava/lang/String;)V", &[JValue::Object(&handle)])?;
            Ok::<(), jni::errors::Error>(())
        });
        if result.is_err() { let _ = env.exception_clear(); }
    }

    fn is_direct(&self, url: &http::Uri) -> bool {
        let Ok(mut env) = self.vm.attach_current_thread() else { return false; };
        env.with_local_frame(4, |env| {
            let target = JObject::from(env.new_string(url.to_string())?);
            env.call_method(self.object.as_obj(), "isDirect", "(Ljava/lang/String;)Z", &[JValue::Object(&target)])?.z()
        }).unwrap_or_else(|_| {
            let _ = env.exception_clear();
            false
        })
    }
}

fn open(
    env: &mut JNIEnv,
    origin: &JString,
    chain: &JObjectArray,
    schemes: &JIntArray,
    expires_at_ms: jlong,
    signer: &JObject,
) -> jni::errors::Result<String> {
    let origin: String = env.get_string(origin)?.into();
    let mut der = Vec::new();
    for index in 0..env.get_array_length(chain)? {
        let entry = env.get_object_array_element(chain, index)?;
        let bytes = JByteArray::from(entry);
        der.push(env.convert_byte_array(&bytes)?);
        env.delete_local_ref(bytes)?;
    }
    let mut codes = vec![0i32; env.get_array_length(schemes)? as usize];
    env.get_int_array_region(schemes, 0, &mut codes)?;
    let codes: Vec<_> = codes.into_iter().filter_map(|code| u16::try_from(code).ok()).collect();
    let platform = Arc::new(PlatformSigner { vm: env.get_java_vm()?, object: env.new_global_ref(signer)? });
    let local_sign = platform.clone();
    let sign = Arc::new(move |scheme, transcript: &[u8]| local_sign.sign(scheme, transcript));
    let route_owner = platform.clone();
    let route = Arc::new(move |url: &http::Uri| route_owner.is_direct(url));
    let on_close = Arc::new(move |handle: &str| platform.endpoint_closed(handle));
    Ok(match super::start(&origin, der, &codes, u64::try_from(expires_at_ms).unwrap_or_default(), sign, route, on_close) {
        Ok(metadata) => json!(metadata).to_string(),
        Err(code) => json!({"status": "failed", "code": code}).to_string(),
    })
}

#[no_mangle]
pub extern "system" fn Java_dev_happier_homecertificate_HomeCertificateForwarder_startNative(
    mut env: JNIEnv,
    _class: JClass,
    origin: JString,
    chain: JObjectArray,
    schemes: JIntArray,
    expires_at_ms: jlong,
    signer: JObject,
) -> jstring {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let json = open(&mut env, &origin, &chain, &schemes, expires_at_ms, &signer)?;
        Ok::<_, jni::errors::Error>(env.new_string(json)?.into_raw())
    }));
    match result {
        Ok(Ok(response)) => response,
        _ => {
            let _ = env.exception_clear();
            std::ptr::null_mut()
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_dev_happier_homecertificate_HomeCertificateForwarder_stopNative(
    mut env: JNIEnv, _class: JClass, handle: JString,
) -> jboolean {
    env.get_string(&handle)
        .is_ok_and(|handle| handle.to_str().is_ok_and(|handle| super::stop(handle).is_ok())) as jboolean
}

#[no_mangle]
pub extern "system" fn Java_dev_happier_homecertificate_HomeCertificateForwarder_isListeningNative(
    mut env: JNIEnv, _class: JClass, handle: JString,
) -> jboolean {
    env.get_string(&handle)
        .is_ok_and(|handle| handle.to_str().is_ok_and(super::is_listening)) as jboolean
}

#[no_mangle]
pub extern "system" fn Java_dev_happier_homecertificate_HomeCertificateForwarder_retireIdleConnectionsNative(
    mut env: JNIEnv, _class: JClass, handle: JString,
) -> jboolean {
    env.get_string(&handle)
        .is_ok_and(|handle| handle.to_str().is_ok_and(super::retire_idle_connections)) as jboolean
}
