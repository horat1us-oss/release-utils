#!/usr/bin/env node
// Prints the version of the checked-out commit: <YY.MM of the commit>.<number of commits>-<short hash>.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

const USAGE = `Usage: commit-version [--timezone <name>]

  --timezone <name>  IANA time zone of the year and month (default: UTC)
  -h, --help         Show this help
`;

function git(...args) {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
}

function commitVersion(timeZone) {
    // The date formatter rejects an unknown time zone; git would silently use UTC.
    const calendar = new Intl.DateTimeFormat("en-US", { timeZone, year: "2-digit", month: "2-digit" });
    if (git("rev-parse", "--is-shallow-repository") === "true") {
        throw new Error("shallow checkout: counting commits needs the full history");
    }
    const [sha, committed] = git("show", "--no-patch", "--no-show-signature", "--format=%H %ct", "HEAD").split(" ");
    const parts = calendar.formatToParts(new Date(committed * 1000));
    const [year, month] = ["year", "month"].map(type => parts.find(part => part.type === type).value);
    return `${year}.${month}.${git("rev-list", "--count", sha)}-${sha.slice(0, 8)}`;
}

try {
    const { values } = parseArgs({
        options: {
            timezone: { type: "string", default: "UTC" },
            help: { type: "boolean", short: "h" },
        },
    });
    process.stdout.write(values.help ? USAGE : `${commitVersion(values.timezone)}\n`);
} catch (error) {
    console.error(`commit-version: ${error.message}`);
    process.exitCode = 1;
}
