"""Test the public source release CLI against disposable repositories."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("release.py").resolve()


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.git("init", "--quiet")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Release test")
        for path in ("LICENSE", "README.md", "SECURITY.md", "dashboard/bun.lock", "dashboard/package.json", "android/README.md"):
            self.write(path, "Fictional public test data\n")
        self.write("CHANGELOG.md", "# Changelog\n\n## Unreleased\n\n## [1.0.0] - 2027-01-01\n\n- Fixture release.\n")
        self.write(".gitignore", ".env\ndashboard/instance.local.json\n")
        self.git("add", ".")
        self.git("commit", "--quiet", "-m", "fixture")

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.repo), *args]).decode().strip()

    def write(self, name, content):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    def run_release(self, output, version="1.0.0", *args, success=True):
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--version", version, "--output", str(self.root / output), *args],
            cwd=self.repo, text=True, capture_output=True,
        )
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return self.root / output

    def test_exact_commit_reproducible_and_no_untracked_data(self):
        commit = self.git("rev-parse", "HEAD")
        self.write(".env", "secret fixture; must never leave the checkout")
        self.write("dashboard/instance.local.json", "private fixture")
        self.write("README.md", "uncommitted change")
        first = self.run_release("first")
        second = self.run_release("second")
        self.assertEqual({p.name: p.read_bytes() for p in first.iterdir()}, {p.name: p.read_bytes() for p in second.iterdir()})
        manifest = json.loads((first / "release.json").read_text())
        self.assertEqual(manifest["commit"], commit)
        self.assertFalse(manifest["rehearsal"])
        archive = first / manifest["archive"]
        self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), manifest["archive_sha256"])
        for line in (first / "SHA256SUMS").read_text().splitlines():
            digest, name = line.split("  ", 1)
            self.assertEqual(hashlib.sha256((first / name).read_bytes()).hexdigest(), digest)
        with tarfile.open(archive, "r:gz") as tar:
            names = tar.getnames()
            self.assertFalse(any(name.endswith((".env", "instance.local.json")) for name in names))
            self.assertEqual(tar.extractfile("finance-dashboard-1.0.0/README.md").read(), b"Fictional public test data\n")
        self.assertIn("Fixture release", (first / "RELEASE_NOTES.md").read_text())

    def test_ref_uses_committed_changelog(self):
        old = self.git("rev-parse", "HEAD")
        self.write("CHANGELOG.md", "# Changelog\n\n## [1.1.0] - 2027-01-02\n\n- Later version.\n")
        self.git("add", "CHANGELOG.md")
        self.git("commit", "--quiet", "-m", "later release")
        self.run_release("old", "1.0.0", "--ref", old)
        self.run_release("not-at-old", "1.1.0", "--ref", old, success=False)
        self.run_release("new", "1.1.0")

    def test_refuses_force_added_private_files(self):
        for path in (".env", "dashboard/instance.local.json", "rules.local/merchants.json", "android/signing.p12"):
            self.write(path, "private fixture")
        self.git("add", "-f", ".")
        self.git("commit", "--quiet", "-m", "accidental private fixture")
        out = self.run_release("blocked", success=False)
        self.assertFalse(out.exists())

    def test_missing_notes_invalid_version_and_existing_output(self):
        self.run_release("missing", "1.2.3", success=False)
        self.run_release("invalid", "../1.0.0", success=False)
        first = self.run_release("existing")
        original = (first / "SHA256SUMS").read_bytes()
        self.run_release("existing", success=False)
        self.assertEqual((first / "SHA256SUMS").read_bytes(), original)

    def test_rehearsal_is_explicit(self):
        directory = self.run_release("rehearsal", "0.0.0-rc.0", "--rehearsal")
        self.assertTrue(json.loads((directory / "release.json").read_text())["rehearsal"])
        self.assertIn("Not a published release", (directory / "RELEASE_NOTES.md").read_text())
        self.run_release("not-release", "0.0.0-rc.0", success=False)


if __name__ == "__main__":
    unittest.main()
