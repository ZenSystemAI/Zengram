// Module resolve hook for consolidation-scope.test.js: replaces the vector
// store, the model, the embedder, the structured store and keyword search
// for services/consolidation.js only.
const STUB = new URL('./consolidation-stub.mjs', import.meta.url).href;
const REPLACED = new Set([
  './pgvector.js',
  './llm/interface.js',
  './embedders/interface.js',
  './stores/interface.js',
  './keyword-search.js',
]);

export async function resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/services/consolidation.js') && REPLACED.has(specifier)) {
    return { url: STUB, shortCircuit: true };
  }
  return next(specifier, context);
}
