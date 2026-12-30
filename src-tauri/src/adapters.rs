use std::{
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::Arc,
    time::Duration,
};

use reqwest::header::HeaderMap;

pub(super) fn api_err<T: serde::Serialize>(error: crate::AppError) -> crate::ApiResponse<T> {
    crate::ApiResponse::err(error.code, error.message, error.details)
}

pub(super) trait CredentialStore: Send + Sync {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, String>;
    fn set(&self, service: &str, key: &str, secret: &str) -> Result<(), String>;
    fn delete(&self, service: &str, key: &str) -> Result<(), String>;
}

pub(super) struct SystemKeychain;

// A GitHub account may carry a database-derived token_key. It must never be
// able to address the model credential, even after a malformed import.
pub(super) trait ModelKeyStore {
    fn read(&self) -> Result<Option<String>, ()>;
    fn replace(&self, secret: Option<&str>) -> Result<(), ()>;
}

pub(super) struct DeepSeekKeychain;

fn deepseek_entry() -> Result<keyring::Entry, ()> {
    keyring::Entry::new("Skill Repo Tracker DeepSeek", "api-key").map_err(|_| ())
}

impl ModelKeyStore for DeepSeekKeychain {
    fn read(&self) -> Result<Option<String>, ()> {
        map_keyring_get(deepseek_entry()?.get_password()).map_err(|_| ())
    }

    fn replace(&self, secret: Option<&str>) -> Result<(), ()> {
        let entry = deepseek_entry()?;
        match secret {
            Some(value) => entry.set_password(value).map_err(|_| ()),
            None => map_keyring_delete(entry.delete_credential()).map_err(|_| ()),
        }
    }
}

fn map_keyring_get(result: keyring::Result<String>) -> Result<Option<String>, String> {
    match result {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn map_keyring_delete(result: keyring::Result<()>) -> Result<(), String> {
    match result {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

fn keychain_account_allowed(key: &str) -> bool {
    key == crate::TOKEN_USER
        || key
            .strip_prefix("github-account-token:github:")
            .is_some_and(|account| {
                !account.is_empty()
                    && account.bytes().all(|byte| {
                        byte.is_ascii_lowercase()
                            || byte.is_ascii_digit()
                            || matches!(byte, b'-' | b'_')
                    })
            })
}

fn system_keychain_entry(service: &str, key: &str) -> Result<keyring::Entry, String> {
    if service != crate::TOKEN_SERVICE {
        return Err("unreviewed keychain service".to_string());
    }
    if !keychain_account_allowed(key) {
        return Err("unreviewed keychain account namespace".to_string());
    }
    keyring::Entry::new(crate::TOKEN_SERVICE, key).map_err(|error| error.to_string())
}

impl CredentialStore for SystemKeychain {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, String> {
        let entry = system_keychain_entry(service, key)?;
        map_keyring_get(entry.get_password())
    }

    fn set(&self, service: &str, key: &str, secret: &str) -> Result<(), String> {
        system_keychain_entry(service, key)?
            .set_password(secret)
            .map_err(|error| error.to_string())
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), String> {
        let entry = system_keychain_entry(service, key)?;
        map_keyring_delete(entry.delete_credential())
    }
}

pub(super) type ArchiveSink<'a> = dyn FnMut(&[u8]) -> Result<(), String> + Send + 'a;

pub(super) trait GithubHttpAdapter: Send + Sync {
    fn execute(&self, request: reqwest::Request) -> GithubHttpFuture<'_>;

    fn execute_into<'a>(
        &'a self,
        request: reqwest::Request,
        max_bytes: usize,
        sink: Option<&'a mut ArchiveSink<'_>>,
    ) -> GithubHttpFuture<'a> {
        // Test adapters supply complete bodies. The network adapter enforces the
        // same limit before forwarding each chunk to the caller.
        Box::pin(async move {
            let mut response = Self::execute(self, request).await?;
            response.body = response.body.and_then(|bytes| {
                if bytes.len() > max_bytes {
                    return Err("GitHub response exceeds the selected limit".into());
                }
                if let Some(write) = sink.filter(|_| matches!(response.status, 200..=299)) {
                    write(&bytes)?;
                    return Ok(Vec::new());
                }
                Ok(bytes)
            });
            Ok(response)
        })
    }
}

// The size limit belongs to one skill operation, never to the shared client.
pub(super) struct SkillArchiveTransport<'a>(pub &'a dyn GithubHttpAdapter, pub usize);

impl GithubHttpAdapter for SkillArchiveTransport<'_> {
    fn execute(&self, request: reqwest::Request) -> GithubHttpFuture<'_> {
        self.0.execute_into(request, self.1, None)
    }

    fn execute_into<'a>(
        &'a self,
        request: reqwest::Request,
        max_bytes: usize,
        sink: Option<&'a mut ArchiveSink<'_>>,
    ) -> GithubHttpFuture<'a> {
        self.0.execute_into(request, max_bytes.min(self.1), sink)
    }
}

