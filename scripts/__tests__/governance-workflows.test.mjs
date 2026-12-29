import { activeYaml, candidateYaml, validateReleaseTemplate } from "./release-template.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse as parseYaml } from "yaml";
import { catalogFixture } from "./main-push-fixtures.mjs";

import {
  checkArchitectureSnapshot,
  checkRepositoryBoundaries,
  compareArchitectureBudgets,
  compareCommandInventories,
  compareCoverage,
  extractFrontendCommands,
  extractRustCommands,
  findExplicitAny,
  findForbiddenClippySuppressions,
  findForbiddenCoveragePragmas,
  findForbiddenFrontendAliases,
  findForbiddenFrontendRuntimeUsage,
  findForbiddenRustIncludes,
  findForbiddenGithubTransportUsage,
  findForbiddenRustIgnores,
  findForbiddenRustTestCfg,
  findForbiddenTestModifiers,
  findFrontendImportEscapes,
  findFrontendModuleGraphHazards,
  findHtmlModuleEntryHazards,
  findProductionTestImports,
  findRustTestModulesVisibleInProduction,
  findUnpinnedWorkflowUses,
  isForbiddenProductionJavaScriptPath,
  isAlternateTauriConfigPath,
  isProductionModule,
  loadTrackedArchitectureBudgetAtBase,
  parseUnifiedDiffLines,
  shouldEnforceChangedCoverage,
  validateCiWorkflowPolicy,
  validateCriticalPackageScripts,
  validateCargoTestDiscoveryPolicy,
  validateCargoMetadataPolicy,
  validateIndexHtmlPolicy,
  validateRuntimeToolchain,
  validateReleaseWorkflowPolicy,
  validateRepositoryAutomationPolicy as validateAutomationPolicy,
  validateSecurityAuditWorkflowPolicy,
  validatePlaywrightConfigPolicy,
  validateTypeScriptConfigPolicy,
  validateTauriBuildScriptPolicy,
  validateViteConfigPolicy,
  validateVersions,
  validateVitestConfigPolicy,
  validateWeeklyResilienceWorkflowPolicy,
} from "../governance.mjs";

const validateRepositoryAutomationPolicy = (options) => validateAutomationPolicy({ catalog: catalogFixture("retired"), ...options });

const CRITICAL_PACKAGE_SCRIPTS = {
  typecheck: "tsc --noEmit",
  "typecheck:strict-islands": "tsc --noEmit --strict",
  test: "vitest run",
  "test:scripts": "node --test scripts/__tests__/*.test.mjs",
  "test:e2e": "playwright test",
  "test:coverage": "vitest run --coverage --no-file-parallelism --coverage.processingConcurrency=1",
  "coverage:rust": "node scripts/rust-coverage.mjs",
  "coverage:check":
    "npm run test:coverage && node scripts/check-coverage.mjs frontend && npm run coverage:rust && node scripts/check-coverage.mjs rust",
  build: "vite build",
  "governance:context": "node scripts/governance-context.mjs",
  "verify:governance": "node scripts/governance.mjs all",
  verify: "node scripts/verify.mjs",
  "github:governance:check": "node scripts/github-governance-check.mjs",
  "release:verify": "node scripts/release-verify.mjs",
  preview: "vite preview --host 127.0.0.1",
  tauri: "node scripts/native-command.mjs tauri",
  "tauri:dev": "node scripts/native-command.mjs tauri dev",
  "tauri:build": "node scripts/native-command.mjs tauri build",
};

const CHECKOUT_NODE24_SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";
const SETUP_NODE_NODE24_SHA = "820762786026740c76f36085b0efc47a31fe5020";
const WORKFLOW_PATHS = [
  ".github/workflows/ci.yml",
  ".github/workflows/release-gate.yml",
  ".github/workflows/security-audit.yml",
  ".github/workflows/weekly-resilience.yml",
];

test("every GitHub workflow pins the approved Node 24-native actions", () => {
  for (const path of WORKFLOW_PATHS) {
    const contents = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
    const workflow = parseYaml(contents, { uniqueKeys: true });
    for (const job of Object.values(workflow.jobs)) {
      for (const step of job.steps ?? []) {
        if (String(step.uses ?? "").startsWith("actions/checkout@")) {
          assert.equal(step.uses, `actions/checkout@${CHECKOUT_NODE24_SHA}`, path);
        }
        if (String(step.uses ?? "").startsWith("actions/setup-node@")) {
          assert.equal(step.uses, `actions/setup-node@${SETUP_NODE_NODE24_SHA}`, path);
        }
      }
    }
  }
});

