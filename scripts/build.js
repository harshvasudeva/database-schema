const { mkdirSync, cpSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

const root = join(__dirname, '..');
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const outfile = join(dist, 'db-explorer');
const built = spawnSync('bun', ['build', '--compile', join(root, 'server.js'), '--outfile', outfile], {
  stdio: 'inherit',
  cwd: root,
});
if (built.status !== 0) process.exit(built.status || 1);

cpSync(join(root, 'public'), join(dist, 'public'), { recursive: true });
console.log('\nBuilt standalone app:');
console.log(`  ${outfile}`);
console.log('  Run from dist/ so public/ and data/ sit beside the binary:');
console.log('    cd dist && ./db-explorer');
console.log('  Optional: APP_PORT=3000 APP_BIND=0.0.0.0 DATA_DIR=./data\n');
