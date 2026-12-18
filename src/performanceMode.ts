import type {
  ConcretePerformanceMode,
  EslintRunMode,
  MasterPerformanceMode,
  ResolvedModeProfile,
  TsCoordinationPlan,
} from './types';

export interface ResourcePressureInput {
  tier: 'LOW' | 'BALANCED' | 'HIGH';
  previousTier: 'LOW' | 'BALANCED' | 'HIGH';
  reason: 'trim-memory' | 'low-available-ram' | 'recovered' | 'cpu-high';
  trimLevel?: number;
}

export interface ConfigurationInspectLike {
  globalValue?: unknown;
  workspaceValue?: unknown;
  globalLanguageValue?: unknown;
  workspaceLanguageValue?: unknown;
}

export const AUTO_RECOVERY_HYSTERESIS_MS = 120_000;

export function pickInitialAutoMode(deviceTotalRamMB: number | undefined): ConcretePerformanceMode {
  const ram = typeof deviceTotalRamMB === 'number' && Number.isFinite(deviceTotalRamMB) ? deviceTotalRamMB : 0;
  // Spec §5.3: <=4096 lowMemory, >4096 balanced; never auto-pick full on first run
  if (ram > 0 && ram <= 4096) {
    return 'lowMemory';
  }
  return 'balanced';
}

export function stepDownMode(mode: ConcretePerformanceMode): ConcretePerformanceMode {
  if (mode === 'full') return 'balanced';
  return 'lowMemory';
}

export function stepUpMode(
  mode: ConcretePerformanceMode,
  cap: ConcretePerformanceMode = 'balanced',
): ConcretePerformanceMode {
  const rank: Record<ConcretePerformanceMode, number> = {
    lowMemory: 0,
    balanced: 1,
    full: 2,
  };
  const next: ConcretePerformanceMode =
    mode === 'lowMemory' ? 'balanced' : mode === 'balanced' ? 'full' : 'full';
  return rank[next] > rank[cap] ? cap : next;
}

export interface AdaptiveModeState {
  currentAutoMode: ConcretePerformanceMode | null;
  lastAutoMode: ConcretePerformanceMode | null;
  userCap: ConcretePerformanceMode;
  lastPressureDropAt: number;
  lastUpgradeAt: number;
  cpuHighPaused: boolean;
}

export function createAdaptiveModeState(initialCap: ConcretePerformanceMode = 'balanced'): AdaptiveModeState {
  return {
    currentAutoMode: null,
    lastAutoMode: null,
    userCap: initialCap,
    lastPressureDropAt: 0,
    lastUpgradeAt: 0,
    cpuHighPaused: false,
  };
}

export interface PressureTransitionResult {
  nextState: AdaptiveModeState;
  changed: boolean;
  action: 'none' | 'downgraded' | 'upgraded' | 'cpu-throttled' | 'recovered-cpu';
  fromMode: ConcretePerformanceMode | null;
  toMode: ConcretePerformanceMode | null;
}

/**
 * Pure state machine implementing Spec §5.3 Auto mode + hysteresis.
 */
