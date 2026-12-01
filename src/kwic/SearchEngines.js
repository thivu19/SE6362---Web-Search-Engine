"use strict";

// SearchEngines — hides how the configured search engines are called and how their
// results are combined (FR23, NFR15).
// All enabled engines run at the same time. A "kwic" engine is this server's own
// index; a "remote" engine is another KWIC server, reached over HTTP at
// <url>/api/search. An engine that fails, times out or returns malformed data is
// reported as failed and the results of the others are still used.
// Results are combined without duplicates (same URL and text), keeping every engine
// that returned them.

class SearchEngines {
    #searchLocal;       // function (query, options) -> { kind, results } for the local index

    constructor(searchLocal) {
        this.#searchLocal = searchLocal;
    }

    // PUBLIC — runs query on every enabled engine concurrently.
    // Returns { results, engines: [{ name, type, status, count, ms, error }] }.
    async run(engines, query, options, timeoutMs) {
        const enabled = engines.filter(e => e.enabled);
        const settled = await Promise.allSettled(enabled.map(e => this.#runOne(e, query, options, timeoutMs)));

        const combined = new Map();
        const status = enabled.map((engine, k) => {
            const outcome = settled[k];
            if (outcome.status === "rejected") {
                return { name: engine.name, type: engine.type, status: "failed", count: 0, ms: null, error: outcome.reason.message };
            }
            const { results, ms } = outcome.value;
            for (const r of results) {
                const key = SearchEngines.#key(r);
                const seen = combined.get(key);
                if (!seen) combined.set(key, { ...r, engines: [engine.name] });
                else if (seen.line === null && r.line !== null) combined.set(key, { ...r, engines: [...seen.engines, engine.name] });
                else seen.engines.push(engine.name);
            }
            return { name: engine.name, type: engine.type, status: "ok", count: results.length, ms, error: null };
        });
        return { results: [...combined.values()], engines: status };
    }

    async #runOne(engine, query, options, timeoutMs) {
        const started = Date.now();
        const results = engine.type === "kwic"
            ? this.#searchLocal(query, options).results
            : await SearchEngines.#fetchRemote(engine.url, query, options, timeoutMs);
        return { results, ms: Date.now() - started };
    }

    static async #fetchRemote(base, query, options, timeoutMs) {
        const params = new URLSearchParams({
            q: query, mode: options.mode, case: options.caseSensitive ? "1" : "0", pageSize: "0", local: "1"
        });
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch(`${base}/api/search?${params}`, { signal: controller.signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const body = await res.json();
            if (!body || !Array.isArray(body.results)) throw new Error("unexpected response");
            return body.results.filter(r => r && typeof r === "object").map(r => SearchEngines.#clean(r, options.mode));
        } catch (err) {
            throw new Error(err.name === "AbortError" ? `no answer within ${timeoutMs} ms` : err.message);
        } finally {
            clearTimeout(timer);
        }
    }

    // keeps only the fields the page shows, as text, from another server's result
    static #clean(r, mode) {
        const text = v => (v === undefined || v === null ? "" : String(v));
        const url = /^https?:\/\//i.test(text(r.url)) ? text(r.url) : null;
        if (mode === "phrase") {
            return {
                kind: "entry", keyword: text(r.keyword), context: text(r.context), before: text(r.before), after: text(r.after),
                description: text(r.description), url, line: null, position: null
            };
        }
        const entries = Array.isArray(r.entries)
            ? r.entries.map(e => ({ keyword: text(e && e.keyword), context: text(e && e.context), before: text(e && e.before), after: text(e && e.after) }))
            : [];
        const matched = Array.isArray(r.matched) ? r.matched.map(text) : [];
        return { kind: "url", description: text(r.description), url, line: null, matched, entries };
    }

    static #key(r) {
        return r.kind === "url"
            ? `url|${(r.url || "").toLowerCase()}|${r.description.toLowerCase()}`
            : `entry|${(r.url || "").toLowerCase()}|${`${r.keyword} ${r.context}`.toLowerCase()}`;
    }
}

module.exports = SearchEngines;
