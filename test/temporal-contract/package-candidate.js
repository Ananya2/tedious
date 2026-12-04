const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } = require('node:fs');
const { dirname, isAbsolute, join, relative, resolve, sep } = require('node:path');

assert(process.argv.length === 3 || (process.argv.length === 4 && process.argv[3] === '--existing-toolchain'),
       'Usage: node package-candidate.js <new-output-directory> [--existing-toolchain]');
const existingToolchain = process.argv[3] === '--existing-toolchain';
const root = resolve(__dirname, '..', '..');
const output = resolve(process.argv[2]);
const relativeOutput = relative(root, output);
assert(relativeOutput.startsWith(`..${sep}`) || isAbsolute(relativeOutput), 'Output must be outside the source checkout');
assert(!existsSync(output), 'Output directory must not already exist');
const npmCli = process.env.npm_execpath || (process.platform === 'win32' ?
  join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') :
  realpathSync(execFileSync('which', ['npm'], { encoding: 'utf8' }).trim()));
const digest = (file, algorithm, encoding = 'hex') => createHash(algorithm).update(readFileSync(file)).digest(encoding);
function run(command, args, cwd, capture = false) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
}
function npm(args, cwd, capture = false) {
  return run(process.execPath, [npmCli, ...args], cwd, capture);
}

const commit = run('git', ['rev-parse', 'HEAD'], root, true).trim();
const inputs = ['src', 'package.json', 'package-lock.json', '.npmignore', 'tsconfig.json', 'tsconfig.build-types.json',
                'eslint.config.mjs', 'README.md', 'TEMPORAL_CONTRACT.md', 'test'];
assert.equal(run('git', ['ls-files', '--others', '--exclude-standard', '--', 'src'], root, true).trim(), '', 'Untracked production inputs cannot be omitted');
assert.match(commit, /^[a-f0-9]{40}$/);
mkdirSync(output, { recursive: true });
function snapshot() {
  const index = join(output, 'snapshot.index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  const git = (args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' });
  try {
    git(['read-tree', commit]);
    git(['add', '--', ...inputs]);
    return {
      tree: git(['write-tree']).trim(),
      patch: execFileSync('git', ['diff', '--cached', '--binary', commit, '--'], { cwd: root, env })
    };
  } finally {
    if (existsSync(index)) unlinkSync(index);
  }
}
const captured = snapshot();
const patch = captured.patch;
const hasPatch = patch.length > 0;
const patchSha256 = hasPatch ? createHash('sha256').update(patch).digest('hex') : undefined;
const source = join(output, 'source');
mkdirSync(source);
const archive = join(output, 'source.tar');
run('git', ['archive', '--format=tar', `--output=${archive}`, commit], root);
run('tar', ['-xf', archive, '-C', source], root);
if (hasPatch) {
  const patchPath = join(output, 'source.patch');
  writeFileSync(patchPath, patch);
  run('git', ['apply', patchPath], source);
}
const verificationIndex = join(output, 'verification.index');
try {
  const gitDir = run('git', ['rev-parse', '--absolute-git-dir'], root, true).trim();
  const git = (args) => execFileSync('git', ['--git-dir', gitDir, '--work-tree', source, ...args],
                                     { cwd: source, env: { ...process.env, GIT_INDEX_FILE: verificationIndex }, encoding: 'utf8' });
  git(['read-tree', commit]);
  git(['add', '--all']);
  assert.equal(git(['write-tree']).trim(), captured.tree, 'Applying source.patch must reproduce the captured tree');
} finally {
  if (existsSync(verificationIndex)) unlinkSync(verificationIndex);
}
if (!existsSync(join(source, 'test', 'config.ts'))) {
  console.log('Using the public CI test configuration for archive lint/type checks.');
  cpSync(join(source, 'test', 'config.ci.ts'), join(source, 'test', 'config.ts'));
}
const sourceLockSha256 = digest(join(source, 'package-lock.json'), 'sha256');
if (existingToolchain) {
  console.error('Existing-toolchain candidate: a clean full development install is NOT established.');
}
npm(['ci', ...(existingToolchain ? ['--omit=dev'] : []), '--ignore-scripts', '--no-audit', '--no-fund'], source);
const buildRoot = existingToolchain ? root : source;
const lock = JSON.parse(readFileSync(join(source, 'package-lock.json'), 'utf8'));
const toolchain = Object.fromEntries(['@babel/core', '@babel/cli', '@babel/preset-env', '@babel/preset-typescript', 'typescript', 'mocha', 'eslint'].map((name) =>
  [name, {
    installed: JSON.parse(readFileSync(join(buildRoot, 'node_modules', name, 'package.json'), 'utf8')).version,
    locked: lock.packages[`node_modules/${name}`].version
  }]));
