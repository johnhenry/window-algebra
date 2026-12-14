// Runs the behaviour fixtures shared with johnhenry/constrain (constrain#28) against this library's history.
// Fixtures and runner are vendored in test/shared-history/ (see scripts/sync-shared-history.mjs); only the adapter is ours.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runFixtures, assertFixtures} from './shared-history/runner.mjs';
import {adapter} from './shared-history/adapter.mjs';

const fixtures = JSON.parse(await readFile(new URL('./shared-history/fixtures.json', import.meta.url), 'utf8'));
const results = await runFixtures(fixtures, adapter);

for (const result of results) {
  if (result.status === 'na') {
    // Window Algebra has no save points or staged gestures; those fixtures must stay not-applicable, never a pass.
    test(`shared history: ${result.id} is not applicable`, () => {
      assert.ok(result.missing.length > 0);
    });
    continue;
  }
  test(`shared history: ${result.id}`, () => {
    assert.deepEqual(result.failures, []);
    assert.equal(result.status, 'pass');
  });
}

test('shared history: every applicable fixture passes (runner assertion)', () => {
  const na = results.filter(r => r.status === 'na').map(r => r.id);
  assertFixtures(results, {allowedNa: na});
});

test('shared history: the vendored set is the expected size and records its source', () => {
  assert.equal(results.length, fixtures.fixtures.length);
  assert.match(fixtures._vendoredFrom, /constrain tooling\/history-fixtures at commit [0-9a-f]{40}/);
});
