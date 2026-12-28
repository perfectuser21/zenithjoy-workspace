"""运行发布闸与 L1 汇总原文，防止失败检查被漏掉或当作业务成功。"""
from fnmatch import fnmatchcase
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[3]
SHA = "a" * 40
GATE = ROOT / "scripts/release-gate/two-column-gate.sh"


class BusinessGateTest(unittest.TestCase):
    def run_gate(self, receipt, sha=SHA, bypass="false"):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory) / "receipt.json"
            fixture.write_text(json.dumps(receipt))
            env = {**os.environ, "LC_ALL": "C", "PROMOTE_SHA": sha,
                   "BYPASS_TWO_COLUMN_INFRA": bypass,
                   "GITHUB_STEP_SUMMARY": str(Path(directory) / "summary")}
            return subprocess.run(["bash", str(GATE), "--fixture", str(fixture)],
                                  env=env, capture_output=True, text=True)

    def green(self, **changes):
        return {"finalized": True, "gate_verdict": "green", "backend_sha": SHA, **changes}

    def test_missing_receipt_file_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            result = subprocess.run(["bash", str(GATE), "--fixture",
                                     str(Path(directory) / "missing.json")],
                                    env={**os.environ, "PROMOTE_SHA": SHA},
                                    capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_green_finalized_same_full_sha_passes(self):
        result = self.run_gate(self.green())
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_failed_or_unverified_receipt_cannot_bypass(self):
        for verdict in ("red", "unknown", "not_evaluated", "", None):
            for bypass in ("false", "true"):
                with self.subTest(verdict=verdict, bypass=bypass):
                    result = self.run_gate(self.green(gate_verdict=verdict,
                        blocked_reason="ai_run_infra_error"), bypass=bypass)
                    self.assertNotEqual(result.returncode, 0, result.stdout)

    def test_wrong_sha_never_passes_even_on_infra_bypass(self):
        result = self.run_gate(self.green(gate_verdict="red",
            blocked_reason="ai_run_infra_error", backend_sha="b" * 40), bypass="true")
        self.assertNotEqual(result.returncode, 0, result.stdout)

    def test_matching_but_invalid_sha_does_not_pass(self):
        for sha in ("", "a" * 7, "g" * 40, "main", "a" * 41):
            with self.subTest(sha=sha):
                result = self.run_gate(self.green(backend_sha=sha), sha=sha)
                self.assertNotEqual(result.returncode, 0, result.stdout)

    def test_finalized_requires_boolean_true(self):
        for value in (False, "true", 1, None):
            with self.subTest(value=value):
                result = self.run_gate(self.green(finalized=value))
                self.assertNotEqual(result.returncode, 0, result.stdout)

    def test_green_with_blocked_reason_cannot_pass(self):
        for reason in ("ai_run_infra_error", "undecided_cells", "cells_red"):
            with self.subTest(reason=reason):
                result = self.run_gate(self.green(blocked_reason=reason))
                self.assertNotEqual(result.returncode, 0, result.stdout)

    def test_supplied_ratchet_requires_complete_nonnegative_integers(self):
        counts = {name: 0 for name in ("force_reason_count", "unverifiable_count",
                                      "waive_count", "bypass_count")}
        for value in (-1, 1.5, "bad", "0", True, None, 4):
            for name in counts:
                with self.subTest(name=name, value=value):
                    result = self.run_gate(self.green(ratchet={**counts, name: value}))
                    self.assertNotEqual(result.returncode, 0, result.stdout)
        for ratchet in ({}, None, [], {"force_reason_count": 0}):
            with self.subTest(ratchet=ratchet):
                result = self.run_gate(self.green(ratchet=ratchet))
                self.assertNotEqual(result.returncode, 0, result.stdout)
        result = self.run_gate(self.green(ratchet={name: 3 for name in counts}))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class L1AggregateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.jobs = yaml.safe_load((ROOT / ".github/workflows/ci-l1-process.yml").read_text())["jobs"]
        cls.gate = cls.jobs["l1-passed"]

    def run_aggregate(self, failing_job=None, status="failure", event="pull_request"):
        # Execute the actual workflow shell after substituting GitHub needs results.
        # Missing dependencies expose no result, matching the needs context contract.
        results = {job: (status if job == failing_job else "success")
                   for job in self.gate["needs"]}
        script = "\n".join(step.get("run", "") for step in self.gate["steps"])
        script = re.sub(r"\$\{\{\s*needs\.([\w-]+)\.result\s*\}\}",
                        lambda match: results.get(match.group(1), ""), script)
        return subprocess.run(["bash", "-e", "-c", script], capture_output=True, text=True,
                              env={**os.environ, "GITHUB_EVENT_NAME": event})

    def test_all_success_can_pass(self):
        result = self.run_aggregate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_every_child_failure_skip_or_cancel_blocks_aggregate(self):
        for job in self.jobs:
            if job == "l1-passed":
                continue
            for status in ("failure", "cancelled", "skipped"):
                with self.subTest(job=job, status=status):
                    result = self.run_aggregate(job, status)
                    self.assertNotEqual(result.returncode, 0, result.stdout)

    def test_gate_waits_for_every_child(self):
        # A gate must not finish while an unlisted check can still fail later.
        self.assertEqual(set(self.gate["needs"]), set(self.jobs) - {"l1-passed"})

    def test_merge_queue_remains_closed_without_pr_metadata_evidence(self):
        result = self.run_aggregate(event="merge_group")
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)


class ReleaseToolingConsolidationTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.jobs = yaml.safe_load((ROOT / ".github/workflows/ci-l1-process.yml").read_text())["jobs"]
        cls.job = cls.jobs["test-deploy-lib"]

    def step(self, name):
        return next(s for s in self.job["steps"] if s.get("name") == name)

    def desktop_step(self, name):
        manual = yaml.safe_load((ROOT / ".github/workflows/agent-qr-windows-verify.yml").read_text())
        self.assertEqual(set(manual.get("on", manual.get(True))), {"workflow_dispatch"})
        return next(s for s in manual["jobs"]["desktop-contracts"]["steps"] if s.get("name") == name)

    def test_deploy_remains_required_and_windows_pack_is_manual(self):
        self.assertNotIn("test-install-pack-ascii", self.jobs)
        self.assertNotIn("install-pack-ascii", str(self.jobs))
        self.assertNotIn("embedded-pip-bootstrap", str(self.jobs))
        self.assertIn("test-deploy-lib", self.jobs["l1-passed"]["needs"])
        self.assertNotIn("if", self.job)
        for name in ("shellcheck deploy-lib", "Run current deployment library regressions (atomic/frontend/manual rollback)"):
            step = self.step(name)
            self.assertNotIn("if", step)
            self.assertFalse(step.get("continue-on-error", False))
        self.assertEqual(self.step("Run current deployment library regressions (atomic/frontend/manual rollback)")["timeout-minutes"], 10)
        self.assertEqual(self.desktop_step("Run install-pack-ascii guard (start.bat 含中文必报红)")["timeout-minutes"], 5)

    def test_actual_install_pack_step_rejects_bom_and_non_ascii(self):
        command = self.desktop_step("Run install-pack-ascii guard (start.bat 含中文必报红)")["run"]
        with tempfile.TemporaryDirectory(prefix="installpack-gate-") as directory:
            root = Path(directory)
            subprocess.run(["git", "init", "-q", directory], check=True)
            pack = root / "services/agent/install-pack"
            (pack / "__tests__").mkdir(parents=True)
            shutil.copy2(ROOT / "services/agent/install-pack/__tests__/install-pack-ascii.test.sh",
                         pack / "__tests__/install-pack-ascii.test.sh")
            (pack / "README.txt").write_text("readme\n")
            bat = pack / "start.bat"
            run = lambda: subprocess.run(["bash", "-e", "-c", command], cwd=root, capture_output=True, text=True)
            bat.write_bytes(b"@echo off\r\n")
            self.assertEqual(run().returncode, 0)
            bat.write_bytes(b"\xef\xbb\xbf@echo off\r\n")
            self.assertNotEqual(run().returncode, 0)
            bat.write_text("@echo off\necho 中文\n")
            self.assertNotEqual(run().returncode, 0)
            bat.write_bytes(b"@echo off\r\n")
            (pack / "中文.txt").write_text("fixture")
            self.assertNotEqual(run().returncode, 0)

    def test_actual_shell_steps_propagate_failure(self):
        commands = [self.step("shellcheck deploy-lib")["run"],
                    self.desktop_step("shellcheck install-pack-ascii test")["run"],
                    self.step("Run current deployment library regressions (atomic/frontend/manual rollback)")["run"]]
        with tempfile.TemporaryDirectory(prefix="release-gate-failure-") as directory:
            root = Path(directory)
            binary = root / "bin"
            binary.mkdir()
            shellcheck = binary / "shellcheck"
            shellcheck.write_text('#!/bin/sh\ncase "$*" in *"$FAIL_TARGET"*) exit 42;; esac\nexit 0\n')
            shellcheck.chmod(0o755)
            deploy_test = root / ".github/workflows/scripts/__tests__/deploy-lib.test.sh"
            deploy_test.parent.mkdir(parents=True)
            deploy_test.write_text("#!/bin/bash\nexit 43\n")
            env = {**os.environ, "PATH": str(binary) + os.pathsep + os.environ["PATH"]}
            for target, command in [("scripts/deploy-lib.sh", commands[0]),
                                    ("scripts/__tests__/deploy-lib.test.sh", commands[0]),
                                    ("rollback.sh", commands[0]),
                                    ("install-pack-ascii.test.sh", commands[1])]:
                result = subprocess.run(["bash", "-e", "-c", command], cwd=root,
                                        env={**env, "FAIL_TARGET": target}, capture_output=True, text=True)
                self.assertEqual(result.returncode, 42, result.stdout + result.stderr)
            result = subprocess.run(["bash", "-e", "-c", commands[2]], cwd=root, env=env,
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 43, result.stdout + result.stderr)