pub(super) struct GithubHttpResponse {
    pub(super) status: u16,
    pub(super) headers: HeaderMap,
    pub(super) body: Result<Vec<u8>, String>,
}

pub(super) type GithubHttpFuture<'a> =
    Pin<Box<dyn Future<Output = Result<GithubHttpResponse, String>> + Send + 'a>>;

pub(super) struct ReqwestGithubHttpAdapter(reqwest::Client);

// This transport accepts a JSON body, never a URL, headers, or a redirect.
pub(super) async fn deepseek_post(
    key: &str,
    body: &serde_json::Value,
) -> Result<reqwest::Response, reqwest::Error> {
    reqwest::Client::builder()
        .no_proxy()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()?
        .post("https://api.deepseek.com/chat/completions")
        .bearer_auth(key)
        .json(body)
        .send()
        .await
}

const MAX_GITHUB_REDIRECTS: usize = 5;
pub(super) const GITHUB_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
pub(super) const GITHUB_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const GITHUB_ARCHIVE_IDLE_TIMEOUT: Duration = Duration::from_secs(120);
pub(super) const GITHUB_TIMEOUT_PREFIX: &str = "github_request_timeout: ";

fn github_request_allowed(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && matches!(
            url.host_str(),
            Some("api.github.com" | "github.com" | "codeload.github.com")
        )
}

fn github_redirect_allowed(url: &reqwest::Url, previous_redirects: usize) -> bool {
    previous_redirects < MAX_GITHUB_REDIRECTS && github_request_allowed(url)
}

impl Default for ReqwestGithubHttpAdapter {
    fn default() -> Self {
        let redirect = reqwest::redirect::Policy::custom(|attempt| {
            let previous_redirects = attempt.previous().len().saturating_sub(1);
            if github_redirect_allowed(attempt.url(), previous_redirects) {
                attempt.follow()
            } else {
                attempt.error("GitHub redirect target is not allowed")
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(redirect)
            .connect_timeout(GITHUB_CONNECT_TIMEOUT)
            .read_timeout(GITHUB_ARCHIVE_IDLE_TIMEOUT)
            .https_only(true)
            .build()
            .expect("GitHub HTTP client configuration must be valid");
        Self(client)
    }
}

impl GithubHttpAdapter for ReqwestGithubHttpAdapter {
    fn execute(&self, request: reqwest::Request) -> GithubHttpFuture<'_> {
        self.execute_into(request, usize::MAX, None)
    }

    fn execute_into<'a>(
        &'a self,
        mut request: reqwest::Request,
        max_bytes: usize,
        sink: Option<&'a mut ArchiveSink<'_>>,
    ) -> GithubHttpFuture<'a> {
        if sink.is_none() {
            *request.timeout_mut() = Some(GITHUB_REQUEST_TIMEOUT);
        }
        if !github_request_allowed(request.url()) {
            let host = request.url().host_str().unwrap_or("<unknown>").to_string();
            return Box::pin(async move {
                Err(format!("GitHub request target is not allowed: {host}"))
            });
        }
        Box::pin(async move {
            let response = self.0.execute(request).await.map_err(|error| {
                if error.is_timeout() {
                    format!("{GITHUB_TIMEOUT_PREFIX}{error}")
                } else {
                    error.to_string()
                }
            })?;
            Ok(collect_github_response(response, max_bytes, sink).await)
        })
    }
}