export function applyResourcePressureTransition(
  state: AdaptiveModeState,
  event: ResourcePressureInput,
  options: {
    requestedMode: MasterPerformanceMode;
    autoDowngrade: boolean;
    autoUpgrade: boolean;
    now?: number;
  },
): PressureTransitionResult {
  const now = options.now ?? Date.now();
  const baseMode: ConcretePerformanceMode =
    options.requestedMode === 'auto'
      ? state.currentAutoMode ?? 'balanced'
      : options.requestedMode;

  if (event.reason === 'cpu-high') {
    if (state.cpuHighPaused) {
      return {
        nextState: state,
        changed: false,
        action: 'none',
        fromMode: baseMode,
        toMode: baseMode,
      };
    }
    return {
      nextState: { ...state, cpuHighPaused: true },
      changed: true,
      action: 'cpu-throttled',
      fromMode: baseMode,
      toMode: baseMode,
    };
  }

  if (
    event.reason === 'trim-memory' ||
    event.reason === 'low-available-ram' ||
    event.tier === 'LOW'
  ) {
    if (options.requestedMode !== 'auto' || !options.autoDowngrade) {
      return {
        nextState: state,
        changed: false,
        action: 'none',
        fromMode: baseMode,
        toMode: baseMode,
      };
    }
    const downgraded = stepDownMode(baseMode);
    if (downgraded === baseMode && state.currentAutoMode === downgraded) {
      return {
        nextState: { ...state, lastPressureDropAt: now },
        changed: false,
        action: 'none',
        fromMode: baseMode,
        toMode: downgraded,
      };
    }
    return {
      nextState: {
        ...state,
        currentAutoMode: downgraded,
        lastAutoMode: downgraded,
        lastPressureDropAt: now,
        cpuHighPaused: false,
      },
      changed: true,
      action: 'downgraded',
      fromMode: baseMode,
      toMode: downgraded,
    };
  }

  if (event.reason === 'recovered') {
    const recoveredCpu = state.cpuHighPaused;
    let workingState: AdaptiveModeState = recoveredCpu
      ? { ...state, cpuHighPaused: false }
      : state;

    if (options.requestedMode !== 'auto' || !options.autoUpgrade) {
      return {
        nextState: workingState,
        changed: recoveredCpu,
        action: recoveredCpu ? 'recovered-cpu' : 'none',
        fromMode: baseMode,
        toMode: baseMode,
      };
    }

    const sinceDrop = now - state.lastPressureDropAt;
    const sinceUpgrade = now - state.lastUpgradeAt;
    if (sinceDrop < AUTO_RECOVERY_HYSTERESIS_MS || sinceUpgrade < AUTO_RECOVERY_HYSTERESIS_MS) {
      return {
        nextState: workingState,
        changed: recoveredCpu,
        action: recoveredCpu ? 'recovered-cpu' : 'none',
        fromMode: baseMode,
        toMode: baseMode,
      };
    }

    const upgraded = stepUpMode(baseMode, state.userCap);
    if (upgraded === baseMode) {
      return {
        nextState: workingState,
        changed: recoveredCpu,
        action: recoveredCpu ? 'recovered-cpu' : 'none',
        fromMode: baseMode,
        toMode: baseMode,
      };
    }

    workingState = {
      ...workingState,
      currentAutoMode: upgraded,
      lastAutoMode: upgraded,
      lastUpgradeAt: now,
    };
    return {
      nextState: workingState,
      changed: true,
      action: 'upgraded',
      fromMode: baseMode,
      toMode: upgraded,
    };
  }

  return {
    nextState: state,
    changed: false,
    action: 'none',
    fromMode: baseMode,
    toMode: baseMode,
  };
}

function getSetting<T>(settings: Record<string, unknown>, key: string, fallback: T): T {
  const val = settings[key];
  return (val !== undefined ? val : fallback) as T;
}

