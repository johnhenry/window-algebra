// Re-vendors docs/shared-contract.json from a constrain checkout.
//   CONSTRAIN_CHECKOUT=/path/to/constrain node scripts/sync-shared-contract.mjs
// Copies constrain's docs/shared-contract.json with a `_vendoredFrom` header naming the source commit.
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.CONSTRAIN_CHECKOUT;
if (!root) { console.error("Set CONSTRAIN_CHECKOUT to a constrain checkout"); process.exit(2); }
const sha = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const dirty = execFileSync("git", ["-C", root, "status", "--porcelain", "--", "docs/shared-contract.json"], { encoding: "utf8" }).trim();
if (dirty) console.warn("warning: docs/shared-contract.json has uncommitted changes in the constrain checkout; the recorded commit does not describe them");
const note = `Vendored from johnhenry/constrain docs/shared-contract.json at commit ${sha}. Do not edit; run scripts/sync-shared-contract.mjs.`;
const { _vendoredFrom, ...rest } = JSON.parse(await readFile(path.join(root, "docs/shared-contract.json"), "utf8"));
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "shared-contract.json");
await writeFile(out, JSON.stringify({ _vendoredFrom: note, ...rest }, null, 2) + "\n");
console.log(`vendored shared-contract.json from ${sha}`);
