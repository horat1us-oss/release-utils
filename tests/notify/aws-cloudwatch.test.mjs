import assert from "node:assert/strict";
import test from "node:test";
import { createHandler } from "../../notify/aws-cloudwatch.mjs";
import { sendAlarmNotice } from "../../notify/api.mjs";
import { FAKE_BOT_TOKEN } from "./helpers.mjs";

const arn = "arn:aws:cloudwatch:us-west-2:123456789012:alarm:Latency / API";
const event = {
    source: "aws.cloudwatch", "detail-type": "CloudWatch Alarm State Change",
    region: "us-west-2", resources: [arn],
    detail: { alarmName: "Latency / API", state: { value: "ALARM", reason: "private" }, previousState: { value: "OK" } },
};
const env = { TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "123" };
const fixture = { ReleaseProject: "api", ReleaseOrganization: "example", Environment: "production", NotificationTags: "slow  latency" };

function setup(tags = fixture, overrides = {}) {
    const calls = [], notices = [];
    const handler = createHandler({
        env,
        cloudwatch: async (operation, input) => {
            calls.push([operation, input]);
            return { Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })) };
        },
        send: async (alarm, options) => {
            const { payload } = await sendAlarmNotice(alarm, { ...options, dryRun: true });
            notices.push(payload);
        },
        ...overrides,
    });
    return { handler, calls, notices };
}

const cases = {
    async "latency alarm"() {
        const { handler, calls, notices } = setup();
        await handler(event);
        assert.deepEqual(calls, [["ListTagsForResource", { ResourceARN: arn }]]);
        assert.equal(notices.length, 1);
        assert.equal(notices[0].text, "🔴 <b>api</b> · Latency / API\n\n#example · #api\n#alarm · #production · #us_west_2 · #slow · #latency");
        assert.deepEqual(notices[0].reply_markup.inline_keyboard, [[{
            text: "Open ↗", url: "https://us-west-2.console.aws.amazon.com/cloudwatch/home?region=us-west-2#alarmsV2:alarm/Latency%20%2F%20API",
        }]]);
    },
    async "unrelated event or unknown state"() {
        const { handler, calls, notices } = setup({}, { env: {} });
        await handler({ Records: [] });
        await handler({ ...event, source: "other" });
        await handler({ ...event, detail: { state: { value: "UNKNOWN" } } });
        assert.deepEqual([calls, notices], [[], []]);
    },
    async "missing name or ARN"() {
        const { handler, calls } = setup();
        await assert.rejects(handler({ ...event, resources: [] }), /ARN/);
        await assert.rejects(handler({ ...event, resources: [arn.replace(":alarm:", ":alarm:other:alarm:")] }), /ARN/);
        await assert.rejects(handler({ ...event, detail: { ...event.detail, alarmName: "" } }), /name/);
        await assert.rejects(handler({ ...event, region: "us-east-1" }), /ARN/);
        await assert.rejects(handler({ ...event, detail: {} }), /state/);
        assert.deepEqual(calls, []);
    },
    async "renamed and absent tags"() {
        const { handler, notices } = setup({ App: "web", Team: "ignored", Names: " a   b " }, {
            env: { ...env, RELEASE_PROJECT_TAG: "App", RELEASE_ORGANIZATION: "org", RELEASE_ORGANIZATION_TAG: "Team", NOTIFICATION_TAGS_TAG: "Names" },
        });
        await handler(event);
        assert.equal(notices[0].text, "🔴 <b>web</b> · Latency / API\n\n#org · #web\n#alarm · #us_west_2 · #a · #b");
    },
    async "invalid environment"() {
        await assert.rejects(setup({ Environment: "constructor" }).handler(event), /Invalid environment/);
    },
    async "parameter reuse"() {
        const reads = [];
        const { handler, calls, notices } = setup({}, {
            env: { TELEGRAM_CHAT_ID_PARAMETER: "chat", TELEGRAM_BOT_API_KEY_PARAMETER: "bot" },
            ssm: async (op, input) => {
                assert.equal(op, "GetParameter");
                assert.equal(input.WithDecryption, true);
                reads.push(input.Name);
                return { Parameter: { Value: input.Name === "bot" ? FAKE_BOT_TOKEN : "123" } };
            },
        });
        await handler(event);
        await handler(event);
        assert.deepEqual(reads.sort(), ["bot", "chat"]);
        assert.equal(calls.length, 2);
        assert.equal(notices.length, 2);
    },
    async "delivery errors"(t) {
        const warn = t.mock.method(console, "warn", () => {});
        const send = async () => { throw Object.assign(new Error("HTTP 429"), { transient: true }); };
        await setup({}, { send }).handler(event);
        assert.equal(warn.mock.callCount(), 1);
        assert.deepEqual(warn.mock.calls[0].arguments, ["Telegram notice not delivered: HTTP 429"]);
        const fail = async () => { throw new Error("failure"); };
        await assert.rejects(setup({}, { send: fail }).handler(event), /failure/);
        await assert.rejects(setup({}, { cloudwatch: fail }).handler(event), /failure/);
    },
};

