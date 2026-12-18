import type { ReactFramework } from './types';

export type ComponentStyle = 'function' | 'arrow';
export type ExportStyle = 'named' | 'default';
export type PropsStyle = 'interface' | 'type' | 'inline';
export type CssModuleKind = 'none' | 'css' | 'module.css' | 'scss' | 'tailwind';
export type ReactImportMode = 'auto' | 'always' | 'never';

export interface ComponentTemplateOptions {
  name: string;
  ts: boolean;
  style: ComponentStyle;
  exportStyle: ExportStyle;
  propsStyle: PropsStyle;
  createFolder: boolean;
  cssModule: CssModuleKind;
  withTest: boolean;
  memo: boolean;
  forwardRef?: boolean;
  reactImport: ReactImportMode;
  fileExtensionInImport?: boolean;
}

export interface HookTemplateOptions {
  name: string;
  ts: boolean;
  withTest: boolean;
}

export interface ContextTemplateOptions {
  name: string;
  ts: boolean;
  reactImport: ReactImportMode;
}

export interface PageTemplateOptions {
  name: string;
  ts: boolean;
  framework: ReactFramework;
  hasNextAppDir?: boolean;
  reactImport: ReactImportMode;
}

export interface GeneratedFile {
  relativePath: string;
  content: string;
}

export function validateComponentName(raw: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Component name cannot be empty.' };
  }
  if (!/^[A-Z][A-Za-z0-9]*$/.test(trimmed)) {
    return {
      valid: false,
      normalized: trimmed,
      error: 'Component name must be PascalCase (e.g. UserCard, NavHeader).',
    };
  }
  return { valid: true, normalized: trimmed };
}

export function validateHookName(raw: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Hook name cannot be empty.' };
  }
  if (!/^use[A-Z][A-Za-z0-9]*$/.test(trimmed)) {
    return {
      valid: false,
      normalized: trimmed,
      error: 'Hook name must start with "use" followed by PascalCase (e.g. useDebounce, useAuth).',
    };
  }
  return { valid: true, normalized: trimmed };
}

export function validateContextName(raw: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = raw.trim().replace(/Context$/, '');
  if (!trimmed || !/^[A-Z][A-Za-z0-9]*$/.test(trimmed)) {
    return {
      valid: false,
      normalized: trimmed,
      error: 'Context name must be PascalCase (e.g. Auth, Theme).',
    };
  }
  return { valid: true, normalized: trimmed };
}

export function validatePageName(raw: string): { valid: boolean; normalized: string; routeSegment: string; error?: string } {
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) {
    return { valid: false, normalized: '', routeSegment: '', error: 'Page / route name cannot be empty.' };
  }
  const cleanSegment = trimmed
    .replace(/[^A-Za-z0-9\-_/[\]]/g, '-')
    .replace(/\/+/g, '/');
  const lastPart = cleanSegment.split('/').pop() || cleanSegment;
  const bare = lastPart.replace(/^\[+|\]+$/g, '');
  const pascal = bare
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('') || 'Route';
  const normalized = `${pascal}Page`;
  return {
    valid: true,
    normalized,
    routeSegment: cleanSegment.toLowerCase(),
  };
}

function resolveReactImportLines(
  opts: { reactImport: ReactImportMode; memo?: boolean; forwardRef?: boolean; createContext?: boolean },
): string[] {
  const reactHooks: string[] = [];
  if (opts.memo) reactHooks.push('memo');
  if (opts.forwardRef) reactHooks.push('forwardRef');
  if (opts.createContext) {
    reactHooks.push('createContext', 'useContext');
  }

  if (opts.reactImport === 'always') {
    if (reactHooks.length > 0) {
      return [`import React, { ${reactHooks.join(', ')} } from 'react';`];
    }
    return [`import React from 'react';`];
  }

  if (reactHooks.length > 0) {
    return [`import { ${reactHooks.join(', ')} } from 'react';`];
  }
  return [];
}

