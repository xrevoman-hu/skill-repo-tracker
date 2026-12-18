// Remove only a fully audited, unconditional JSON POST from the separate
// GitHub transport inventory. Any other raw client must still fail its checks.
const endpoint = '"https://api.deepseek.com/chat/completions"';
const reviewedPost = [
  "pub(super)asyncfndeepseek_post(key:&str,body:&serde_json::Value,)",
  "->Result<reqwest::Response,reqwest::Error>{reqwest::Client::builder()",
  ".no_proxy().https_only(true).redirect(reqwest::redirect::Policy::none())",
  ".retry(reqwest::retry::never()).connect_timeout(Duration::from_secs(10))",
  ".timeout(Duration::from_secs(120)).build()?.post(" + endpoint + ")",
  ".bearer_auth(key).json(body).send().await}",
].join("");

export function auditedDeepSeekPost(source, masked) {
  const sites = [...masked.matchAll(/\bpub\s*\(super\)\s*async\s+fn\s+deepseek_post\s*\(/g)];
  if (!sites.length) return { masked, hosts: [] };
  const start = sites[0].index;
  const before = masked.slice(0, start);
  const end = masked.indexOf("}", start) + 1;
  const body = source.slice(start, end);
  if (sites.length !== 1 || !end || !/[;} ]$/.test(before.trimEnd().slice(-1) || " ") ||
      (before.match(/{/g) ?? []).length !== (before.match(/}/g) ?? []).length ||
      !body.includes(endpoint) || body.replace(/\s+/g, "") !== reviewedPost) {
    throw new Error("DeepSeek must use the exact fixed HTTPS POST, no redirects, proxy or retries");
  }
  return {
    masked: before + " ".repeat(end - start) + masked.slice(end),
    hosts: ["https://api.deepseek.com"],
  };
}
