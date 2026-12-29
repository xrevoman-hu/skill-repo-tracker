import { createHash } from "node:crypto";
import { dirname, join, resolve, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createGitHubReader, EXPECTED_REPOSITORY } from "./main-push-github.mjs";
import { createMainGit, requireSuccessfulMainHead } from "./main-push-evidence.mjs";
import { releaseEnvironmentErrors } from "./github-governance-check.mjs";
import {
  decodeReleaseManifestToken, readPrivateHandoffFile, selectSingleReleaseAsset,
  validateFinalReleaseMetadata, validatePrivateHandoffGeneration,
} from "./release-verify.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "repos/" + EXPECTED_REPOSITORY;
const FILE = ".github/workflows/release-gate.yml";
const WORKFLOW = EXPECTED_REPOSITORY + "/" + FILE + "@refs/heads/main";
const DELAYS = [5 * 60_000, 15 * 60_000];
const WINDOW = 2 * 60 * 60_000;

class EvidenceError extends Error {}

function requireEvidence(ok, message) {
  if (!ok) throw new EvidenceError(message);
}

function timestamp(value) {
  const time = Date.parse(value);
  requireEvidence(typeof value === "string" && Number.isFinite(time), "Missing job timestamp");
  return time;
}

function hash(text) {
  return createHash("sha256").update(text).digest("hex");
}

function validateScope({ runId, sha, version, phase, manifest }) {
  requireEvidence(Number.isSafeInteger(runId) && runId > 0 && /^[a-f0-9]{40}$/.test(sha)
    && typeof version === "string" && /^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version)
    && ["local", "remote"].includes(phase) && typeof manifest === "string", "Invalid release scope");
  if (phase === "local") {
    requireEvidence(manifest === "", "Unexpected local manifest");
  } else {
    let fields;
    try { fields = decodeReleaseManifestToken(manifest, version); }
    catch { throw new EvidenceError("Invalid release manifest"); }
    requireEvidence(fields.commit === sha, "Manifest commit changed");
  }
}

export function workflowScope(env, inputs, sha) {
  requireEvidence(env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_REF === "refs/heads/main"
    && env.GITHUB_REPOSITORY === EXPECTED_REPOSITORY && env.GITHUB_WORKFLOW_REF === WORKFLOW
    && env.GITHUB_SHA === sha && env.RELEASE_PHASE === inputs.phase && env.RELEASE_VERSION === inputs.version
    && /^[1-9]\d*$/.test(env.GITHUB_RUN_ID) && /^[1-3]$/.test(env.GITHUB_RUN_ATTEMPT)
    && /^\d{13}$/.test(env.APPROVED_AT) && /^[0-9a-f]{64}$/.test(env.APPROVED_BINDING),
  "Missing or inconsistent approval outputs");
  const { version, phase, releaseManifest = "" } = inputs;
  const scope = { runId: Number(env.GITHUB_RUN_ID), sha, version, phase, manifest: releaseManifest };
  validateScope(scope);
  const expected = hash(JSON.stringify([WORKFLOW, env.GITHUB_RUN_ID, sha, version, phase, releaseManifest, env.APPROVED_AT]));
  requireEvidence(expected === env.APPROVED_BINDING, "Approval does not cover these inputs");
  return { ...scope, gate: { attempt: Number(env.GITHUB_RUN_ATTEMPT), issued: env.APPROVED_AT, binding: expected } };
}

// Require both GitHub service annotations. A cancellation or empty step list alone proves nothing.
export function capacityCancellation(job, annotations) {
  return job?.status === "completed" && job.conclusion === "cancelled" && job.runner_name === ""
    && job.runner_id === 0 && Array.isArray(job.steps) && job.steps.length === 0
    && Array.isArray(annotations) && annotations.length === 2
    && annotations.some(a => a.annotation_level === "failure" &&
      a.message === "The job was not acquired by Runner of type hosted even after multiple attempts")
    && annotations.some(a => a.annotation_level === "notice" &&
      a.message === "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.");
}