function toCssClassSlug(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

export function generateComponentFiles(opts: ComponentTemplateOptions): GeneratedFile[] {
  const ext = opts.ts ? 'tsx' : 'jsx';
  const idxExt = opts.ts ? 'ts' : 'js';
  const prefixDir = opts.createFolder ? `${opts.name}/` : '';
  const files: GeneratedFile[] = [];

  const imports: string[] = resolveReactImportLines({
    reactImport: opts.reactImport,
    memo: opts.memo,
    forwardRef: opts.forwardRef,
  });

  if (opts.ts && (opts.reactImport === 'always' || opts.propsStyle !== 'inline')) {
    imports.push(`import type { ReactNode } from 'react';`);
  }

  let cssImport = '';
  const slug = toCssClassSlug(opts.name);
  if (opts.cssModule === 'module.css') {
    cssImport = `import styles from './${opts.name}.module.css';`;
    files.push({
      relativePath: `${prefixDir}${opts.name}.module.css`,
      content: `.root {\n  display: block;\n}\n`,
    });
  } else if (opts.cssModule === 'css') {
    cssImport = `import './${opts.name}.css';`;
    files.push({
      relativePath: `${prefixDir}${opts.name}.css`,
      content: `.${slug} {\n  display: block;\n}\n`,
    });
  } else if (opts.cssModule === 'scss') {
    cssImport = `import './${opts.name}.scss';`;
    files.push({
      relativePath: `${prefixDir}${opts.name}.scss`,
      content: `.${slug} {\n  display: block;\n}\n`,
    });
  }
  if (cssImport) imports.push(cssImport);

  const lines: string[] = [];
  if (imports.length > 0) {
    lines.push(...imports, '');
  }

  const propsTypeName = `${opts.name}Props`;
  if (opts.ts && opts.propsStyle === 'interface') {
    lines.push(`export interface ${propsTypeName} {`, `  children?: ReactNode;`, `}`, '');
  } else if (opts.ts && opts.propsStyle === 'type') {
    lines.push(`export type ${propsTypeName} = {`, `  children?: ReactNode;`, `};`, '');
  }

  const paramTyped = opts.ts
    ? opts.propsStyle === 'inline'
      ? `{ children }: { children?: React.ReactNode }`
      : `{ children }: ${propsTypeName}`
    : `{ children }`;

  const containerAttr =
    opts.cssModule === 'module.css'
      ? ` className={styles.root}`
      : opts.cssModule === 'css' || opts.cssModule === 'scss'
        ? ` className="${slug}"`
        : opts.cssModule === 'tailwind'
          ? ` className="flex flex-col gap-2"`
          : '';

  const jsxBody = `  return (\n    <div${containerAttr}>\n      {children ?? '${opts.name}'}\n    </div>\n  );`;

  let decl = '';
  const needsNamedForExport = opts.exportStyle === 'named';
  const expPrefix = needsNamedForExport && !opts.memo && !opts.forwardRef ? 'export ' : '';

  if (opts.forwardRef) {
    const refType = opts.ts ? `<HTMLDivElement, ${opts.propsStyle === 'inline' ? '{ children?: React.ReactNode }' : propsTypeName}>` : '';
    const refAttr = opts.cssModule === 'module.css'
      ? ` ref={ref} className={styles.root}`
      : opts.cssModule === 'css' || opts.cssModule === 'scss'
        ? ` ref={ref} className="${slug}"`
        : opts.cssModule === 'tailwind'
          ? ` ref={ref} className="flex flex-col gap-2"`
          : ` ref={ref}`;
    const coreFn = `forwardRef${refType}(function ${opts.name}(${opts.ts ? '{ children }' : '{ children }'}, ref) {\n  return (\n    <div${refAttr}>\n      {children ?? '${opts.name}'}\n    </div>\n  );\n})`;
    const wrapped = opts.memo ? `memo(${coreFn})` : coreFn;
    decl = `${opts.exportStyle === 'named' ? 'export ' : ''}const ${opts.name} = ${wrapped};`;
  } else if (opts.memo) {
    const coreFn = `function ${opts.name}(${paramTyped}) {\n${jsxBody}\n}`;
    decl = `${opts.exportStyle === 'named' ? 'export ' : ''}const ${opts.name} = memo(${coreFn});`;
  } else if (opts.style === 'arrow') {
    decl = `${expPrefix}const ${opts.name} = (${paramTyped}) => {\n${jsxBody}\n};`;
  } else {
    decl = `${expPrefix}function ${opts.name}(${paramTyped}) {\n${jsxBody}\n}`;
  }

  lines.push(decl);
  if (opts.exportStyle === 'default') {
    lines.push('', `export default ${opts.name};`);
  }

  files.unshift({
    relativePath: `${prefixDir}${opts.name}.${ext}`,
    content: `${lines.join('\n')}\n`,
  });

  const importSuffix = opts.fileExtensionInImport ? `.${ext}` : '';
  if (opts.createFolder) {
    const barrelLines =
      opts.exportStyle === 'default'
        ? [`export { default } from './${opts.name}${importSuffix}';`]
        : [`export * from './${opts.name}${importSuffix}';`];
    files.push({
      relativePath: `${prefixDir}index.${idxExt}`,
      content: `${barrelLines.join('\n')}\n`,
    });
  }

  if (opts.withTest) {
    const importLine =
      opts.exportStyle === 'default'
        ? `import ${opts.name} from './${opts.name}${importSuffix}';`
        : `import { ${opts.name} } from './${opts.name}${importSuffix}';`;
    files.push({
      relativePath: `${prefixDir}${opts.name}.test.${ext}`,
      content: [
        `import { describe, it, expect } from 'vitest';`,
        importLine,
        ``,
        `describe('${opts.name}', () => {`,
        `  it('is defined', () => {`,
        `    expect(${opts.name}).toBeDefined();`,
        `  });`,
        `});`,
        ``,
      ].join('\n'),
    });
  }

  return files;
}

export function generateHookFiles(opts: HookTemplateOptions): GeneratedFile[] {
  const ext = opts.ts ? 'ts' : 'js';
  const lines = opts.ts
    ? [
        `import { useState, useCallback } from 'react';`,
        ``,
        `export function ${opts.name}<T>(initialValue: T) {`,
        `  const [value, setValue] = useState<T>(initialValue);`,
        `  const reset = useCallback(() => setValue(initialValue), [initialValue]);`,
        `  return { value, setValue, reset } as const;`,
        `}`,
        ``,
      ]
    : [
        `import { useState, useCallback } from 'react';`,
        ``,
        `export function ${opts.name}(initialValue) {`,
        `  const [value, setValue] = useState(initialValue);`,
        `  const reset = useCallback(() => setValue(initialValue), [initialValue]);`,
        `  return { value, setValue, reset };`,
        `}`,
        ``,
      ];

  const files: GeneratedFile[] = [
    { relativePath: `${opts.name}.${ext}`, content: lines.join('\n') },
  ];

  if (opts.withTest) {
    files.push({
      relativePath: `${opts.name}.test.${ext}`,
      content: [
        `import { describe, it, expect } from 'vitest';`,
        `import { ${opts.name} } from './${opts.name}';`,
        ``,
        `describe('${opts.name}', () => {`,
        `  it('exports hook function', () => {`,
        `    expect(typeof ${opts.name}).toBe('function');`,
        `  });`,
        `});`,
        ``,
      ].join('\n'),
    });
  }

  return files;
}

export function generateContextFiles(opts: ContextTemplateOptions): GeneratedFile[] {
  const ext = opts.ts ? 'tsx' : 'jsx';
  const imports = resolveReactImportLines({
    reactImport: opts.reactImport,
    createContext: true,
  });

  if (opts.ts) {
    const content = [
      ...imports,
      `import type { ReactNode } from 'react';`,
      ``,
      `export interface ${opts.name}ContextValue {`,
      `  // Add shared state and actions here`,
      `}`,
      ``,
      `const ${opts.name}Context = createContext<${opts.name}ContextValue | undefined>(undefined);`,
      ``,
      `export interface ${opts.name}ProviderProps {`,
      `  children: ReactNode;`,
      `  value: ${opts.name}ContextValue;`,
      `}`,
      ``,
      `export function ${opts.name}Provider({ children, value }: ${opts.name}ProviderProps) {`,
      `  return <${opts.name}Context.Provider value={value}>{children}</${opts.name}Context.Provider>;`,
      `}`,
      ``,
      `export function use${opts.name}() {`,
      `  const ctx = useContext(${opts.name}Context);`,
      `  if (!ctx) {`,
      `    throw new Error('use${opts.name} must be used within a ${opts.name}Provider');`,
      `  }`,
      `  return ctx;`,
      `}`,
      ``,
    ].join('\n');
    return [{ relativePath: `${opts.name}Context.${ext}`, content }];
  }

  const content = [
    ...imports,
    ``,
    `const ${opts.name}Context = createContext(undefined);`,
    ``,
    `export function ${opts.name}Provider({ children, value }) {`,
    `  return <${opts.name}Context.Provider value={value}>{children}</${opts.name}Context.Provider>;`,
    `}`,
    ``,
    `export function use${opts.name}() {`,
    `  const ctx = useContext(${opts.name}Context);`,
    `  if (!ctx) {`,
    `    throw new Error('use${opts.name} must be used within a ${opts.name}Provider');`,
    `  }`,
    `  return ctx;`,
    `}`,
    ``,
  ].join('\n');
  return [{ relativePath: `${opts.name}Context.${ext}`, content }];
}

export function generatePageFiles(opts: PageTemplateOptions): GeneratedFile[] {
  const ext = opts.ts ? 'tsx' : 'jsx';
  const reactImportLine = opts.reactImport === 'always' ? [`import React from 'react';`, ''] : [];

  if (opts.framework === 'next' && opts.hasNextAppDir) {
    return [
      {
        relativePath: `${opts.name.replace(/Page$/, '').toLowerCase() || 'page'}/page.${ext}`,
        content: [
          ...reactImportLine,
          `export default function ${opts.name}() {`,
          `  return (`,
          `    <main>`,
          `      <h1>${opts.name}</h1>`,
          `    </main>`,
          `  );`,
          `}`,
          ``,
        ].join('\n'),
      },
    ];
  }

  return [
    {
      relativePath: `${opts.name}.${ext}`,
      content: [
        ...reactImportLine,
        `export function ${opts.name}() {`,
        `  return (`,
        `    <main>`,
        `      <h1>${opts.name}</h1>`,
        `    </main>`,
        `  );`,
        `}`,
        ``,
        `export default ${opts.name};`,
        ``,
      ].join('\n'),
    },
  ];
}
