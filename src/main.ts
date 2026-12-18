import mscode, { commands, languages, processes, system, tasks, window as win, workspace } from '@mscode/api';
import type {
  ExtensionDisposable,
  OutlineNode,
  ReactProjectInfo,
  ResolvedModeProfile,
} from './types';
import { joinPath, ProjectDetector } from './projectDetector';
import {
  applyResourcePressureTransition,
  buildTsCoordinationPlan,
  createAdaptiveModeState,
  pickInitialAutoMode,
  resolveModeProfile,
  type AdaptiveModeState,
} from './performanceMode';
import {
  generateComponentFiles,
  generateContextFiles,
  generateHookFiles,
  generatePageFiles,
  validateComponentName,
  validateContextName,
  validateHookName,
  validatePageName,
  type ComponentStyle,
  type CssModuleKind,
  type ExportStyle,
  type PropsStyle,
  type ReactImportMode,
} from './templates';
import { parseReactOutline } from './outlineParser';
import {
  isEslintMissingMessage,
  parseEslintJsonToMarkers,
  readStreamToString,
  runLiteRulesOfHooksCheck,
  type DiagnosticMarkerData,
  type HookRuleSeveritySetting,
} from './eslintRunner';
import {
  buildPrettierCliArgs,
  findPrettierConfigInWorkspace,
  resolvePrettierOptions,
} from './prettierFormatter';
import {
  extractDevServerUrl,
  isPortInUseError,
  resolveDevServerCommand,
  resolveInstallCommand,
  resolveTestCommand,
} from './devServerManager';

export {
  ProjectDetector,
  resolveModeProfile,
  buildTsCoordinationPlan,
  pickInitialAutoMode,
  applyResourcePressureTransition,
  parseReactOutline,
  parseEslintJsonToMarkers,
  runLiteRulesOfHooksCheck,
  validateComponentName,
  validateHookName,
  validateContextName,
  validatePageName,
  generateComponentFiles,
  generateHookFiles,
  generateContextFiles,
  generatePageFiles,
  extractDevServerUrl,
  resolveDevServerCommand,
  resolveTestCommand,
};

interface OutputChannelLike {
  appendLine(line: string): void;
  show?(): void;
  clear?(): void;
  dispose?(): void;
}

interface ManagedProcessLike {
  id: string;
  pid: number;
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  stdin: { write(data: string | Uint8Array): Promise<void>; end(): void };
  onExit: (cb: (ev: { code: number | null; signal: string | null; reason: string }) => void) => ExtensionDisposable;
  onRestartRequested?: (cb: () => void) => ExtensionDisposable;
  declarePort?: (port: number) => void;
  kill: (force?: boolean) => Promise<boolean>;
}

const REACT_LANGS = new Set(['typescriptreact', 'javascriptreact']);
const ESLINT_SUPPORTED_LANGS = new Set([
  'typescriptreact',
  'javascriptreact',
  'typescript',
  'javascript',
]);

const SETTING_KEYS = [
  'react.performance.mode',
  'react.performance.autoDowngrade',
  'react.performance.autoUpgrade',
  'react.performance.idleStopMinutes',
  'react.performance.maxBackgroundProcesses',
  'react.performance.showModeInStatusBar',
  'react.features.eslint',
  'react.eslint.run',
  'react.eslint.useProjectConfig',
  'react.features.format',
  'react.format.provider',
  'react.features.devServerPreview',
  'react.features.classNameCompletion',
  'react.features.refactors',
  'react.features.outline',
  'react.features.testRunner',
  'react.features.devtools',
  'react.typescript.inlayHints',
  'react.typescript.semanticTokens',
  'react.editing.autoCloseTag',
  'react.editing.autoQuoteAttributes',
  'react.editing.emmetInJsx',
  'react.editing.jsxQuote',
  'react.editing.renameTagPair',
  'react.component.style',
  'react.component.exportStyle',
  'react.component.propsStyle',
  'react.component.createFolder',
  'react.component.cssModule',
  'react.component.withTest',
  'react.component.memo',
  'react.hooks.fileSuffix',
  'react.imports.reactImport',
  'react.imports.fileExtensionInImport',
  'react.devServer.command',
  'react.devServer.port',
  'react.devServer.autoStart',
  'react.devServer.openPreview',
  'react.devServer.stopOnWorkspaceClose',
  'react.packageManager',
  'react.execBackend',
  'react.test.runner',
  'react.test.runOnSave',
  'react.test.command',
  'react.watch.exclude',
  'react.hooks.rulesOfHooks',
  'react.hooks.exhaustiveDeps',
  'react.trace.level',
  'react.telemetry.perfMarks',
  'react.tailwind.enable',
  'react.tailwind.classAttributes',
  'react.tailwind.functions',
] as const;

let activeDeactivateFn: (() => void) | null = null;

function readAllReactSettings(): Record<string, unknown> {
  const cfg = workspace.getConfiguration?.();
  const snapshot: Record<string, unknown> = {};
  if (!cfg?.get) return snapshot;
  for (const key of SETTING_KEYS) {
    const val = cfg.get(key);
    if (val !== undefined) snapshot[key] = val;
  }
  return snapshot;
}

function resolveProcessEnvironment(settings: Record<string, unknown>): 'native' | 'alpine' {
  const configured = settings['react.execBackend'];
  if (configured === 'native') return 'native';
  if (configured === 'proot') return 'alpine';
  const backend = (mscode as any)?.terminalSwitch?.getDefaultBackend?.();
  return backend === 'native' ? 'native' : 'alpine';
}

function dirname(filePath: string): string {
  const clean = filePath.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx > 0 ? clean.slice(0, idx) : '/';
}