// Reviews and annotations lack row IDs. Reject pagination rather than trusting a partial history.
function singlePage(reader, path) {
  const { status, headers, body } = reader.response(path);
  requireEvidence(status === 200 && !headers.link && Array.isArray(body), "Incomplete GitHub evidence");
  return body;
}

function checkApproval(reader, path) {
  const reviews = singlePage(reader, path + "/approvals");
  const review = reviews[0];
  requireEvidence(reviews.length === 1 && review.state === "approved" && review.user?.login === "xrevoman-hu"
    && review.environments?.length === 1 && review.environments[0].name === "release", "Missing unique release approval");
}

function checkRun(reader, path, scope, workflowId) {
  const run = reader.get(path);
  requireEvidence(run.id === scope.runId && run.path === FILE && run.workflow_id === workflowId
    && run.repository?.full_name === EXPECTED_REPOSITORY && run.head_repository?.full_name === EXPECTED_REPOSITORY
    && run.event === "workflow_dispatch" && run.head_branch === "main" && run.head_sha === scope.sha
    && run.display_title === "Release gate v" + scope.version + " (" + scope.phase + ")"
    && Number.isInteger(run.run_attempt) && run.run_attempt >= 1 && run.run_attempt <= DELAYS.length + 1,
  "Wrong release run or too many attempts");
  const main = reader.get(BASE + "/git/ref/heads/main");
  requireEvidence(main.ref === "refs/heads/main" && main.object?.type === "commit" && main.object.sha === scope.sha,
    "Official main changed");
  return run;
}

function checkHistory(reader, path, scope, attempt) {
  const { runId, sha, version, phase, manifest, gate } = scope;
  let approved, issued, expectedName, retryAt = 0, last;
  const ids = new Set();
  for (let n = 1; n <= attempt; n++) {
    const jobs = reader.collection(path + "/attempts/" + n + "/jobs", "jobs");
    requireEvidence(jobs.length === (n === 1 ? 2 : 1), "Unexpected release jobs");
    for (const job of jobs) {
      requireEvidence(job.run_id === runId && job.run_attempt === n && job.head_sha === sha
        && Number.isSafeInteger(job.id) && job.id > 0 && !ids.has(job.id), "Job identity changed");
      ids.add(job.id);
    }
    if (n === 1) {
      approved = jobs.find(j => j.name === "approve-release");
      requireEvidence(approved?.status === "completed" && approved.conclusion === "success", "Approval job did not pass");
      const name = jobs.find(j => j !== approved).name;
      const parts = /^verify-release (\d{13}) ([a-f0-9]{64})$/.exec(name);
      requireEvidence(parts, "Missing approval binding");
      issued = Number(parts[1]);
      const binding = hash(JSON.stringify([WORKFLOW, String(runId), sha, version, phase, manifest, parts[1]]));
      requireEvidence(parts[2] === binding && (!gate || (gate.issued === parts[1] && gate.binding === binding))
        && timestamp(approved.started_at) <= issued && issued < timestamp(approved.completed_at) + 1000,
      "Approval inputs or issue time changed");
      expectedName = name;
    }
    last = jobs.find(j => j.name === expectedName);
    requireEvidence(last?.labels?.length === 1 && last.labels[0] === "macos-15"
      && timestamp(last.created_at) >= retryAt, "Unexpected verifier or premature retry");
    if (n === attempt && (gate || last.conclusion === "success")) break;
    requireEvidence(last.check_run_url === "https://api.github.com/" + BASE + "/check-runs/" + last.id
      && capacityCancellation(last, singlePage(reader, BASE + "/check-runs/" + last.id + "/annotations")),
    "This attempt was not an unassigned macOS capacity cancellation");
    requireEvidence(n <= DELAYS.length, "Release retry limit reached");
    retryAt = timestamp(last.completed_at) + DELAYS[n - 1];
  }
  return { approved, last, expires: issued + WINDOW, retryAt };
}

