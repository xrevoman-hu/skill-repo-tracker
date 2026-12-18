import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { discoverRepositorySurface } from "../surface-budget.mjs";
import { writeMinimalSurfaceRepository } from "./surface-budget-fixtures.mjs";

test("DeepSeek is one fixed bounded HTTPS POST isolated from GitHub", () => {
  const root = mkdtempSync(path.join(tmpdir(), "srt-model-transport-"));
  try {
    writeMinimalSurfaceRepository(root);
    const file = "src-tauri/src/adapters.rs";
    const target = path.join(root, file);
    const github = readFileSync(target, "utf8");
    const adapter = readFileSync(path.resolve(import.meta.dirname, "../..", file), "utf8");
    const post = adapter.match(/pub\(super\) async fn deepseek_post\([\s\S]*?\n\}/)?.[0];
    assert.ok(post);
    writeFileSync(target, github + "\n" + post);
    assert.deepEqual(discoverRepositorySurface(root).externalHosts, [
      "https://api.deepseek.com",
      "https://api.github.com",
    ]);
    for (const mutant of [
      post.replace("https://api.deepseek.com", "https://evil.example"),
      post.replace("/chat/completions", "/other"),
      post.replace(".no_proxy()", ""),
      post.replace(".https_only(true)", ".https_only(false)"),
      post.replace("Policy::none()", "Policy::default()"),
      post.replace(".retry(reqwest::retry::never())", ""),
      post.replace("from_secs(10)", "from_secs(100)"),
      post.replace("from_secs(120)", "from_secs(999)"),
      post.replace(".json(body)", ".danger_accept_invalid_certs(true).json(body)"),
      post.replace(".bearer_auth(key)", ".bearer_auth(other)"),
      post + "\n" + post,
      "#[cfg(unix)]\n" + post,
    ]) {
      assert.notEqual(mutant, post);
      writeFileSync(target, github + "\n" + mutant);
      assert.throws(() => discoverRepositorySurface(root), /DeepSeek/);
    }
    writeFileSync(target, github.replace("api.github.com", "api.deepseek.com") + "\n" + post);
    assert.throws(() => discoverRepositorySurface(root), /GitHub host allowlist/);
    writeFileSync(target, github + "\n" + post + "\nfn extra() { client.post(url).send(); }");
    assert.throws(() => discoverRepositorySurface(root), /canonical audited reqwest/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
