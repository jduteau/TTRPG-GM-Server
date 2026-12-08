import { GmAgent } from '../../src/agents/gm-agent';
import { LLMProvider } from '../../src/types';
import { SessionCoordinator } from '../../src/coordinator/session-coordinator';

const provider = {} as LLMProvider;
const base = { gameSystem: 'OSRIC', rulesSummary: 'rules', worldContext: 'world' };

function promptFor(worldCanon?: 'strict' | 'open'): string {
  const agent = new GmAgent(provider, { ...base, worldCanon });
  return (agent as unknown as { systemPrompt: string }).systemPrompt;
}

describe('GmAgent world canon prompt', () => {
  it("injects the strict module-fidelity text when worldCanon is 'strict'", () => {
    const p = promptFor('strict');
    expect(p).toContain('The campaign wiki is the source of truth');
    expect(p).toContain('You MUST NOT invent');
    expect(p).not.toContain('you are expected to invent');
  });

  it("injects the open improvisation text when worldCanon is 'open'", () => {
    const p = promptFor('open');
    expect(p).toContain('you are expected to invent');
    expect(p).not.toContain('You MUST NOT invent');
  });

  it('defaults to open when worldCanon is not set', () => {
    expect(promptFor(undefined)).toContain('you are expected to invent');
  });

  it('leaves no unreplaced placeholders', () => {
    for (const mode of ['strict', 'open', undefined] as const) {
      expect(promptFor(mode)).not.toMatch(/\{(world_canon|game_system|rules_summary|world_context|campaign_instructions|session_instructions|procedures)\}/);
    }
  });

  it('keeps Rules Fidelity in both modes', () => {
    expect(promptFor('strict')).toContain('## Rules Fidelity');
    expect(promptFor('open')).toContain('## Rules Fidelity');
  });
});

describe('GmAgent check procedures', () => {
  it('injects the procedures text when supplied', () => {
    const agent = new GmAgent(provider, { ...base, procedures: 'Ranger tracking: 90%' });
    expect((agent as unknown as { systemPrompt: string }).systemPrompt).toContain('Ranger tracking: 90%');
  });
});

describe('world context page truncation', () => {
  const page = (title: string, path: string) => ({
    title, path, frontmatter: {}, gmOnly: false, lastModified: '',
    content: 'x'.repeat(2500) + `END-OF-${title}`,
  });

  it('keeps character sheets and the current location whole, and truncates other pages', () => {
    const location = page('Cave', 'Wiki/Locations/Cave.md');
    const pc = page('Aldric', 'Wiki/PCs/Aldric.md');
    const other = page('Plot', 'Wiki/Conspiracy/Plot.md');
    const build = (SessionCoordinator.prototype as unknown as {
      buildWorldContext(briefing: unknown, config: unknown): string;
    }).buildWorldContext;

    const out = build.call(
      null,
      {
        situation: 's', currentLocation: location, activeThreads: [], lastSessionPage: null,
        partyMembers: [{ name: 'Aldric', wikiPath: pc.path, fields: {} }],
        rawPages: [location, pc, other],
      },
      { partyLineTemplate: '{name}' },
    );

    expect(out).toContain('END-OF-Cave');
    expect(out).toContain('END-OF-Aldric');
    expect(out).not.toContain('END-OF-Plot');
  });
});
