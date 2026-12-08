// fix251: dependency-free lexical fallback for example/skill retrieval when the embedding
// service is down (see examples.js, skill_library.js). Cosine over token-count vectors of
// lower-case alphanumeric tokens; 0 when either side has no tokens (never NaN).
export function lexicalSimilarity(a, b) {
    const tokenize = (t) => String(t ?? '').toLowerCase().match(/[a-z0-9_]+/g) || [];
    const ta = tokenize(a);
    const tb = tokenize(b);
    if (ta.length === 0 || tb.length === 0) return 0;
    const ca = new Map();
    for (const t of ta) ca.set(t, (ca.get(t) || 0) + 1);
    const cb = new Map();
    for (const t of tb) cb.set(t, (cb.get(t) || 0) + 1);
    let dot = 0, magA = 0, magB = 0;
    for (const v of ca.values()) magA += v * v;
    for (const [t, v] of cb) {
        magB += v * v;
        const u = ca.get(t);
        if (u !== undefined) dot += u * v;
    }
    const denom = Math.sqrt(magA) * Math.sqrt(magB);
    return denom === 0 ? 0 : dot / denom;
}

export function cosineSimilarity(a, b) {
    let dotProduct = 0;
    let magnitudeA = 0;
    let magnitudeB = 0;
    for (let i = 0; i < a.length; i++) {
        dotProduct += a[i] * b[i];  // calculate dot product
        magnitudeA += Math.pow(a[i], 2);  // calculate magnitude of a
        magnitudeB += Math.pow(b[i], 2);  // calculate magnitude of b
    }
    magnitudeA = Math.sqrt(magnitudeA);
    magnitudeB = Math.sqrt(magnitudeB);
    return dotProduct / (magnitudeA * magnitudeB);  // calculate cosine similarity
}