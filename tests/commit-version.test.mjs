import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const bin = fileURLToPath(new URL("../changes/version.mjs", import.meta.url));

function temp(t) {
    const dir = mkdtempSync(join(tmpdir(), "commit-version-"));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    return dir;
}

function repo(t) {
    const cwd = temp(t);
    const git = (args, env) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } }).trim();
    git(["init", "-q", "-b", "main"]);
    git(["config", "user.name", "Example"]);
    git(["config", "user.email", "test@example.org"]);
    const commit = (date) => {
        // Only the committer date counts: a squash merge keeps an older author date.
        git(["commit", "-q", "--allow-empty", "-m", "change"], { GIT_AUTHOR_DATE: "2020-05-05T00:00:00Z", GIT_COMMITTER_DATE: date });
        return git(["rev-parse", "HEAD"]).slice(0, 8);
    };
    return { cwd, git, commit };
}

// The machine's own time zone must not matter.
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8", env: { ...process.env, TZ: "Europe/Kyiv" } });

function version(cwd, ...args) {
    const { status, stdout, stderr } = run(cwd, ...args);
    assert.equal(status, 0, stderr);
    return stdout;
}

test("month of the commit in the time zone, number of commits and short hash", t => {
    const { cwd, commit } = repo(t);
    const first = commit("2025-12-31T22:30:00Z");
    assert.equal(version(cwd), `25.12.1-${first}\n`);
    assert.equal(version(cwd, "--timezone=Europe/Kyiv"), `26.01.1-${first}\n`);
    const second = commit("2026-10-02T12:00:00Z");
    assert.equal(version(cwd), `26.10.2-${second}\n`);
});

test("a merge counts the commits of both parents", t => {
    const { cwd, git, commit } = repo(t);
    commit("2026-10-01T12:00:00Z");
    git(["switch", "-q", "-c", "side"]);
    commit("2026-10-02T12:00:00Z");
    git(["switch", "-q", "main"]);
    commit("2026-10-03T12:00:00Z");
    git(["merge", "-q", "--no-ff", "side", "-m", "merge"], { GIT_COMMITTER_DATE: "2026-10-04T12:00:00Z" });
    assert.match(version(cwd), /^26\.10\.4-/);
});

test("fails without the full history, a repository or a known time zone", t => {
    const { cwd, commit } = repo(t);
    commit("2026-10-01T12:00:00Z");
    commit("2026-10-02T12:00:00Z");
    const shallow = join(temp(t), "shallow");
    execFileSync("git", ["clone", "-q", "--depth=1", pathToFileURL(cwd).href, shallow]);

    for (const [dir, args, message] of [
        [shallow, [], /commit-version: shallow checkout/],
        [temp(t), [], /not a git repository/],
        [cwd, ["--timezone=Europe/Nowhere"], /time zone/],
    ]) {
        const { status, stdout, stderr } = run(dir, ...args);
        assert.equal(status, 1);
        assert.equal(stdout, "");
        assert.match(stderr, message);
    }
});
