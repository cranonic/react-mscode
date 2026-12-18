import type { FsLike } from './projectDetector';
import { joinPath } from './projectDetector';

export interface ReactPrettierOptions {
  tabWidth: number;
  useTabs: boolean;
  jsxSingleQuote: boolean;
  singleQuote: boolean;
  semi: boolean;
  trailingComma: 'all' | 'es5' | 'none';
  printWidth: number;
}

export function buildPrettierCliArgs(
  filePath: string,
  opts: Partial<ReactPrettierOptions>,
  projectPrettierConfigExists: boolean,
): string[] {
  const args = ['prettier', '--stdin-filepath', filePath];
  if (!projectPrettierConfigExists) {
    args.push(
      '--tab-width',
      String(opts.tabWidth ?? 2),
      opts.useTabs ? '--use-tabs' : '--no-use-tabs',
      opts.jsxSingleQuote ? '--jsx-single-quote' : '--no-jsx-single-quote',
    );
  } else if (opts.jsxSingleQuote !== undefined) {
    // Still honor react.editing.jsxQuote if explicitly different and no local rc overrides
  }
  return args;
}

const PRETTIER_CONFIG_FILES = [
  '.prettierrc',
  '.prettierrc.json',
  'prettier.config.js',
  'prettier.config.mjs',
  'prettier.config.cjs',
  '.prettierrc.js',
  '.prettierrc.cjs',
  '.prettierrc.yaml',
  '.prettierrc.yml',
];

export async function findPrettierConfigInWorkspace(
  fs: FsLike,
  workspacePath: string | undefined,
): Promise<{ found: boolean; jsonConfig?: Record<string, unknown> }> {
  if (!workspacePath) return { found: false };
  for (const name of PRETTIER_CONFIG_FILES) {
    const full = joinPath(workspacePath, name);
    try {
      if (await fs.exists(full)) {
        if (name === '.prettierrc' || name === '.prettierrc.json') {
          try {
            const raw = await fs.readFile(full);
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            return { found: true, jsonConfig: parsed };
          } catch {
            return { found: true };
          }
        }
        return { found: true };
      }
    } catch {
      /* ignore */
    }
  }
  return { found: false };
}

export function resolvePrettierOptions(
  settings: Record<string, unknown>,
  editorOptions?: { tabSize?: number; insertSpaces?: boolean },
  projectConfig?: Record<string, unknown>,
): ReactPrettierOptions {
  const jsxQuote = settings['react.editing.jsxQuote'] === 'single';
  return {
    tabWidth:
      typeof projectConfig?.tabWidth === 'number'
        ? projectConfig.tabWidth
        : editorOptions?.tabSize ?? 2,
    useTabs:
      typeof projectConfig?.useTabs === 'boolean'
        ? projectConfig.useTabs
        : editorOptions?.insertSpaces === false,
    jsxSingleQuote:
      typeof projectConfig?.jsxSingleQuote === 'boolean'
        ? projectConfig.jsxSingleQuote
        : jsxQuote,
    singleQuote:
      typeof projectConfig?.singleQuote === 'boolean' ? projectConfig.singleQuote : false,
    semi: typeof projectConfig?.semi === 'boolean' ? projectConfig.semi : true,
    trailingComma:
      projectConfig?.trailingComma === 'es5' || projectConfig?.trailingComma === 'none'
        ? projectConfig.trailingComma
        : 'all',
    printWidth:
      typeof projectConfig?.printWidth === 'number' ? projectConfig.printWidth : 80,
  };
}
