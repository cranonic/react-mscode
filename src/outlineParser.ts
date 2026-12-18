import type { OutlineNode } from './types';

function extractPropsTypes(text: string): Map<string, string[]> {
  const propsMap = new Map<string, string[]>();
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(?:export\s+)?(?:interface|type)\s+([A-Za-z0-9_]+Props)\b(?:\s*=)?\s*\{/.exec(lines[i]);
    if (!m) continue;
    const typeName = m[1];
    const fields: string[] = [];
    for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
      const l = lines[j].trim();
      if (l.startsWith('}')) break;
      const fieldMatch = /^([A-Za-z0-9_]+)\??\s*:/.exec(l);
      if (fieldMatch) fields.push(fieldMatch[1]);
    }
    propsMap.set(typeName, fields);
  }
  return propsMap;
}

function extractInlineDestructuredProps(paramText: string): string[] {
  const m = /\{([^}]*)\}/.exec(paramText);
  if (!m) return [];
  return m[1]
    .split(',')
    .map((p) => p.trim().split(/[:=]/)[0].trim().replace(/^\.\.\./, ''))
    .filter((p) => Boolean(p && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(p)));
}

function hasJsxReturnNearby(lines: string[], startIdx: number, maxLookahead = 45): boolean {
  const end = Math.min(lines.length, startIdx + maxLookahead);
  for (let i = startIdx; i < end; i++) {
    const line = lines[i];
    if (/(?:return\s*\(?|=>\s*\(?)\s*<[A-Za-z>]/.test(line) || /^\s*<[A-Za-z>][^=]*>/.test(line)) {
      return true;
    }
  }
  return false;
}

/**
 * Extract components, hooks, contexts, and props from a JSX/TSX document.
 * - `'regex'`: cheap single-pass line scan for `lowMemory`
 * - `'ast'`: deeper structural scan attaching props & nested hooks inside components (`balanced`/`full`)
 */
export function parseReactOutline(
  text: string,
  parserMode: 'regex' | 'ast' = 'ast',
): OutlineNode[] {
  if (!text || !text.trim()) return [];
  const lines = text.split(/\r?\n/);
  const nodes: OutlineNode[] = [];
  const seenIds = new Set<string>();
  const propsTypes = parserMode === 'ast' ? extractPropsTypes(text) : new Map<string, string[]>();

  const pushUnique = (node: OutlineNode) => {
    if (seenIds.has(node.id)) return;
    seenIds.add(node.id);
    nodes.push(node);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    // 1. Custom Hook: export function useXxx(...) or const useXxx = (...) =>
    const hookFn = /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+(use[A-Z][A-Za-z0-9_]*)\s*\(([^)]*)/.exec(line);
    const hookArrow = !hookFn
      ? /^\s*(?:export\s+)?const\s+(use[A-Z][A-Za-z0-9_]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/.exec(line)
      : null;

    if (hookFn || hookArrow) {
      const name = (hookFn || hookArrow)![1];
      pushUnique({
        id: `hook:${name}:${lineNum}`,
        name,
        kind: 'hook',
        line: lineNum,
        detail: 'hook',
      });
      continue;
    }

    // 2. React Context: createContext(...)
    const ctxMatch = /^\s*(?:export\s+)?const\s+([A-Z][A-Za-z0-9_]*Context)\s*=\s*(?:React\.)?createContext/.exec(line);
    if (ctxMatch) {
      const name = ctxMatch[1];
      pushUnique({
        id: `context:${name}:${lineNum}`,
        name,
        kind: 'context',
        line: lineNum,
        detail: 'context',
      });
      continue;
    }

    // 3. Component declaration / arrow / memo / forwardRef
    const fnComp = /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Z][A-Za-z0-9_]*)\s*\(([^)]*)/.exec(line);
    const wrapperComp = !fnComp
      ? /^\s*(?:export\s+)?const\s+([A-Z][A-Za-z0-9_]*)\s*(?::[^=]+)?=\s*(?:React\.)?(memo|forwardRef)\b/.exec(line)
      : null;
    const arrowComp = !fnComp && !wrapperComp
      ? /^\s*(?:export\s+)?const\s+([A-Z][A-Za-z0-9_]*)\s*(?::[^=]+)?=\s*(?:async\s*)?\(([^)]*)\)\s*(?::[^=]+)?=>/.exec(line)
      : null;

    const compName = fnComp?.[1] ?? wrapperComp?.[1] ?? arrowComp?.[1];
    if (compName) {
      const paramsRaw = fnComp?.[2] ?? arrowComp?.[2] ?? '';
      const looksLikeComponent = Boolean(wrapperComp) || hasJsxReturnNearby(lines, i);
      if (looksLikeComponent) {
        const children: OutlineNode[] = [];
        if (parserMode === 'ast') {
          const explicitProps = propsTypes.get(`${compName}Props`) ?? [];
          const destructuredProps = extractInlineDestructuredProps(paramsRaw);
          const mergedProps = Array.from(new Set([...explicitProps, ...destructuredProps]));
          for (const propName of mergedProps) {
            children.push({
              id: `prop:${compName}:${propName}:${lineNum}`,
              name: propName,
              kind: 'props',
              line: lineNum,
              detail: 'prop',
            });
          }

          // Inspect immediate hooks used inside component body (up to next top-level declaration or 60 lines)
          for (let j = i + 1; j < Math.min(lines.length, i + 60); j++) {
            const innerLine = lines[j];
            if (/^\s*export\s+(?:function|const|class|interface|type)\b/.test(innerLine)) break;
            const hookCall = /\b(use[A-Z][A-Za-z0-9_]*)\s*\(/.exec(innerLine);
            if (hookCall) {
              children.push({
                id: `used-hook:${compName}:${hookCall[1]}:${j + 1}`,
                name: hookCall[1],
                kind: 'hook',
                line: j + 1,
                detail: `line ${j + 1}`,
              });
            }
          }
        }

        pushUnique({
          id: `component:${compName}:${lineNum}`,
          name: compName,
          kind: 'component',
          line: lineNum,
          detail: wrapperComp ? wrapperComp[2] : 'component',
          ...(children.length > 0 ? { children } : {}),
        });
      }
      continue;
    }

    // 4. Standalone Props interfaces/types
    const propsDecl = /^\s*(?:export\s+)?(?:interface|type)\s+([A-Z][A-Za-z0-9_]*Props)\b/.exec(line);
    if (propsDecl) {
      pushUnique({
        id: `props-type:${propsDecl[1]}:${lineNum}`,
        name: propsDecl[1],
        kind: 'props',
        line: lineNum,
        detail: 'props',
      });
    }
  }

  return nodes;
}
