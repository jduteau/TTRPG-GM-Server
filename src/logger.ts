/**
 * Minimal leveled logger.
 *
 * Set LOG_LEVEL in .env (or environment) to one of:
 *   error  — runtime errors only
 *   warn   — errors + warnings
 *   info   — (default) errors + warnings + high-level events
 *            (HTTP requests, LLM call summaries with token counts)
 *   debug  — everything above + full prompts, responses, and tool call details
 */

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 } as const;
type Level = keyof typeof LEVELS;

function currentLevel(): number {
  const raw = (process.env['LOG_LEVEL'] ?? 'info').toLowerCase();
  return LEVELS[raw as Level] ?? LEVELS.info;
}

function ts(): string {
  return new Date().toISOString();
}

function stringify(arg: unknown): string {
  if (arg === null || arg === undefined) return String(arg);
  if (typeof arg === 'object') {
    try {
      return JSON.stringify(arg, null, 2);
    } catch {
      return String(arg);
    }
  }
  return String(arg);
}

function emit(level: Level, ...args: unknown[]): void {
  if (LEVELS[level] > currentLevel()) return;
  const line = `${ts()} [${level.toUpperCase().padEnd(5)}] ${args.map(stringify).join(' ')}`;
  if (level === 'error' || level === 'warn') {
    process.stderr.write(line + '\n');
  } else {
    process.stdout.write(line + '\n');
  }
}

export const logger = {
  error: (...args: unknown[]) => emit('error', ...args),
  warn:  (...args: unknown[]) => emit('warn',  ...args),
  info:  (...args: unknown[]) => emit('info',  ...args),
  debug: (...args: unknown[]) => emit('debug', ...args),
};
