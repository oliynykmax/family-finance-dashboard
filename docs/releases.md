# Releases

A versioned release is the reviewed source, not a preconfigured server or a signed Android APK. Each instance retains its own configuration, access credentials, database and Android signing identity.

## Prepare a release

As repository owner, review the changes and move the relevant `Unreleased` notes in [CHANGELOG.md](../CHANGELOG.md) to a dated heading such as `## [1.0.0] - YYYY-MM-DD`. Use a new version for each changed release: major for breaking changes, minor for compatible features, patch for compatible fixes. Test pre-releases with `-rc.N`, `-beta.N` or `-alpha.N`.

Merge and wait for the **Validate** workflow to pass on the exact main commit. Run **Release candidate** manually from main with the version and full main commit SHA. The workflow requires the owner, the matching SHA and a successful validation run. It has read-only repository permissions: it cannot create a tag, publish a release, deploy or access bank credentials.

The candidate action produces a source archive, checksums, commit/tree metadata and changelog notes. Download the artifact and run:

```sh
sha256sum --check SHA256SUMS
cat release.json
```

Inspect the archive and require `"rehearsal": false`; check its commit and version against the reviewed main commit. Test the release on an isolated instance before publishing. Compare the manifest with the release tag and never retag an existing release.

## Publish

Only after testing and owner approval, create an annotated tag pointing at the reviewed commit and push that tag:

```sh
git tag -a "v$VERSION" "$COMMIT" -m "Release $VERSION"
git push origin "refs/tags/v$VERSION"
```

Set `VERSION` and `COMMIT` to the verified manifest values first. If the tag already exists, choose a new version instead. Open the GitHub [Releases](https://github.com/oliynykmax/finance-dashboard/releases) page, draft a release for the existing tag, attach the candidate files, copy the notes, and review before publishing. Mark alpha, beta and rc versions as pre-releases rather than stable releases.

Self-hosters can follow [the upgrade procedure](upgrading.md) using the tag and verified manifest. Build Android separately with their own signing keys and hostname.

## Local rehearsal

From a Git checkout of the repository, use Python 3.10+ and Git (no Cloudflare access required):

```sh
python3 -m unittest discover -s tools -p 'test_release.py'
python3 tools/release.py --version 0.0.0-rc.0 --rehearsal --output /tmp/finance-release-rehearsal
(cd /tmp/finance-release-rehearsal && sha256sum --check SHA256SUMS)
```

The output directory must be new. Rehearsals are marked in metadata and must never be published. The archive is built exclusively from the selected Git commit, not ignored or untracked local files. Known private paths are rejected even if tracked. CI scans source history for secrets; inspect assets and the exact commit separately before every release.