export function inspectRelease(reader, scope, now = Date.now) {
  validateScope(scope);
  const { runId, gate } = scope;
  const path = BASE + "/actions/runs/" + runId;
  const workflow = reader.get(BASE + "/actions/workflows/release-gate.yml");
  requireEvidence(workflow.path === FILE && workflow.state === "active" && Number.isSafeInteger(workflow.id),
    "Unexpected release workflow");
  const run = checkRun(reader, path, scope, workflow.id);
  const attempt = run.run_attempt;
  if (gate) {
    requireEvidence(attempt === gate.attempt && run.status === "in_progress", "Stale verification attempt");
  } else if (run.status !== "completed") {
    requireEvidence(["queued", "waiting", "pending", "requested", "in_progress"].includes(run.status)
      && !(attempt > 1 && run.status === "waiting"), "Unknown status or renewed approval required");
    return { action: "observe", runId, attempt, status: run.status };
  } else {
    requireEvidence(["success", "failure"].includes(run.conclusion), "Run cancelled or inconclusive");
    const env = reader.get(BASE + "/environments/release");
    requireEvidence(env.name === "release" && releaseEnvironmentErrors(env).length === 0
      && singlePage(reader, path + "/pending_deployments").length === 0, "Release protection changed or pending");
  }
  checkApproval(reader, path);
  const { approved, last, expires, retryAt } = checkHistory(reader, path, scope, attempt);
  const confirmed = checkRun(reader, path, scope, workflow.id);
  requireEvidence(confirmed.run_attempt === attempt && confirmed.status === run.status
    && confirmed.conclusion === run.conclusion, "Run changed during inspection");
  const result = { runId, attempt, approvalJobId: approved.id, jobId: last.id };
  if (gate || run.conclusion === "success") {
    const started = timestamp(last.started_at);
    requireEvidence(started >= timestamp(approved.completed_at) && started < expires
      && Number.isSafeInteger(last.runner_id) && last.runner_id > 0 && last.runner_name,
    "Verifier started outside approval window or runner missing");
    if (gate) {
      requireEvidence(last.status === "in_progress", "Verification is not running");
      return { ...result, action: "verify" };
    }
    requireEvidence(last.status === "completed" && last.conclusion === "success"
      && ["Check approval and previous attempts", "Run the explicit release verification lane"].every(name =>
        last.steps?.filter(step => step.name === name && step.conclusion === "success").length === 1),
    "Actual release verification did not pass");
    return { ...result, action: "verified" };
  }
  const time = now();
  requireEvidence(last.conclusion === "cancelled" && retryAt < expires && time < expires,
    "Approval expired or no valid retry window");
  return { ...result, action: time < retryAt ? "wait" : "retry", retryAt, expires };
}

export function generationToken(path, version) {
  const token = readPrivateHandoffFile(path).trim();
  const fields = decodeReleaseManifestToken(token, version);
  const directory = dirname(path);
  requireEvidence(basename(path) === "manifest.token"
    && basename(directory) === fields.artifact.replace(/\.dmg$/, ".release-" + hash(token)),
  "Unexpected manifest generation");
  validatePrivateHandoffGeneration({
    generationDirectory: directory, expectedManifest: fields,
    manifestContents: JSON.stringify(fields, null, 2) + "\n", tokenContents: token + "\n",
  });
  return token;
}

