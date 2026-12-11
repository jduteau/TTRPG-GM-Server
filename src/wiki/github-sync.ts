import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { logger } from '../logger';

// Validates "owner/repo" — no shell metacharacters allowed
const REPO_RE = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;
// Validates a git branch/tag name — alphanumerics, slashes, hyphens, underscores, dots
const BRANCH_RE = /^[a-zA-Z0-9/_.-]+$/;

/**
 * Clones or updates an Obsidian vault from a GitHub repository into a local path.
 *
 * - First call: a shallow clone of the branch.
 * - Later calls: fetch the branch and reset the copy to it. The server never writes to the
 *   wiki, so the local copy is only a mirror: this follows a changed branch setting, and a
 *   branch that was rebased or force-pushed, where `git pull` would merge or fail.
 * - Uses `execFileSync` (not `execSync`) so arguments are never shell-interpreted.
 * - The GitHub token, if provided, is read from the `GITHUB_TOKEN` environment variable.
 *   It is never accepted from user-supplied request data.
 *
 * @param repo      GitHub repository in "owner/repo" format.
 * @param localPath Absolute path to clone into.
 * @param branch    Branch or tag to track (default: "master").
 */
export function syncFromGitHub(repo: string, localPath: string, branch = 'master'): void {
  if (!REPO_RE.test(repo)) {
    throw new Error(`[github-sync] Invalid repository format: "${repo}". Expected "owner/repo".`);
  }
  const token = process.env['GITHUB_TOKEN'];
  const host = token ? `${token}@github.com` : 'github.com';
  syncVault(`https://${host}/${repo}.git`, localPath, branch, repo);
}

/** The sync itself, from any git remote (tests use a local repository). */
export function syncVault(remoteUrl: string, localPath: string, branch = 'master', label = remoteUrl): void {
  if (!BRANCH_RE.test(branch) || branch.startsWith('-') || branch.includes('..')) {
    throw new Error(`[github-sync] Invalid branch name: "${branch}".`);
  }
  const git = (args: string[]) => execFileSync('git', args, { stdio: 'pipe' });

  if (fs.existsSync(path.join(localPath, '.git'))) {
    logger.info(`[github-sync] Updating ${label} to branch ${branch}`);
    try {
      git(['-C', localPath, 'remote', 'set-url', 'origin', remoteUrl]);
      git(['-C', localPath, 'fetch', '--depth=1', 'origin', branch]);
      git(['-C', localPath, 'checkout', '--force', '-B', branch, 'FETCH_HEAD']);
    } catch (err) {
      throw new Error(`[github-sync] updating ${label} to branch ${branch} failed: ${(err as Error).message}`);
    }
  } else {
    logger.info(`[github-sync] Cloning ${label} (branch: ${branch}) → ${localPath}`);
    fs.mkdirSync(localPath, { recursive: true });
    try {
      git(['clone', '--depth=1', '-b', branch, remoteUrl, localPath]);
    } catch (err) {
      throw new Error(`[github-sync] git clone of ${label} (branch ${branch}) failed: ${(err as Error).message}`);
    }
  }

  logger.info(`[github-sync] Vault sync complete for ${label} (branch: ${branch})`);
}
