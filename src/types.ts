export type ReactFramework = 'vite' | 'next' | 'cra' | 'expo' | 'unknown';
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';
export type TestRunnerKind = 'vitest' | 'jest' | 'none';

export interface ReactProjectInfo {
  isReactProject: boolean;
  workspacePath: string;
  name?: string;
  reactVersion?: string;
  framework: ReactFramework;
  ts: boolean;
  tailwind: boolean;
  testRunner: TestRunnerKind;
  hasEslint: boolean;
  hasPrettier: boolean;
  hasNextAppDir: boolean;
  hasNextPagesDir: boolean;
  packageManager: PackageManager;
  scripts: Record<string, string>;
  detectedAt: number;
}

export type MasterPerformanceMode = 'auto' | 'full' | 'balanced' | 'lowMemory';
export type ConcretePerformanceMode = 'lowMemory' | 'balanced' | 'full';
export type FeatureToggleSetting = 'auto' | 'on' | 'off';
export type EslintRunMode = 'onSave' | 'onType' | 'off';
export type ExecBackendSetting = 'auto' | 'native' | 'proot';

export interface ResolvedModeProfile {
  requestedMode: MasterPerformanceMode;
  effectiveMode: ConcretePerformanceMode;
  outlineParser: 'regex' | 'ast';
  outlineEnabled: boolean;
  prettierMode: 'off' | 'onDemand' | 'enabled';
  eslintEnabled: boolean;
  eslintRun: EslintRunMode;
  tsInlayHints: boolean;
  tsSemanticTokens: boolean;
  classNameCompletion: 'off' | 'static' | 'full';
  refactorsEnabled: boolean;
  devServerPreviewEnabled: boolean;
  testRunnerMode: 'off' | 'onDemand' | 'auto';
  idleStopMinutes: number;
  maxBackgroundProcesses: number;
  cpuThrottled: boolean;
  showModeInStatusBar: boolean;
}

export interface OutlineNode {
  id: string;
  name: string;
  kind: 'component' | 'hook' | 'props' | 'context';
  line: number; // 1-based
  detail?: string;
  children?: OutlineNode[];
}

export interface TsCoordinationPlan {
  updates: Array<{ key: string; value: number | boolean }>;
  skippedUserKeys: string[];
  changed: boolean;
}

export interface ExtensionDisposable {
  dispose: () => void;
}
