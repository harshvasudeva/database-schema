const fs = require('node:fs');
const path = require('node:path');

function appRoot() {
  if (process.env.APP_ROOT) return path.resolve(process.env.APP_ROOT);

  const exeDir = path.dirname(process.execPath);
  if (fs.existsSync(path.join(exeDir, 'public', 'index.html'))) return exeDir;

  if (fs.existsSync(path.join(process.cwd(), 'public', 'index.html'))) return process.cwd();
  if (fs.existsSync(path.join(__dirname, 'public', 'index.html'))) return __dirname;
  return process.cwd();
}

function publicDir() {
  return path.join(appRoot(), 'public');
}

function dataDir() {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  return path.join(appRoot(), 'data');
}

function ensureDataDir() {
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
  return dir;
}

module.exports = { appRoot, publicDir, dataDir, ensureDataDir };
