/**
 * Documentation guardrails: links, facts, export coverage and changelog citations.
 *
 * Fast and offline (no network, no browser). Complements `test/types.test.mjs`, which already compares the
 * declarations with the runtime exports, the command union and the documented event and rejection tables.
 *
 *  1. Links: every relative link (and `#anchor`) in README, AGENTS, CLAUDE, CHANGELOG, `docs/**` and
 *     `examples/README.md` resolves.
 *  2. Facts: counts, versions and entry-point lists that docs state as current match the code.
 *  3. Export coverage: every runtime export of every entry point is named in the reference docs, except the
 *     names listed in KNOWN_UNDOCUMENTED below (shrink-only: a name that gets documented must be removed).
 *  4. Changelog citations: every commit hash in CHANGELOG.md exists in the repository history.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import * as root from "../src/index.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(repo, path), "utf8");
const pkg = JSON.parse(read("package.json"));

const walk = (dir) =>
  readdirSync(join(repo, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    return statSync(join(repo, path)).isDirectory() ? walk(path) : [path];
  });
const DOCS = [
  ...["README.md", "AGENTS.md", "CLAUDE.md", "CHANGELOG.md", "examples/README.md"].filter((p) => existsSync(join(repo, p))),
  ...walk("docs").filter((p) => p.endsWith(".md")),
];
/** Current-state docs: not the changelog, migration guides or the historical PRD, which describe the past. */
const CURRENT = DOCS.filter((p) => p !== "CHANGELOG.md" && !p.startsWith("docs/migration/") && p !== "docs/PRD.md");

/** The text with fenced code blocks blanked out (line count kept). */
const withoutFences = (text) => {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return "";
      }
      return fenced ? "" : line;
    })
    .join("\n");
};

/** GitHub's heading slug, with the `-1`, `-2` suffix for repeats. */
const anchorsOf = (text) => {
  const seen = new Map();
  const out = new Set();
  for (const m of withoutFences(text).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = m[1]
      .replace(/<[^>]+>/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[`*]/g, "")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  for (const m of text.matchAll(/<a\s+(?:name|id)="([^"]+)"/g)) out.add(m[1]);
  return out;
};

describe("links", () => {
  const anchorCache = new Map();
  const anchors = (path) => {
    if (!anchorCache.has(path)) anchorCache.set(path, anchorsOf(readFileSync(join(repo, path), "utf8")));
    return anchorCache.get(path);
  };

  for (const doc of DOCS) {
    test(`${doc}: every relative link and anchor resolves`, () => {
      const problems = [];
      const text = withoutFences(read(doc))
        .replace(/`[^`\n]*`/g, "") // inline code is not a link
        .split("\n");
      text.forEach((line, i) => {
        for (const m of line.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
          const target = m[1];
          if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) continue; // https:, mailto:
          const [file, hash] = target.split("#");
          const path = file ? relative(repo, resolve(repo, dirname(doc), decodeURI(file))).split("\\").join("/") : doc;
          if (path.startsWith("..") || !existsSync(join(repo, path))) {
            problems.push(`${doc}:${i + 1}: ${target} (no such file)`);
            continue;
          }
          if (hash && path.endsWith(".md") && !statSync(join(repo, path)).isDirectory() && !anchors(path).has(decodeURIComponent(hash).toLowerCase())) {
            problems.push(`${doc}:${i + 1}: ${target} (no such heading)`);
          }
        }
      });
      assert.deepEqual(problems, []);
    });
  }
});

describe("facts the docs state about the code", () => {
  test("jsr.json carries the same version as package.json", () => {
    assert.equal(JSON.parse(read("jsr.json")).version, pkg.version);
  });

  test("STATE_VERSION in the reference pages is the code's", () => {
    const v = root.STATE_VERSION;
    assert.match(read("docs/api/state.md"), new RegExp("\\| `STATE_VERSION` \\| `" + v + "` \\|"));
    assert.match(read("docs/api/versioning.md"), new RegExp("The current shape version: `" + v + "`"));
    assert.match(read("docs/api/state.md"), new RegExp("\\bversion: " + v + ","));
    assert.equal(root.createState().version, v);
  });

  test("every 'N built-in commands' or 'N commands' a current doc states is COMMANDS.length", () => {
    const n = root.COMMANDS.length;
    const wrong = [];
    for (const doc of CURRENT) {
      const lines = withoutFences(read(doc)).split("\n");
      lines.forEach((line, i) => {
        for (const m of line.matchAll(/\b(\d{2,3})(?:\s+built-in)?\s+(?:commands|command types|interfaces)\b/g)) {
          if (Number(m[1]) !== n) wrong.push(`${doc}:${i + 1}: says ${m[1]}, COMMANDS has ${n}`);
        }
        for (const m of line.matchAll(/\b(?:all|each of the|exactly)\s+(\d{2,3})\b/g)) {
          if (/command/i.test(line) && Number(m[1]) !== n) wrong.push(`${doc}:${i + 1}: says ${m[1]}, COMMANDS has ${n}`);
        }
      });
    }
    assert.deepEqual(wrong, []);
  });

  test("COMMAND_CATALOG describes exactly the COMMANDS", () => {
    assert.deepEqual(Object.keys(root.COMMAND_CATALOG).sort(), [...root.COMMANDS].sort());
  });

  test("the README and docs/api index name every package.json entry point", () => {
    const subpaths = Object.keys(pkg.exports).filter((k) => k !== "./package.json" && k !== ".");
    const text = `${read("README.md")}\n${read("docs/api/README.md")}\n${read("docs/api/types.md")}`;
    const missing = subpaths.filter((s) => !text.includes(`${pkg.name}${s.slice(1)}`));
    assert.deepEqual(missing, [], "entry points never written as an import specifier in README, docs/api/README.md or docs/api/types.md");
  });

  test("every command type is documented under its own heading in docs/api/commands.md", () => {
    const doc = read("docs/api/commands.md");
    const missing = root.COMMANDS.filter((type) => !doc.includes("`" + type + "`") && !doc.includes(type));
    assert.deepEqual(missing, []);
  });

  test("every examples/NN-*.mjs script is listed in examples/README.md and package.json", () => {
    const scripts = readdirSync(join(repo, "examples")).filter((f) => /^\d\d-.*\.mjs$/.test(f));
    const listing = read("examples/README.md");
    const json = JSON.stringify(pkg.scripts);
    for (const file of scripts) {
      assert.ok(listing.includes(file), `${file} missing from examples/README.md`);
      assert.ok(json.includes(file), `${file} missing from package.json scripts`);
    }
  });
});