const toolchainMatchesSourceLock = Object.values(toolchain).every(({ installed, locked }) => installed === locked);
if (!existingToolchain) assert(toolchainMatchesSourceLock, 'Clean build tools must match the source lock');
if (!toolchainMatchesSourceLock) console.error('Existing toolchain differs from the source lock; full qualification remains blocked.');
npm(['run', 'lint'], buildRoot);
npm(['test'], buildRoot);
npm(['run', 'build'], buildRoot);
if (existingToolchain) cpSync(join(root, 'lib'), join(source, 'lib'), { recursive: true });

const manifestPath = join(source, 'package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const originalVersion = manifest.version;
manifest.version = `0.0.0-internal.temporal.g${commit.slice(0, 12)}${patchSha256 ? `.p${patchSha256.slice(0, 12)}` : ''}`;
manifest.private = true;
manifest.gitHead = commit;
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
const pack = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', output], source, true))[0];
const artifact = join(output, pack.filename);
assert(pack.files.some((file) => file.path === 'lib/tedious.js'));
assert(pack.files.some((file) => file.path === 'lib/tedious.d.ts'));
assert(pack.files.some((file) => /^LICENSE/.test(file.path)));
assert(!pack.files.some((file) => /^(src|test|node_modules)\//.test(file.path)));

npm(['run', 'build'], buildRoot);
if (existingToolchain) cpSync(join(root, 'lib'), join(source, 'lib'), { recursive: true });
const repeated = join(output, 'repeat');
mkdirSync(repeated);
const second = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', repeated], source, true))[0];
assert.equal(digest(artifact, 'sha512'), digest(join(repeated, second.filename), 'sha512'), 'Repeated build/pack must be byte-identical');
assert.equal(digest(join(source, 'package-lock.json'), 'sha256'), sourceLockSha256);
assert.equal(run('git', ['rev-parse', 'HEAD'], root, true).trim(), commit, 'Source commit changed during qualification');
assert.equal(snapshot().tree, captured.tree, 'Recorded source/validation inputs changed during qualification');
const receipt = {
  task: 51034,
  source: {
    repository: 'https://github.com/Ananya2/tedious', commit, tree: captured.tree, patchSha256,
    patchFile: hasPatch ? 'source.patch' : undefined,
    originalVersion, lockSha256: sourceLockSha256
  },
  harnessSha256: digest(__filename, 'sha256'),
  consumerHarnessSha256: digest(join(root, 'test', 'temporal-contract', 'installed-consumer.js'), 'sha256'),
  declarationsFixtureSha256: digest(join(root, 'test', 'temporal-contract', 'installed-consumer.ts.fixture'), 'sha256'),
  artifact: {
    name: manifest.name, version: manifest.version, filename: pack.filename, bytes: pack.size,
    sha256: digest(artifact, 'sha256'), integrity: `sha512-${digest(artifact, 'sha512', 'base64')}`,
    private: true, files: pack.files
  },
  dependencies: manifest.dependencies,
  installedRuntimeDependencies: JSON.parse(npm(['ls', '--omit=dev', '--all', '--json'], source, true)),
  build: {
    platform: process.platform, arch: process.arch, node: process.version,
    npm: npm(['--version'], source, true).trim(), cleanLockedRuntimeInstall: true,
    cleanLockedDevelopmentInstall: !existingToolchain,
    existingToolchain,
    toolchain, toolchainMatchesSourceLock,
    installScripts: false, explicitBuild: true, lintTypes: true, sourceUnits: true, repeatedBuildIdentical: true
  },
  distribution: 'Local tarball only; no registry, release or CI artifact publication.',
  limitations: [
    'This build receipt is not live SQL or installed-consumer evidence.',
    ...(existingToolchain ? ['Clean full development installation remains blocked; this artifact is an existing-toolchain candidate, not full 51034 qualification.'] : [])
  ]
};
writeFileSync(join(output, 'candidate.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify({ artifact, version: manifest.version, integrity: receipt.artifact.integrity }, null, 2));
