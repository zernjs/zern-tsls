/* eslint-disable @typescript-eslint/no-explicit-any */
import type ts from 'typescript/lib/tsserverlibrary';

type PluginOptions = {
  pluginGlobs?: string[];
};

const DEFAULT_GLOBS = ['**/*.plugin.ts', 'plugins/**/specs/*.ts', 'src/**/specs/*.{ts,tsx}'];

const VIRTUAL_FILE = '__zern_virtual_augmentations.d.ts';

function escapeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9_]/g, '_');
}

function buildAugmentationSource(nsToKeys: {
  events: Record<string, string[]>;
  alerts: Record<string, string[]>;
  hooks: Record<string, string[]>;
}): string {
  const blocks: string[] = [];
  const toRecord = (keys: string[]): string =>
    keys
      .map(k => `    ${escapeKey(k)}: { __type: '${k.includes('.') ? 'event-def' : 'hook-def'}' }`)
      .join('\n');

  const evBody = Object.entries(nsToKeys.events)
    .map(([ns, keys]) => `  ${ns}: {\n${toRecord(keys)}\n  }`)
    .join('\n');
  const alBody = Object.entries(nsToKeys.alerts)
    .map(([ns, keys]) => `  ${ns}: {\n${toRecord(keys)}\n  }`)
    .join('\n');
  const hkBody = Object.entries(nsToKeys.hooks)
    .map(([ns, keys]) => `  ${ns}: {\n${toRecord(keys)}\n  }`)
    .join('\n');

  if (evBody) {
    blocks.push(`declare module '@events/types' {\n  interface ZernEvents {\n${evBody}\n  }\n}`);
  }
  if (alBody) {
    blocks.push(`declare module '@alerts/types' {\n  interface ZernAlerts {\n${alBody}\n  }\n}`);
  }
  if (hkBody) {
    blocks.push(`declare module '@hooks/types' {\n  interface ZernHooks {\n${hkBody}\n  }\n}`);
  }

  return blocks.join('\n\n');
}

function collectSpecs(
  sys: ts.System,
  basePath: string,
  globs: string[]
): {
  events: Record<string, string[]>;
  alerts: Record<string, string[]>;
  hooks: Record<string, string[]>;
} {
  const ns = {
    events: {} as Record<string, string[]>,
    alerts: {} as Record<string, string[]>,
    hooks: {} as Record<string, string[]>,
  };

  const files = globs
    .flatMap(g => (sys as any).readDirectory?.(basePath, ['.ts', '.tsx'], [g], undefined) ?? [])
    .filter((p: string, idx: number, arr: string[]) => arr.indexOf(p) === idx);

  const read = (p: string): string => {
    try {
      return sys.readFile(p) ?? '';
    } catch {
      return '';
    }
  };

  const evRe = /createEvents\(\s*['"]([A-Za-z0-9_.-]+)['"]\s*,\s*\{([\s\S]*?)\}\s*\)/g;
  const alRe = /createAlerts\(\s*['"]([A-Za-z0-9_.-]+)['"]\s*,\s*\{([\s\S]*?)\}\s*\)/g;
  const hkRe = /createHooks\(\s*['"]([A-Za-z0-9_.-]+)['"]\s*,\s*\{([\s\S]*?)\}\s*\)/g;
  const keyRe = /([A-Za-z0-9_]+)\s*:/g;

  for (const f of files) {
    const src = read(f);
    let m: RegExpExecArray | null;
    while ((m = evRe.exec(src))) {
      const nsName = m[1];
      const body = m[2];
      const keys: string[] = [];
      let km: RegExpExecArray | null;
      while ((km = keyRe.exec(body))) keys.push(km[1]);
      ns.events[nsName] = [...(ns.events[nsName] ?? []), ...keys];
    }
    while ((m = alRe.exec(src))) {
      const nsName = m[1];
      const body = m[2];
      const keys: string[] = [];
      let km: RegExpExecArray | null;
      while ((km = keyRe.exec(body))) keys.push(km[1]);
      ns.alerts[nsName] = [...(ns.alerts[nsName] ?? []), ...keys];
    }
    while ((m = hkRe.exec(src))) {
      const nsName = m[1];
      const body = m[2];
      const keys: string[] = [];
      let km: RegExpExecArray | null;
      while ((km = keyRe.exec(body))) keys.push(km[1]);
      ns.hooks[nsName] = [...(ns.hooks[nsName] ?? []), ...keys];
    }
  }
  return ns;
}

function init(_modules: { typescript: typeof ts }): {
  create: (info: ts.server.PluginCreateInfo) => ts.LanguageService;
} {
  function create(info: ts.server.PluginCreateInfo): ts.LanguageService {
    const options = (info.config as PluginOptions) ?? {};
    const globs =
      options.pluginGlobs && options.pluginGlobs.length > 0 ? options.pluginGlobs : DEFAULT_GLOBS;
    const cwd = info.project.getCurrentDirectory();
    let lastContent = '';

    const sys = info.languageServiceHost as unknown as ts.System;

    const refresh = (): void => {
      const nsToKeys = collectSpecs(sys, cwd, globs);
      lastContent = buildAugmentationSource(nsToKeys);
    };

    refresh();

    const origGetExternalFiles = (
      info.languageServiceHost as unknown as {
        getExternalFiles?: (proj: unknown) => string[] | undefined;
      }
    ).getExternalFiles?.bind(info.languageServiceHost as unknown as object);
    (
      info.languageServiceHost as unknown as {
        getExternalFiles: (proj: unknown) => string[];
      }
    ).getExternalFiles = (_proj: unknown): string[] => {
      const base = origGetExternalFiles ? (origGetExternalFiles(_proj) ?? []) : [];
      return [...base, VIRTUAL_FILE];
    };

    const origReadFile = sys.readFile.bind(sys);
    (sys as any).readFile = (path: string, encoding?: string): string | undefined => {
      if (path.endsWith(VIRTUAL_FILE)) return lastContent;
      return origReadFile(path, encoding);
    };

    const origFileExists = sys.fileExists.bind(sys);
    (sys as any).fileExists = (path: string): boolean => {
      if (path.endsWith(VIRTUAL_FILE)) return true;
      return origFileExists(path);
    };

    return info.languageService;
  }

  return { create };
}

export = init;