test("release workflow is manual, read-only, approved, and runs on Apple Silicon", () => {
  const valid = readFileSync(
    new URL("../../.github/workflows/release-gate.yml", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(valid, /RELEASE_MANIFEST:\s*\$\{\{\s*inputs\.releaseManifest\s*\}\}/);
  assert.match(valid, /GITHUB_EVENT_PATH/);
  assert.match(valid, /::add-mask::/);
  assert.match(valid, /umask 077/);
  assert.match(valid, /chmod 600/);
  assert.doesNotMatch(valid, /name: Prepare and mask release manifest/);
  assert.doesNotMatch(valid, /RELEASE_MANIFEST_FILE|GITHUB_ENV/);
  assert.match(valid, /trap 'rm -f "\$manifest_file"' EXIT/);
  assert.match(valid, /npm run --silent release:verify/);
  assert.deepEqual(validateReleaseWorkflowPolicy(valid), []);
  assert.match(valid, /npm ci --ignore-scripts --registry=https:\/\/registry\.npmjs\.org/);
  assert.match(
    validateReleaseWorkflowPolicy(valid.replace("npm ci --ignore-scripts", "npm ci"))[0],
    /complete fail-closed template/,
  );

  const unsafe = valid
    .replace("  workflow_dispatch:\n", "  workflow_dispatch:\n  push:\n")
    .replace("contents: read", "contents: write")
    .replace("runs-on: macos-15", "runs-on: macos-15-arm64")
    .replace("environment: release", "environment: production");
  const errors = validateReleaseWorkflowPolicy(unsafe);
  assert.ok(errors.some((error) => error.includes("only workflow_dispatch")));
  assert.ok(errors.some((error) => error.includes("contents: read")));
  assert.ok(errors.some((error) => error.includes("Apple Silicon macos-15")));
  assert.ok(errors.some((error) => error.includes("environment: release")));

  for (const mutation of [
    valid.replace(
      "      - name: Run the explicit release verification lane\n        run: |",
      "      - name: Run the explicit release verification lane\n        continue-on-error: true\n        run: |",
    ),
    valid.replace(
      "      - name: Run the explicit release verification lane\n        run: |",
      "      - name: Run the explicit release verification lane\n        if: always()\n        run: |",
    ),
    valid.replace(
      "      - name: Run the explicit release verification lane\n        run: |",
      "      - name: Run the explicit release verification lane\n        shell: bash\n        run: |",
    ),
    valid.replace("    runs-on: macos-15", "    if: always()\n    runs-on: macos-15"),
    valid.replace(
      "    runs-on: macos-15",
      "    continue-on-error: true\n    runs-on: macos-15",
    ),
    valid.replace(
      '          npm run --silent release:verify -- --lane adhoc --version "$RELEASE_VERSION" --phase "$RELEASE_PHASE" --manifest-token "$manifest_token"',
      '          npm run --silent release:verify -- --lane adhoc --version "$RELEASE_VERSION" --phase "$RELEASE_PHASE" --manifest-token "$manifest_token"\n      - run: npm run --silent release:verify -- --lane adhoc --version "$RELEASE_VERSION" --phase "$RELEASE_PHASE" --manifest-token "$manifest_token"',
    ),
    valid.replace(
      '          npm run --silent release:verify -- --lane adhoc --version "$RELEASE_VERSION" --phase "$RELEASE_PHASE" --manifest-token "$manifest_token"',
      '          npm run --silent release:verify -- --lane adhoc --version "$RELEASE_VERSION" --phase "$RELEASE_PHASE" --manifest-token "$manifest_token" || true',
    ),
    valid.replace("npm run --silent release:verify", "npm run release:verify"),
  ]) {
    assert.ok(
      validateReleaseWorkflowPolicy(mutation).some((error) =>
        error.includes("release verifier step must be unique, unconditional, fail-closed, and exact"),
      ),
    );
  }

  for (const mutation of [
    valid.replace(
      "permissions:\n",
      "defaults:\n  run:\n    shell: bash {0} || true\npermissions:\n",
    ),
    valid.replace(
      "      - name: Run the explicit release verification lane",
      "      - name: Rewrite the verifier command\n        run: npm pkg set scripts.release:verify=true\n      - name: Run the explicit release verification lane",
    ),
    valid.replace("          printf '::add-mask::%s\\n' \"$manifest_token\"\n", ""),
    valid.replace("          trap 'rm -f \"$manifest_file\"' EXIT\n", ""),
    valid.replace("          umask 077\n", ""),
    valid.replace("          chmod 600 \"$manifest_file\"", "          chmod 644 \"$manifest_file\""),
    valid.replace(
      "      RELEASE_PHASE: ${{ inputs.phase }}",
      "      RELEASE_PHASE: ${{ inputs.phase }}\n      RELEASE_MANIFEST: ${{ inputs.releaseManifest }}",
    ),
    valid.replace(
      "      - name: Reject tracked dependency and Cargo overrides",
      "      - name: Bypass tracked dependency and Cargo overrides",
    ),
  ]) {
    assert.ok(
      validateReleaseWorkflowPolicy(mutation).some((error) =>
        error.includes("release workflow must match the complete fail-closed template"),
      ),
    );
  }
});

test("release verification depends on an isolated human approval without re-entering the environment", () => {
  const contents = candidateYaml;
  assert.deepEqual(validateReleaseTemplate(contents), []);
  assert.ok(validateReleaseTemplate(activeYaml).length > 0);
  assert.ok(validateReleaseWorkflowPolicy(contents).length > 0);
  const workflow = parseYaml(contents, { uniqueKeys: true });
  const { jobs } = workflow;
  const approval = jobs["approve-release"];
  const verify = jobs["verify-release"];
  assert.deepEqual(Object.keys(jobs).sort(), ["approve-release", "verify-release"]);
  assert.equal(approval.environment, "release");
  assert.deepEqual(approval.permissions, {});
  assert.equal(approval.steps.length, 1);
  assert.equal(approval.steps[0].uses, undefined);
  assert.equal(verify.needs, "approve-release");
  assert.equal(verify.environment, undefined);
  assert.deepEqual(verify.permissions, { contents: "read", actions: "read", checks: "read" });
  const guard = verify.steps.findIndex((step) => step.run === "node scripts/release-approval.mjs verify");
  assert.ok(guard >= 0 && guard < verify.steps.findIndex((step) => step.run?.startsWith("npm ci ")));

  const fixture = JSON.stringify(workflow);
  for (const [label, mutate] of [
    ["remove approval", ({ jobs }) => delete jobs["approve-release"]],
    ["add a parallel job", ({ jobs, job }) => { jobs.unprotected = job; }],
    ["detach verification", ({ job }) => delete job.needs],
    ["repeat environment approval on retries", ({ job }) => { job.environment = "release"; }],
    ["allow verification after rejection", ({ job }) => { job.if = "always()"; }],
    ["skip protected job", ({ gate }) => { gate.if = "false"; }],
    ["allow approval failure", ({ gate }) => { gate["continue-on-error"] = true; }],
    ["allow step failure", ({ gate }) => { gate.steps[0]["continue-on-error"] = true; }],
    ["grant approval writes", ({ gate }) => { gate.permissions.actions = "write"; }],
    ["grant verifier writes", ({ job }) => { job.permissions.actions = "write"; }],
    ["expand verifier permissions", ({ job }) => { job.permissions.deployments = "read"; }],
    ["drop annotation access", ({ job }) => delete job.permissions.checks],
    ["checkout code in approval", ({ gate }) => {
      gate.steps.unshift({ uses: `actions/checkout@${CHECKOUT_NODE24_SHA}` });
    }],
    ["expose raw manifest", ({ gate }) => { gate.outputs.token = "${{ inputs.releaseManifest }}"; }],
    ["remove approval outputs", ({ gate }) => delete gate.outputs],
    ["reuse approval across runs", ({ gate }) => {
      gate.steps[0].run = gate.steps[0].run.replace("workflow, env.GITHUB_RUN_ID,", "workflow,");
    }],
    ["substitute approval timestamp", ({ job }) => { job.steps[guard].env.APPROVED_AT = "0"; }],
    ["substitute approval binding", ({ job }) => {
      job.steps[guard].env.APPROVED_BINDING = "${{ github.sha }}";
    }],
    ["remove attempt history check", ({ job }) => { job.steps.splice(guard, 1); }],
    ["ignore attempt history failure", ({ job }) => { job.steps[guard]["continue-on-error"] = true; }],
  ]) {
    const mutated = JSON.parse(fixture);
    mutate({
      jobs: mutated.jobs,
      job: mutated.jobs["verify-release"],
      gate: mutated.jobs["approve-release"],
    });
    assert.ok(
      validateReleaseTemplate(JSON.stringify(mutated)).includes(
        "release workflow must match the complete fail-closed template",
      ),
      label,
    );
  }
});

test("the testing Rule is the only document containing operator release commands", () => {
  const rule = readFileSync(
    new URL("../../docs/rules/testing-release.md", import.meta.url),
    "utf8",
  );
  assert.match(rule, /npm run release:verify -- --lane adhoc/);
  assert.match(rule, /--manifest-token "\$RELEASE_MANIFEST_TOKEN"/);
  assert.doesNotMatch(rule, /unset RELEASE_MANIFEST_TOKEN/);

  for (const path of ["../../README.md", "../../docs/macos-release-checklist.md"]) {
    const contents = readFileSync(new URL(path, import.meta.url), "utf8");
    assert.match(contents, /docs\/rules\/testing-release\.md|rules\/testing-release\.md/);
    assert.doesNotMatch(contents, /release:verify|--manifest-token|RELEASE_MANIFEST_TOKEN/);
  }
});

test("CI workflow keeps every required gate fail-closed and exact", () => {
  const valid = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.deepEqual(validateCiWorkflowPolicy(valid), []);

  for (const [label, mutation] of [
    ["replace verify with true", valid.replace("run: npm run verify", "run: true")],
    [
      "mask coverage failure",
      valid.replace("run: npm run coverage:check", "run: npm run coverage:check || true"),
    ],
    [
      "allow E2E failure",
      valid.replace(
        "      - name: Run browser acceptance with DemoAppService\n        run: npm run test:e2e",
        "      - name: Run browser acceptance with DemoAppService\n        continue-on-error: true\n        run: npm run test:e2e",
      ),
    ],
    [
      "restore pull request trigger",
      valid.replace(
        "on:\n",
        "on:\n  pull_request:\n    types: [opened, reopened, synchronize, edited]\n",
      ),
    ],
    [
      "cancel a preceding cumulative run",
      valid.replace("cancel-in-progress: false", "cancel-in-progress: true"),
    ],
    ["rename required job", valid.replace("  verify:\n    name: verify", "  verify-renamed:\n    name: verify")],
    [
      "use the immediate push before instead of the shared successful ancestor",
      valid.replace("${{ needs.baseline.outputs.validated_base }}", "${{ github.event.before }}"),
    ],
    ["detach heavy jobs from baseline", valid.replace("    needs: baseline\n", "")],
    ["remove read-only Actions access", valid.replace("      actions: read\n", "")],
    ["weaken ancestry validation", valid.replace('          test "$VERIFY_BASE_REF" != "$GITHUB_SHA"\n', "")],
    [
      "remove the executor override preflight",
      valid.replace(
        /      - name: Reject repository-local toolchain overrides\n        run: \|\n(?:          .*\n){7}/,
        "",
      ),
    ],
    [
      "remove the tracked dependency override preflight",
      valid.replace(
        "      - name: Reject tracked dependency and Cargo overrides",
        "      - name: Bypass tracked dependency and Cargo overrides",
      ),
    ],
    [
      "rewrite a critical package script",
      valid.replace(
        "      - name: Run the deterministic repository gate",
        "      - name: Rewrite the deterministic gate\n        run: npm pkg set scripts.verify=true\n      - name: Run the deterministic repository gate",
      ),
    ],
    [
      "bypass native preparation and the locked MSRV scope",
      valid.replace("node scripts/native-command.mjs check-msrv", "cargo +1.89.0 check"),
    ],
  ]) {
    assert.ok(
      validateCiWorkflowPolicy(mutation).includes(
        "CI workflow must match the complete fail-closed template",
      ),
      label,
    );
  }
  assert.match(validateCiWorkflowPolicy("jobs: [")[0], /CI workflow is invalid YAML/);
});

test("security audit workflow keeps registry and Cargo audits fail-closed and scheduled", () => {
  const valid = readFileSync(
    new URL("../../.github/workflows/security-audit.yml", import.meta.url),
    "utf8",
  );
  assert.deepEqual(validateSecurityAuditWorkflowPolicy(valid), []);

  for (const [label, mutation] of [
    [
      "remove tracked dependency override preflight",
      valid.replace(
        "      - name: Reject tracked dependency and Cargo overrides",
        "      - name: Bypass tracked dependency and Cargo overrides",
      ),
    ],
    [
      "replace npm audit with true",
      valid.replace(
        "run: npm audit --audit-level=high --registry=https://registry.npmjs.org",
        "run: true",
      ),
    ],
    [
      "mask dependency risk audit failure",
      valid.replace(
        "run: node scripts/dependency-risk.mjs audit",
        "run: node scripts/dependency-risk.mjs audit || true",
      ),
    ],
    [
      "bypass the ledger with raw cargo audit",
      valid.replace(
        "run: node scripts/dependency-risk.mjs audit",
        "run: cargo audit --file src-tauri/Cargo.lock",
      ),
    ],
    [
      "allow audit job failure",
      valid.replace("    runs-on: macos-15", "    continue-on-error: true\n    runs-on: macos-15"),
    ],
    ["remove schedule", valid.replace('  schedule:\n    - cron: "17 2 * * 1"\n', "")],
  ]) {
    assert.ok(
      validateSecurityAuditWorkflowPolicy(mutation).includes(
        "security audit workflow must match the complete fail-closed template",
      ),
      label,
    );
  }
  assert.match(
    validateSecurityAuditWorkflowPolicy("jobs: [")[0],
    /security audit workflow is invalid YAML/,
  );
});

test("weekly resilience workflow keeps repeats and the performance gate fail-closed", () => {
  const valid = readFileSync(
    new URL("../../.github/workflows/weekly-resilience.yml", import.meta.url),
    "utf8",
  );
  assert.match(valid, /run: node scripts\/test-waivers\.mjs/);
  assert.deepEqual(validateWeeklyResilienceWorkflowPolicy(valid), []);

  for (const [label, mutation] of [
    [
      "remove tracked dependency override preflight",
      valid.replace(
        "      - name: Reject tracked dependency and Cargo overrides",
        "      - name: Bypass tracked dependency and Cargo overrides",
      ),
    ],
    ["replace repeated Vitest with true", valid.replace("            npm test", "            true")],
    [
      "remove tracked waiver freshness check",
      valid.replace("run: node scripts/test-waivers.mjs", "run: true"),
    ],
    [
      "remove performance command",
      valid.replace(
        "run: node scripts/native-command.mjs performance",
        "run: true",
      ),
    ],
    ["reduce repetition", valid.replace("for attempt in 1 2 3; do", "for attempt in 1 2; do")],
    [
      "allow repeat step failure",
      valid.replace(
        "      - name: Repeat race and filesystem suites\n        run: |",
        "      - name: Repeat race and filesystem suites\n        continue-on-error: true\n        run: |",
      ),
    ],
    ["remove schedule", valid.replace('  schedule:\n    - cron: "43 3 * * 0"\n', "")],
  ]) {
    assert.ok(
      validateWeeklyResilienceWorkflowPolicy(mutation).includes(
        "weekly resilience workflow must match the complete fail-closed template",
      ),
      label,
    );
  }
  assert.match(
    validateWeeklyResilienceWorkflowPolicy("jobs: [")[0],
    /weekly resilience workflow is invalid YAML/,
  );
});

test("every dependency-consuming workflow rejects shrinkwrap and nested Cargo config first", () => {
  for (const [path, validator, expectedPreflights] of [
    ["../../.github/workflows/ci.yml", validateCiWorkflowPolicy, 3],
    ["../../.github/workflows/release-gate.yml", validateReleaseWorkflowPolicy, 1],
    ["../../.github/workflows/security-audit.yml", validateSecurityAuditWorkflowPolicy, 1],
    ["../../.github/workflows/weekly-resilience.yml", validateWeeklyResilienceWorkflowPolicy, 1],
  ]) {
    const contents = readFileSync(new URL(path, import.meta.url), "utf8");
    const workflow = parseYaml(contents, { uniqueKeys: true });
    let preflights = 0;
    for (const job of Object.values(workflow.jobs)) {
      const steps = job.steps ?? [];
      const preflight = steps.findIndex(
        (step) => step.name === "Reject tracked dependency and Cargo overrides",
      );
      const consumers = steps.flatMap((step, index) =>
        (String(step.uses ?? "").startsWith("actions/setup-node@") &&
          step.with?.["package-manager-cache"] !== false) ||
        /(?:^|\s)(?:npm|cargo|tauri)\s/m.test(step.run ?? "") ||
        /(?:^|\n)node scripts\/native-command\.mjs check-msrv(?:\s|$)/.test(step.run ?? "")
          ? [index]
          : [],
      );
      if (consumers.length === 0) continue;
      preflights += 1;
      assert.ok(preflight >= 0 && consumers.every((index) => preflight < index), path);
    }
    assert.equal(preflights, expectedPreflights, path);
    for (const mutation of [
      contents.replace("git ls-files -z", "git ls-files"),
      contents.replace(".npmrc|rust-toolchain|", ".npmrc|"),
      contents.replace("npm-shrinkwrap.json|*/npm-shrinkwrap.json|", ""),
      contents.replace("|*/.cargo|*/.cargo/*", ""),
    ]) {
      assert.ok(validator(mutation).length > 0, path);
    }
  }
});

test("repository automation policy requires scheduled workflows and bounded weekly dependency updates", () => {
  const workflowPaths = WORKFLOW_PATHS;
  const dependabot = `
version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule: { interval: weekly, day: monday }
    open-pull-requests-limit: 0
    labels: [dependencies, javascript]
  - package-ecosystem: cargo
    directory: /src-tauri
    schedule: { interval: weekly, day: monday }
    open-pull-requests-limit: 0
    labels: [dependencies, rust]
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
      day: monday
    open-pull-requests-limit: 0
    labels: [dependencies, ci]
    groups:
      minor-and-patch:
        patterns: ["*"]
        update-types: [minor, patch]
    ignore:
      - dependency-name: "*"
        update-types: [version-update:semver-major]
`;
  assert.deepEqual(
    validateRepositoryAutomationPolicy({ workflowPaths, dependabotContents: dependabot }),
    [],
  );
  const errors = validateRepositoryAutomationPolicy({
    workflowPaths: workflowPaths.slice(0, 2),
    dependabotContents: "version: 2\nupdates: []\n",
  });
  assert.ok(errors.some((error) => error.includes("security-audit.yml")));
  assert.ok(errors.some((error) => error.includes("weekly-resilience.yml")));
  assert.ok(errors.some((error) => error.includes("npm / weekly")));
  assert.ok(errors.some((error) => error.includes("cargo /src-tauri weekly")));
  assert.ok(errors.some((error) => error.includes("github-actions / weekly")));
  assert.deepEqual(
    validateRepositoryAutomationPolicy({
      workflowPaths: [...workflowPaths, ".github/workflows/backdoor.yml"],
      dependabotContents: dependabot,
    }),
    ["unregistered automation file is forbidden: .github/workflows/backdoor.yml"],
  );

  const actualDependabot = readFileSync(
    new URL("../../.github/dependabot.yml", import.meta.url),
    "utf8",
  );
  assert.deepEqual(
    validateRepositoryAutomationPolicy({ workflowPaths, dependabotContents: actualDependabot }),
    [],
  );
  for (const mutation of [
    dependabot.replace("open-pull-requests-limit: 0\n    labels: [dependencies, ci]", "open-pull-requests-limit: 3\n    labels: [dependencies, ci]"),
    dependabot.replace("labels: [dependencies, ci]", "labels: [dependencies]"),
    dependabot.replace("update-types: [minor, patch]", "update-types: [major, minor, patch]"),
    dependabot.replace(
      "        update-types: [version-update:semver-major]\n",
      "",
    ),
  ]) {
    assert.ok(
      validateRepositoryAutomationPolicy({ workflowPaths, dependabotContents: mutation }).some(
        (error) => error.includes("github-actions / weekly"),
      ),
    );
  }
  for (const ecosystem of ["npm", "cargo"]) {
    const parsed = parseYaml(dependabot);
    parsed.updates.find((entry) => entry["package-ecosystem"] === ecosystem)["open-pull-requests-limit"] = 1;
    assert.ok(validateRepositoryAutomationPolicy({ workflowPaths, dependabotContents: JSON.stringify(parsed) }).length);
  }
  const transitionalPaths = [...workflowPaths, ".github/workflows/trusted-policy.yml"];
  assert.equal(workflowPaths.length, 4);
  assert.equal(transitionalPaths.length, 5);
  assert.deepEqual(validateRepositoryAutomationPolicy({ catalog: catalogFixture("retiring"), workflowPaths: transitionalPaths,
    dependabotContents: actualDependabot }), []);
  assert.ok(validateRepositoryAutomationPolicy({ catalog: catalogFixture("retiring"), workflowPaths,
    dependabotContents: actualDependabot }).length);
  assert.ok(validateRepositoryAutomationPolicy({ workflowPaths: transitionalPaths,
    dependabotContents: actualDependabot }).length);
});
