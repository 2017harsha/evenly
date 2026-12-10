// Tries the bill reader on real photos and shows what it read:
//   npm run try-scan -- photo1.jpg photo2.jpg
// Each photo is one paid call to the AI service set in .env.
import { readFileSync } from 'node:fs';
import { rupees } from '../public/split.js';
import { scanBill } from '../server/ai.js';
import { loadConfig } from '../server/config.js';

const { ai } = loadConfig({ ...process.env, NODE_ENV: 'development' });
const files = process.argv.slice(2);
if (!ai) { console.error('No AI service is set up. Add a key to .env first (see .env.example).'); process.exit(1); }
if (!files.length) { console.error('Add one or more photo files: npm run try-scan -- bill.jpg'); process.exit(1); }

console.log(`Using ${ai.provider} (${ai.model})`);
let matched = 0;
for (const file of files) {
  const started = Date.now();
  try {
    const data = readFileSync(file);
    const draft = await scanBill(ai, { type: data[0] === 0x89 ? 'image/png' : 'image/jpeg', data: data.toString('base64') });
    if (draft.matches) matched += 1;
    console.log(`\n${file} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    for (const l of draft.lines) console.log(`  ${l.sure ? ' ' : '?'} ${l.name.padEnd(36)} ${rupees(l.amount)}`);
    console.log(`    Lines ${rupees(draft.linesTotal)}, printed total ${draft.printedTotal ? rupees(draft.printedTotal) : 'not found'}: ${draft.matches ? 'MATCH' : 'DOES NOT MATCH'}`);
  } catch (err) { console.log(`\n${file}: ${err.message}`); }
}
console.log(`\nTotals matched on ${matched} of ${files.length}.`);
