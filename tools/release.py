#!/usr/bin/env python3
"""Bundle a reviewed Git commit; never deploy, sign an APK or publish a tag."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile

VERSION = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9][0-9]*))?")
REQUIRED = {"LICENSE", "README.md", "CHANGELOG.md", "SECURITY.md", "dashboard/bun.lock", "dashboard/package.json", "android/README.md"}


def git(*args):
    return subprocess.check_output(["git", *args])


def private_path(path):
    name = PurePosixPath(path)
    forbidden_dirs = {"rules.local", "instance-assets.local", "node_modules", ".alchemy", ".git", "dist", "build"}
    forbidden_suffixes = {".pem", ".key", ".p12", ".jks", ".keystore", ".apk", ".db", ".sqlite", ".sqlite3"}
    return (
        any(part in forbidden_dirs for part in name.parts)
        or name.name.startswith((".env", ".dev.vars"))
        or ".local." in name.name
        or name.name.endswith(".sql.local")
        or name.suffix.lower() in forbidden_suffixes
    )


def changelog_notes(commit, version, rehearsal):
    if rehearsal:
        return "# Rehearsal only\n\nNot a published release.\n"
    text = git("show", f"{commit}:CHANGELOG.md").decode("utf-8")
    heading = re.compile(rf"^## \[{re.escape(version)}\] - \d{{4}}-\d{{2}}-\d{{2}}$", re.MULTILINE)
    match = heading.search(text)
    if not match:
        raise ValueError(f"Add a dated ## [{version}] entry to CHANGELOG.md at the selected commit")
    rest = text[match.end():]
    notes = rest.split("\n## ", 1)[0].strip()
    if not notes:
        raise ValueError(f"CHANGELOG.md has an empty {version} release entry")
    return notes + "\n"


def bundle(version, ref, output, rehearsal=False):
    if not VERSION.fullmatch(version):
        raise ValueError("Version must be X.Y.Z or X.Y.Z-(alpha|beta|rc).N, without v")
    commit = git("rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}").decode().strip()
    tree = git("rev-parse", f"{commit}^{{tree}}").decode().strip()
    notes = changelog_notes(commit, version, rehearsal)
    # An archive never reads the working tree. Reject private paths even if force-added.
    listing = git("ls-tree", "-rz", "--full-tree", commit)
    tracked = set()
    for record in listing.split(b"\0"):
        if not record:
            continue
        metadata, name = record.split(b"\t", 1)
        mode, kind, _ = metadata.split()
        path = name.decode("utf-8")
        if kind != b"blob" or mode not in (b"100644", b"100755") or private_path(path):
            raise ValueError(f"Refusing to archive unsupported or private path: {path}")
        tracked.add(path)
    if missing := REQUIRED - tracked:
        raise ValueError(f"Missing expected source files: {', '.join(sorted(missing))}")

    basename = f"finance-dashboard-{version}"
    raw = git("-c", "tar.umask=0002", "archive", "--format=tar", f"--prefix={basename}/", commit)
    # Verify the actual archive, including export-ignore behavior.
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as source:
        archived = {member.name.removeprefix(f"{basename}/") for member in source if member.isfile()}
    if missing := REQUIRED - archived:
        raise ValueError(f"Archive omitted required source files: {', '.join(sorted(missing))}")

    output = Path(output)
    output.mkdir(mode=0o700, parents=False, exist_ok=False)
    archive = output / f"{basename}.tar.gz"
    with archive.open("wb") as handle:
        with gzip.GzipFile(filename="", mode="wb", fileobj=handle, mtime=0, compresslevel=9) as gz:
            gz.write(raw)
    archive_digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    manifest = output / "release.json"
    manifest.write_text(json.dumps({
        "version": version,
        "commit": commit,
        "tree": tree,
        "archive": archive.name,
        "archive_sha256": archive_digest,
        "rehearsal": rehearsal,
    }, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    note_file = output / "RELEASE_NOTES.md"
    note_file.write_text(notes, encoding="utf-8")
    (output / "SHA256SUMS").write_text("".join(
        f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n"
        for path in (archive, manifest, note_file)
    ), encoding="utf-8")
    print(f"Prepared {version} from {commit} ({'rehearsal' if rehearsal else 'release candidate'})")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--ref", default="HEAD")
    parser.add_argument("--output", required=True, help="New directory for release files")
    parser.add_argument("--rehearsal", action="store_true", help="Create an explicitly non-release archive without a dated changelog entry")
    args = parser.parse_args()
    try:
        bundle(args.version, args.ref, args.output, args.rehearsal)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Release failed: {error}\n")


if __name__ == "__main__":
    main()
