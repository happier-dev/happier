use super::*;
use http::header::{COOKIE, ORIGIN, SET_COOKIE};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[test]
fn preserves_tls_failures_wrapped_by_the_connector() {
    let failures = [
        (
            rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer),
            "server_certificate_untrusted",
        ),
        (
            rustls::Error::General("client_certificate_unavailable".into()),
            "client_certificate_unavailable",
        ),
    ];
    for (failure, code) in failures {
        let transport = io::Error::new(io::ErrorKind::InvalidData, failure);
        let connector = io::Error::other(transport);
        assert_eq!(classified_tls_error(&connector), Some(code));
    }
}

#[tokio::test]
async fn required_proxy_receives_the_exact_connect_authority_and_its_own_authorization() {
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_uri = format!("http://{}", proxy.local_addr().unwrap()).parse().unwrap();
    let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream_origin = format!("https://{}", upstream.local_addr().unwrap());
    let upstream_authority = upstream.local_addr().unwrap().to_string();
    let authorize_proxy = HeaderValue::from_static("Basic dGVzdDp0ZXN0");
    let forwarder = HomeHttpsForwarder::bind(
        upstream_origin.parse().unwrap(),
        HeaderValue::from_static("test-capability"),
        rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions().unwrap()
            .with_root_certificates(rustls::RootCertStore::empty())
            .with_no_client_auth(),
        Arc::new(|_| Ok(())),
        Some(HomeHttpsProxy { url: proxy_uri, authorization: Some(authorize_proxy) }),
    ).await.unwrap();
    let port = forwarder.port().unwrap();
    let (stop, current) = watch::channel(false);
    let (closed, _) = oneshot::channel();
    let job = tokio::spawn(forwarder.run(current, closed));

    let mut local = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    local.write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nx-happier-home-client-certificate-admission: test-capability\r\nConnection: close\r\n\r\n").await.unwrap();
    tokio::select! {
        connection = proxy.accept() => {
            let (mut stream, _) = connection.unwrap();
            let mut headers = Vec::new();
            while !headers.ends_with(b"\r\n\r\n") {
                headers.push(stream.read_u8().await.unwrap());
            }
            let headers = String::from_utf8(headers).unwrap();
            assert!(headers.starts_with(&format!("CONNECT {upstream_authority} HTTP/1.1\r\n")));
            assert!(headers.contains("\r\nProxy-Authorization: Basic dGVzdDp0ZXN0\r\n"));
            assert!(!headers.contains("test-capability"));
            stream.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n").await.unwrap();
        }
        _ = upstream.accept() => panic!("required proxy was bypassed by a direct Home dial"),
    }
    let mut response = String::new();
    local.read_to_string(&mut response).await.unwrap();
    assert!(response.starts_with("HTTP/1.1 502 "), "{response}");
    assert!(response.contains("x-happier-home-client-certificate-failure: client_certificate_proxy_required"), "{response}");
    stop.send(true).unwrap();
    job.await.unwrap().unwrap();
}

#[test]
fn rejects_admission_without_one_matching_capability_and_refuses_proxy_requests() {
    let origin = "https://home.example.test:8443".parse().unwrap();
    let capability = HeaderValue::from_static("test-capability");
    let mut request = Request::builder().uri("/home/health").body(()).unwrap();
    assert_eq!(
        prepare_request(&mut request, &origin, &capability),
        Err(StatusCode::FORBIDDEN),
    );
    request.headers_mut().append(ADMISSION, capability.clone());
    request.headers_mut().append(ADMISSION, capability.clone());
    assert_eq!(
        prepare_request(&mut request, &origin, &capability),
        Err(StatusCode::FORBIDDEN),
    );
    request.headers_mut().remove(ADMISSION);
    request.headers_mut().insert(ADMISSION, capability.clone());
    *request.uri_mut() = "https://another-home.example.test/home/health".parse().unwrap();
    assert_eq!(
        prepare_request(&mut request, &origin, &capability),
        Err(StatusCode::BAD_REQUEST),
    );
    *request.uri_mut() = "/home/health".parse().unwrap();
    *request.method_mut() = Method::CONNECT;
    assert_eq!(
        prepare_request(&mut request, &origin, &capability),
        Err(StatusCode::BAD_REQUEST),
    );
}

#[test]
fn fixes_the_upstream_and_only_preserves_the_websocket_upgrade_fields() {
    let origin = "https://home.example.test:8443".parse().unwrap();
    let capability = HeaderValue::from_static("test-capability");
    let mut request = Request::builder()
        .uri("/prefix/v1/updates?transport=websocket&x=%2F")
        .header(ADMISSION, &capability)
        .header(header::CONNECTION, "close, upgrade, X-Remove-Me")
        .header("x-remove-me", "private-hop")
        .header(header::UPGRADE, "websocket")
        .header(header::HOST, "127.0.0.1:39193")
        .header(ORIGIN, "http://127.0.0.1:39193")
        .header(COOKIE, "local=unrelated")
        .body(())
        .unwrap();

    assert_eq!(prepare_request(&mut request, &origin, &capability), Ok(true));
    assert_eq!(request.uri(), "https://home.example.test:8443/prefix/v1/updates?transport=websocket&x=%2F");
    assert_eq!(request.headers()[header::HOST], "home.example.test:8443");
    assert_eq!(request.headers()[ORIGIN], "https://home.example.test:8443");
    assert_eq!(request.headers()[header::CONNECTION], "upgrade");
    assert_eq!(request.headers()[header::UPGRADE], "websocket");
    for name in [ADMISSION, "x-remove-me", COOKIE.as_str()] {
        assert!(!request.headers().contains_key(name));
    }
}

#[test]
fn response_metadata_cannot_be_forged_and_cannot_trigger_local_redirects() {
    let mut response = Response::builder()
        .status(StatusCode::TEMPORARY_REDIRECT)
        .header(header::LOCATION, "https://other.example.test/account")
        .header(FORWARDED_STATUS, "200")
        .header(LOCAL_FAILURE, "client_certificate_required")
        .header(SET_COOKIE, "gateway=secret")
        .body(())
        .unwrap();
    prepare_response(&mut response, false);
    assert!(!response.status().is_redirection());
    assert_eq!(response.headers()[FORWARDED_STATUS], "307");
    assert_eq!(response.headers()[header::LOCATION], "https://other.example.test/account");
    assert!(!response.headers().contains_key(LOCAL_FAILURE));
    assert!(!response.headers().contains_key(SET_COOKIE));
}
