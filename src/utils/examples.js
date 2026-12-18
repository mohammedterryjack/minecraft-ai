import { cosineSimilarity, lexicalSimilarity } from './math.js';
import { stringifyTurns } from './text.js';
import { runWithConcurrency, EMBED_CONCURRENCY } from './concurrency.js';

export class Examples {
    constructor(model, select_num=2) {
        this.examples = [];
        this.model = model;
        this.select_num = select_num;
        this.embeddings = {};
        this.degraded = false;   // fix251: true when the embedding service failed at least once
    }

    turnsToText(turns) {
        let messages = '';
        for (let turn of turns) {
            if (turn.role !== 'assistant')
                messages += turn.content.substring(turn.content.indexOf(':')+1).trim() + '\n';
        }
        return messages.trim();
    }

    // fix251: a DOWN embedding service is service degradation, not a reason to die: the bot crash-looped at
    // boot whenever Mac mini's ollama (the only embedding endpoint) was unreachable
    // ("[examples] embedding failed (no fallback): fetch failed" — 95x in one log). A missing embedding MODEL
    // config is still a loud error; a service that does not ANSWER now degrades to lexical token-overlap
    // ranking (lexicalSimilarity in math.js), same for boot (load) and runtime (getRelevant).
    _degrade(where, err) {
        if (!this.degraded) {
            this.degraded = true;
            console.error(`[examples] embedding search unavailable at ${where} (${err?.message || err}); ` +
                'degrading to lexical example selection — restart the bot after the embedding service recovers');
        }
    }

    async load(examples) {
        this.examples = examples;
        if (!this.model) throw new Error('[examples] embedding model required (no fallback)');

        if (this.select_num === 0)
            return;

        // Each promise handles its own failure. The old Promise.all rejected on the FIRST failure and left
        // every sibling rejection unhandled — under brain=harness an unhandledRejection is FATAL
        // (harness.js installs the agent.fatal handler), so a down endpoint kills the process even without
        // the old re-throw. Failures now mark the class degraded instead.
        // fix263: cap in-flight embeds at EMBED_CONCURRENCY; firing every example turn at once overflows the
        // llama.cpp embed server's accept queue (192.168.1.215:8082) and the excess degrade to lexical search.
        await runWithConcurrency(examples, EMBED_CONCURRENCY, async (example) => {
            const turn_text = this.turnsToText(example);
            return this.model.embed(turn_text)
                .then(embedding => {
                    this.embeddings[turn_text] = embedding;
                }, err => this._degrade('load', err));
        });
    }

    async getRelevant(turns) {
        if (this.select_num === 0)
            return [];

        let turn_text = this.turnsToText(turns);
        // fix251: rank against every example; examples WITHOUT an embedding score -1 (never preferred over a
        // real match) instead of crashing cosineSimilarity(v, undefined) — the old code sorted against
        // this.embeddings[...] unchecked, so one partial boot failure poisoned every later prompt.
        let scored;
        if (this.degraded) {
            scored = this.examples.map(ex => ({ ex, score: lexicalSimilarity(turn_text, this.turnsToText(ex)) }));
        }
        else {
            try {
                let embedding = await this.model.embed(turn_text);
                scored = this.examples.map(ex => {
                    const emb = this.embeddings[this.turnsToText(ex)];
                    return { ex, score: emb ? cosineSimilarity(embedding, emb) : -1 };
                });
            }
            catch (err) {
                this._degrade('getRelevant', err);
                scored = this.examples.map(ex => ({ ex, score: lexicalSimilarity(turn_text, this.turnsToText(ex)) }));
            }
        }
        let selected = scored.sort((a, b) => b.score - a.score).slice(0, this.select_num).map(s => s.ex);
        return JSON.parse(JSON.stringify(selected)); // deep copy
    }

    async createExampleMessage(turns) {
        let selected_examples = await this.getRelevant(turns);

        console.log('selected examples:');
        for (let example of selected_examples) {
            console.log('Example:', example[0].content)
        }

        let msg = 'Examples of how to respond:\n';
        for (let i=0; i<selected_examples.length; i++) {
            let example = selected_examples[i];
            msg += `Example ${i+1}:\n${stringifyTurns(example)}\n\n`;
        }
        return msg;
    }
}
