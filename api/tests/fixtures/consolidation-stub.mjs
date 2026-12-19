// Stand-in services for consolidation-scope.test.js: serves one batch of
// unconsolidated memories and a fixed model reply, and records every vector
// point, structured fact, keyword index entry and payload update the run makes.
export const state = { points: [], reply: '{}', upserted: [], facts: [], indexed: [], updates: [] };

export function reset(points, reply) {
  state.points = points;
  state.reply = JSON.stringify(reply);
  state.upserted.length = 0;
  state.facts.length = 0;
  state.indexed.length = 0;
  state.updates.length = 0;
}

// pgvector.js
export async function scrollPoints(filter = {}) {
  return { points: filter.consolidated === false ? state.points : [] };
}
export async function updatePointPayload(ids, update) { state.updates.push({ ids, update }); }
export async function upsertPoint(id, vector, payload) { state.upserted.push({ id, payload }); }
export async function findByPayload() { return []; }
export async function searchPoints() { return []; }

// llm/interface.js
export async function complete() { return state.reply; }
export function getLLMInfo() { return { provider: 'stub' }; }

// embedders/interface.js
export async function embed() { return [0]; }

// stores/interface.js
export function isStoreAvailable() { return true; }
export function isEntityStoreAvailable() { return false; }
export async function upsertFact(data) { state.facts.push(data); return { id: state.facts.length }; }
export async function createEvent() { return { id: 1 }; }
export async function createEntity() { return { id: 1 }; }
export async function findEntity() { return null; }
export async function linkEntityToMemory() {}
export async function upsertAlias() {}
export async function loadAllAliases() { return []; }

// keyword-search.js
export function isKeywordSearchAvailable() { return true; }
export async function indexMemory(id, content, metadata) { state.indexed.push({ id, metadata }); }
