import type { PackageManager, ReactFramework, ReactProjectInfo, TestRunnerKind } from './types';

export interface FsLike {
  readFile: (path: string) => Promise<string>;
  exists: (path: string) => Promise<boolean>;
  stat?: (path: string) => Promise<{ isDirectory: boolean } | null>;
}

export function joinPath(base: string, ...parts: string[]): string {
  let out = base.replace(/\/+$/, '') || '';
  for (const part of parts) {
    const clean = String(part || '').replace(/^\/+|\/+$/g, '');
    if (!clean) continue;
    out = out ? `${out}/${clean}` : `/${clean}`;
  }
  return out || '/';
}

export function parsePackageJsonDeps(pkg: Record<string, unknown> | null | undefined): Record<string, string> {
  if (!pkg || typeof pkg !== 'object') return {};
  const deps = (pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}) as Record<string, unknown>;
  const devDeps = (pkg.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}) as Record<string, unknown>;
  const peerDeps = (pkg.peerDependencies && typeof pkg.peerDependencies === 'object' ? pkg.peerDependencies : {}) as Record<string, unknown>;

  const merged: Record<string, string> = {};
  for (const source of [peerDeps, devDeps, deps]) {
    for (const [k, v] of Object.entries(source)) {
      if (typeof v === 'string') merged[k] = v;
    }
  }
  return merged;
}