class StaticPrChecksTest(unittest.TestCase):
    def test_pr_metadata_does_not_block_ci_audit(self):
        jobs = yaml.safe_load((ROOT / ".github/workflows/ci-l1-process.yml").read_text())["jobs"]
        for old in ("verify-dev-workflow", "pr-title", "ci-config-audit", "frontend-browser-dod-check"):
            self.assertNotIn(old, jobs)
        steps = jobs["static-pr-checks"]["steps"]
        audit = next(s for s in steps if s.get("name") == "Audit CI config changes")
        self.assertNotIn("if", audit)
        workflow = ".github/workflows/ci-l1-process.yml"
        cases = [
            ("dependabot/npm_and_yarn/axios-1.23.0", "build(deps): bump axios", "package.json"),
            ("dependabot/npm_and_yarn/apps/dashboard/axios-1.22.0", "Update axios", "package-lock.json"),
            ("cp-11181510-test", "fix(ci): test", workflow),
            ("cp-11181510-test", "修改后的标题", workflow),
            ("cp-11181510-test", "[CONFIG] fix(ci): test", workflow),
        ]
        git_env = {"PATH": os.environ["PATH"], "LC_ALL": "C", "GIT_CONFIG_GLOBAL": os.devnull}
        for branch, title, path in cases:
            with self.subTest(branch=branch, title=title), tempfile.TemporaryDirectory() as directory:
                def git(*args):
                    subprocess.run(["git", *args], cwd=directory, check=True, capture_output=True,
                                   env=git_env)

                git("init", "-q")
                git("config", "user.name", "CI")
                git("config", "user.email", "ci@example.invalid")
                git("commit", "--allow-empty", "-qm", "base")
                git("update-ref", "refs/remotes/origin/main", "HEAD")
                changed = Path(directory) / path
                changed.parent.mkdir(parents=True, exist_ok=True)
                changed.write_text("change\n")
                git("add", path)
                git("commit", "-qm", "change")
                env = {**git_env, "BASE_REF": "main", "EVENT_NAME": "pull_request",
                       "DEV_BRANCH": branch, "PR_HEAD_REF": branch, "GITHUB_HEAD_REF": branch,
                       "TITLE": title, "PR_TITLE": title}
                for step in steps:
                    if "run" not in step or step["run"].startswith("bash .github/workflows/scripts/lint-"):
                        continue
                    result = subprocess.run(["bash", "-e", "-c", step["run"]], cwd=directory,
                                            env=env, capture_output=True, text=True)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    if step is audit:
                        if path == workflow:
                            self.assertIn(workflow, result.stdout)
                            self.assertIn("1 insertion", result.stdout)
                        else:
                            self.assertIn("No CI workflow files changed", result.stdout)

    def test_line04_only_runs_for_dedicated_inputs_or_manual_dispatch(self):
        workflow_path = ".github/workflows/golden-path-4-smoke.yml"
        workflow = yaml.safe_load((ROOT / workflow_path).read_text())
        triggers = workflow.get("on", workflow.get(True))
        self.assertIn("workflow_dispatch", triggers)
        scripts = {f"ws{i}": f"path4-sprint-1-ws{i}-smoke.sh" for i in range(1, 6)}
        scripts["agent-real-script"] = "wechat-rpa-real-agent-smoke.sh"
        scripts["golden-path-4-smoke"] = "golden-path-4-smoke.sh"
        smoke = ".github/workflows/scripts/smoke/"
        for event in ("push", "pull_request"):
            self.assertEqual(triggers[event]["branches"], ["main"])
            paths = triggers[event].get("paths", ["**"])
            for path in (".skills-source.json", "product-map/generated/contracts.json",
                         smoke + "golden-path-2-smoke.sh", "README.md"):
                self.assertFalse(any(fnmatchcase(path, p) for p in paths), (event, path))
            for path in (workflow_path, "apps/api/db/migrations/new.sql",
                         "services/agent/wechat-rpa/qr_bind.py", "scripts/wechat_rpa_dryrun.py",
                         *(smoke + name for name in scripts.values())):
                self.assertTrue(any(fnmatchcase(path, p) for p in paths), (event, path))

        directory = ROOT / ".github/workflows/scripts"
        inventory = runpy.run_path(str(directory / "smoke-selection.py"))["select"](ROOT)["inventory"]
        baseline = (directory / "smoke-baseline.txt").read_text().splitlines()
        for job_id, name in scripts.items():
            self.assertIn(name, inventory)
            self.assertIn(name, baseline)
            job = workflow["jobs"][job_id]
            self.assertFalse(job.get("continue-on-error"))
            steps = [s for s in job["steps"] if s.get("run") == "bash " + smoke + name]
            self.assertEqual(len(steps), 1, name)
            self.assertFalse(steps[0].get("continue-on-error"))
        self.assertEqual(set(workflow["jobs"]["golden-path-4-smoke"]["needs"]),
                         {"ws1", "ws2", "ws3", "ws4", "ws5"})

    def test_static_lints_share_one_checkout_and_keep_every_command(self):
        jobs = yaml.safe_load((ROOT / ".github/workflows/ci-l1-process.yml").read_text())["jobs"]
        job = jobs["static-pr-checks"]
        self.assertEqual(job["if"], "github.event_name == 'pull_request'")
        self.assertEqual(sum(s.get("uses") == "actions/checkout@v4" for s in job["steps"]), 1)
        commands = "\n".join(s.get("run", "") for s in job["steps"])
        for name in ("test-quality", "no-fake-test",
                     "smoke-mock-honesty", "rpa-failure-scene",
                     "agent-version-bump", "line04-manifest-version-bump",
                     "contract-test-immutability"):
            self.assertEqual(commands.count("scripts/lint-" + name + ".sh"), 1, name)
        self.assertNotIn("Detect frontend changes and check browser DoD", [s.get("name") for s in job["steps"]])
        for name in ("test-pairing", "tdd-commit-order", "feature-has-smoke", "gp-anchor"):
            self.assertNotIn("scripts/lint-" + name + ".sh", commands)
        self.assertNotIn("lint-wechat-rpa-runner.sh", commands)
        self.assertNotIn("lint-nightly-sparse-checkout-deps.sh", commands)
        self.assertFalse(any(s.get("continue-on-error") for s in job["steps"]))
        self.assertIn("static-pr-checks", jobs["l1-passed"]["needs"])


if __name__ == "__main__":
    unittest.main()
