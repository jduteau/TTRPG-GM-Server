import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { logger } from '../logger';

// Validates "owner/repo" — no shell metacharacters allowed
const REPO_RE = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;
// Validates a git branch/tag name — alphanumerics, slashes, hyphens, underscores, dots
const BRANCH_RE = /^[a-zA-Z0-9/_.-]+$/;

/**
 * Clones or pulls an Obsidian vault from a GitHub repository into a local path.
 *
 * - First call: `git clone --depth=1`
 * - Subsequent calls: `git pull`
 * - Uses `execFileSync` (not `execSync`) so arguments are never shell-interpreted.
 * - The GitHub token, if provided, is read from the `GITHUB_TOKEN` environment variable.
 *   It is never accepted from user-supplied request data.
 *
 * @param repo      GitHub repository in "owner/repo" format.
 * @param localPath Absolute path to clone/pull into.
 * @param branch    Branch or tag to track (default: "master").
 */
export function syncFromGitHub(repo: string, localPath: string, branch = 'master'): void {
  if (!REPO_RE.test(repo)) {
    throw new Error(`[github-sync] Invalid repository format: "${repo}". Expected "owner/repo".`);
  }
  if (!BRANCH_RE.test(branch)) {
    throw new Error(`[github-sync] Invalid branch name: "${branch}".`);
  }

  const token = process.env['GITHUB_TOKEN'];
  const host = token ? `${token}@github.com` : 'github.com';
  const remoteUrl = `https://${host}/${repo}.git`;

  const isCloned = fs.existsSync(path.join(localPath, '.git'));

  if (isCloned) {
    logger.info(`[github-sync] Pulling latest from ${repo} (branch: ${branch})`);
    try {
      execFileSync('git', ['-C', localPath, 'pull', 'origin', branch], { stdio: 'pipe' });
    } catch (err) {
      throw new Error(`[github-sync] git pull failed for ${repo}: ${(err as Error).message}`);
    }
  } else {
    logger.info(`[github-sync] Cloning ${repo} (branch: ${branch}) → ${localPath}`);
    fs.mkdirSync(localPath, { recursive: true });
    try {
      execFileSync('git', ['clone', '--depth=1', '-b', branch, remoteUrl, localPath], {
        stdio: 'pipe',
      });
    } catch (err) {
      throw new Error(`[github-sync] git clone failed for ${repo}: ${(err as Error).message}`);
    }
  }

  logger.info(`[github-sync] Vault sync complete for ${repo}`);
}
