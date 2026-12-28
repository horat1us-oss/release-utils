# Commit version (`commit-version`)

Prints a version computed from the checked-out commit, so no file has to be bumped in every pull request.

```bash
commit-version [--timezone <name>]
```

```text
26.10.1284-a1b2c3d4
```

| Part | Meaning |
|---|---|
| `26.10` | Year and month of the commit (committer date) in `--timezone`, an IANA name such as `Europe/London`. Default: `UTC` |
| `1284` | Number of commits in its history, `git rev-list --count HEAD` |
| `a1b2c3d4` | First 8 characters of the commit hash |

- With the same `--timezone`, a commit always gets the same version, in every pipeline and on every retry.
- On a branch that is never force-pushed, each commit has a higher number than the ones before it. Commits of
  different branches can share a number; the hash tells them apart.
- The version is a valid Docker tag. The month keeps its leading zero (`26.01`), which strict SemVer, and so npm, rejects.

## History

The command needs the full history. In a shallow checkout it prints nothing on stdout and exits `1`, as it does
outside a Git repository or with an unknown time zone. Use `fetch-depth: 0` on `actions/checkout`, a **Full** Git
clone depth in CodeBuild, and **Full clone** for a CodePipeline source.

## Example

Tag an image with [`docker-build`](docker-build.md), give the application the same version and export it from
CodeBuild for [release notices](aws-codepipeline-notify.md). Assign first and `export` after:
`export NAME=$(command)` hides a failure.

```yaml
env:
  exported-variables:
    - META_VERSION
```

```bash
APP_VERSION=$(commit-version --timezone Europe/London) || exit 1
export APP_VERSION META_VERSION="$APP_VERSION"
IMAGE_TAG="$APP_VERSION" DOCKER_BUILD_ARGS=APP_VERSION DOCKER_SKIP_IF_EXISTS=1 docker-build
```

```dockerfile
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
```
