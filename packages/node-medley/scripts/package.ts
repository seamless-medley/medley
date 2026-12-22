import { PackageJson } from 'type-fest';
import { emptyDir, copy, outputJson, existsSync, exists } from 'fs-extra';
import { stubFalse } from 'lodash';
import { spawnSync } from 'node:child_process';

const platforms = ['win32-x64', 'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'];

/**
 * `pnpm publish` chooses the files of the tarball on its own, and an ignore rule can drop the prebuilds.
 * This lists the files with a dry run and stops when something the package needs is missing, so a broken package never gets published.
 */
function verifyTarball() {
  const { status, stdout, stderr } = spawnSync(
    'pnpm publish ./dist --dry-run --no-git-checks --tag verify --json',
    { encoding: 'utf8', shell: true }
  );

  const json = stdout.slice(stdout.indexOf('{'));
  const files: string[] = status === 0 && json
    ? (JSON.parse(json).files as { path: string }[]).map(f => f.path.split('\\').join('/'))
    : [];

  const missing = [
    'package.json',
    'index.js',
    'index.d.ts',
    ...platforms.filter(p => !files.some(f => f.startsWith(`prebuilds/${p}/`) && f.endsWith('.node'))).map(p => `prebuilds/${p}`)
  ].filter(name => !files.some(f => f === name || f.startsWith(`${name}/`)));

  if (missing.length) {
    console.error('The tarball is missing:', missing);
    console.error('Files found:', files);
    stderr && console.error(stderr);
    process.exit(1);
  }

  console.log(`The tarball has ${files.length} files, including the prebuilds of ${platforms.length} platforms`);
}

async function main() {
  if (!existsSync('out')) {
    console.error('Invoke `pnpm build:js` first');
    process.exit(1);
  };

  const prebuildStatus = await Promise.all(
    platforms
      .map(async p => [p, await exists(`prebuilds/${p}`).catch(stubFalse)] as [string, boolean])
  );

  const missingPrebuilds = prebuildStatus
    .filter(([name, found]) => !found)
    .map(([name]) => name);

  if (missingPrebuilds.length) {
    console.error('Missing prebuilds:', missingPrebuilds);
    process.exit(1);
  }

  await emptyDir('dist');

  const copyTasks = [
    copy('out', 'dist/'),
    copy('src/index.d.ts', 'dist/index.d.ts'),
    copy('prebuilds', 'dist/prebuilds'),
    copy('README.md', 'dist/README.md')
  ];

  await Promise.all(copyTasks);

  const p = require('../package.json') as Required<PackageJson>;

  p.main = 'index.js';
  p.types = 'index.d.ts';

  p.scripts = {};

  // Without this, an ignore rule of the repository (`prebuilds/`) can keep the prebuilds out of the tarball
  p.files = ['index.js', 'index.d.ts', 'prebuilds'];

  delete (p as any).gypfile;
  delete (p as any).devDependencies;
  delete (p as any).ava;

  await outputJson('dist/package.json', p, { spaces: 2 });

  verifyTarball();
}

main();