async fn collect_github_response(
    mut response: reqwest::Response,
    max_bytes: usize,
    sink: Option<&mut ArchiveSink<'_>>,
) -> GithubHttpResponse {
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let mut body = Vec::new();
    // Rejections must be classified, never written into the ZIP.
    let success = matches!(status, 200..=299);
    let limit = if !success && sink.is_some() {
        max_bytes.min(64 * 1024)
    } else {
        max_bytes
    };
    let mut sink = sink.filter(|_| success);
    let result = copy_github_body(
        async move || {
            response
                .chunk()
                .await
                .map_err(|e| github_body_error(e.is_timeout(), &e.to_string()))
        },
        |chunk| match &mut sink {
            Some(write) => write(chunk),
            None => {
                body.extend_from_slice(chunk);
                Ok(())
            }
        },
        limit,
        GITHUB_ARCHIVE_IDLE_TIMEOUT,
    )
    .await;
    github_http_response(status, headers, result.map(|_| body))
}

async fn copy_github_body<B: AsRef<[u8]>>(
    mut next: impl AsyncFnMut() -> Result<Option<B>, String>,
    mut write: impl FnMut(&[u8]) -> Result<(), String> + Send,
    mut remaining: usize,
    idle: Duration,
) -> Result<(), String> {
    loop {
        // Empty frames do not count as progress. A new wait begins only after
        // the previous nonempty chunk was accepted by the destination.
        let chunk = tokio::time::timeout(idle, async {
            loop {
                match next().await? {
                    Some(chunk) if chunk.as_ref().is_empty() => continue,
                    chunk => return Ok::<_, String>(chunk),
                }
            }
        })
        .await
        .map_err(|_| format!("{GITHUB_TIMEOUT_PREFIX}idle_ms={}", idle.as_millis()))??;
        let Some(chunk) = chunk else {
            return Ok(());
        };
        let bytes = chunk.as_ref();
        remaining = remaining
            .checked_sub(bytes.len())
            .ok_or_else(|| "GitHub response exceeds the selected limit".to_string())?;
        write(bytes)?;
    }
}

fn github_body_error(is_timeout: bool, message: &str) -> String {
    if is_timeout {
        format!("{GITHUB_TIMEOUT_PREFIX}{message}")
    } else {
        message.to_string()
    }
}

fn github_http_response(
    status: u16,
    headers: HeaderMap,
    body: Result<Vec<u8>, String>,
) -> GithubHttpResponse {
    GithubHttpResponse {
        status,
        headers,
        body,
    }
}

pub(super) trait FilesystemAdapter: Send + Sync {
    fn canonicalize(&self, path: &Path) -> std::io::Result<PathBuf>;
    fn is_dir(&self, path: &Path) -> bool;
}

pub(super) struct SystemFilesystem;

impl FilesystemAdapter for SystemFilesystem {
    fn canonicalize(&self, path: &Path) -> std::io::Result<PathBuf> {
        path.canonicalize()
    }

    fn is_dir(&self, path: &Path) -> bool {
        path.is_dir()
    }
}

pub(super) struct AppAdapters {
    pub(super) credentials: Arc<dyn CredentialStore>,
    pub(super) github: Arc<dyn GithubHttpAdapter>,
    pub(super) filesystem: Arc<dyn FilesystemAdapter>,
}

