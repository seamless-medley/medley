import { writeFile } from 'node:fs/promises';
import { argv } from 'node:process';
import { inc, parse, ReleaseType, SemVer } from 'semver';
import { PackageJson } from 'type-fest';

const types: ReleaseType[] = ['major', 'minor', 'patch'];

const isReleaseType = (s: string): s is ReleaseType => types.includes(s as any);

async function bump(rawType: string = 'patch') {
  const path = require.resolve('../package.json');
  const p = require(path) as Required<PackageJson>;

  const type = isReleaseType(rawType) ? rawType : undefined;

  p.version = type ? inc(p.version, type)! : inc(p.version, 'prerelease', rawType)!;

  type S = SemVer & {
    [K in ReleaseType]: string;
  }

  const v = parse(p.version) as S;

  if (v) {
    const lines = types.map(t => `#define MEDLEY_VERSION_${t.toUpperCase()} ${v[t]}`);

    if (type === undefined) {
      lines.push(`#define MEDLEY_VERSION_PRE_RELEASE "${v.prerelease.join('.')}"`);
    }

    await writeFile(
      './src/version.h',
      lines.join('\n') + '\n'
    );
  }

  await writeFile(path, JSON.stringify(p, null, 2) + '\n');
}

bump(argv[2]);
