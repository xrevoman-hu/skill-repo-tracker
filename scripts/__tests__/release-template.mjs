import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { validateReleaseWorkflowPolicy } from "../workflow-policy-contracts.mjs";

export const candidateYaml = readFileSync(new URL("../../docs/engineering/release-template/release-gate.yml", import.meta.url), "utf8");
export const activeYaml = readFileSync(new URL("../../.github/workflows/release-gate.yml", import.meta.url), "utf8");

// The active validator accepts only the deployed single job. Check the candidate
// against that reviewed baseline plus the exact proposed changes, never the reverse.
export function validateReleaseTemplate(contents) {
  const errors = validateReleaseWorkflowPolicy(activeYaml);
  if (errors.length) return errors;
  const expected = parse(activeYaml);
  const exactApprovalCommand = String.raw`node <<'NODE'
const { createHash } = require("node:crypto");
const { appendFileSync, readFileSync } = require("node:fs");
const env = process.env;
const { version, phase, releaseManifest = "" } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).inputs;
const repo = "xrevoman-hu/skill-repo-tracker";
const workflow = repo + "/.github/workflows/release-gate.yml@refs/heads/main";
if (env.GITHUB_EVENT_NAME !== "workflow_dispatch" || env.GITHUB_REPOSITORY !== repo ||
    env.GITHUB_REF !== "refs/heads/main" || env.GITHUB_WORKFLOW_REF !== workflow ||
    env.GITHUB_RUN_ATTEMPT !== "1" || !/^[1-9]\d*$/.test(env.GITHUB_RUN_ID) ||
    !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA) || typeof version !== "string" ||
    !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version) || typeof releaseManifest !== "string" ||
    !(phase === "local" ? releaseManifest === "" : phase === "remote" && /^[A-Za-z0-9_-]+$/.test(releaseManifest))) {
  throw new Error("Invalid release approval scope");
}
const issued = String(Date.now());
const scope = [workflow, env.GITHUB_RUN_ID, env.GITHUB_SHA, version, phase, releaseManifest, issued];
const binding = createHash("sha256").update(JSON.stringify(scope)).digest("hex");
appendFileSync(env.GITHUB_OUTPUT, "binding=" + binding + "\nissued=" + issued + "\n");
NODE
`;
  const verify = expected.jobs["verify-release"];
  delete verify.environment;
  verify.needs = "approve-release";
  verify.name = "verify-release ${{ needs.approve-release.outputs.issued }} ${{ needs.approve-release.outputs.binding }}";
  verify.permissions = { contents: "read", actions: "read", checks: "read" };
  const index = verify.steps.findIndex(step => step.name === "Set up Node.js");
  if (index < 0) return ["missing Node setup"];
  verify.steps.splice(index + 1, 0, {
    name: "Check approval and previous attempts",
    env: {
      APPROVED_BINDING: "${{ needs.approve-release.outputs.binding }}",
      APPROVED_AT: "${{ needs.approve-release.outputs.issued }}",
    },
    run: "node scripts/release-approval.mjs verify",
  });
  expected["run-name"] = "Release gate v${{ inputs.version }} (${{ inputs.phase }})";
  expected.jobs = {
    "approve-release": {
      "runs-on": "ubuntu-latest",
      "timeout-minutes": 5,
      environment: "release",
      permissions: {},
      outputs: {
        binding: "${{ steps.approval.outputs.binding }}",
        issued: "${{ steps.approval.outputs.issued }}",
      },
      steps: [
        {
          name: "Bind approved inputs to this run",
          id: "approval",
          run: exactApprovalCommand,
        },
      ],
    },
    "verify-release": verify,
  };
  return isDeepStrictEqual(parse(contents, { uniqueKeys: true }), expected)
    ? [] : ["release workflow must match the complete fail-closed template"];
}
