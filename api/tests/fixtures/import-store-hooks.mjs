// Module resolve hook for import-stored-confidence.test.js: replaces the
// vector store and the embedder for routes/export.js only.
const STORE = new URL('./import-store-stub.mjs', import.meta.url).href;
const EMBED = new URL('./import-embed-stub.mjs', import.meta.url).href;

export async function resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/routes/export.js')) {
    if (specifier === '../services/pgvector.js') return { url: STORE, shortCircuit: true };
    if (specifier === '../services/embedders/interface.js') return { url: EMBED, shortCircuit: true };
  }
  return next(specifier, context);
}
