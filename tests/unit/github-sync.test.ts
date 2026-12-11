/** The vault sync follows the campaign's branch, including a branch change on an existing copy. */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { syncVault } from '../../src/wiki/github-sync';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', cwd, ...args], { stdio: 'pipe' }).toString().trim();

let root: string;
let origin: string;
const page = (v: string) => fs.readFileSync(path.join(v, 'Wiki/State/Current-Session.md'), 'utf-8');

function commit(file: string, text: string, message: string) {
  fs.mkdirSync(path.dirname(path.join(origin, file)), { recursive: true });
  fs.writeFileSync(path.join(origin, file), text);
  git(origin, 'add', '-A');
  git(origin, 'commit', '-m', message);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
  origin = path.join(root, 'origin');
  fs.mkdirSync(origin);
  git(origin, 'init', '-b', 'master');
  commit('Wiki/State/Current-Session.md', 'shared world\n', 'world');
  commit('Wiki/NPCs/Lareth.md', 'alive\n', 'lareth');
  git(origin, 'checkout', '-b', 'All-for-One');
  commit('Wiki/State/Current-Session.md', 'All for One, session 3\n', 'campaign state');
  fs.rmSync(path.join(origin, 'Wiki/NPCs/Lareth.md'));
  git(origin, 'commit', '-am', 'Lareth died');
  git(origin, 'checkout', 'master');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('syncVault', () => {
  it('clones the configured branch', () => {
    const vault = path.join(root, 'vault');
    syncVault(origin, vault, 'All-for-One');
    expect(page(vault)).toBe('All for One, session 3\n');
    expect(fs.existsSync(path.join(vault, 'Wiki/NPCs/Lareth.md'))).toBe(false);
  });

  it('switches an existing master copy to the campaign branch, and back', () => {
    const vault = path.join(root, 'vault');
    syncVault(origin, vault);
    expect(page(vault)).toBe('shared world\n');
    syncVault(origin, vault, 'All-for-One');
    expect(page(vault)).toBe('All for One, session 3\n');
    expect(fs.existsSync(path.join(vault, 'Wiki/NPCs/Lareth.md'))).toBe(false);
    expect(git(vault, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('All-for-One');
    syncVault(origin, vault, 'master');
    expect(fs.existsSync(path.join(vault, 'Wiki/NPCs/Lareth.md'))).toBe(true);
  });

  it('picks up new commits, and a branch that was rewritten', () => {
    const vault = path.join(root, 'vault');
    syncVault(origin, vault, 'All-for-One');
    git(origin, 'checkout', 'All-for-One');
    commit('Wiki/State/Current-Session.md', 'All for One, session 4\n', 'recap');
    syncVault(origin, vault, 'All-for-One');
    expect(page(vault)).toBe('All for One, session 4\n');
    git(origin, 'reset', '--hard', 'HEAD~2');
    commit('Wiki/State/Current-Session.md', 'rewritten\n', 'redo');
    syncVault(origin, vault, 'All-for-One');
    expect(page(vault)).toBe('rewritten\n');
  });

  it('refuses an unsafe branch name, and reports a missing branch', () => {
    const vault = path.join(root, 'vault');
    expect(() => syncVault(origin, vault, '--upload-pack=evil')).toThrow('Invalid branch name');
    syncVault(origin, vault);
    expect(() => syncVault(origin, vault, 'Lolth')).toThrow(/updating .* to branch Lolth failed/);
    expect(page(vault)).toBe('shared world\n');
  });
});