function basename(filePath: string): string {
  const clean = filePath.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function isTsOrTsxPath(filePath: string): boolean {
  return /\.(tsx?|mts|cts)$/i.test(filePath);
}

function isReactSourceLang(langId: string | undefined, filePath: string): boolean {
  if (langId && ESLINT_SUPPORTED_LANGS.has(langId)) return true;
  return /\.(tsx?|jsx?|mjs|cjs)$/i.test(filePath);
}

function formatModeLabel(mode: string): string {
  if (mode === 'lowMemory') return 'Low-Mem';
  if (mode === 'full') return 'Full';
  return 'Balanced';
}

function formatFrameworkLabel(fw: ReactProjectInfo['framework']): string {
  if (fw === 'vite') return 'Vite';
  if (fw === 'next') return 'Next';
  if (fw === 'cra') return 'CRA';
  if (fw === 'expo') return 'Expo';
  return 'React';
}

export function activate(context: { subscriptions: ExtensionDisposable[]; extensionId?: string }): void {
  const output: OutputChannelLike = win.createOutputChannel?.('React') ?? {
    appendLine: () => {},
  };
  if (output.dispose) context.subscriptions.push(output as ExtensionDisposable);

  const trace = (level: 'info' | 'debug', msg: string) => {
    const cfgLevel = workspace.getConfiguration?.()?.get?.('react.trace.level', 'off') || 'off';
    if (cfgLevel === 'off' && level === 'debug') return;
    if (cfgLevel === 'off' && level === 'info') return;
    output.appendLine(`[${level.toUpperCase()}] ${msg}`);
  };

  const logAlways = (msg: string) => {
    output.appendLine(msg);
  };

  const perfMark = (label: string, startMs?: number) => {
    const enabled = workspace.getConfiguration?.()?.get?.('react.telemetry.perfMarks', false) === true;
    if (!enabled) return;
    const elapsed = startMs !== undefined ? ` (${Math.max(0, Date.now() - startMs)}ms)` : '';
    output.appendLine(`[PERF] ${label}${elapsed}`);
  };

  const detector = new ProjectDetector();
  const fsApi = mscode.fs;

  let currentProject: ReactProjectInfo | null = null;
  let deviceTotalRamMB: number | undefined;
  let storedLastAutoMode: 'lowMemory' | 'balanced' | 'full' | undefined;
  try {
    const rawSaved = (globalThis as any)?.localStorage?.getItem?.('mscode.react.lastAutoMode');
    if (rawSaved === 'lowMemory' || rawSaved === 'balanced' || rawSaved === 'full') {
      storedLastAutoMode = rawSaved;
    }
  } catch {
    /* ignore storage unavailability */
  }
  const persistLastAutoMode = (mode: 'lowMemory' | 'balanced' | 'full') => {
    try {
      (globalThis as any)?.localStorage?.setItem?.('mscode.react.lastAutoMode', mode);
    } catch {
      /* ignore storage unavailability */
    }
  };
  let adaptiveState: AdaptiveModeState = createAdaptiveModeState(storedLastAutoMode || 'balanced');
  let currentProfile: ResolvedModeProfile = resolveModeProfile(readAllReactSettings());
  let managedTsSettings: Record<string, number | boolean> = {};
  let tsRestartPrompted = false;
  let eslintMissingPrompted = false;
  let prettierMissingPrompted = false;
  let disposed = false;

  // Managed process state
  let devServerProc: ManagedProcessLike | null = null;
  let devServerUrl: string | null = null;
  let devServerStopping = false;
  const activeToolProcs = new Set<ManagedProcessLike>();
  let activeTestProc: ManagedProcessLike | null = null;
  let lastTestTarget: { filePath?: string } | null = null;
  let onTypeTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let outlineViewHandle: ExtensionDisposable | null = null;
  let formatterHandle: ExtensionDisposable | null = null;
  let outlineNodesCache: OutlineNode[] = [];
  let outlineFilePath = '';

  const diagnosticCollection = languages?.createDiagnosticCollection?.('react-eslint');
  if (diagnosticCollection) context.subscriptions.push(diagnosticCollection);

  const reactWhen =
    "activeTabType == 'code' && (editorLangId == 'typescriptreact' || editorLangId == 'javascriptreact')";

  const statusItem = win.statusBar?.registerItem?.({
    id: 'react-status',
    alignment: 'right',
    priority: 54,
    icon: 'code',
    label: 'React',
    tooltip: 'React Project & Performance Controls',
    when: reactWhen,
    hidden: true,
    command: 'react.statusActions',
  });
  if (statusItem) context.subscriptions.push(statusItem);

  const updateStatusBar = () => {
    if (!statusItem?.update || disposed) return;
    const isDormant = Boolean(currentProject && !currentProject.isReactProject);
    if (isDormant || !currentProfile.showModeInStatusBar) {
      statusItem.update({ hidden: true });
      return;
    }

    const fw = currentProject
      ? currentProject.framework === 'unknown'
        ? 'React'
        : `React · ${formatFrameworkLabel(currentProject.framework)}`
      : 'React';
    const langTag = currentProject ? (currentProject.ts ? 'TS' : 'JS') : 'JSX';
    const modeTag = formatModeLabel(currentProfile.effectiveMode);
    const devTag = devServerUrl ? ' · Dev ●' : '';
    const autoTag = adaptiveState.lastAutoMode && currentProfile.requestedMode === 'auto' ? ` (auto: ${adaptiveState.lastAutoMode})` : '';

    statusItem.update({
      hidden: false,
      icon: devServerProc ? 'broadcast' : 'code',
      label: `${fw} · ${langTag} · ${modeTag}${devTag}`,
      tooltip: `React Extension (${currentProfile.effectiveMode}${autoTag})${devServerUrl ? ` | Dev: ${devServerUrl}` : ''}`,
    });
  };

  const killToolAndTestProcesses = async (reason: string) => {
    const kills: Array<Promise<unknown>> = [];
    for (const proc of Array.from(activeToolProcs)) {
      kills.push(
        proc.kill(false).catch(() => false),
      );
    }
    activeToolProcs.clear();
    if (activeTestProc) {
      const tp = activeTestProc;
      activeTestProc = null;
      kills.push(tp.kill(false).catch(() => false));
    }
    if (kills.length > 0) {
      trace('info', `Stopped background React processes (${reason}).`);
      await Promise.all(kills);
    }
  };

  const resetIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    const mins = currentProfile.idleStopMinutes;
    if (!mins || mins <= 0 || disposed) return;
    idleTimer = setTimeout(() => {
      void killToolAndTestProcesses(`idle > ${mins}m`);
      outlineNodesCache = [];
    }, mins * 60_000);
  };

  const totalOwnedActiveCount = (): number => {
    let count = activeToolProcs.size + (devServerProc ? 1 : 0) + (activeTestProc ? 1 : 0);
    try {
      const listed = processes?.list?.({ ownOnly: true }) || [];
      const activeListed = listed.filter(
        (p: { status?: string }) =>
          p.status === 'running' || p.status === 'starting' || p.status === 'unresponsive',
      ).length;
      count = Math.max(count, activeListed);
    } catch {
      /* ignore in lightweight test harnesses */
    }
    return count;
  };

  const canSpawnBackgroundProcess = (kind: 'tool' | 'test' | 'dev'): boolean => {
    const active = totalOwnedActiveCount();
    const limit = currentProfile.maxBackgroundProcesses;
    if (active >= 8) return false;
    if (kind === 'dev') return active < Math.max(limit, 2);
    return active < limit;
  };

  const coordinateTsServer = async () => {
    if (!currentProject?.isReactProject) return;
    const rootCfg = workspace.getConfiguration?.();
    if (!rootCfg?.inspect || !rootCfg?.update) return;

    const plan = buildTsCoordinationPlan(
      currentProfile.effectiveMode,
      currentProfile.tsInlayHints,
      (key) => rootCfg.inspect!(key),
      managedTsSettings,
    );
    if (!plan.changed) return;

    for (const item of plan.updates) {
      try {
        await rootCfg.update(item.key, item.value, 'workspace');
        managedTsSettings[item.key] = item.value;
      } catch (err) {
        trace('debug', `Could not write ${item.key}: ${String(err)}`);
      }
    }

    trace(
      'info',
      `Coordinated TS server workspace settings for ${currentProfile.effectiveMode}: ${plan.updates.map((u) => `${u.key}=${u.value}`).join(', ')}`,
    );

    if (!tsRestartPrompted && commands?.hasCommand?.('typescript.restartTsServer')) {
      tsRestartPrompted = true;
      win.showInformationMessage?.(
        `React (${formatModeLabel(currentProfile.effectiveMode)}) updated TS Server settings. Restart TS Server to apply?`,
        {
          label: 'Restart TS Server',
          onClick: () => {
            void commands.executeCommand('typescript.restartTsServer');
          },
        },
        { label: 'Later', onClick: () => {} },
      );
    }
  };

  const syncOutlineRegistration = () => {
    const isDormant = Boolean(currentProject && !currentProject.isReactProject);
    const shouldEnable = !isDormant && currentProfile.outlineEnabled;

    if (!shouldEnable) {
      if (outlineViewHandle) {
        outlineViewHandle.dispose();
        outlineViewHandle = null;
      }
      outlineNodesCache = [];
      return;
    }

    if (!outlineViewHandle && typeof win.createTreeView === 'function') {
      outlineViewHandle = win.createTreeView('react-component-outline', {
        title: 'React Outline',
        treeDataProvider: {
          getChildren: async (element?: { id: string }) => {
            const active = win.activeTextEditor;
            const docPath = active?.document?.fsPath || active?.document?.fileName || '';
            const langId = active?.document?.languageId || '';
            if (!active || (!REACT_LANGS.has(langId) && !/\.(tsx|jsx)$/i.test(docPath))) {
              return [];
            }

            if (!element) {
              const text = active.document.getText();
              outlineFilePath = docPath;
              outlineNodesCache = parseReactOutline(text, currentProfile.outlineParser);
              return outlineNodesCache.map((node) => ({
                id: node.id,
                label: node.name,
                description: `Ln ${node.line}${node.detail ? ` · ${node.detail}` : ''}`,
                icon:
                  node.kind === 'component'
                    ? 'symbol-class'
                    : node.kind === 'hook'
                      ? 'symbol-function'
                      : node.kind === 'context'
                        ? 'symbol-namespace'
                        : 'symbol-interface',
                collapsibleState:
                  node.children && node.children.length > 0 ? 'collapsed' : 'none',
                tooltip: `${node.name} (line ${node.line})`,
                contextValue: String(node.line),
              }));
            }

            const parent = outlineNodesCache.find((n) => n.id === element.id);
            if (!parent?.children?.length) return [];
            return parent.children.map((child) => ({
              id: child.id,
              label: child.name,
              description: child.detail || `Ln ${child.line}`,
              icon: child.kind === 'props' ? 'symbol-property' : 'symbol-function',
              collapsibleState: 'none',
              tooltip: `${child.name} (line ${child.line})`,
              contextValue: String(child.line),
            }));
          },
          onItemClick: (item: { contextValue?: string; label?: string }) => {
            const lineNum = Number(item.contextValue);
            const active = win.activeTextEditor;
            if (!active || !Number.isFinite(lineNum) || lineNum < 1) return;
            if (outlineFilePath && active.document.fsPath !== outlineFilePath) return;
            const zeroLine = lineNum - 1;
            active.reveal?.(
              { start: { line: zeroLine, character: 0 }, end: { line: zeroLine, character: 0 } },
              'inCenter',
            );
            const rawEd = (active as any)._rawMonacoEditor;
            if (rawEd?.setPosition) {
              rawEd.setPosition({ lineNumber: lineNum, column: 1 });
              rawEd.focus?.();
            }
          },
        },
      });
    }
  };

  const formatWithProjectPrettier = async (
    filePath: string,
    text: string,
    editorOptions: { tabSize?: number; insertSpaces?: boolean },
  ): Promise<string | null> => {
    const startMs = Date.now();
    const rootDir = currentProject?.workspacePath || workspace.workspacePath || dirname(filePath);
    const settings = readAllReactSettings();
    const cfgInfo = await findPrettierConfigInWorkspace(fsApi, rootDir);
    const prettierOpts = resolvePrettierOptions(settings, editorOptions, cfgInfo.jsonConfig);
    const cliArgs = buildPrettierCliArgs(filePath, prettierOpts, cfgInfo.found);
    const envMode = resolveProcessEnvironment(settings);
    const pm = currentProject?.packageManager || 'npm';
    const cmd = pm === 'bun' ? 'bunx' : 'npx';

    if (!canSpawnBackgroundProcess('tool')) {
      win.showWarningMessage?.(
        `Prettier skipped: max background processes (${currentProfile.maxBackgroundProcesses}) reached.`,
      );
      return null;
    }

    resetIdleTimer();
    let proc: ManagedProcessLike | null = null;
    try {
      const spawned: ManagedProcessLike = await processes.spawnManaged(cmd, cliArgs, {
        name: 'React Prettier',
        category: 'TOOL',
        environment: envMode,
        cwd: rootDir,
        restart: 'no',
      } as any);
      proc = spawned;
      activeToolProcs.add(spawned);

      const exitPromise = new Promise<number | null>((resolve) => {
        const sub = spawned.onExit((ev) => {
          sub.dispose();
          resolve(ev.code);
        });
      });

      await spawned.stdin.write(text);
      spawned.stdin.end();

      const [stdoutText, exitCode] = await Promise.all([
        readStreamToString(spawned.stdout),
        exitPromise,
      ]);

      perfMark(`Prettier format ${basename(filePath)}`, startMs);

      if (exitCode === 0 && stdoutText.length > 0) {
        return stdoutText;
      }

      if (/prettier.*not found|cannot find module ['"]prettier['"]/i.test(stdoutText)) {
        if (!prettierMissingPrompted) {
          prettierMissingPrompted = true;
          win.showInformationMessage?.(
            'Prettier was not found in this workspace. Install Prettier to format JSX/TSX?',
            {
              label: 'Install Prettier',
              onClick: () => {
                void runInstallPackages(['prettier'], true);
              },
            },
            { label: 'Dismiss', onClick: () => {} },
          );
        }
      } else if (stdoutText.trim()) {
        logAlways(`[Prettier] ${stdoutText.trim()}`);
      }
      return null;
    } catch (err) {
      trace('debug', `Prettier spawn error: ${String(err)}`);
      return null;
    } finally {
      if (proc) activeToolProcs.delete(proc);
    }
  };

  const syncFormatterRegistration = () => {
    const isDormant = Boolean(currentProject && !currentProject.isReactProject);
    const shouldRegister = !isDormant && currentProfile.prettierMode !== 'off';

    if (!shouldRegister) {
      if (formatterHandle) {
        formatterHandle.dispose();
        formatterHandle = null;
      }
      return;
    }

    if (!formatterHandle && languages?.registerDocumentFormattingEditProvider) {
      formatterHandle = languages.registerDocumentFormattingEditProvider(
        ['typescriptreact', 'javascriptreact'],
        {
          id: 'mscode.react.prettier',
          displayName: 'React Prettier',
          provideDocumentFormattingEdits: async (model: any, options: any) => {
            if (currentProfile.prettierMode === 'off') return [];
            // Defer when a standalone Prettier extension is already installed & active
            const installedExts =
              typeof mscode.extensions?.all === 'function' ? mscode.extensions.all() : [];
            const prettierExt = installedExts.find(
              (ext: any) =>
                typeof ext?.id === 'string' &&
                ext.id.startsWith('esbenp.prettier') &&
                ext.isActive,
            );
            if (prettierExt) {
              return [];
            }

            const rawUri = model?.uri;
            const filePath =
              typeof rawUri === 'string'
                ? rawUri.replace(/^file:\/\//i, '')
                : rawUri?.fsPath || rawUri?.path || 'component.tsx';
            const text = typeof model?.getValue === 'function' ? model.getValue() : '';
            if (!text) return [];

            const formatted = await formatWithProjectPrettier(filePath, text, {
              tabSize: options?.tabSize,
              insertSpaces: options?.insertSpaces,
            });
            if (!formatted || formatted === text) return [];

            const lineCount =
              typeof model?.getLineCount === 'function'
                ? model.getLineCount()
                : text.split('\n').length;
            const lastLineMaxCol =
              typeof model?.getLineMaxColumn === 'function'
                ? model.getLineMaxColumn(lineCount)
                : (text.split('\n').pop()?.length ?? 0) + 1;

            return [
              {
                range: {
                  startLineNumber: 1,
                  startColumn: 1,
                  endLineNumber: lineCount,
                  endColumn: lastLineMaxCol,
                },
                text: formatted,
              },
            ];
          },
        },
      );
    }
  };

  const lintSingleFile = async (
    filePath: string,
    text: string,
    manual = false,
  ): Promise<void> => {
    if (!diagnosticCollection || !filePath) return;
    if (!manual && currentProject && !currentProject.isReactProject) return;

    const settings = readAllReactSettings();
    const rulesOfHooks = (settings['react.hooks.rulesOfHooks'] || 'warn') as HookRuleSeveritySetting;
    const exhaustiveDeps = (settings['react.hooks.exhaustiveDeps'] || 'warn') as HookRuleSeveritySetting;

    if (!manual && (!currentProfile.eslintEnabled || currentProfile.eslintRun === 'off')) {
      const liteMarkers = runLiteRulesOfHooksCheck(text, rulesOfHooks);
      diagnosticCollection.set(filePath, liteMarkers as any);
      return;
    }

    if (!canSpawnBackgroundProcess('tool')) {
      trace('info', 'Skipping ESLint: max background process limit reached.');
      const liteMarkers = runLiteRulesOfHooksCheck(text, rulesOfHooks);
      diagnosticCollection.set(filePath, liteMarkers as any);
      return;
    }

    const startMs = Date.now();
    const rootDir = currentProject?.workspacePath || workspace.workspacePath || dirname(filePath);
    const useProjectConfig = settings['react.eslint.useProjectConfig'] !== false;
    const pm = currentProject?.packageManager || 'npm';
    const cmd = pm === 'bun' ? 'bunx' : 'npx';
    const args = ['eslint', '--format', 'json', '--stdin', '--stdin-filename', filePath];
    if (!useProjectConfig) args.push('--no-eslintrc');

    resetIdleTimer();
    let proc: ManagedProcessLike | null = null;
    try {
      const spawned: ManagedProcessLike = await processes.spawnManaged(cmd, args, {
        name: 'React ESLint',
        category: 'TOOL',
        environment: resolveProcessEnvironment(settings),
        cwd: rootDir,
        restart: 'no',
      } as any);
      proc = spawned;
      activeToolProcs.add(spawned);

      const exitPromise = new Promise<number | null>((resolve) => {
        const sub = spawned.onExit((ev) => {
          sub.dispose();
          resolve(ev.code);
        });
      });

      await spawned.stdin.write(text);
      spawned.stdin.end();

      const [stdoutText] = await Promise.all([
        readStreamToString(spawned.stdout),
        exitPromise,
      ]);

      perfMark(`ESLint ${basename(filePath)}`, startMs);

      if (isEslintMissingMessage(stdoutText)) {
        const liteMarkers = runLiteRulesOfHooksCheck(text, rulesOfHooks);
        diagnosticCollection.set(filePath, liteMarkers as any);
        if (!eslintMissingPrompted) {
          eslintMissingPrompted = true;
          win.showInformationMessage?.(
            'ESLint is not installed in this project. Install eslint and eslint-plugin-react-hooks?',
            {
              label: 'Install ESLint',
              onClick: () => {
                void runInstallPackages(['eslint', 'eslint-plugin-react-hooks'], true);
              },
            },
            { label: 'Use Lite Check Only', onClick: () => {} },
          );
        }
        return;
      }

      const markers: DiagnosticMarkerData[] = parseEslintJsonToMarkers(stdoutText, {
        rulesOfHooks,
        exhaustiveDeps,
      });
      diagnosticCollection.set(filePath, markers as any);
    } catch (err) {
      trace('debug', `ESLint error: ${String(err)}`);
      const liteMarkers = runLiteRulesOfHooksCheck(text, rulesOfHooks);
      diagnosticCollection.set(filePath, liteMarkers as any);
    } finally {
      if (proc) activeToolProcs.delete(proc);
    }
  };

  const applyMode = async (reason: string) => {
    if (disposed) return;
    const settings = readAllReactSettings();
    const prevProfile = currentProfile;

    currentProfile = resolveModeProfile(settings, {
      autoResolvedMode: adaptiveState.currentAutoMode,
      deviceTotalRamMB,
      cpuHighPaused: adaptiveState.cpuHighPaused,
    });

    if (prevProfile.effectiveMode !== currentProfile.effectiveMode) {
      trace('info', `Mode changed ${prevProfile.effectiveMode} -> ${currentProfile.effectiveMode} (${reason})`);
      if (currentProfile.effectiveMode === 'lowMemory') {
        await killToolAndTestProcesses('mode downgraded to lowMemory');
        if (devServerProc) {
          win.showWarningMessage?.(
            'Low Memory mode active while dev server is running. Stop the dev server manually if RAM remains tight.',
          );
        }
      }
    }

    if (!currentProfile.eslintEnabled && diagnosticCollection) {
      diagnosticCollection.clear();
    }

    updateStatusBar();
    syncOutlineRegistration();
    syncFormatterRegistration();
    await coordinateTsServer();
  };

  const runInstallPackages = async (packagesList: string[], isDev: boolean) => {
    const rootDir = currentProject?.workspacePath || workspace.workspacePath;
    if (!rootDir) {
      win.showWarningMessage?.('Open a React workspace folder before installing packages.');
      return;
    }
    const pm = currentProject?.packageManager || 'npm';
    const spec = resolveInstallCommand(pm, packagesList, isDev);
    const cmdLine = `${spec.command} ${spec.args.join(' ')}`;
    const backend = resolveProcessEnvironment(readAllReactSettings()) === 'native' ? 'native' : 'proot';

    output.show?.();
    logAlways(`[Install] Running: ${cmdLine}`);
    const taskHandle = tasks.execute(
      cmdLine,
      (chunk: string) => output.appendLine(chunk),
      {
        cwd: rootDir,
        execType: backend,
        reason: `Install React dependencies (${packagesList.join(', ')})`,
        groupKey: 'react.install',
      },
    );
    const res = await taskHandle.result;
    if (res?.exitCode === 0) {
      detector.clearCache(rootDir);
      await refreshProjectDetection(true);
      win.toast?.success?.(`Installed ${packagesList.join(', ')}`);
    } else {
      win.showErrorMessage?.(`Install command failed (exit ${res?.exitCode ?? 'unknown'}). See React output.`);
    }
  };

  const openDevPreviewUrl = async (url: string) => {
    if (!url || !win.browser?.open) return;
    await win.browser.open({ url, title: `${formatFrameworkLabel(currentProject?.framework || 'unknown')} Preview` });
  };

  const startDevServer = async () => {
    if (!currentProfile.devServerPreviewEnabled) {
      win.showInformationMessage?.('Dev Server & Preview is disabled in React settings (`react.features.devServerPreview`).');
      return;
    }
    if (devServerProc) {
      if (devServerUrl) {
        await openDevPreviewUrl(devServerUrl);
      } else {
        win.showInformationMessage?.('React dev server is already running.');
      }
      return;
    }

    const rootDir = currentProject?.workspacePath || workspace.workspacePath;
    if (!rootDir) {
      win.showWarningMessage?.('Open a React project folder first.');
      return;
    }

    if (!canSpawnBackgroundProcess('dev')) {
      win.showWarningMessage?.(
        `Cannot start dev server: active React process limit (${currentProfile.maxBackgroundProcesses}) reached.`,
      );
      return;
    }

    const settings = readAllReactSettings();
    const spec = resolveDevServerCommand(currentProject, {
      customCommand: String(settings['react.devServer.command'] || ''),
      port: Number(settings['react.devServer.port'] || 0),
      packageManager: String(settings['react.packageManager'] || 'auto'),
    });

    output.show?.();
    logAlways(`[DevServer] Starting ${spec.displayName}: ${spec.command} ${spec.args.join(' ')}`);

    let openedPreview = false;
    try {
      const proc: ManagedProcessLike = await processes.spawnManaged(spec.command, spec.args, {
        name: spec.displayName,
        category: 'DEV_SERVER',
        environment: resolveProcessEnvironment(settings),
        cwd: rootDir,
        ports: Number(settings['react.devServer.port']) > 0 ? [Number(settings['react.devServer.port'])] : undefined,
        restart: 'owner',
      } as any);

      devServerProc = proc;
      devServerStopping = false;
      updateStatusBar();

      proc.onRestartRequested?.(() => {
        void (async () => {
          await stopDevServer(true);
          await startDevServer();
        })();
      });

      proc.onExit((ev) => {
        if (devServerProc?.id === proc.id) {
          devServerProc = null;
          devServerUrl = null;
          updateStatusBar();
        }
        logAlways(`[DevServer] Exited (code=${ev.code ?? 'null'}, reason=${ev.reason}).`);
      });

      void (async () => {
        const reader = proc.stdout.getReader();
        const decoder = new TextDecoder();
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value) continue;
            const textChunk = decoder.decode(value, { stream: true });
            output.appendLine(textChunk.replace(/\r?\n$/, ''));

            const conflictPort = isPortInUseError(textChunk);
            if (conflictPort) {
              win.showWarningMessage?.(
                `Port ${conflictPort} is already in use. Stop the existing server or change "react.devServer.port".`,
              );
            }

            const found = extractDevServerUrl(textChunk);
            if (found) {
              devServerUrl = found.url;
              proc.declarePort?.(found.port);
              updateStatusBar();
              if (!openedPreview) {
                openedPreview = true;
                const openMode = String(readAllReactSettings()['react.devServer.openPreview'] || 'ask');
                if (openMode === 'always') {
                  void openDevPreviewUrl(found.url);
                } else if (openMode === 'ask') {
                  win.showInformationMessage?.(
                    `${spec.displayName} ready at ${found.url}`,
                    {
                      label: 'Open Preview',
                      onClick: () => {
                        void openDevPreviewUrl(found.url);
                      },
                    },
                    { label: 'Dismiss', onClick: () => {} },
                  );
                }
              }
            }
          }
        } catch {
          /* stream closed */
        } finally {
          try {
            reader.releaseLock();
          } catch {
            /* ignore */
          }
        }
      })();
    } catch (err: any) {
      if (!devServerStopping) {
        win.showErrorMessage?.(`Failed to start dev server: ${String(err?.message || err)}`);
      }
      devServerProc = null;
      devServerUrl = null;
      updateStatusBar();
    }
  };

  const stopDevServer = async (silent = false) => {
    if (!devServerProc) {
      if (!silent) win.showInformationMessage?.('No React dev server is currently running.');
      return;
    }
    devServerStopping = true;
    const proc = devServerProc;
    devServerProc = null;
    devServerUrl = null;
    await proc.kill(false).catch(() => false);
    updateStatusBar();
    if (!silent) win.toast?.info?.('React dev server stopped.');
  };

  const runTestsCommand = async (target?: { filePath?: string; failedOnly?: boolean }) => {
    if (currentProfile.testRunnerMode === 'off') {
      win.showWarningMessage?.(
        'Test runner is disabled in Low Memory mode (or `react.features.testRunner` is off). Switch to Balanced/Full to run tests.',
      );
      return;
    }
    const rootDir = currentProject?.workspacePath || workspace.workspacePath;
    if (!rootDir) {
      win.showWarningMessage?.('Open a React workspace folder to run tests.');
      return;
    }
    if (activeTestProc) {
      win.showInformationMessage?.('A React test run is already in progress.');
      return;
    }
    if (!canSpawnBackgroundProcess('test')) {
      win.showWarningMessage?.(
        `Max background processes (${currentProfile.maxBackgroundProcesses}) reached.`,
      );
      return;
    }

    const settings = readAllReactSettings();
    const spec = resolveTestCommand(
      currentProject,
      {
        customCommand: String(settings['react.test.command'] || ''),
        runner: String(settings['react.test.runner'] || 'auto'),
        packageManager: String(settings['react.packageManager'] || 'auto'),
      },
      target,
    );
    lastTestTarget = target?.filePath ? { filePath: target.filePath } : null;

    output.show?.();
    logAlways(`[Test] Running ${spec.displayName}: ${spec.command} ${spec.args.join(' ')}`);
    resetIdleTimer();

    try {
      const proc: ManagedProcessLike = await processes.spawnManaged(spec.command, spec.args, {
        name: spec.displayName,
        category: 'BUILD_TASK',
        environment: resolveProcessEnvironment(settings),
        cwd: rootDir,
        restart: 'no',
      } as any);
      activeTestProc = proc;

      const exitPromise = new Promise<number | null>((resolve) => {
        const sub = proc.onExit((ev: { code: number | null }) => {
          sub.dispose();
          if (activeTestProc?.id === proc.id) activeTestProc = null;
          resolve(ev.code);
        });
      });

      const outText = await readStreamToString(proc.stdout);
      if (outText.trim()) output.appendLine(outText.trimEnd());
      const code = await exitPromise;

      if (code === 0) {
        win.toast?.success?.(`${spec.displayName} passed.`);
      } else {
        win.showWarningMessage?.(`${spec.displayName} failed (exit ${code ?? 'unknown'}). Check React output.`);
      }
    } catch (err: any) {
      activeTestProc = null;
      win.showErrorMessage?.(`Failed to run tests: ${String(err?.message || err)}`);
    }
  };

  const resolveCreationDirectory = async (explicitPath?: unknown): Promise<string | null> => {
    const rootDir = currentProject?.workspacePath || workspace.workspacePath;
    if (typeof explicitPath === 'string' && explicitPath.trim()) {
      const clean = explicitPath.replace(/^file:\/\//i, '');
      const stat = await fsApi.stat?.(clean).catch(() => null);
      if (stat?.isDirectory) return clean;
      return dirname(clean);
    }

    const activePath = win.activeTextEditor?.document?.fsPath;
    if (activePath && !activePath.startsWith('untitled:')) {
      return dirname(activePath);
    }

    if (rootDir) {
      const hasSrc = await fsApi.exists(joinPath(rootDir, 'src')).catch(() => false);
      return hasSrc ? joinPath(rootDir, 'src') : rootDir;
    }
    return null;
  };

  const writeGeneratedFilesSafely = async (
    baseDir: string,
    files: Array<{ relativePath: string; content: string }>,
  ) => {
    const resolvedPaths = files.map((f) => ({
      ...f,
      absPath: joinPath(baseDir, f.relativePath),
    }));

    for (const file of resolvedPaths) {
      if (await fsApi.exists(file.absPath).catch(() => false)) {
        win.showErrorMessage?.(`File already exists: ${file.absPath}. Aborted without overwriting.`);
        return;
      }
    }

    for (const file of resolvedPaths) {
      await fsApi.writeFile(file.absPath, file.content);
    }

    const primary = resolvedPaths[0];
    if (primary && win.tab?.openTab) {
      win.tab.openTab({
        id: primary.absPath,
        title: basename(primary.absPath),
        type: 'code',
        filePath: primary.absPath,
      });
    }
    win.toast?.success?.(`Created ${resolvedPaths.map((f) => f.relativePath).join(', ')}`);
  };

  const refreshProjectDetection = async (force = false) => {
    const wsPath = workspace.workspacePath;
    const settings = readAllReactSettings();
    const detected = await detector.detect(fsApi, wsPath, {
      force,
      preferredPackageManager: String(settings['react.packageManager'] || 'auto'),
      preferredTestRunner: String(settings['react.test.runner'] || 'auto'),
    });
    currentProject = detected;

    if (detected && !detected.isReactProject) {
      trace('info', 'No React dependency in package.json; extension entering dormant state.');
    } else if (detected?.isReactProject) {
      trace(
        'info',
        `Detected ${detected.framework} React (${detected.ts ? 'TS' : 'JS'}, PM: ${detected.packageManager}, Tests: ${detected.testRunner})`,
      );
    }
    await applyMode('project-detect');
  };

  // Register Commands (P0 + P1)
  const register = (id: string, fn: (...args: any[]) => any) => {
    if (commands?.registerCommand) {
      context.subscriptions.push(commands.registerCommand(id, fn));
    }
  };

  register('react.newComponent', async (targetDirArg?: unknown) => {
    const baseDir = await resolveCreationDirectory(targetDirArg);
    if (!baseDir) {
      win.showWarningMessage?.('Open a folder or file before creating a React component.');
      return;
    }
    const rawName = await win.showInputBox?.({ placeHolder: 'Component Name (PascalCase, e.g. UserCard)' });
    if (!rawName) return;
    const check = validateComponentName(rawName);
    if (!check.valid) {
      win.showErrorMessage?.(check.error || 'Invalid component name.');
      return;
    }
    const settings = readAllReactSettings();
    const isTs = currentProject ? currentProject.ts : isTsOrTsxPath(win.activeTextEditor?.document?.fsPath || '.tsx');
    const files = generateComponentFiles({
      name: check.normalized,
      ts: isTs,
      style: (settings['react.component.style'] || 'function') as ComponentStyle,
      exportStyle: (settings['react.component.exportStyle'] || 'named') as ExportStyle,
      propsStyle: (settings['react.component.propsStyle'] || 'interface') as PropsStyle,
      createFolder: settings['react.component.createFolder'] === true,
      cssModule: (settings['react.component.cssModule'] || 'none') as CssModuleKind,
      withTest: settings['react.component.withTest'] === true,
      memo: settings['react.component.memo'] === true,
      reactImport: (settings['react.imports.reactImport'] || 'auto') as ReactImportMode,
      fileExtensionInImport: settings['react.imports.fileExtensionInImport'] === true,
    });
    await writeGeneratedFilesSafely(baseDir, files);
  });

  register('react.newHook', async (targetDirArg?: unknown) => {
    const baseDir = await resolveCreationDirectory(targetDirArg);
    if (!baseDir) {
      win.showWarningMessage?.('Open a folder or file before creating a React hook.');
      return;
    }
    const rawName = await win.showInputBox?.({ placeHolder: 'Hook Name (e.g. useDebounce)' });
    if (!rawName) return;
    const check = validateHookName(rawName);
    if (!check.valid) {
      win.showErrorMessage?.(check.error || 'Invalid hook name.');
      return;
    }
    const settings = readAllReactSettings();
    const suffixSetting = settings['react.hooks.fileSuffix'];
    const isTs = currentProject ? currentProject.ts : suffixSetting !== 'js';
    const files = generateHookFiles({
      name: check.normalized,
      ts: isTs,
      withTest: settings['react.component.withTest'] === true,
    });
    await writeGeneratedFilesSafely(baseDir, files);
  });

  register('react.newContext', async (targetDirArg?: unknown) => {
    const baseDir = await resolveCreationDirectory(targetDirArg);
    if (!baseDir) {
      win.showWarningMessage?.('Open a folder or file before creating a React context.');
      return;
    }
    const rawName = await win.showInputBox?.({ placeHolder: 'Context Name (e.g. Auth or Theme)' });
    if (!rawName) return;
    const check = validateContextName(rawName);
    if (!check.valid) {
      win.showErrorMessage?.(check.error || 'Invalid context name.');
      return;
    }
    const settings = readAllReactSettings();
    const isTs = currentProject ? currentProject.ts : true;
    const files = generateContextFiles({
      name: check.normalized,
      ts: isTs,
      reactImport: (settings['react.imports.reactImport'] || 'auto') as ReactImportMode,
    });
    await writeGeneratedFilesSafely(baseDir, files);
  });

  register('react.newPage', async (targetDirArg?: unknown) => {
    const baseDir = await resolveCreationDirectory(targetDirArg);
    if (!baseDir) {
      win.showWarningMessage?.('Open a folder or file before creating a React page.');
      return;
    }
    const rawName = await win.showInputBox?.({ placeHolder: 'Page or route name (e.g. Dashboard or settings)' });
    if (!rawName) return;
    const check = validatePageName(rawName);
    if (!check.valid) {
      win.showErrorMessage?.(check.error || 'Invalid page name.');
      return;
    }
    const settings = readAllReactSettings();
    const isTs = currentProject ? currentProject.ts : true;
    const files = generatePageFiles({
      name: check.normalized,
      ts: isTs,
      framework: currentProject?.framework || 'unknown',
      hasNextAppDir: currentProject?.hasNextAppDir,
      reactImport: (settings['react.imports.reactImport'] || 'auto') as ReactImportMode,
    });
    await writeGeneratedFilesSafely(baseDir, files);
  });

  register('react.runDev', () => startDevServer());
  register('react.stopDev', () => stopDevServer(false));
  register('react.openPreview', async () => {
    if (!devServerUrl) {
      win.showInformationMessage?.('Dev server is not ready yet. Start the dev server first.');
      return;
    }
    await openDevPreviewUrl(devServerUrl);
  });

  register('react.runTests', () => runTestsCommand());
  register('react.runTestFile', () => {
    const fsPath = win.activeTextEditor?.document?.fsPath;
    if (!fsPath) {
      win.showWarningMessage?.('Open a file to run tests.');
      return;
    }
    return runTestsCommand({ filePath: fsPath });
  });
  register('react.rerunFailed', () =>
    runTestsCommand({ ...(lastTestTarget || {}), failedOnly: true }),
  );

  register('react.install', async () => {
    const rawPkgs = await win.showInputBox?.({
      placeHolder: 'npm packages to install (space-separated, e.g. lucide-react zustand)',
    });
    if (!rawPkgs?.trim()) return;
    const packagesList = rawPkgs.trim().split(/\s+/).filter(Boolean);
    const kind = await win.showQuickPick?.(
      [
        { label: 'Dependency', description: 'Add to dependencies' },
        { label: 'Dev Dependency', description: 'Add to devDependencies (-D)' },
      ],
      { placeHolder: `Install ${packagesList.join(', ')} as...` },
    );
    if (!kind) return;
    await runInstallPackages(packagesList, kind.label.startsWith('Dev'));
  });

  register('react.eslintFile', async () => {
    const active = win.activeTextEditor;
    if (!active) {
      win.showWarningMessage?.('Open a JS/TS/JSX/TSX file to lint.');
      return;
    }
    await lintSingleFile(active.document.fsPath, active.document.getText(), true);
  });

  register('react.setPerformanceMode', async () => {
    const pick = await win.showQuickPick?.(
      [
        { label: 'auto', description: 'Adaptive (device RAM + live pressure)' },
        { label: 'lowMemory', description: 'Low Memory (384 MB TS cap, regex outline, manual ESLint)' },
        { label: 'balanced', description: 'Balanced (768 MB TS cap, AST outline, ESLint on save)' },
        { label: 'full', description: 'Full (1024 MB TS cap, ESLint on type, full TS hints)' },
      ],
      { placeHolder: `Select React Performance Mode (current: ${currentProfile.effectiveMode})` },
    );
    if (!pick?.label) return;
    await workspace.getConfiguration?.()?.update?.('react.performance.mode', pick.label, 'workspace');
    if (pick.label === 'lowMemory' || pick.label === 'balanced' || pick.label === 'full') {
      adaptiveState = { ...adaptiveState, userCap: pick.label };
    }
    await applyMode('user-quickpick');
  });

  register('react.restartServices', async () => {
    detector.clearCache();
    await killToolAndTestProcesses('restartServices');
    tsRestartPrompted = false;
    await refreshProjectDetection(true);
    win.toast?.info?.('React services restarted.');
  });

  register('react.clearCache', async () => {
    detector.clearCache();
    outlineNodesCache = [];
    diagnosticCollection?.clear?.();
    tsRestartPrompted = false;
    eslintMissingPrompted = false;
    prettierMissingPrompted = false;
    win.toast?.info?.('React cache and diagnostics cleared.');
  });

  register('react.openOutput', () => {
    output.show?.();
  });

  register('react.refreshOutline', () => {
    syncOutlineRegistration();
  });

  register('react.statusActions', async () => {
    const items = [
      {
        label: `Performance Mode: ${formatModeLabel(currentProfile.effectiveMode)}`,
        description: `Setting: ${currentProfile.requestedMode}${adaptiveState.lastAutoMode ? ` · Last auto: ${adaptiveState.lastAutoMode}` : ''}`,
        action: 'react.setPerformanceMode',
      },
      {
        label: devServerProc ? 'Stop Dev Server' : 'Start Dev Server',
        description: devServerUrl || formatFrameworkLabel(currentProject?.framework || 'unknown'),
        action: devServerProc ? 'react.stopDev' : 'react.runDev',
      },
      ...(devServerUrl
        ? [{ label: 'Open Dev Preview', description: devServerUrl, action: 'react.openPreview' }]
        : []),
      { label: 'New Component...', description: 'Generate React component files', action: 'react.newComponent' },
      { label: 'New Hook...', description: 'Generate useXxx custom hook', action: 'react.newHook' },
      { label: 'Lint Current File (ESLint)', description: 'Run single-file ESLint check', action: 'react.eslintFile' },
      { label: 'Run Tests', description: currentProject?.testRunner || 'vitest/jest', action: 'react.runTests' },
      { label: 'Open React Output', description: 'View logs and diagnostics', action: 'react.openOutput' },
      { label: 'Restart React Services', description: 'Re-detect project and reset tools', action: 'react.restartServices' },
    ];
    const picked = (await win.showQuickPick?.(items, {
      placeHolder: 'React Project & Performance Controls',
    })) as { action?: string } | undefined;
    if (picked?.action) {
      await commands.executeCommand(picked.action);
    }
  });

  // Workspace, Save, Pressure, Editor & Configuration listeners
  if (workspace.onDidChangeConfiguration) {
    context.subscriptions.push(
      workspace.onDidChangeConfiguration(() => {
        void applyMode('configuration-changed');
      }),
    );
  }

  if (workspace.onDidChangeWorkspace) {
    context.subscriptions.push(
      workspace.onDidChangeWorkspace(() => {
        const stopOnClose =
          readAllReactSettings()['react.devServer.stopOnWorkspaceClose'] !== false;
        if (stopOnClose && devServerProc) {
          void stopDevServer(true);
        }
        detector.clearCache();
        void refreshProjectDetection(true);
      }),
    );
  }

  if (workspace.onDidSaveTextDocument) {
    context.subscriptions.push(
      workspace.onDidSaveTextDocument((ev: { filePath?: string; document?: { filePath?: string } }) => {
        const savedPath = ev?.document?.filePath || ev?.filePath || '';
        if (!savedPath) return;

        if (basename(savedPath) === 'package.json') {
          detector.clearCache();
          void refreshProjectDetection(true);
          return;
        }

        if (currentProject && !currentProject.isReactProject) return;

        const active = win.activeTextEditor;
        if (
          active &&
          (active.document.fsPath === savedPath || active.document.fileName === savedPath) &&
          isReactSourceLang(active.document.languageId, savedPath)
        ) {
          if (currentProfile.eslintRun === 'onSave' || currentProfile.eslintRun === 'onType') {
            void lintSingleFile(savedPath, active.document.getText(), false);
          }
          if (
            readAllReactSettings()['react.test.runOnSave'] === true &&
            /\.(test|spec)\.(tsx?|jsx?)$/i.test(savedPath)
          ) {
            void runTestsCommand({ filePath: savedPath });
          }
        }
      }),
    );
  }

  // On-type ESLint listener (Full mode only, debounced 600ms, active React file)
  if (win.onDidChangeActiveTextEditor) {
    let modelChangeSub: ExtensionDisposable | null = null;
    const attachModelListener = (editor: any) => {
      if (modelChangeSub) {
        modelChangeSub.dispose();
        modelChangeSub = null;
      }
      if (onTypeTimer) {
        clearTimeout(onTypeTimer);
        onTypeTimer = null;
      }
      updateStatusBar();
      const rawEd = editor?._rawMonacoEditor;
      const model = rawEd?.getModel?.();
      if (!model?.onDidChangeContent) return;
      modelChangeSub = model.onDidChangeContent(() => {
        if (currentProject && !currentProject.isReactProject) return;
        if (currentProfile.eslintRun !== 'onType') return;
        const fp = editor?.document?.fsPath || '';
        if (!isReactSourceLang(editor?.document?.languageId, fp)) return;
        if (onTypeTimer) clearTimeout(onTypeTimer);
        onTypeTimer = setTimeout(() => {
          void lintSingleFile(fp, model.getValue(), false);
        }, 600);
      });
    };

    context.subscriptions.push(
      win.onDidChangeActiveTextEditor((ed: any) => attachModelListener(ed)),
    );
    if (win.activeTextEditor) {
      attachModelListener(win.activeTextEditor);
    }
    context.subscriptions.push({
      dispose: () => {
        modelChangeSub?.dispose();
      },
    });
  }

  if (system?.onResourcePressure) {
    context.subscriptions.push(
      system.onResourcePressure((ev: any) => {
        const settings = readAllReactSettings();
        const prevState = adaptiveState;
        const transition = applyResourcePressureTransition(adaptiveState, ev, {
          requestedMode: currentProfile.requestedMode,
          autoDowngrade: settings['react.performance.autoDowngrade'] !== false,
          autoUpgrade: settings['react.performance.autoUpgrade'] === true,
        });
        adaptiveState = transition.nextState;
        if (adaptiveState.lastAutoMode) {
          persistLastAutoMode(adaptiveState.lastAutoMode);
        }

        if (transition.changed) {
          if (transition.action === 'downgraded' && transition.toMode) {
            win.toast?.warning?.(
              `Low memory — switched React to ${formatModeLabel(transition.toMode)} mode`,
              {
                duration: 6000,
                action: {
                  label: 'Undo',
                  onClick: () => {
                    adaptiveState = {
                      ...adaptiveState,
                      currentAutoMode: transition.fromMode,
                      lastAutoMode: transition.fromMode,
                    };
                    void applyMode('user-undo-downgrade');
                  },
                },
              },
            );
          } else if (transition.action === 'upgraded' && transition.toMode) {
            trace('info', `Memory recovered (>=120s stable); auto-upgraded to ${transition.toMode}.`);
          } else if (transition.action === 'cpu-throttled') {
            trace('info', 'High CPU detected: paused ESLint onType & TS inlay hints.');
          } else if (prevState.cpuHighPaused && !adaptiveState.cpuHighPaused) {
            trace('info', 'CPU recovered: restored ESLint & TS inlay hint settings.');
          }
          void applyMode(`pressure:${ev.reason}`);
        }
      }),
    );
  }

  // Initial resource sample + project detection (async, non-blocking, zero process spawn)
  const bootInit = async () => {
    try {
      if (system?.getResources) {
        const snap = await system.getResources();
        deviceTotalRamMB = snap?.deviceTotalRamMB;
        const picked = pickInitialAutoMode(deviceTotalRamMB);
        adaptiveState = {
          ...adaptiveState,
          currentAutoMode: picked,
          lastAutoMode: picked,
          userCap: picked,
        };
        persistLastAutoMode(picked);
        trace('info', `Initial auto performance mode: ${picked} (RAM=${deviceTotalRamMB ?? 'unknown'} MB)`);
      }
    } catch {
      /* fallback defaults */
    }
    if (!disposed) {
      await refreshProjectDetection(false);
    }
  };

  void bootInit();

  const cleanup = () => {
    disposed = true;
    if (onTypeTimer) {
      clearTimeout(onTypeTimer);
      onTypeTimer = null;
    }
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    outlineViewHandle?.dispose();
    outlineViewHandle = null;
    formatterHandle?.dispose();
    formatterHandle = null;
    void stopDevServer(true);
    void killToolAndTestProcesses('deactivate');
  };

  activeDeactivateFn = cleanup;
  context.subscriptions.push({ dispose: cleanup });
}

export function deactivate(): void {
  activeDeactivateFn?.();
  activeDeactivateFn = null;
}
