// Every ```js block in README.md whose first line is `// runnable` is executed, so the tour cannot drift from the code.
// The package's own name resolves to this checkout through its `exports` (self-reference), so a temp file inside the
// repository imports it exactly as a reader's project would.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const readme = readFileSync(new URL("README.md", root), "utf8");
const blocks = [...readme.matchAll(/```js\n\/\/ runnable\n([\s\S]*?)```/g)].map((m) => m[1]);

test("the README tour keeps its runnable examples, and each one runs and prints", async () => {
  assert.ok(blocks.length >= 5, "the README keeps at least five runnable snippets");
  const dir = mkdtempSync(join(new URL("test/", root).pathname, ".readme-"));
  try {
    for (const [i, code] of blocks.entries()) {
      const file = join(dir, `snippet-${i}.mjs`);
      const lines = [];
      const log = console.log;
      writeFileSync(file, code);
      console.log = (...args) => lines.push(args);
      try {
        await import(pathToFileURL(file).href);
      } finally {
        console.log = log;
      }
      assert.ok(lines.length > 0, `snippet ${i} printed nothing`);
      for (const args of lines) assert.ok(!args.includes(false), `snippet ${i} printed false: ${JSON.stringify(args)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
