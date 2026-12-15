// Every page in demo/ must be reachable and described from the hub (demo/index.html), whose cards and capability
// checklist are computed from PAGES in demo/shared/coverage.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { PAGES, CHECKLIST } from "../demo/shared/coverage.mjs";

const pages = readdirSync(new URL("../demo/", import.meta.url)).filter((f) => f.endsWith(".html") && f !== "index.html");

test("every demo page is listed on the hub with a title and a blurb", () => {
  const listed = new Map(PAGES.map((p) => [p.href.replace("./", ""), p]));
  for (const page of pages) {
    assert.ok(listed.has(page), `${page} is not in PAGES (demo/shared/coverage.mjs), so the hub does not link it`);
    assert.ok(listed.get(page).title && listed.get(page).blurb, `${page} has no title or blurb on the hub`);
  }
  for (const href of listed.keys()) assert.ok(pages.includes(href), `the hub links ${href}, which does not exist`);
});

test("every page covers only capabilities the checklist knows", () => {
  const known = new Set(CHECKLIST.map((item) => item.id));
  for (const page of PAGES) for (const id of page.covers) assert.ok(known.has(id), `${page.href} covers unknown capability ${id}`);
});
