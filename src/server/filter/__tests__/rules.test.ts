import { describe, expect, it } from "vitest";
import { DEFAULT_BOT_PATTERNS, classifyBot, normalizeLogin } from "../bots";
import { BUILTIN_RULES, compileCustom, evaluateNoise, isAcknowledgement, ruleLabel, tokenize, type CommentFacts, type NoiseConfig } from "../rules";

const env = { knownBots: new Set(["cubic-dev-ai", "codecov", "github-actions"]) };
const cfg = (over: Partial<NoiseConfig> = {}): NoiseConfig => ({ disabledBuiltins: new Set(), custom: [], ...over });

const human = (body: string, type: CommentFacts["type"] = "review_comment"): CommentFacts => ({ type, author: "dev", isBot: false, body });
const bot = (body: string, type: CommentFacts["type"]): CommentFacts => ({ type, author: "cubic-dev-ai[bot]", isBot: true, body });
const run = (c: CommentFacts, config = cfg()) => evaluateNoise(c, env, config).ruleId;

describe("labeled fixture: comments that must be excluded (taken from real n8n comments)", () => {
  const noise: [string, CommentFacts, string][] = [
    ["empty string", human(""), "empty"],
    ["whitespace only", human("  \n "), "empty"],
    ["null body", { ...human(""), body: null }, "empty"],
    ["emoji only", human("👀"), "emoji-only"],
    ["punctuation only", human("..."), "emoji-only"],
    ["LGTM", human("lgtm"), "ack"],
    ["LGTM with punctuation", human("LGTM!"), "ack"],
    ["plus one", human("+1"), "ack"],
    ["emoji plus approval", human("👍 looks good to me"), "ack"],
    ["thanks", human("Thanks for this!"), "ack"],
    ["awesome thanks", human("awesome, thanks!"), "ack"],
    ["done", human("done!"), "ack"],
    ["fixed", human("fixed"), "ack"],
    ["addressed", human("addressed!"), "ack"],
    ["addressed in sha", human("addressed in `4893ef0b000`"), "ack"],
    ["agree fixed", human("agree, fixed"), "ack"],
    ["yes agree", human("yes, agree!"), "ack"],
    ["slash command", human("/cla-check", "issue"), "command"],
    ["slash command with spaces", human(" /cla-check  ", "issue"), "command"],
    ["slash command with note", human("/cla-check (retry after signing via https://cla-bot-prod.users.n8n.cloud/webhook/cla)", "issue"), "command"],
    ["recheck", human("recheck", "issue"), "command"],
    ["mention of a known bot", human("@cubic-dev-ai review this\n", "issue"), "bot-command"],
    ["long mention of a known bot", human("@cubic-dev-ai review this PR. Review the full diff against master at the current head, `29c75a87d1e`", "issue"), "bot-command"],
    ["closed in favor", human("closed in favor of #39898", "issue"), "closing-notice"],
    ["closed as guideline violation", human("@someone I have closed this as we don't really do one click badges in our readme", "issue"), "closing-notice"],
    ["merge branch", human("Merge branch 'master' into feature/x", "issue"), "merge-notice"],
    ["bot conversation: coverage", bot("## [Codecov](https://app.codecov.io/gh/n8n-io/n8n/pull/1) Report", "issue"), "bot-conversation"],
    ["bot conversation: review started", bot("@bjorger I have started the AI code review. It will take a few minutes to complete.", "issue"), "bot-conversation"],
    ["bot review summary", bot("Reviewed 12 files, found 3 issues.", "review"), "bot-conversation"],
  ];
  it.each(noise)("%s", (_name, comment, rule) => {
    expect(run(comment)).toBe(rule);
  });
});

