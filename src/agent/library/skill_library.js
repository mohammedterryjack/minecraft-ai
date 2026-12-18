import { cosineSimilarity, lexicalSimilarity } from '../../utils/math.js';
import { getSkillDocs } from './index.js';
import { runWithConcurrency, EMBED_CONCURRENCY } from '../../utils/concurrency.js';

export class SkillLibrary {
    constructor(agent,embedding_model) {
        this.agent = agent;
        this.embedding_model = embedding_model;
        this.skill_docs_embeddings = {};
        this.skill_docs = null;
        this.degraded = false;   // fix251: true when embedding calls failed; ranking falls back to lexical overlap
        this.always_show_skills = ['skills.placeBlock', 'skills.wait', 'skills.breakBlockAt']
    }

    // fix251: same policy as Examples (src/utils/examples.js): a DOWN embedding service degrades to lexical
    // ranking instead of throwing (the throw crashed bot boot under brain=harness because initExamples
    // re-threw, and per-doc embeds here also left unhandled rejections which the harness treats as FATAL).
    _degrade(where, err) {
        if (!this.degraded) {
            this.degraded = true;
            console.error(`[skill_library] embedding search unavailable at ${where} (${err?.message || err}); ` +
                'degrading to lexical skill doc selection — restart the bot after the embedding service recovers');
        }
    }

    async initSkillLibrary() {
        const skillDocs = getSkillDocs();
        this.skill_docs = skillDocs;
        if (!this.embedding_model) throw new Error('[skill_library] embedding model required (no fallback)');
        let embedded = 0, failed = 0;
        // fix263: cap in-flight embeds at EMBED_CONCURRENCY; firing all 72 skill docs at once overflows the
        // llama.cpp embed server's accept queue (192.168.1.215:8082) and the excess degrade to lexical search.
        await runWithConcurrency(skillDocs, EMBED_CONCURRENCY, async (doc) => {
            const func_name_desc = doc.split('\n').slice(0, 2).join('');
            try {
                this.skill_docs_embeddings[doc] = await this.embedding_model.embed(func_name_desc);
                embedded++;
            } catch (err) {
                this._degrade('init', err);
                failed++;
            }
        });
        console.log(`[skill_library] skill docs: ${embedded} embedded, ${failed} degraded to lexical search`);
        this.always_show_skills_docs = {};
        for (const skillName of this.always_show_skills) {
            this.always_show_skills_docs[skillName] = this.skill_docs.find(doc => doc.includes(skillName));
        }
    }

    async getAllSkillDocs() {
        return this.skill_docs;
    }

    // fix251: rank over this.skill_docs (the docs themselves), not the embedding map's keys: docs whose
    // embedding failed were previously INVISIBLE to retrieval (or crashed cosineSimilarity with undefined).
    async getRelevantSkillDocs(message, select_num) {
        if(!message) // use filler message if none is provided
            message = '(no message)';
        let skill_doc_similarities = [];

        if (select_num === -1) {
            skill_doc_similarities = this.skill_docs
            .map(doc_key => ({
                doc_key,
                similarity_score: 0
            }));
        }
        else {
            if (this.degraded) {
                skill_doc_similarities = this.skill_docs
                .map(doc_key => ({
                    doc_key,
                    similarity_score: lexicalSimilarity(message, doc_key)
                }))
                .sort((a, b) => b.similarity_score - a.similarity_score);
            }
            else {
                try {
                    let latest_message_embedding = await this.embedding_model.embed(message);
                    skill_doc_similarities = this.skill_docs
                    .map(doc_key => ({
                        doc_key,
                        similarity_score: this.skill_docs_embeddings[doc_key]
                            ? cosineSimilarity(latest_message_embedding, this.skill_docs_embeddings[doc_key])
                            : -1
                    }))
                    .sort((a, b) => b.similarity_score - a.similarity_score);
                } catch (err) {
                    this._degrade('getRelevantSkillDocs', err);
                    skill_doc_similarities = this.skill_docs
                    .map(doc_key => ({
                        doc_key,
                        similarity_score: lexicalSimilarity(message, doc_key)
                    }))
                    .sort((a, b) => b.similarity_score - a.similarity_score);
                }
            }
        }

        let length = skill_doc_similarities.length;
        if (select_num === -1 || select_num > length) {
            select_num = length;
        }
        // Get initial docs from similarity scores
        let selected_docs = new Set(skill_doc_similarities.slice(0, select_num).map(doc => doc.doc_key));

        // Add always show docs
        Object.values(this.always_show_skills_docs).forEach(doc => {
            if (doc) {
                selected_docs.add(doc);
            }
        });

        let relevant_skill_docs = '#### RELEVANT CODE DOCS ###\nThe following functions are available to use:\n';
        relevant_skill_docs += Array.from(selected_docs).join('\n### ');

        console.log('Selected skill docs:', Array.from(selected_docs).map(doc => {
            const first_line_break = doc.indexOf('\n');
            return first_line_break > 0 ? doc.substring(0, first_line_break) : doc;
        }));
        return relevant_skill_docs;
    }
}
