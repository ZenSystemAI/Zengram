// Stand-in vector store for import-stored-confidence.test.js: no stored
// duplicates, and every upsert is recorded in `upserted`.
export const upserted = [];
export async function scrollPoints() { return { points: [] }; }
export async function findByPayload() { return []; }
export async function upsertPoint(id, vector, payload) { upserted.push({ id, payload }); }