describe("labeled fixture: comments that must be kept (false-positive guards)", () => {
  const keep: [string, CommentFacts][] = [
    ["thanks but it breaks", human("Thanks, but this will break X")],
    ["thanks then explanation", human("Thanks. I added a unit test for the `false` branch in 4c85335a09b: `should not load publish history`")],
    ["thanks then reasons", human("Thanks! I'm keeping this as it is, for two reasons: the fold can't stop halfway.")],
    ["nit", human("nit: probably could rename that,")],
    ["short review comment", human("move to dedicated method")],
    ["question", human("is this our final url?")],
    ["non-blocker", human("non blocker - it's your call")],
    ["mention of a human, not a bot", human("@luka-zivkovic Good catch, fixed in 15fd95af6a. The fallback now stops only when the body is empty.")],
    ["bot mentioned mid-sentence", human("I think @cubic-dev-ai is wrong here because the lock is held", "issue")],
    ["unknown @mention at the start", human("@somebody can you take a look at the retry logic?", "issue")],
    ["suggestion block", human("```suggestion\nconst x = 1;\n```")],
    ["merge conflict remark", human("Merge conflicts here, please resolve them before we continue")],
    ["closing a connection", human("I closed the loop on the retry logic by closing the connection in finally")],
    ["rebase explanation", human("rebase will lose the fixup commits, so let's squash instead")],
    ["bot inline finding (cubic)", bot("P2: This upsert can overwrite a newer row because the version check is missing.", "review_comment")],
    ["bot inline security finding", { type: "review_comment", author: "github-advanced-security[bot]", isBot: true, body: "## zizmor / credential persistence through GitHub Actions artifacts" }],
    ["non-English", human("Спасибо, но это сломает сборку")],
  ];
  it.each(keep)("%s", (_name, comment) => {
    expect(run(comment)).toBeNull();
  });
});

describe("custom rules and toggles", () => {
  it("applies enabled custom rules after built-ins and records custom:<id>", () => {
    const c = cfg({ custom: [{ id: "wip", label: "WIP notes", pattern: "^wip\\b", enabled: true }] });
    expect(evaluateNoise(human("WIP: still thinking"), env, c)).toEqual({ substantive: false, ruleId: "custom:wip" });
    expect(evaluateNoise(human("lgtm"), env, c).ruleId).toBe("ack"); // built-in wins
    expect(ruleLabel("custom:wip", c.custom)).toBe("WIP notes");
    expect(ruleLabel("ack", [])).toMatch(/Acknowledgement/);
  });

  it("ignores disabled and invalid custom rules instead of failing", () => {
    const c = cfg({
      custom: [
        { id: "off", label: "off", pattern: "wip", enabled: false },
        { id: "bad", label: "bad", pattern: "([unclosed", enabled: true },
      ],
    });
    expect(compileCustom(c.custom)).toHaveLength(0);
    expect(run(human("wip"), c)).toBeNull();
  });

  it("lets a built-in be switched off", () => {
    expect(run(human("lgtm"), cfg({ disabledBuiltins: new Set(["ack"]) }))).toBeNull();
    expect(run(bot("Coverage report", "issue"), cfg({ disabledBuiltins: new Set(["bot-conversation"]) }))).toBeNull();
  });

  it("has unique ids and a description for every built-in rule", () => {
    const ids = BUILTIN_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of BUILTIN_RULES) expect(r.description.length).toBeGreaterThan(10);
  });
});

describe("text helpers", () => {
  it("tokenizes with shas and emoji normalized", () => {
    expect(tokenize("Fixed in `4893ef0b000` 🎉 +1")).toEqual(["fixed", "in", "sha", "plusone"]);
  });
  it("treats a comment as an acknowledgement only when every word is one", () => {
    expect(isAcknowledgement("thanks!")).toBe(true);
    expect(isAcknowledgement("thanks, I will look at the cache key")).toBe(false);
    expect(isAcknowledgement("the review")).toBe(false); // only filler words
    expect(isAcknowledgement("ok ok ok ok ok ok ok ok ok")).toBe(false); // too long to be a bare ack
  });
});

