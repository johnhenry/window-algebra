// Every ```js block whose first line is `// runnable` is executed, so the tour and the reference cannot drift from the
// code. Scanned: README.md, docs/api/*.md and docs/migration/*.md. A block marked runnable is a complete program: it
// imports what it uses, prints something, and never prints `false`. The package's own name resolves to this checkout
// through its `exports` (self-reference), so a temp file inside the repository imports it exactly as a reader's project would.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const files = [
  "README.md",
  ...["docs/api", "docs/migration"].flatMap((dir) => readdirSync(new URL(`${dir}/`, root)).filter((f) => f.endsWith(".md")).sort().map((f) => `${dir}/${f}`)),
];
const blocksOf = (file) => [...readFileSync(new URL(file, root), "utf8").matchAll(/```js\n\/\/ runnable\n([\s\S]*?)```/g)].map((m) => m[1]);
const blocks = files.flatMap((file) => blocksOf(file).map((code, i) => ({ file, i, code })));

const run = async (dir, name, code) => {
  const file = join(dir, name);
  const lines = [];
  const log = console.log;
  writeFileSync(file, code);
  console.log = (...args) => lines.push(args);
  try {
    await import(pathToFileURL(file).href);
  } finally {
    console.log = log;
  }
  return lines;
};

test("the README tour and the reference docs keep their runnable examples, and each one runs and prints", async () => {
  assert.ok(blocksOf("README.md").length >= 5, "the README keeps at least five runnable snippets");
  assert.ok(blocks.length - blocksOf("README.md").length >= 6, "docs/api and docs/migration keep at least six runnable snippets");
  const dir = mkdtempSync(join(new URL("test/", root).pathname, ".readme-"));
  try {
    for (const [n, { file, i, code }] of blocks.entries()) {
      const lines = await run(dir, `snippet-${n}.mjs`, code);
      assert.ok(lines.length > 0, `${file} snippet ${i} printed nothing`);
      for (const args of lines) assert.ok(!args.includes(false), `${file} snippet ${i} printed false: ${JSON.stringify(args)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a runnable block is the first line of its fence and only in a js block", () => {
  for (const file of files) {
    const text = readFileSync(new URL(file, root), "utf8");
    for (const m of text.matchAll(/^```(\w*)\n\/\/ runnable\b/gm)) assert.equal(m[1], "js", `${file}: // runnable outside a js block`);
  }
});
