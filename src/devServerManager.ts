import type { PackageManager, ReactProjectInfo } from './types';

export interface DevServerCommandSpec {
  command: string;
  args: string[];
  displayName: string;
}

const ANSI_REGEX = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}

export function extractDevServerUrl(chunk: string): { url: string; port: number } | null {
  const clean = stripAnsi(chunk);
  const localMatch =
    /(?:Local|Network|ready on|listening on|server running at|Metro waiting on)[^h\r\n]*(https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[0-9.]+):(\d{2,5})[^\s]*)/i.exec(
      clean,
    ) || /(https?:\/\/(?:localhost|127\.0\.0\.1):(\d{2,5})\/?)/i.exec(clean);

  if (!localMatch) return null;
  const rawUrl = localMatch[1].replace('0.0.0.0', 'localhost').replace('[::]', 'localhost');
  const port = Number(localMatch[2]);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return null;
  return { url: rawUrl, port };
}

export function isPortInUseError(chunk: string): number | null {
  const clean = stripAnsi(chunk);
  const m =
    /EADDRINUSE[^\d]*(\d{2,5})|Port\s+(\d{2,5})\s+is\s+(?:already\s+)?in\s+use/i.exec(clean);
  if (!m) return null;
  const port = Number(m[1] || m[2]);
  return Number.isFinite(port) ? port : null;
}

function splitCommandString(cmd: string): { command: string; args: string[] } | null {
  const trimmed = cmd.trim();
  if (!trimmed) return null;
  const tokens: string[] = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  if (!tokens.length) return null;
  return { command: tokens[0], args: tokens.slice(1) };
}

function pmRunArgs(pm: PackageManager, scriptName: string, extraArgs: string[] = []): { command: string; args: string[] } {
  if (pm === 'pnpm') {
    return { command: 'pnpm', args: ['run', scriptName, ...extraArgs] };
  }
  if (pm === 'yarn') {
    return { command: 'yarn', args: [scriptName, ...extraArgs] };
  }
  if (pm === 'bun') {
    return { command: 'bun', args: ['run', scriptName, ...extraArgs] };
  }
  return {
    command: 'npm',
    args: extraArgs.length > 0 ? ['run', scriptName, '--', ...extraArgs] : ['run', scriptName],
  };
}

export function resolveDevServerCommand(
  project: ReactProjectInfo | null,
  settings: { customCommand?: string; port?: number; packageManager?: string },
): DevServerCommandSpec {
  const displayName =
    project?.framework === 'next'
      ? 'Next.js Dev'
      : project?.framework === 'vite'
        ? 'Vite Dev'
        : project?.framework === 'expo'
          ? 'Expo Dev'
          : project?.framework === 'cra'
            ? 'React Scripts Dev'
            : 'React Dev Server';

  const custom = settings.customCommand ? splitCommandString(settings.customCommand) : null;
  if (custom) {
    return { ...custom, displayName };
  }

  const pm: PackageManager =
    settings.packageManager === 'npm' ||
    settings.packageManager === 'pnpm' ||
    settings.packageManager === 'yarn' ||
    settings.packageManager === 'bun'
      ? settings.packageManager
      : project?.packageManager || 'npm';

  const scripts = project?.scripts || {};
  const scriptName = scripts.dev
    ? 'dev'
    : scripts.start
      ? 'start'
      : scripts.serve
        ? 'serve'
        : 'dev';

  const extraArgs: string[] = [];
  const port = typeof settings.port === 'number' && settings.port > 0 ? Math.round(settings.port) : 0;
  if (port > 0) {
    if (project?.framework === 'vite') {
      extraArgs.push('--port', String(port));
    } else if (project?.framework === 'next') {
      extraArgs.push('-p', String(port));
    }
  }

  const resolved = pmRunArgs(pm, scriptName, extraArgs);
  return { ...resolved, displayName };
}

export function resolveTestCommand(
  project: ReactProjectInfo | null,
  settings: { customCommand?: string; runner?: string; packageManager?: string },
  target?: { filePath?: string; failedOnly?: boolean },
): { command: string; args: string[]; displayName: string } {
  const custom = settings.customCommand ? splitCommandString(settings.customCommand) : null;
  if (custom) {
    const args = target?.filePath ? [...custom.args, target.filePath] : custom.args;
    return { command: custom.command, args, displayName: 'React Tests' };
  }

  const pm: PackageManager =
    settings.packageManager === 'npm' ||
    settings.packageManager === 'pnpm' ||
    settings.packageManager === 'yarn' ||
    settings.packageManager === 'bun'
      ? settings.packageManager
      : project?.packageManager || 'npm';

  const runner =
    settings.runner === 'vitest' || settings.runner === 'jest'
      ? settings.runner
      : project?.testRunner !== 'none'
        ? project?.testRunner || 'vitest'
        : 'vitest';

  if (runner === 'vitest') {
    const args = ['vitest', 'run'];
    if (target?.filePath) args.push(target.filePath);
    if (target?.failedOnly) args.push('--bail', '1');
    return { command: pm === 'bun' ? 'bunx' : 'npx', args, displayName: 'Vitest' };
  }

  if (runner === 'jest') {
    const args = ['jest'];
    if (target?.filePath) args.push(target.filePath);
    if (target?.failedOnly) args.push('--onlyFailures');
    return { command: pm === 'bun' ? 'bunx' : 'npx', args, displayName: 'Jest' };
  }

  return { ...pmRunArgs(pm, 'test'), displayName: 'React Tests' };
}

export function resolveInstallCommand(
  pm: PackageManager,
  packages: string[],
  isDev: boolean,
): { command: string; args: string[] } {
  if (pm === 'yarn') {
    return { command: 'yarn', args: isDev ? ['add', '-D', ...packages] : ['add', ...packages] };
  }
  if (pm === 'pnpm') {
    return { command: 'pnpm', args: isDev ? ['add', '-D', ...packages] : ['add', ...packages] };
  }
  if (pm === 'bun') {
    return { command: 'bun', args: isDev ? ['add', '-d', ...packages] : ['add', ...packages] };
  }
  return { command: 'npm', args: isDev ? ['install', '-D', ...packages] : ['install', ...packages] };
}