export function resolveModeProfile(
  settings: Record<string, unknown>,
  options: {
    autoResolvedMode?: ConcretePerformanceMode | null;
    deviceTotalRamMB?: number;
    cpuHighPaused?: boolean;
  } = {},
): ResolvedModeProfile {
  const rawMode = getSetting<string>(settings, 'react.performance.mode', 'auto');
  const requestedMode: MasterPerformanceMode =
    rawMode === 'lowMemory' || rawMode === 'balanced' || rawMode === 'full' || rawMode === 'auto'
      ? rawMode
      : 'auto';

  const effectiveMode: ConcretePerformanceMode =
    requestedMode === 'auto'
      ? options.autoResolvedMode ?? pickInitialAutoMode(options.deviceTotalRamMB)
      : requestedMode;

  const cpuThrottled = Boolean(options.cpuHighPaused);

  // Base defaults per Spec §5.2 Matrix
  const matrix = {
    lowMemory: {
      outlineParser: 'regex' as const,
      prettierMode: 'onDemand' as const,
      eslintEnabled: false,
      defaultEslintRun: 'off' as EslintRunMode,
      tsInlayHints: false,
      tsSemanticTokens: false,
      classNameCompletion: 'static' as const,
      testRunnerMode: 'off' as const,
      idleStopMinutes: 3,
      maxBackgroundProcesses: 1,
    },
    balanced: {
      outlineParser: 'ast' as const,
      prettierMode: 'enabled' as const,
      eslintEnabled: true,
      defaultEslintRun: 'onSave' as EslintRunMode,
      tsInlayHints: false,
      tsSemanticTokens: false,
      classNameCompletion: 'full' as const,
      testRunnerMode: 'onDemand' as const,
      idleStopMinutes: 10,
      maxBackgroundProcesses: 2,
    },
    full: {
      outlineParser: 'ast' as const,
      prettierMode: 'enabled' as const,
      eslintEnabled: true,
      defaultEslintRun: 'onType' as EslintRunMode,
      tsInlayHints: true,
      tsSemanticTokens: true,
      classNameCompletion: 'full' as const,
      testRunnerMode: 'auto' as const,
      idleStopMinutes: 20,
      maxBackgroundProcesses: 4,
    },
  }[effectiveMode];

  // Explicit `react.features.*` / `react.typescript.*` / `react.performance.*` always win over matrix
  const eslintFeature = getSetting<string>(settings, 'react.features.eslint', 'auto');
  const eslintEnabled =
    eslintFeature === 'on' ? true : eslintFeature === 'off' ? false : matrix.eslintEnabled;

  const rawEslintRun = getSetting<string>(settings, 'react.eslint.run', 'onSave');
  let eslintRun: EslintRunMode;
  if (!eslintEnabled) {
    eslintRun = 'off';
  } else if (rawEslintRun === 'off') {
    eslintRun = 'off';
  } else if (rawEslintRun === 'onType' || (eslintFeature === 'auto' && effectiveMode === 'full' && rawEslintRun === 'onSave')) {
    eslintRun = effectiveMode === 'full' || rawEslintRun === 'onType' ? 'onType' : 'onSave';
  } else {
    eslintRun = 'onSave';
  }
  if (cpuThrottled && eslintRun === 'onType') {
    eslintRun = 'onSave';
  }

  const formatEnabled = getSetting<boolean>(settings, 'react.features.format', true) !== false;
  const formatProvider = getSetting<string>(settings, 'react.format.provider', 'prettier');
  const prettierMode: 'off' | 'onDemand' | 'enabled' =
    !formatEnabled || formatProvider === 'none' ? 'off' : matrix.prettierMode;

  const inlaySetting = getSetting<string>(settings, 'react.typescript.inlayHints', 'auto');
  let tsInlayHints =
    inlaySetting === 'on' ? true : inlaySetting === 'off' ? false : matrix.tsInlayHints;
  if (cpuThrottled) tsInlayHints = false;

  const semanticSetting = getSetting<string>(settings, 'react.typescript.semanticTokens', 'auto');
  const tsSemanticTokens =
    semanticSetting === 'on' ? true : semanticSetting === 'off' ? false : matrix.tsSemanticTokens;

  const classSetting = getSetting<string>(settings, 'react.features.classNameCompletion', 'auto');
  const classNameCompletion: 'off' | 'static' | 'full' =
    classSetting === 'off'
      ? 'off'
      : classSetting === 'on'
        ? 'full'
        : matrix.classNameCompletion;

  const outlineEnabled = getSetting<boolean>(settings, 'react.features.outline', true) !== false;
  const refactorsEnabled = getSetting<boolean>(settings, 'react.features.refactors', true) !== false;
  const devServerPreviewEnabled =
    getSetting<boolean>(settings, 'react.features.devServerPreview', true) !== false;

  const testSetting = getSetting<string>(settings, 'react.features.testRunner', 'onDemand');
  const testRunnerMode: 'off' | 'onDemand' | 'auto' =
    testSetting === 'off'
      ? 'off'
      : effectiveMode === 'lowMemory'
        ? 'off'
        : matrix.testRunnerMode;

  const configuredIdle = settings['react.performance.idleStopMinutes'];
  const idleStopMinutes =
    typeof configuredIdle === 'number' && Number.isFinite(configuredIdle)
      ? Math.max(0, Math.min(120, Math.round(configuredIdle)))
      : matrix.idleStopMinutes;

  const configuredMaxProcs = settings['react.performance.maxBackgroundProcesses'];
  // If user kept default (2) or did not explicitly set, use mode matrix or capped value; hard cap 6 (host max 8)
  const rawMaxProcs =
    typeof configuredMaxProcs === 'number' && Number.isFinite(configuredMaxProcs)
      ? configuredMaxProcs
      : matrix.maxBackgroundProcesses;
  const maxBackgroundProcesses =
    effectiveMode === 'lowMemory'
      ? Math.max(1, Math.min(6, Math.min(rawMaxProcs, 1)))
      : Math.max(1, Math.min(6, Math.round(rawMaxProcs)));

  const showModeInStatusBar =
    getSetting<boolean>(settings, 'react.performance.showModeInStatusBar', true) !== false;

  return {
    requestedMode,
    effectiveMode,
    outlineParser: matrix.outlineParser,
    outlineEnabled,
    prettierMode,
    eslintEnabled,
    eslintRun,
    tsInlayHints,
    tsSemanticTokens,
    classNameCompletion,
    refactorsEnabled,
    devServerPreviewEnabled,
    testRunnerMode,
    idleStopMinutes,
    maxBackgroundProcesses,
    cpuThrottled,
    showModeInStatusBar,
  };
}

