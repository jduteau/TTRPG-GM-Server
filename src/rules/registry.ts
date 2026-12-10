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

const MODULES: Record<string, RulesModule> = {};

/** Registers a module under its id. Returns a function that removes it again (for tests). */
export function registerRulesModule(module: RulesModule): () => void {
  MODULES[module.id] = module;
  return () => {
    if (MODULES[module.id] === module) delete MODULES[module.id];
  };
}

/** The module whose id is the rules directory's name, or the default module. */
export function rulesModuleFor(rulesDir: string): RulesModule {
  return MODULES[path.basename(rulesDir)] ?? DEFAULT_MODULE;
}
