/**
 * Picks the rules module for a rules directory. A directory without a module of its
 * own gets the default module: the free-text tracker the GM has always had, plus spell
 * and monster lookups when the index files exist.
 */
import * as path from 'path';
import type { RulesModule } from './module';
import { STANDARD_REFERENCES } from './generic-tools';

export const DEFAULT_MODULE: RulesModule = {
  id: 'default',
  tracker: {
    kinds: [],
    counters: {},
    texts: {
      hp: "Current/maximum, e.g. '-1/4'",
      resources:
        "Spells still memorised and other limited resources, e.g. 'Bless, Cure Light Wounds; holy water x1'. List only what is left.",
      conditions: "e.g. 'unconscious, bleeding 1/round' or 'none'",
    },
    lists: {},
    stats: {},
  },
  references: STANDARD_REFERENCES,
};

/** Builds a module for a rules directory (the OSRIC module loads its tables from it). */
export type RulesModuleFactory = (rulesDir: string) => RulesModule;

const MODULES: Record<string, RulesModule | RulesModuleFactory> = {};
const BUILT = new Map<string, RulesModule>();

/**
 * Registers a module, or a factory for one, under an id: the name of the rules
 * directory it serves. Returns a function that removes it again (for tests).
 */
export function registerRulesModule(module: RulesModule): () => void;
export function registerRulesModule(id: string, factory: RulesModuleFactory): () => void;
export function registerRulesModule(a: RulesModule | string, b?: RulesModuleFactory): () => void {
  const id = typeof a === 'string' ? a : a.id;
  const entry = typeof a === 'string' ? b! : a;
  MODULES[id] = entry;
  for (const key of [...BUILT.keys()]) if (path.basename(key) === id) BUILT.delete(key);
  return () => {
    if (MODULES[id] === entry) delete MODULES[id];
    for (const key of [...BUILT.keys()]) if (path.basename(key) === id) BUILT.delete(key);
  };
}

/** The module whose id is the rules directory's name, or the default module. */
export function rulesModuleFor(rulesDir: string): RulesModule {
  const entry = MODULES[path.basename(rulesDir)];
  if (!entry) return DEFAULT_MODULE;
  if (typeof entry !== 'function') return entry;
  let built = BUILT.get(rulesDir);
  if (!built) {
    built = entry(rulesDir);
    BUILT.set(rulesDir, built);
  }
  return built;
}
