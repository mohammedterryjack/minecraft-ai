// fix263: bounded-concurrency execution for the embedding init sites.
//
// The llama.cpp embedding server (192.168.1.215:8082) has a shallow TCP accept queue and processes
// embeddings roughly one at a time. Firing every embedding request at once — the 72 skill docs and the
// example turns at bot boot — overflows that queue: the excess connections sit in the accept queue, time
// out ("fetch failed"), and those docs degrade to lexical search ("skill docs: 35 embedded, 37 degraded").
// Capping the number of in-flight embeds keeps the server below its accept-queue limit so every document
// gets embedded. 16 in-flight embeds was measured to give a clean 72/72 against the live server (unbounded
// concurrency measured 67/72 with 5 timeouts), so EMBED_CONCURRENCY is set to 16.
export const EMBED_CONCURRENCY = 16;

// Run async work over `items`, at most `limit` in flight at once, returning results in input order.
// Each item's `fn` is awaited independently; the caller is responsible for handling per-item failures.
export async function runWithConcurrency(items, limit, fn) {
    const results = new Array(items.length);
    let next = 0;
    async function worker() {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i], i);
        }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => worker()));
    return results;
}