describe("bot detection", () => {
  const botCfg = { patterns: DEFAULT_BOT_PATTERNS, allowList: [] as string[] };
  it("recognises GitHub bot accounts, login patterns and humans", () => {
    expect(classifyBot("dependabot[bot]", "Bot", botCfg)).toMatchObject({ isBot: true, reason: "account-type" });
    expect(classifyBot("CodeRabbitAI", "User", botCfg)).toMatchObject({ isBot: true, reason: "pattern", pattern: "coderabbit" });
    expect(classifyBot("copilot-pull-request-reviewer", "User", botCfg).isBot).toBe(true);
    expect(classifyBot("alice", "User", botCfg)).toEqual({ isBot: false, reason: "human" });
    expect(classifyBot(null, null, botCfg).isBot).toBe(false);
    expect(classifyBot(null, "Bot", botCfg).isBot).toBe(true);
  });
  it("lets the allow-list override both account type and patterns", () => {
    const c = { patterns: DEFAULT_BOT_PATTERNS, allowList: ["Sonar-Fan", "ci-helper[bot]"] };
    expect(classifyBot("sonar-fan", "User", c)).toEqual({ isBot: false, reason: "allow-list" });
    expect(classifyBot("ci-helper[bot]", "Bot", c)).toEqual({ isBot: false, reason: "allow-list" });
  });
  it("ignores blank patterns", () => {
    expect(classifyBot("alice", "User", { patterns: ["", "  "], allowList: [] }).isBot).toBe(false);
  });
  it("normalizes bot logins for mention matching", () => {
    expect(normalizeLogin("Cubic-Dev-AI[bot]")).toBe("cubic-dev-ai");
  });
});

describe("emoji handling", () => {
  it("does not treat digits as emoji", () => {
    expect(run(human("404"))).toBeNull(); // has digits, so it is text
    expect(run(human("👍🏽"))).toBe("emoji-only"); // skin-tone modifier
    expect(run(human("#40296"))).toBeNull();
  });
});

describe("recall improvements found by auditing real n8n comments", () => {
  it("recognises shorthand bot mentions (@cubic for cubic-dev-ai)", () => {
    expect(run(human("@cubic check", "issue"))).toBe("bot-command");
    expect(run(human("@cubic retrigger", "issue"))).toBe("bot-command");
    expect(run(human("@cub check this", "issue"))).toBeNull(); // too short to be a safe prefix
    expect(run(human("@cubism fan here, nice talk", "issue"))).toBeNull(); // not a hyphen-delimited prefix
  });
  it("treats 'Added in <sha>' and 'yes, I'll fix this one' as acknowledgements, but not real additions", () => {
    expect(run(human("Added in d43b957be1."))).toBe("ack");
    expect(run(human("yes, I'll fix this one"))).toBe("ack");
    expect(run(human("Added a null check before the loop"))).toBeNull();
    expect(run(human("fix this one"))).toBeNull(); // filler only, no acknowledgement word
  });
});

describe("bot commands vs feedback addressed to a bot (found by auditing n8n)", () => {
  it("excludes requests but keeps questions and complaints that mention a bot", () => {
    expect(run(human("@cubic review again dont ignore the diff", "issue"))).toBe("bot-command");
    expect(run(human("@cubic-dev-ai please review this PR", "issue"))).toBe("bot-command");
    expect(run(human("@cubic-dev-ai, re-run the analysis", "issue"))).toBe("bot-command");
    expect(run(human("@cubic why are you ignoring the huge deletion of random code?", "issue"))).toBeNull();
    expect(run(human("@cubic-dev-ai this finding is wrong: the lock is held by the caller", "issue"))).toBeNull();
  });
});

describe("replies from the pull request author", () => {
  const author = (body: string, type: CommentFacts["type"] = "review_comment"): CommentFacts => ({ ...human(body, type), isPrAuthor: true });
  it("are not reviewer feedback, whatever they say", () => {
    expect(run(author("Fixed in 54f45aec87: create and update now persist the migrateToLatest output."))).toBe("author-reply");
    expect(run(author("Not needed. The gateway builds nodes and credentialTypes from the same provider config.", "issue"))).toBe("author-reply");
  });
  it("only apply to the author; the same words from a reviewer are kept", () => {
    expect(run(human("Not needed. The gateway builds nodes and credentialTypes from the same provider config."))).toBeNull();
  });
  it("can be switched off", () => {
    expect(run(author("Because the lock is held by the caller."), cfg({ disabledBuiltins: new Set(["author-reply"]) }))).toBeNull();
  });
});
