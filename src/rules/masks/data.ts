/**
 * The Masks data files (data/rules/masks/moves.json and playbooks.json), transcribed
 * from the core book and checked by tests/unit/masks-data.test.ts. This file only reads
 * them and answers questions about them.
 */
import * as fs from 'fs';
import * as path from 'path';

export const LABELS = ['danger', 'freak', 'savior', 'superior', 'mundane'] as const;
export type Label = (typeof LABELS)[number];
export const CONDITIONS = ['afraid', 'angry', 'guilty', 'hopeless', 'insecure'] as const;
export type Condition = (typeof CONDITIONS)[number];

export type MoveRoll = Label | 'conditions' | 'flat' | 'mentor_embodies' | 'mentor_denies' | 'mask' | null;

export interface Move {
  name: string;
  category: string;
  playbook: string;
  summary: string;
  roll: MoveRoll;
  penalty?: Condition;
  uses?: string;
  inverted?: boolean;
  burn?: number;
  text: string;
}

export interface Playbook {
  name: string;
  aliases: string[];
  importantLabels: Label[];
  choose: string;
  influence: string;
  extras: Record<string, string>;
  advances: string[];
}

interface PlaybooksJson {
  labelRange: [number, number];
  rollCap: [number, number];
  conditions: Record<Condition, { penalises: string[]; clear: string }>;
  potential: number;
  laterAdvances: string[];
  playbooks: Playbook[];
}

/** Lower case, no accents or punctuation: "The Protégé" → "the protege". */
export function key(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export class MasksData {
  readonly moves: Move[];
  readonly labelRange: [number, number];
  readonly rollCap: [number, number];
  readonly potentialTrack: number;
  readonly conditionInfo: PlaybooksJson['conditions'];
  private readonly byMove = new Map<string, Move>();
  private readonly byPlaybook = new Map<string, Playbook>();

  constructor(moves: Move[], playbooks: PlaybooksJson) {
    this.moves = moves;
    this.labelRange = playbooks.labelRange;
    this.rollCap = playbooks.rollCap;
    this.potentialTrack = playbooks.potential;
    this.conditionInfo = playbooks.conditions;
    for (const m of moves) this.byMove.set(key(m.name), m);
    for (const p of playbooks.playbooks) {
      for (const n of [p.name, ...p.aliases]) this.byPlaybook.set(key(n), p);
    }
  }

  static load(rulesDir: string): MasksData {
    const read = (f: string) => JSON.parse(fs.readFileSync(path.join(rulesDir, f), 'utf-8'));
    return new MasksData(read('moves.json').entries as Move[], read('playbooks.json') as PlaybooksJson);
  }

  move(name: string): Move | undefined {
    return this.byMove.get(key(name));
  }

  playbook(name: unknown): Playbook | undefined {
    return typeof name === 'string' ? this.byPlaybook.get(key(name)) : undefined;
  }

  static label(name: unknown): Label | undefined {
    const k = typeof name === 'string' ? key(name) : '';
    return (LABELS as readonly string[]).includes(k) ? (k as Label) : undefined;
  }
}

/** "+2", 2, "-1", " 0 " → the number; anything else → undefined. */
export function labelValue(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v)) return Number(v);
  return undefined;
}

export const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
export const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