impl Default for AppAdapters {
    fn default() -> Self {
        Self {
            credentials: Arc::new(SystemKeychain),
            github: Arc::new(ReqwestGithubHttpAdapter::default()),
            filesystem: Arc::new(SystemFilesystem),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_keychain_accepts_only_reviewed_account_namespaces() {
        assert!(keychain_account_allowed(crate::TOKEN_USER));
        assert!(keychain_account_allowed(
            "github-account-token:github:alice_1"
        ));
        assert!(!keychain_account_allowed("github-account-token:github:"));
        assert!(!keychain_account_allowed(
            "github-account-token:github:Alice"
        ));
        assert!(!keychain_account_allowed("unreviewed-token"));
        assert!(!keychain_account_allowed("api-key"));
        assert!(!github_request_allowed(
            &"https://api.deepseek.com/chat/completions".parse().unwrap()
        ));
    }

    #[test]
    fn system_keychain_rejects_unreviewed_namespaces_before_platform_access() {
        let keychain = SystemKeychain;
        assert_eq!(
            keychain
                .get("Unreviewed Service", crate::TOKEN_USER)
                .unwrap_err(),
            "unreviewed keychain service"
        );
        assert_eq!(
            keychain
                .set(crate::TOKEN_SERVICE, "unreviewed-token", "fictional-secret")
                .unwrap_err(),
            "unreviewed keychain account namespace"
        );
        assert_eq!(
            keychain
                .delete("Unreviewed Service", crate::TOKEN_USER)
                .unwrap_err(),
            "unreviewed keychain service"
        );
    }

    #[test]
    fn system_keychain_get_treats_only_no_entry_as_missing() {
        assert_eq!(
            map_keyring_get(Ok("fictional-secret".into())).unwrap(),
            Some("fictional-secret".into())
        );
        assert_eq!(map_keyring_get(Err(keyring::Error::NoEntry)).unwrap(), None);

        let error = map_keyring_get(Err(keyring::Error::Invalid(
            "account".into(),
            "fictional invalid value".into(),
        )))
        .unwrap_err();
        assert!(error.contains("fictional invalid value"));
    }

    #[test]
    fn system_keychain_delete_treats_no_entry_as_success() {
        assert!(map_keyring_delete(Err(keyring::Error::NoEntry)).is_ok());

        let error = map_keyring_delete(Err(keyring::Error::Invalid(
            "account".into(),
            "fictional invalid value".into(),
        )))
        .unwrap_err();
        assert!(error.contains("fictional invalid value"));
    }

    #[test]
    fn github_redirect_policy_allows_only_enumerated_https_hosts() {
        for url in [
            "https://api.github.com/repos/example/repository/zipball/main",
            "https://github.com/example/repository/archive/main.zip",
            "https://codeload.github.com/example/repository/zip/main",
        ] {
            assert!(github_redirect_allowed(&url.parse().unwrap(), 0), "{url}");
        }

        for url in [
            "https://example.invalid/archive.zip",
            "https://api.github.com.example.invalid/archive.zip",
            "http://codeload.github.com/example/repository/zip/main",
        ] {
            assert!(!github_redirect_allowed(&url.parse().unwrap(), 0), "{url}");
        }
    }

    #[test]
    fn github_redirect_policy_stops_at_the_redirect_limit() {
        let url = "https://codeload.github.com/example/repository/zip/main"
            .parse()
            .unwrap();

        assert!(github_redirect_allowed(&url, MAX_GITHUB_REDIRECTS - 1));
        assert!(!github_redirect_allowed(&url, MAX_GITHUB_REDIRECTS));
    }

    #[test]
    fn github_adapter_rejects_non_allowlisted_initial_url_before_send() {
        let url = "https://credentials.example.invalid/collect"
            .parse()
            .unwrap();
        assert!(!github_request_allowed(&url));

        let adapter = ReqwestGithubHttpAdapter::default();
        let request = reqwest::Request::new(reqwest::Method::GET, url);
        let result = tauri::async_runtime::block_on(adapter.execute(request));
        assert!(result.is_err());
        assert!(result
            .err()
            .unwrap()
            .contains("GitHub request target is not allowed"));
    }

    #[test]
    fn response_streams_only_successful_archives_and_checks_limits_before_writing() {
        let response = |status| {
            tauri::http::Response::builder()
                .status(status)
                .body(b"data".to_vec())
                .unwrap()
                .into()
        };
        tauri::async_runtime::block_on(async {
            let mut output = Vec::new();
            let mut sink = |chunk: &[u8]| {
                output.extend_from_slice(chunk);
                Ok(())
            };
            let zip = collect_github_response(response(200), 4, Some(&mut sink)).await;
            assert!(zip.body.unwrap().is_empty());
            let limit = collect_github_response(response(200), 3, Some(&mut sink)).await;
            assert!(limit.body.is_err());
            let error = collect_github_response(response(403), 4, Some(&mut sink)).await;
            assert_eq!(error.status, 403);
            assert_eq!(error.body.unwrap(), b"data");
            assert_eq!(output, b"data");
            let api = collect_github_response(response(200), 4, None).await;
            assert_eq!(api.body.unwrap(), b"data");
        });
    }

    #[test]
    fn archive_progress_renews_the_idle_budget_but_a_stall_stops_writes() {
        tauri::async_runtime::block_on(async {
            let mut output = Vec::new();
            let mut chunks = [b"ab", b"cd", b"ef", b"gh", b"ij"].into_iter();
            let idle = Duration::from_millis(100);
            let start = std::time::Instant::now();
            copy_github_body(
                async || {
                    tokio::time::sleep(Duration::from_millis(25)).await;
                    Ok(chunks.next())
                },
                |bytes| {
                    output.extend_from_slice(bytes);
                    Ok(())
                },
                10,
                idle,
            )
            .await
            .unwrap();
            assert!(start.elapsed() > idle);
            assert_eq!(output, b"abcdefghij");

            let mut chunks = [b"k".as_slice(), b""].into_iter();
            let error = copy_github_body(
                async || match chunks.next() {
                    Some(chunk) => Ok(Some(chunk)),
                    None => std::future::pending().await,
                },
                |bytes| {
                    output.extend_from_slice(bytes);
                    Ok(())
                },
                1,
                Duration::from_millis(5),
            )
            .await
            .unwrap_err();
            assert!(error.starts_with(GITHUB_TIMEOUT_PREFIX));
            assert_eq!(output, b"abcdefghijk");
        });
    }

    #[test]
    fn github_client_timeout_budget_is_explicit_and_bounded() {
        assert_eq!(GITHUB_CONNECT_TIMEOUT, std::time::Duration::from_secs(10));
        assert_eq!(GITHUB_REQUEST_TIMEOUT, std::time::Duration::from_secs(30));
        assert_eq!(
            GITHUB_ARCHIVE_IDLE_TIMEOUT,
            std::time::Duration::from_secs(120)
        );
        assert!(GITHUB_CONNECT_TIMEOUT < GITHUB_REQUEST_TIMEOUT);
        assert!(GITHUB_REQUEST_TIMEOUT < GITHUB_ARCHIVE_IDLE_TIMEOUT);
    }

    #[test]
    fn system_filesystem_canonicalizes_paths_and_distinguishes_files() {
        let sandbox = tempfile::tempdir().unwrap();
        let nested = sandbox.path().join("nested");
        let file = sandbox.path().join("ordinary-file");
        std::fs::create_dir(&nested).unwrap();
        std::fs::write(&file, b"fictional").unwrap();
        let filesystem = SystemFilesystem;

        assert_eq!(
            filesystem.canonicalize(&nested).unwrap(),
            nested.canonicalize().unwrap()
        );
        assert!(filesystem.is_dir(&nested));
        assert!(!filesystem.is_dir(&file));
    }

    #[test]
    fn response_mapping_preserves_status_headers_and_binary_body() {
        let mut headers = HeaderMap::new();
        headers.insert("x-fictional", "yes".parse().unwrap());
        let collected = github_http_response(206, headers, Ok(vec![0x00, 0x01, 0xfe, 0xff]));

        assert_eq!(collected.status, 206);
        assert_eq!(collected.headers.get("x-fictional").unwrap(), "yes");
        assert_eq!(collected.body.unwrap(), vec![0x00, 0x01, 0xfe, 0xff]);
    }

    #[test]
    fn body_error_mapping_distinguishes_timeout_from_other_failures() {
        assert_eq!(
            github_body_error(false, "fictional truncated body"),
            "fictional truncated body"
        );
        assert_eq!(
            github_body_error(true, "fictional timed out body"),
            format!("{GITHUB_TIMEOUT_PREFIX}fictional timed out body")
        );
    }
}
#[cfg(test)]
#[path = "credential_native_e0_tests.rs"]
mod credential_native_e0_tests;
