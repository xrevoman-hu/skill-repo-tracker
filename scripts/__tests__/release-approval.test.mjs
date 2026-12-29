import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { createGitHubReader, EXPECTED_REPOSITORY } from "../main-push-github.mjs";
import { candidateYaml, validateReleaseTemplate } from "./release-template.mjs";
import {
  buildReleaseManifest, encodeReleaseManifest, writeReleaseHandoffFiles,
} from "../release-verify.mjs";
import {
  inspectRelease, workflowScope, reserveRetry, operatorDecision, checkMaterials, generationToken, capacityCancellation,
} from "../release-approval.mjs";

const sha = "7".repeat(40);
const version = "2.1.0";
const file = ".github/workflows/release-gate.yml";
const base = "repos/" + EXPECTED_REPOSITORY;
const artifact = buildReleaseManifest({
  version, commit: sha, artifact: "Skill Repo Tracker_2.1.0_aarch64.dmg", bytes: 17, sha256: "b".repeat(64),
});
const token = encodeReleaseManifest(artifact);

function directory(t) {
  const path = mkdtempSync(join(tmpdir(), "srt-release-approval-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

// Execute the exact pinned inline approval code with no inherited credentials.
function issue(t, phase = "local", override = {}, releaseManifest = phase === "remote" ? token : "") {
  assert.deepEqual(validateReleaseTemplate(candidateYaml), []);
  const code = parse(candidateYaml).jobs["approve-release"].steps[0].run;
  const dir = directory(t);
  const env = {
    PATH: process.env.PATH, GITHUB_RUN_ID: "19", GITHUB_SHA: sha, GITHUB_RUN_ATTEMPT: "1",
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REPOSITORY: EXPECTED_REPOSITORY, GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF: EXPECTED_REPOSITORY + "/" + file + "@refs/heads/main",
    GITHUB_EVENT_PATH: join(dir, "event"), GITHUB_OUTPUT: join(dir, "output"), ...override,
  };
  const inputs = { version, phase, releaseManifest };
  writeFileSync(env.GITHUB_EVENT_PATH, JSON.stringify({ inputs }));
  assert.equal(execFileSync("bash", ["-e", "-c", code], { env, cwd: dir, encoding: "utf8", stdio: "pipe" }), "");
  const output = readFileSync(env.GITHUB_OUTPUT, "utf8");
  assert.match(output, /^binding=[a-f0-9]{64}\nissued=\d{13}\n$/);
  const { binding, issued } = Object.fromEntries(output.trim().split("\n").map(line => line.split("=")));
  return { env: { ...env, RELEASE_PHASE: phase, RELEASE_VERSION: version, APPROVED_AT: issued, APPROVED_BINDING: binding }, inputs };
}

const annotations = [
  { annotation_level: "failure", message: "The job was not acquired by Runner of type hosted even after multiple attempts" },
  { annotation_level: "notice", message: "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times." },
];

function fixture(t, attempt = 1, outcome = "failure", phase = "local") {
  const { env, inputs } = issue(t, phase);
  const gate = workflowScope({ ...env, GITHUB_RUN_ATTEMPT: String(attempt) }, inputs, sha);
  const local = { runId: 19, sha, version, phase, manifest: inputs.releaseManifest };
  const at = minutes => new Date(Number(env.APPROVED_AT) + minutes * 60_000).toISOString();
  const clock = minutes => () => Date.parse(at(minutes));
  const run = {
    repository: { full_name: EXPECTED_REPOSITORY }, head_repository: { full_name: EXPECTED_REPOSITORY },
    id: 19, event: "workflow_dispatch", path: file, workflow_id: 76, head_branch: "main", head_sha: sha,
    display_title: "Release gate v" + version + " (" + phase + ")", run_attempt: attempt,
    status: outcome === null ? "in_progress" : "completed", conclusion: outcome,
  };
  const reviewer = { type: "User", reviewer: { login: "xrevoman-hu" } };
  const protectedEnv = { name: "release", can_admins_bypass: false,
    protection_rules: [{ type: "required_reviewers", reviewers: [reviewer] }] };
  const reviews = [{ user: reviewer.reviewer, state: "approved", environments: [{ name: "release" }] }];
  const pending = [];
  const approval = { name: "approve-release", id: 77, run_id: 19, run_attempt: 1, head_sha: sha,
    status: "completed", conclusion: "success", started_at: at(-1), completed_at: at(0.05) };
  const checks = structuredClone(annotations);
  const jobs = [1, 2, 3].map((n, index) => {
    const id = 810 + n;
    return {
      name: "verify-release " + env.APPROVED_AT + " " + env.APPROVED_BINDING, labels: ["macos-15"],
      id, run_id: 19, run_attempt: n, head_sha: sha, status: "completed", conclusion: "cancelled",
      created_at: at([1, 21, 51][index]), completed_at: at([16, 36, 66][index]),
      check_run_url: "https://api.github.com/" + base + "/check-runs/" + id,
      runner_id: 0, runner_name: "", steps: [],
    };
  });
  const last = jobs[attempt - 1];
  if (outcome !== "failure") Object.assign(last, {
    status: run.status, conclusion: outcome, runner_id: 99, runner_name: "Mac", started_at: last.created_at,
    steps: ["Check approval and previous attempts", "Run the explicit release verification lane"]
      .map(name => ({ name, conclusion: "success" })),
  });
  const head = { ref: "refs/heads/main", object: { type: "commit", sha } };
  const reader = createGitHubReader({ request(url) {
    assert.ok(url.startsWith(base + "/"));
    const route = url.slice(base.length);
    let body;
    if (route === "/actions/workflows/release-gate.yml") body = { path: file, id: 76, state: "active" };
    else if (route === "/actions/runs/19") body = run;
    else if (route === "/git/ref/heads/main") body = head;
    else if (route === "/environments/release") body = protectedEnv;
    else if (route === "/actions/runs/19/approvals") body = reviews;
    else if (route === "/actions/runs/19/pending_deployments") body = pending;
    else if (/^\/check-runs\/81[1-3]\/annotations$/.test(route)) body = checks;
    else {
      const n = Number(/^\/actions\/runs\/19\/attempts\/([1-3])\/jobs\?per_page=100&page=1$/.exec(route)?.[1]);
      assert.ok(n >= 1 && n <= attempt);
      const entries = n === 1 ? [approval, jobs[0]] : [jobs[n - 1]];
      body = { total_count: entries.length, jobs: entries };
    }
    return { status: 200, headers: {}, body };
  } });
  const inspect = (minutes = 70) => inspectRelease(reader, local, clock(minutes));
  return { local, gate, run, jobs, last, reviews, approval, checks, protectedEnv, reader, inspect, pending, head };
}

test("approval outputs cover exactly one run, source, stage and manifest without exposing the token", t => {
  const { env, inputs } = issue(t, "remote");
  assert.equal(workflowScope(env, inputs, sha).manifest, token);
  for (const change of [
    { GITHUB_REPOSITORY: "other/repo" }, { GITHUB_WORKFLOW_REF: "wrong" }, { GITHUB_REF: "refs/heads/test" },
    { APPROVED_AT: "1000000000000" }, { APPROVED_BINDING: "" }, { GITHUB_RUN_ID: "20" }, { GITHUB_SHA: "a".repeat(40) },
    { RELEASE_PHASE: "local" }, { RELEASE_VERSION: "8.0.0" },
  ]) assert.throws(() => workflowScope({ ...env, ...change }, inputs, sha));
  const changed = encodeReleaseManifest({ ...artifact, bytes: 18 });
  assert.throws(() => workflowScope(env, { ...inputs, releaseManifest: changed }, sha));
  assert.throws(() => issue(t, "remote", {}, ""));
  assert.throws(() => issue(t, "local", {}, token));
  assert.throws(() => issue(t, "local", { GITHUB_RUN_ATTEMPT: "2" }));
  assert.throws(() => issue(t, "local", { GITHUB_REF: "refs/heads/other" }));
});

test("only confirmed capacity cancellations allow two delayed retries in the same approved run", t => {
  const first = fixture(t);
  assert.equal(first.inspect(20).action, "wait");
  assert.equal(first.inspect(21).action, "retry");
  assert.equal(first.inspect(21).jobId, 811);
  const second = fixture(t, 2, "failure", "remote");
  assert.equal(second.inspect(50).action, "wait");
  assert.equal(second.inspect(51).action, "retry");
  assert.equal(second.inspect(51).jobId, 812);
  const running = fixture(t, 3, null, "remote");
  assert.equal(running.inspect().action, "observe");
  assert.equal(inspectRelease(running.reader, running.gate).action, "verify");
  const done = fixture(t, 3, "success", "remote");
  assert.equal(done.inspect(180).action, "verified");
  assert.equal(done.inspect().approvalJobId, 77);
  assert.throws(() => fixture(t, 3).inspect(), /retry limit/);
  assert.throws(() => first.inspect(120), /expired/);
  const late = fixture(t, 1, null);
  late.last.started_at = new Date(Number(late.gate.gate.issued) + 7_200_001).toISOString();
  assert.throws(() => inspectRelease(late.reader, late.gate), /window/);
});

test("a real failure, missing evidence or changed approval cannot be erased by a manual rerun", t => {
  const f = fixture(t, 2, "success");
  const [first] = f.jobs;
  for (const [item, key, value] of [
    [f.run, "event", "push"], [f.run, "path", "other"], [f.run, "head_branch", "other"],
    [f.head.object, "sha", "1".repeat(40)], [f.run, "run_attempt", 4],
    [f.protectedEnv, "can_admins_bypass", true], [f.reviews[0], "state", "rejected"],
    [f.approval, "conclusion", "skipped"], [f.approval, "run_attempt", 2],
    [first, "runner_id", 53], [first, "runner_name", "mac"], [first, "steps", [{ name: "codesign" }]],
    [first, "conclusion", "failure"], [first, "labels", ["ubuntu-latest"]], [first, "check_run_url", "other"],
    [first, "name", "verify-release"], [first, "head_sha", "8".repeat(40)],
    [f.last, "created_at", first.completed_at], [f.last, "steps", []], [f.last, "name", "other"],
    [f.checks[0], "message", "Cancelled by user"], [f.checks[1], "message", "Other capacity problem"],
  ]) {
    const original = item[key];
    item[key] = value;
    assert.throws(() => f.inspect(), key);
    item[key] = original;
  }
  assert.equal(f.inspect().action, "verified");
  f.pending.push({ environment: "release" });
  assert.throws(() => f.inspect(), /pending/);
  f.pending.pop();
  f.reviews.push(f.reviews[0]);
  assert.throws(() => f.inspect(), /unique release approval/);
  const live = fixture(t, 2, null);
  live.jobs[0].steps.push({ name: "Run the explicit release verification lane", conclusion: "failure" });
  assert.throws(() => inspectRelease(live.reader, live.gate), /capacity cancellation/);
  assert.equal(capacityCancellation(first, []), false);
});

test("a lost retry response cannot reserve or submit the same job twice", t => {
  const directoryPath = directory(t);
  const first = fixture(t);
  const decision = first.inspect();
  assert.throws(() => reserveRetry(directoryPath, first.inspect(20)));
  const options = { dir: directoryPath, inspect: first.inspect, recheck: () => {}, mode: "reserve" };
  assert.equal(operatorDecision({ ...options, mode: "inspect" }).action, "retry");
  assert.equal(operatorDecision(options).action, "reserved");
  assert.equal(operatorDecision(options).action, "reconcile");
  assert.throws(() => reserveRetry(directoryPath, decision), { code: "EEXIST" });
  assert.deepEqual(JSON.parse(readFileSync(join(directoryPath, "811.json"), "utf8")), decision);
  const done = fixture(t, 2, "success");
  assert.throws(() => operatorDecision({
    ...options, inspect: done.inspect, recheck() { done.run.status = "queued"; },
  }), /changed while checking/);
});

test("a retry rechecks the private manifest, tag, release notes and exact public DMG", t => {
  const { tokenPath } = writeReleaseHandoffFiles({ directory: directory(t), manifest: artifact });
  assert.equal(generationToken(tokenPath, version), token);
  const scope = { sha, version, phase: "remote", manifest: token };
  const notes = "## 中文\n首次启动\n## English\nad-hoc Developer ID notarized Control-click Privacy & Security";
  const tag = "v" + version;
  const asset = { name: "Skill.Repo.Tracker_2.1.0_aarch64.dmg", state: "uploaded", size: 17, digest: "sha256:" + artifact.sha256 };
  const refs = [{ ref: "refs/tags/" + tag + "-rc.1" }];
  const release = { name: "Skill Repo Tracker " + tag, tag_name: tag, body: notes, draft: false,
    prerelease: false, assets: [asset] };
  const reader = createGitHubReader({ request(url) {
    const responses = {
      [base + "/git/matching-refs/tags/" + tag]: refs,
      [base + "/git/ref/tags/" + tag]: { ref: "refs/tags/" + tag, object: { type: "tag", sha: "2".repeat(40) } },
      [base + "/git/tags/" + "2".repeat(40)]: { tag, object: { type: "commit", sha } },
      [base + "/releases/tags/" + tag]: release,
    };
    assert.ok(responses[url]);
    return { status: 200, headers: {}, body: responses[url] };
  } });
  checkMaterials(reader, { phase: "local", version });
  refs.push({ ref: "refs/tags/" + tag });
  assert.throws(() => checkMaterials(reader, { phase: "local", version }));
  checkMaterials(reader, scope, notes);
  asset.size++;
  assert.throws(() => checkMaterials(reader, scope, notes), /DMG changed/);
  asset.size--;
  assert.throws(() => checkMaterials(reader, scope, notes + " modified"));
  writeFileSync(tokenPath, encodeReleaseManifest({ ...artifact, bytes: 99 }));
  assert.throws(() => generationToken(tokenPath, version));
});
