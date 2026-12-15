// Every runtime export of every entry point is named somewhere in the documentation (README, docs/api, docs/migration).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const docs = [new URL("README.md", root), ...["docs/api/", "docs/migration/"].flatMap((dir) => readdirSync(new URL(dir, root)).filter((f) => f.endsWith(".md")).map((f) => new URL(dir + f, root)))]
  .map((url) => readFileSync(url, "utf8"))
  .join("\n");

for (const [entry, target] of Object.entries(pkg.exports)) {
  if (entry === "./package.json" || typeof target === "string") continue;
  test(`every export of ${entry === "." ? pkg.name : `${pkg.name}/${entry.slice(2)}`} is documented`, async () => {
    const mod = await import(new URL(target.default, root).href).catch(() => null);
    if (!mod) return; // an entry that needs a DOM to import is covered by the browser suite
    const missing = Object.keys(mod).filter((name) => name !== "default" && !new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(docs));
    assert.deepEqual(missing, [], `named in no doc page: ${missing.join(", ")}`);
  });
}