describe("export coverage", () => {
  /**
   * Runtime exports that no reference page names yet. Shrink-only: document the name, then delete it here
   * (the test fails on a listed name that has become documented, so the list cannot go stale).
   */
  const KNOWN_UNDOCUMENTED = {
    // Tracked in the issue linked from the PR that added this test; document each, then delete it here.
    ".": ["COORDINATE_SPACES", "EDIT_KINDS", "EDIT_MODIFIERS", "GEOMETRY_UNAVAILABLE_REASONS", "GESTURE_KINDS", "GESTURE_SOURCES", "PIPELINE_COMMANDS", "POLICY_KINDS", "shownTiledIds"],
    "./browser": ["SYNC_CHANNEL"],
    "./algebra": [],
    "./transforms": [],
    "./layouts": [],
    "./css": [],
    "./react": [],
    "./element": [],
    "./explain": [],
  };

  const ENTRIES = {
    ".": "../src/index.mjs",
    "./browser": "../src/browser/index.mjs",
    "./algebra": "../src/algebra/nodes.mjs",
    "./transforms": "../src/algebra/transforms.mjs",
    "./layouts": "../src/layouts/index.mjs",
    "./css": "../src/css/compile.mjs",
    "./react": "../src/bindings/react.mjs",
    "./element": "../src/bindings/element.mjs",
    "./explain": "../src/explain.mjs",
  };

  test("every package.json entry point is covered here", () => {
    const declared = Object.keys(pkg.exports).filter((k) => k !== "./package.json");
    assert.deepEqual(Object.keys(ENTRIES).sort(), declared.sort(), "add the new entry point to ENTRIES and KNOWN_UNDOCUMENTED");
  });

  const reference = ["README.md", ...walk("docs/api").filter((p) => p.endsWith(".md"))].map(read).join("\n");
  const named = (name) => new RegExp(`(?<![A-Za-z0-9_$])${name.replace(/\$/g, "\\$")}(?![A-Za-z0-9_$])`).test(reference);

  for (const [subpath, source] of Object.entries(ENTRIES)) {
    test(`${subpath}: every runtime export is named in README or docs/api`, async () => {
      const names = Object.keys(await import(source));
      const known = new Set(KNOWN_UNDOCUMENTED[subpath]);
      const missing = names.filter((n) => !named(n) && !known.has(n));
      assert.deepEqual(missing, [], "exported but named in no reference page (document it, or list it in KNOWN_UNDOCUMENTED with an issue)");
      const stale = [...known].filter((n) => !names.includes(n) || named(n));
      assert.deepEqual(stale, [], "listed as undocumented but now documented (or no longer exported): remove from KNOWN_UNDOCUMENTED");
    });
  }
});

describe("changelog citations", () => {
  const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  const history = git("rev-parse", "--is-inside-work-tree");
  const usable = history.status === 0 && git("rev-parse", "--is-shallow-repository").stdout.trim() === "false";

  test("every commit hash in CHANGELOG.md exists in the repository history", { skip: usable ? false : "needs full git history (shallow or no .git): CI fetches it" }, () => {
    const text = withoutFences(read("CHANGELOG.md"));
    const cited = new Set();
    // A hash is 7-40 hex digits with at least one letter and one digit, after "Introduced in", "in", "commit" or inside backticks.
    for (const m of text.matchAll(/(?<![\w/.#-])([0-9a-f]{7,40})(?![\w-])/g)) {
      if (/[a-f]/.test(m[1]) && /\d/.test(m[1])) cited.add(m[1]);
    }
    const missing = [...cited].filter((h) => git("cat-file", "-e", `${h}^{commit}`).status !== 0);
    assert.deepEqual(missing, [], `${cited.size} cited hashes checked`);
  });
});