export function parsePackageJsonScripts(pkg: Record<string, unknown> | null | undefined): Record<string, string> {
  if (!pkg || typeof pkg !== 'object' || !pkg.scripts || typeof pkg.scripts !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(pkg.scripts as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

export function detectFrameworkFromPackage(
  deps: Record<string, string>,
  scripts: Record<string, string>,
  hints?: { hasNextConfig?: boolean; hasViteConfig?: boolean },
): ReactFramework {
  if (deps.next || hints?.hasNextConfig || Object.values(scripts).some((s) => /\bnext\b/i.test(s))) {
    return 'next';
  }
  if (deps.expo || deps['react-native']) {
    return 'expo';
  }
  if (deps['react-scripts'] || Object.values(scripts).some((s) => /\breact-scripts\b/i.test(s))) {
    return 'cra';
  }
  if (
    deps.vite ||
    deps['@vitejs/plugin-react'] ||
    deps['@vitejs/plugin-react-swc'] ||
    hints?.hasViteConfig ||
    Object.values(scripts).some((s) => /\bvite\b/i.test(s))
  ) {
    return 'vite';
  }
  return 'unknown';
}

export function detectTestRunnerFromDeps(
  deps: Record<string, string>,
  scripts: Record<string, string>,
  preferredSetting: string = 'auto',
): TestRunnerKind {
  if (preferredSetting === 'vitest') return 'vitest';
  if (preferredSetting === 'jest') return 'jest';
  if (deps.vitest || Object.values(scripts).some((s) => /\bvitest\b/i.test(s))) return 'vitest';
  if (deps.jest || deps['@jest/globals'] || deps['react-scripts'] || Object.values(scripts).some((s) => /\bjest\b/i.test(s))) {
    return 'jest';
  }
  return 'none';
}

export function detectPackageManagerFromHints(
  flags: { hasPnpmLock?: boolean; hasYarnLock?: boolean; hasBunLock?: boolean; hasNpmLock?: boolean },
  packageManagerField?: string,
  preferredSetting: string = 'auto',
): PackageManager {
  if (preferredSetting === 'npm' || preferredSetting === 'pnpm' || preferredSetting === 'yarn' || preferredSetting === 'bun') {
    return preferredSetting;
  }
  if (typeof packageManagerField === 'string') {
    if (packageManagerField.startsWith('pnpm@')) return 'pnpm';
    if (packageManagerField.startsWith('yarn@')) return 'yarn';
    if (packageManagerField.startsWith('bun@')) return 'bun';
    if (packageManagerField.startsWith('npm@')) return 'npm';
  }
  if (flags.hasPnpmLock) return 'pnpm';
  if (flags.hasYarnLock) return 'yarn';
  if (flags.hasBunLock) return 'bun';
  return 'npm';
}

export function analyzePackageJsonObject(
  workspacePath: string,
  pkg: Record<string, unknown> | null,
  hints: {
    hasTsConfig?: boolean;
    hasNextConfig?: boolean;
    hasViteConfig?: boolean;
    hasNextAppDir?: boolean;
    hasNextPagesDir?: boolean;
    hasTailwindConfig?: boolean;
    hasPnpmLock?: boolean;
    hasYarnLock?: boolean;
    hasBunLock?: boolean;
    hasNpmLock?: boolean;
    preferredPackageManager?: string;
    preferredTestRunner?: string;
  } = {},
): ReactProjectInfo {
  const deps = parsePackageJsonDeps(pkg);
  const scripts = parsePackageJsonScripts(pkg);

  const hasReact = Boolean(
    deps.react ||
      deps['react-dom'] ||
      deps['react-native'] ||
      deps.next ||
      deps.expo,
  );

  const framework = detectFrameworkFromPackage(deps, scripts, {
    hasNextConfig: hints.hasNextConfig,
    hasViteConfig: hints.hasViteConfig,
  });

  const ts = Boolean(
    hints.hasTsConfig ||
      deps.typescript ||
      deps['@types/react'] ||
      deps['@types/react-dom'],
  );

  const tailwind = Boolean(
    hints.hasTailwindConfig ||
      deps.tailwindcss ||
      deps['@tailwindcss/vite'] ||
      deps['@tailwindcss/postcss'],
  );

  const testRunner = detectTestRunnerFromDeps(deps, scripts, hints.preferredTestRunner);
  const packageManager = detectPackageManagerFromHints(
    hints,
    typeof pkg?.packageManager === 'string' ? pkg.packageManager : undefined,
    hints.preferredPackageManager,
  );

  return {
    isReactProject: hasReact,
    workspacePath,
    name: typeof pkg?.name === 'string' ? pkg.name : undefined,
    reactVersion: deps.react || deps['react-native'] || undefined,
    framework,
    ts,
    tailwind,
    testRunner,
    hasEslint: Boolean(deps.eslint || deps['eslint-plugin-react-hooks'] || deps['eslint-config-next']),
    hasPrettier: Boolean(deps.prettier),
    hasNextAppDir: Boolean(hints.hasNextAppDir),
    hasNextPagesDir: Boolean(hints.hasNextPagesDir),
    packageManager,
    scripts,
    detectedAt: Date.now(),
  };
}

export class ProjectDetector {
  private cache = new Map<string, ReactProjectInfo>();

  clearCache(workspacePath?: string): void {
    if (workspacePath) {
      this.cache.delete(workspacePath);
    } else {
      this.cache.clear();
    }
  }

  getCached(workspacePath: string): ReactProjectInfo | undefined {
    return this.cache.get(workspacePath);
  }

  async detect(
    fs: FsLike,
    workspacePath: string | undefined,
    options: { force?: boolean; preferredPackageManager?: string; preferredTestRunner?: string } = {},
  ): Promise<ReactProjectInfo | null> {
    if (!workspacePath) return null;
    const normalizedRoot = workspacePath.replace(/\/+$/, '') || '/';
    if (!options.force) {
      const cached = this.cache.get(normalizedRoot);
      if (cached) return cached;
    }

    let pkg: Record<string, unknown> | null = null;
    try {
      const pkgPath = joinPath(normalizedRoot, 'package.json');
      if (await fs.exists(pkgPath)) {
        const raw = await fs.readFile(pkgPath);
        pkg = JSON.parse(raw) as Record<string, unknown>;
      }
    } catch {
      pkg = null;
    }

    const existsSafe = async (rel: string): Promise<boolean> => {
      try {
        return await fs.exists(joinPath(normalizedRoot, rel));
      } catch {
        return false;
      }
    };

    const [
      hasTsConfig,
      hasNextJsConfig,
      hasNextMjsConfig,
      hasNextTsConfig,
      hasViteJsConfig,
      hasViteTsConfig,
      hasViteMtsConfig,
      hasTailwindJs,
      hasTailwindTs,
      hasPnpmLock,
      hasYarnLock,
      hasBunLock,
      hasBunLockText,
      hasNpmLock,
      hasAppDir,
      hasSrcAppDir,
      hasPagesDir,
      hasSrcPagesDir,
    ] = await Promise.all([
      existsSafe('tsconfig.json'),
      existsSafe('next.config.js'),
      existsSafe('next.config.mjs'),
      existsSafe('next.config.ts'),
      existsSafe('vite.config.js'),
      existsSafe('vite.config.ts'),
      existsSafe('vite.config.mts'),
      existsSafe('tailwind.config.js'),
      existsSafe('tailwind.config.ts'),
      existsSafe('pnpm-lock.yaml'),
      existsSafe('yarn.lock'),
      existsSafe('bun.lockb'),
      existsSafe('bun.lock'),
      existsSafe('package-lock.json'),
      existsSafe('app'),
      existsSafe('src/app'),
      existsSafe('pages'),
      existsSafe('src/pages'),
    ]);

    const info = analyzePackageJsonObject(normalizedRoot, pkg, {
      hasTsConfig,
      hasNextConfig: hasNextJsConfig || hasNextMjsConfig || hasNextTsConfig,
      hasViteConfig: hasViteJsConfig || hasViteTsConfig || hasViteMtsConfig,
      hasNextAppDir: hasAppDir || hasSrcAppDir,
      hasNextPagesDir: hasPagesDir || hasSrcPagesDir,
      hasTailwindConfig: hasTailwindJs || hasTailwindTs,
      hasPnpmLock,
      hasYarnLock,
      hasBunLock: hasBunLock || hasBunLockText,
      hasNpmLock,
      preferredPackageManager: options.preferredPackageManager,
      preferredTestRunner: options.preferredTestRunner,
    });

    this.cache.set(normalizedRoot, info);
    return info;
  }
}
