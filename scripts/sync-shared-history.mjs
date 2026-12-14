// Re-vendors the shared history fixtures and runner from a constrain checkout.
//   CONSTRAIN_CHECKOUT=~/Projects/@johnhenry/constrain node scripts/sync-shared-history.mjs
// Copies tooling/history-fixtures/{fixtures.json,runner.mjs} into test/shared-history/ with a header naming the source commit.
// The adapter (test/shared-history/adapter.mjs) is owned by this repository and is not overwritten.
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = process.env.CONSTRAIN_CHECKOUT;
if (!root) { console.error('Set CONSTRAIN_CHECKOUT to a constrain checkout'); process.exit(2); }
const sha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
const dirty = execFileSync('git', ['-C', root, 'status', '--porcelain', '--', 'tooling/history-fixtures'], {encoding: 'utf8'}).trim();
if (dirty) console.warn('warning: the constrain checkout has uncommitted changes under tooling/history-fixtures; the recorded commit does not describe them');
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test', 'shared-history');
await mkdir(out, {recursive: true});
const note = `Vendored from johnhenry/constrain tooling/history-fixtures at commit ${sha}. Do not edit; run scripts/sync-shared-history.mjs.`;

const runner = await readFile(path.join(root, 'tooling/history-fixtures/runner.mjs'), 'utf8');
await writeFile(path.join(out, 'runner.mjs'), `// ${note}\n${runner}`);

const fixtures = JSON.parse(await readFile(path.join(root, 'tooling/history-fixtures/fixtures.json'), 'utf8'));
const {_vendoredFrom, ...rest} = fixtures;
await writeFile(path.join(out, 'fixtures.json'), JSON.stringify({_vendoredFrom: note, ...rest}, null, 1) + '\n');
console.log(`vendored ${fixtures.fixtures.length} fixtures from ${sha}`);
