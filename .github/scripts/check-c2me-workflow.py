"""Verify C2ME workflow scope without building, fetching, or publishing an artifact."""
from fnmatch import fnmatchcase
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/c2me-opencl-radium-build.yml"
GOVERNANCE = ROOT / ".github/workflows/c2me-workflow-governance.yml"


def top_section(text, key):
    lines = text.splitlines()
    start = lines.index(key + ":") + 1
    end = next((i for i in range(start, len(lines))
                if lines[i] and not lines[i][0].isspace()), len(lines))
    return "\n".join(lines[start:end]).strip("\n")


def trigger_paths(section):
    return re.findall(r"^      - '([^']+)'$", section, re.MULTILINE)


def relevant(path, patterns):
    return any(fnmatchcase(path, pattern) for pattern in patterns)


class C2meGovernance(unittest.TestCase):
    def setUp(self):
        self.build = WORKFLOW.read_text(encoding="utf-8")
        self.governance = GOVERNANCE.read_text(encoding="utf-8")

    def test_only_c2me_source_changes_trigger_native_build(self):
        section = top_section(self.build, "on")
        self.assertEqual(section, "  pull_request:\n    branches: [main]\n    paths:\n      - 'c2me-build/**'")
        patterns = trigger_paths(section)
        for path in ("c2me-build/assemble.py", "c2me-build/patches/radium.patch",
                     "c2me-build/trigger-selfcontained.txt"):
            self.assertTrue(relevant(path, patterns), path)
        for path in ("web/testgrid.js", "app/mods.go", "rpg-series-port/build.gradle",
                     ".github/workflows/vault-testgrid.yml",
                     ".github/workflows/c2me-opencl-radium-build.yml"):
            self.assertFalse(relevant(path, patterns), path)

    def test_workflow_only_changes_have_an_independent_governance_gate(self):
        section = top_section(self.governance, "on")
        pr, push = section.split("\n  push:\n")
        self.assertIn("    branches: [main]", pr)
        self.assertIn("    branches: [main]", push)
        required = {"c2me-build/**", ".github/workflows/c2me-opencl-radium-build.yml",
                    ".github/workflows/c2me-workflow-governance.yml",
                    ".github/scripts/check-c2me-workflow.py"}
        self.assertEqual(set(trigger_paths(pr)), required)
        self.assertEqual(set(trigger_paths(push)), required)
        self.assertIn("python3 -B .github/scripts/check-c2me-workflow.py", self.governance)

    def test_pr_checkout_cannot_write_or_persist_credentials(self):
        for label, text in (("native", self.build), ("governance", self.governance)):
            with self.subTest(workflow=label):
                self.assertEqual(top_section(text, "permissions"), "  contents: read")
                self.assertEqual(len(re.findall(r"^\s*permissions:", text, re.MULTILINE)), 1)
                self.assertIn("ref: ${{ github.sha }}", text)
                self.assertIn("persist-credentials: false", text)
                for forbidden in ("pull_request_target", "workflow_dispatch", "contents: write",
                                  "GH_TOKEN", "github.token", "secrets.", "x-access-token",
                                  "GITHUB_HEAD_REF", "persist-credentials: true",
                                  "git add ", "git commit ", "git push "):
                    self.assertNotIn(forbidden, text)

    def test_native_validation_and_artifact_evidence_remain_required(self):
        for required in (
            "timeout-minutes: 40",
            "test -f c2me-build/assemble.py",
            "git checkout 342c5035d7251ca987c962a14997a21a36eace44",
            "https://api.modrinth.com/v2/version/h9trYS7V",
            "https://api.modrinth.com/v2/version/n947JjJH",
            "ad44f615a4b15afd1d6a4d907ccab1c3855451a1",
            "b42584e2672d6b5329959ec2b0f342395b19389fed0ee4d86ea71072f42f77a0",
            ":c2me_opts_dfc:reobfJar :c2me_opts_accel_opencl:reobfJar",
            "python3 c2me-build/assemble.py",
            "unzip -t .run/out/c2meF-0.2.0+alpha.12.1-opencl-radiumcompat-all.jar",
            "forge/1.20.1-47.4.0/forge-1.20.1-47.4.0-installer.jar",
            "timeout 180s",
            "grep -Eq 'Done \\([0-9.]+s\\)!' server.log",
            "! grep -Eiq 'Mixin apply failed",
            "FORGE-SMOKE-TEST.log",
            "BUILD-VERIFICATION.txt",
            "c2me-build/output/",
            "c2me-build/c2me-opencl-radiumcompat-forge1201.zip",
            "uses: actions/upload-artifact@v7.0.2",
            "name: c2me-opencl-radium-${{ github.sha }}",
            "if-no-files-found: error",
        ):
            self.assertIn(required, self.build, required)
        self.assertNotIn("continue-on-error", self.build)
        self.assertNotIn("if: always()", self.build)


if __name__ == "__main__":
    unittest.main()