export function checkMaterials(reader, scope, notes) {
  const { version, sha, phase, manifest } = scope;
  if (phase === "local") {
    const prefix = "tags/v" + version;
    const matches = singlePage(reader, BASE + "/git/matching-refs/" + prefix);
    requireEvidence(matches.every(item => item.ref?.startsWith("refs/" + prefix) && item.ref !== "refs/" + prefix),
      "Local phase requires an unpublished tag");
    return;
  }
  const fields = decodeReleaseManifestToken(manifest, version);
  const ref = reader.get(BASE + "/git/ref/tags/v" + version);
  const tag = ref.object;
  requireEvidence(ref.ref === "refs/tags/v" + version && tag?.type === "tag" && /^[0-9a-f]{40}$/.test(tag.sha),
    "Missing annotated release tag");
  const annotated = reader.get(BASE + "/git/tags/" + tag.sha);
  requireEvidence(annotated.tag === "v" + version && annotated.object?.type === "commit"
    && annotated.object.sha === sha && fields.commit === sha, "Release tag or manifest changed");
  const release = reader.get(BASE + "/releases/tags/v" + version);
  validateFinalReleaseMetadata({
    tagName: release.tag_name, name: release.name, isDraft: release.draft,
    isPrerelease: release.prerelease, body: release.body,
  }, version, notes);
  const asset = selectSingleReleaseAsset(release.assets, version);
  requireEvidence(asset.state === "uploaded" && asset.size === fields.bytes && asset.digest === "sha256:" + fields.sha256,
    "Published DMG changed");
}

// A request with a lost response must stay blocked, even after an Agent restart.
// This process never sends a POST; only the local operator can request a targeted job retry.
export function reserveRetry(directory, decision) {
  requireEvidence(decision.action === "retry" && Number.isSafeInteger(decision.jobId), "Retry is not eligible");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const receipt = join(directory, String(decision.jobId) + ".json");
  writeFileSync(receipt, JSON.stringify(decision) + "\n", { flag: "wx", mode: 0o600 });
  return { ...decision, action: "reserved" };
}

export function operatorDecision({ mode, dir, inspect, recheck }) {
  const decision = inspect();
  if (decision.action === "observe" || decision.action === "wait") return decision;
  recheck();
  const fresh = inspect();
  requireEvidence(fresh.action === decision.action && fresh.runId === decision.runId && fresh.jobId === decision.jobId
    && fresh.attempt === decision.attempt && fresh.approvalJobId === decision.approvalJobId,
    "Release result changed while checking materials");
  if (fresh.action !== "retry") return fresh;
  if (existsSync(join(dir, String(fresh.jobId) + ".json"))) return { ...fresh, action: "reconcile" };
  if (mode === "inspect") return fresh;
  requireEvidence(mode === "reserve", "Unknown release operation");
  return reserveRetry(dir, fresh);
}

function main([mode, run, version, phase, file, ...extra]) {
  const git = createMainGit(ROOT);
  const reader = createGitHubReader({ root: ROOT });
  const sha = git.head();
  if (mode === "verify" && !run) {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    const scope = workflowScope(process.env, event.inputs, sha);
    return inspectRelease(reader, scope);
  }
  requireEvidence(!process.env.GITHUB_ACTIONS && ["inspect", "reserve"].includes(mode) && !extra.length
    && /^[1-9]\d*$/.test(run) && (phase === "remote" ? !!file : !file),
    "Expected inspect|reserve RUN_ID VERSION local|remote [manifest.token path]");
  const scope = { runId: Number(run), sha, version, phase, manifest: file ? generationToken(file, version) : "" };
  return operatorDecision({
    mode, dir: join(ROOT, "docs/internal/release-retry-requests"),
    inspect: () => inspectRelease(reader, scope),
    recheck() {
      requireSuccessfulMainHead({ reader, git, repository: EXPECTED_REPOSITORY });
      requireEvidence(git.head() === sha, "Local HEAD changed during inspection");
      checkMaterials(reader, scope, git.text(sha, "docs/releases/v" + version + ".md"));
      if (file) requireEvidence(generationToken(file, version) === scope.manifest, "Local manifest changed");
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(main(process.argv.slice(2))));
  } catch (error) {
    // Never include event contents, CLI output or the operator's token in a diagnostic.
    const message = error.code === "EEXIST" ? "Already reserved, reconcile this job" :
      error instanceof EvidenceError ? error.message : "Incomplete or invalid evidence";
    console.error("STOP release approval check: " + message);
    process.exitCode = 1;
  }
}
