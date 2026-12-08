/**
 * What NPC and GM agents are told at the start, for a vault laid out the way real
 * campaign wikis are: minimal frontmatter, knowledge under body headings.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { WikiIndex } from '../../src/wiki/wiki-index';
import { LLMRequest } from '../../src/types';
import { buildTestEnv, makeCampaign, textResp, toolUseResp } from './helpers';

let vault: string;

function write(relativePath: string, content: string): void {
  const file = path.join(vault, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

beforeEach(() => {
  vault = fs.mkdtempSync(path.join(os.tmpdir(), 'npc-context-'));
  write('Wiki/State/Current-Session.md', '---\ntype: knowledge\ndomain: state\n---\nAt the keep.\n');
  write(
    'Wiki/NPCs/Sherlane.md',
    '---\ntype: entity\nentity-type: npc\nallegiance_true: "Lawful Good"\n---\n' +
      `# Sherlane\n\n${'Commander of the keep. '.repeat(40)}\n\n` +
      '## Knowledge\n\n- The caves are four miles east. Bribes cost $& 5 gp.\n',
  );
});

afterEach(() => fs.rmSync(vault, { recursive: true, force: true }));

/** Starts a session, spawns an NPC, and returns the system prompts the provider saw. */
async function spawnAndCapture(
  spawnInput: { name: string; hint?: string },
  worldCanon?: 'strict' | 'open',
): Promise<{ gm: string; npc: string }> {
  const env = buildTestEnv([
    textResp('Rules: d20.'),
    textResp('Opening.'),
    toolUseResp('t1', 'spawn_npc', spawnInput),
    toolUseResp('t2', 'query_npc', { npcId: 'unused', prompt: 'Hello' }),
    textResp('Done.'),
  ]);
  env.wikiIndexes.set('c1', new WikiIndex(vault));
  const campaign = makeCampaign('c1');
  env.campaignRepo.create({ ...campaign, configJson: { ...campaign.configJson, worldCanon } });

  const { sessionId } = await env.coordinator.startSession('c1');
  await env.coordinator.submitTurn(sessionId, 'Greet them.');

  // The NPC agent is not called here, so read its prompt from the live runtime.
  const runtime = (env.coordinator as any).runtimes.get(sessionId);
  const npcAgent: any = [...runtime.activeNpcs.values()][0];
  const calls = (env.provider.complete as jest.Mock).mock.calls as Array<[LLMRequest]>;
  const gm = calls.map(([r]) => JSON.stringify(r)).find((r) => r.includes('Current State')) ?? '';
  return { gm, npc: npcAgent.systemPrompt };
}

describe('NPC context', () => {
  it('includes the whole wiki page body, not just its opening', async () => {
    const { npc } = await spawnAndCapture({ name: 'Sherlane' });

    expect(npc).toContain('The caves are four miles east. Bribes cost $& 5 gp.');
    expect(npc).toContain('Lawful Good');
    expect(npc).not.toContain('{npc');
  });

  it('uses the hint for an NPC with no wiki page', async () => {
    const { npc } = await spawnAndCapture({ name: 'Old Ferryman', hint: 'A deaf ferryman.' });

    expect(npc).toContain('A deaf ferryman.');
  });

  it('gives Common Knowledge to both the NPC and the GM', async () => {
    write('Wiki/World/Common-Knowledge.md', '# Common Knowledge\n\nThe year is 576 CY.\n');

    const { gm, npc } = await spawnAndCapture({ name: 'Sherlane' });

    expect(npc).toContain('The year is 576 CY.');
    expect(gm).toContain('The year is 576 CY.');
  });

  it('works without a Common Knowledge page', async () => {
    const { gm, npc } = await spawnAndCapture({ name: 'Sherlane' });

    expect(npc).not.toContain('## Common Knowledge');
    expect(gm).not.toContain('## Common Knowledge');
  });

  it('follows the campaign world canon setting', async () => {
    const strict = await spawnAndCapture({ name: 'Sherlane' }, 'strict');
    const open = await spawnAndCapture({ name: 'Sherlane' }, 'open');

    expect(strict.npc).toContain('Do not invent distances');
    expect(open.npc).toContain('You may add minor details');
  });
});

describe('GM reference text', () => {
  it('includes campaign module files and whole briefing pages', async () => {
    write('Wiki/State/Current-Session.md', `---\ntype: knowledge\ndomain: state\n---\n${'Long. '.repeat(500)}END-OF-STATE\n`);
    write('data/modules/c1/T1.txt', 'Area 14: the teamster keeps $& mules.');
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(vault);

    try {
      const { gm } = await spawnAndCapture({ name: 'Sherlane' });

      expect(gm).toContain('Area 14: the teamster keeps $& mules.');
      expect(gm).toContain('END-OF-STATE');
    } finally {
      cwd.mockRestore();
    }
  });
});