/**
 * Spec §5.1b: Compute workspace-level TypeScript server coordination updates.
 * Honors "user-set wins": if `globalValue` or `workspaceValue` was already set by the user
 * to something other than a React-managed value, do not clobber it.
 */
export function buildTsCoordinationPlan(
  mode: ConcretePerformanceMode,
  inlayOverride: boolean,
  inspectFn: (fullKey: string) => ConfigurationInspectLike | undefined,
  managedLastWritten: Record<string, number | boolean> = {},
): TsCoordinationPlan {
  const desired: Record<string, number | boolean> =
    mode === 'lowMemory'
      ? {
          'typescript.tsserver.maxTsServerMemory': 384,
          'typescript.inlayHints.enabled': inlayOverride,
          'typescript.referencesCodeLens.enabled': false,
          'typescript.disableAutomaticTypeAcquisition': true,
        }
      : mode === 'balanced'
        ? {
            'typescript.tsserver.maxTsServerMemory': 768,
            'typescript.inlayHints.enabled': inlayOverride,
            'typescript.referencesCodeLens.enabled': false,
            'typescript.disableAutomaticTypeAcquisition': false,
          }
        : {
            'typescript.tsserver.maxTsServerMemory': 1024,
            'typescript.inlayHints.enabled': inlayOverride,
            'typescript.referencesCodeLens.enabled': false,
            'typescript.disableAutomaticTypeAcquisition': false,
          };

  const updates: Array<{ key: string; value: number | boolean }> = [];
  const skippedUserKeys: string[] = [];

  for (const [key, targetVal] of Object.entries(desired)) {
    const info = inspectFn(key);
    const hasGlobal = info?.globalValue !== undefined;
    const hasWorkspace = info?.workspaceValue !== undefined;
    const previouslyManaged = managedLastWritten[key];

    if (hasGlobal && info?.globalValue !== previouslyManaged) {
      skippedUserKeys.push(key);
      continue;
    }
    if (hasWorkspace && info?.workspaceValue !== previouslyManaged && previouslyManaged === undefined) {
      skippedUserKeys.push(key);
      continue;
    }

    const currentEffective = info?.workspaceValue ?? info?.globalValue;
    if (currentEffective !== targetVal) {
      updates.push({ key, value: targetVal });
    }
  }

  return {
    updates,
    skippedUserKeys,
    changed: updates.length > 0,
  };
}