for (const [name, current, previous, expected] of [
    ["recovery", "OK", "ALARM", "🟢 Latency / API\n\n#resolved · #us_west_2"],
    ["initial OK", "OK", undefined, "🟢 Latency / API\n\n#ok · #us_west_2"],
    ["insufficient data", "INSUFFICIENT_DATA", "OK", "⚪ Latency / API\n\n#insufficient_data · #us_west_2"],
]) {
    cases[name] = async () => {
        const { handler, notices } = setup({});
        await handler({ ...event, detail: { ...event.detail, state: { value: current }, previousState: previous && { value: previous } } });
        assert.equal(notices[0].text, expected);
    };
}

async function textFor({ setting = "true", value = "ALARM", description = "Check <the> release.", reasonData }) {
    const { handler, notices } = setup({}, { env: { ...env, TELEGRAM_ALARM_DETAILS: setting } });
    await handler({ ...event, detail: {
        ...event.detail, configuration: { description }, state: { value, reason: "private", reasonData },
    } });
    return notices[0].text;
}
const reason = (recentDatapoints, threshold = 20) => JSON.stringify({ version: "1.0", recentDatapoints, threshold });
const quote = (text) => `<blockquote>${text}</blockquote>`;
const description = "Check &lt;the&gt; release.";
for (const [name, input, expected] of [
    ["details unset", { setting: null, reasonData: reason([31]) }, ""],
    ["details false", { setting: "false", reasonData: reason([31]) }, ""],
    ["one value", { setting: " true ", reasonData: reason([31]) }, quote(description + "\nValue: 31 (threshold: 20)")],
    ["last five values", { reasonData: reason([1, 2, 3, 4, 5, 6]) }, quote(description + "\nValues: 2, 3, 4, 5, 6 (threshold: 20)")],
    ["fractions", { reasonData: reason([99.50160229693434, 0.5], 99.95) }, quote(description + "\nValues: 99.5016, 0.5 (threshold: 99.95)")],
    ["only a value", { description: " ", reasonData: reason([31]) }, quote("Value: 31 (threshold: 20)")],
    ["neither", { description: null }, ""],
    ["missing data", { reasonData: reason([]) }, quote(description)],
    ["composite alarm", { reasonData: JSON.stringify({ triggeringAlarms: [] }) }, quote(description)],
    ["anomaly detection", { reasonData: JSON.stringify({ recentDatapoints: [1], recentUpperThresholds: [0.3] }) }, quote(description)],
    ["broken reason data", { reasonData: "{" }, quote(description)],
    ["details of OK", { value: "OK", reasonData: reason([1]) }, ""],
    ["details of insufficient data", { value: "INSUFFICIENT_DATA", reasonData: reason([]) }, ""],
]) {
    const emoji = { OK: "🟢", INSUFFICIENT_DATA: "⚪" }[input.value] ?? "🔴";
    const tag = { OK: "ok", INSUFFICIENT_DATA: "insufficient_data" }[input.value] ?? "alarm";
    const text = [emoji + " Latency / API", expected, `#${tag} · #us_west_2`].filter(Boolean).join("\n\n");
    cases[name] = async () => assert.equal(await textFor(input), text);
}
cases["invalid details setting"] = async () => {
    const { handler, calls } = setup({}, { env: { ...env, TELEGRAM_ALARM_DETAILS: "yes" } });
    await assert.rejects(handler(event), /Invalid TELEGRAM_ALARM_DETAILS "yes"/);
    assert.deepEqual(calls, []);
};
for (const [name, run] of Object.entries(cases)) {
    test("CloudWatch: " + name, run);
}
