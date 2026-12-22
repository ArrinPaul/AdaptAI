// Syntax-checks every tracked or new .js file, so new files cannot be forgotten.
const { execFileSync } = require('node:child_process');
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.js']).toString().split('\n').filter((f) => f && require('node:fs').existsSync(f));
for (const f of files) execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
console.log(`${files.length} files OK`);
