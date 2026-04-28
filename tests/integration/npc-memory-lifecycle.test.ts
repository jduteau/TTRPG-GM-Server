/**
 * NPC memory lifecycle integration test.
 * Tests memory scratch pad accumulation, compaction, and incorporation into recap.
 * Spec §7.
 */
describe('NPC Memory Lifecycle', () => {
  it.todo('spawn_npc seeds memory with provided contextSeed');
  it.todo('npc_memories rows are unincorporated until session ends');
  it.todo('endSession marks all memory rows as incorporated=1');
  it.todo('resumeSession passes prior session memories to NPC agent system prompt');
  it.todo('consolidateMemory() compacts >20 scratch pad entries');
  it.todo('consolidated summary replaces raw entries in DB');
  it.todo('recap includes new memories generated during the session');
  it.todo('NPC memory lookup by npcId returns only that NPC memories');
  it.todo('group NPCs (isGroup=true) share a single memory block');
});
