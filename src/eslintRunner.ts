export interface DiagnosticMarkerData {
  severity: number;
  message: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  code?: string;
  source?: string;
}

export const MARKER_SEVERITY = {
  Hint: 1,
  Info: 2,
  Warning: 4,
  Error: 8,
} as const;

export type HookRuleSeveritySetting = 'off' | 'warn' | 'error';

export interface EslintJsonMessage {
  ruleId?: string | null;
  severity?: number; // 1 = warn, 2 = error
  message?: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
}

export interface EslintJsonResultEntry {
  filePath?: string;
  messages?: EslintJsonMessage[];
  suppressedMessages?: EslintJsonMessage[];
}

export function extractJsonArrayFromOutput(raw: string): string | null {
  const trimmed = raw.trim();
  const start = trimmed.indexOf('[{');
  const altStart = start >= 0 ? start : trimmed.indexOf('[]');
  const idx = start >= 0 ? start : altStart;
  if (idx < 0) return null;
  const lastBracket = trimmed.lastIndexOf(']');
  if (lastBracket < idx) return null;
  return trimmed.slice(idx, lastBracket + 1);
}

export function parseEslintJsonToMarkers(
  rawStdout: string,
  options: {
    rulesOfHooks?: HookRuleSeveritySetting;
    exhaustiveDeps?: HookRuleSeveritySetting;
  } = {},
): DiagnosticMarkerData[] {
  const jsonSlice = extractJsonArrayFromOutput(rawStdout);
  if (!jsonSlice) return [];

  let parsed: EslintJsonResultEntry[];
  try {
    parsed = JSON.parse(jsonSlice) as EslintJsonResultEntry[];
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) return [];
  const markers: DiagnosticMarkerData[] = [];

  for (const fileEntry of parsed) {
    if (!fileEntry || !Array.isArray(fileEntry.messages)) continue;
    for (const msg of fileEntry.messages) {
      if (!msg || !msg.message) continue;
      const ruleId = msg.ruleId || undefined;

      let severity: number =
        msg.severity === 2 ? MARKER_SEVERITY.Error : MARKER_SEVERITY.Warning;

      if (ruleId === 'react-hooks/rules-of-hooks' && options.rulesOfHooks) {
        if (options.rulesOfHooks === 'off') continue;
        severity =
          options.rulesOfHooks === 'error'
            ? MARKER_SEVERITY.Error
            : MARKER_SEVERITY.Warning;
      }

      if (ruleId === 'react-hooks/exhaustive-deps' && options.exhaustiveDeps) {
        if (options.exhaustiveDeps === 'off') continue;
        severity =
          options.exhaustiveDeps === 'error'
            ? MARKER_SEVERITY.Error
            : MARKER_SEVERITY.Warning;
      }

      const startLine = Math.max(1, Number(msg.line) || 1);
      const startCol = Math.max(1, Number(msg.column) || 1);
      const endLine = Math.max(startLine, Number(msg.endLine) || startLine);
      const endCol = Math.max(startLine === endLine ? startCol + 1 : 1, Number(msg.endColumn) || startCol + 1);

      markers.push({
        severity,
        message: msg.message,
        startLineNumber: startLine,
        startColumn: startCol,
        endLineNumber: endLine,
        endColumn: endCol,
        code: ruleId,
        source: 'react-eslint',
      });
    }
  }

  return markers;
}

/**
 * Lightweight static fallback check for Rules of Hooks when ESLint is disabled/unavailable
 * and `react.hooks.rulesOfHooks` is set to `'warn'` or `'error'`.
 * Detects obvious hook calls inside `if (...)`, `for (...)`, `while (...)`, or `switch (...)` blocks.
 */
export function runLiteRulesOfHooksCheck(
  text: string,
  severitySetting: HookRuleSeveritySetting,
): DiagnosticMarkerData[] {
  if (severitySetting === 'off' || !text) return [];
  const severity =
    severitySetting === 'error' ? MARKER_SEVERITY.Error : MARKER_SEVERITY.Warning;

  const lines = text.split(/\r?\n/);
  const markers: DiagnosticMarkerData[] = [];
  let conditionalDepth = 0;
  let braceBalanceAfterConditional = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    const opensConditional =
      /^(?:}\s*else\s+if|else\s+if|if|for|while|switch)\s*\([^)]*\)\s*\{/.test(trimmed) ||
      /^else\s*\{/.test(trimmed);

    if (opensConditional) {
      conditionalDepth++;
      braceBalanceAfterConditional = 0;
    }

    if (conditionalDepth > 0) {
      const openCount = (rawLine.match(/\{/g) || []).length;
      const closeCount = (rawLine.match(/\}/g) || []).length;
      braceBalanceAfterConditional += openCount - closeCount;

      const hookCallMatch = /\b(use(?:State|Effect|Callback|Memo|Ref|Context|Reducer|LayoutEffect|ImperativeHandle|Transition|DeferredValue|Id|[A-Z][A-Za-z0-9_]*))\s*\(/.exec(
        rawLine,
      );
      if (hookCallMatch && !/^(?:export\s+)?function\s+use/.test(trimmed) && !/\bconst\s+use/.test(trimmed)) {
        const startColumn = hookCallMatch.index + 1;
        markers.push({
          severity,
          message: `React Hook "${hookCallMatch[1]}" is called conditionally. React Hooks must be called in the exact same order in every component render.`,
          startLineNumber: i + 1,
          startColumn,
          endLineNumber: i + 1,
          endColumn: startColumn + hookCallMatch[1].length,
          code: 'react-hooks/rules-of-hooks',
          source: 'react-hooks-lite',
        });
      }

      if (braceBalanceAfterConditional <= 0) {
        conditionalDepth = 0;
        braceBalanceAfterConditional = 0;
      }
    }
  }

  return markers;
}

export function isEslintMissingMessage(output: string): boolean {
  return /eslint:\s*(command\s+)?not\s+found|cannot find module ['"]eslint['"]|enoent.*eslint/i.test(
    output,
  );
}

export async function readStreamToString(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let result = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        result += decoder.decode(value, { stream: true });
      }
    }
    result += decoder.decode();
  } catch {
    /* stream interrupted */
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return result;
}
