"use strict";

const fs = require("fs");

// Settings — hides where the configurable settings are kept and what values are allowed
// (NFR11). Settings live in data files, so they change without changing the source code:
//   data/settings.json     symbols, search preferences, search engines
//   data/noise-words.json  the noise-word list (read by Input.getNoiseWords)
// update() checks every value and saves only when all of them are valid.

const MODES = ["phrase", "or", "and", "not"];
const SORTS = ["alpha", "frequency"];
const PAGE_SIZES = [5, 10, 20, 50, 0];          // 0 = all results on one page
const ENGINE_TYPES = ["kwic", "remote"];

class Settings {
    #path;
    #noisePath;
    #checkUrl;          // the URL format rule, from Input.checkUrl
    #values;

    constructor(path, noisePath, defaultSymbols, checkUrl) {
        this.#path = path;
        this.#noisePath = noisePath;
        this.#checkUrl = checkUrl;
        const defaults = {
            symbols: defaultSymbols,
            search: { mode: "phrase", caseSensitive: false, sort: "alpha", pageSize: 10 },
            engines: [{ name: "Local KWIC index", type: "kwic", url: null, enabled: true }],
            engineTimeoutMs: 3000
        };
        const saved = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : {};
        const { values, errors } = this.#check({ ...defaults, ...saved, search: { ...defaults.search, ...saved.search } }, defaults);
        if (errors.length) throw new Error(`Invalid settings in ${path}: ${errors.join("; ")}`);
        this.#values = values;
    }

    // PUBLIC — a copy of the settings (without the noise words)
    get() {
        return JSON.parse(JSON.stringify(this.#values));
    }

    // PUBLIC — the allowed choices, for building the settings form
    getChoices() {
        return { modes: MODES.slice(), sorts: SORTS.slice(), pageSizes: PAGE_SIZES.slice(), engineTypes: ENGINE_TYPES.slice() };
    }

    // PUBLIC — checks and saves changed settings. changes may hold symbols, search,
    // engines, engineTimeoutMs and noiseWords. Returns { errors, changed } where
    // changed lists the settings that affect how lines are turned into index entries.
    update(changes) {
        const merged = { ...this.#values, ...changes, search: { ...this.#values.search, ...(changes.search || {}) } };
        const { values, errors } = this.#check(merged, this.#values);
        let noise = null;
        if (changes.noiseWords !== undefined) {
            noise = this.#checkNoiseWords(changes.noiseWords);
            if (typeof noise === "string") errors.push(noise);
        }
        if (errors.length) return { errors, changed: [] };

        const changed = [];
        if (values.symbols !== this.#values.symbols) changed.push("symbols");
        if (noise) {
            const old = fs.existsSync(this.#noisePath) ? JSON.parse(fs.readFileSync(this.#noisePath, "utf8")) : [];
            if (JSON.stringify(old) !== JSON.stringify(noise)) changed.push("noiseWords");
            Settings.#writeJson(this.#noisePath, noise);
        }
        this.#values = values;
        Settings.#writeJson(this.#path, values);
        return { errors: [], changed };
    }

    #check(v, fallback) {
        const errors = [];
        const out = {};

        const symbols = typeof v.symbols === "string" ? [...new Set(v.symbols.replace(/\s/g, ""))].join("") : null;
        if (symbols === null || symbols.length > 200) errors.push("symbols must be a text of at most 200 characters");
        else if (/[\p{L}\p{N}$]/u.test(symbols)) errors.push("symbols may not contain letters, digits or $ (the line separator)");
        out.symbols = symbols ?? fallback.symbols;

        const s = v.search || {};
        if (!MODES.includes(s.mode)) errors.push(`search mode must be one of ${MODES.join(", ")}`);
        if (!SORTS.includes(s.sort)) errors.push(`sort must be one of ${SORTS.join(", ")}`);
        const pageSize = Number(s.pageSize);
        if (!PAGE_SIZES.includes(pageSize)) errors.push(`results per page must be one of ${PAGE_SIZES.join(", ")} (0 = all)`);
        out.search = { mode: s.mode, caseSensitive: s.caseSensitive === true, sort: s.sort, pageSize };

        const timeout = Number(v.engineTimeoutMs);
        if (!Number.isInteger(timeout) || timeout < 100 || timeout > 30000) errors.push("engine timeout must be 100 to 30000 ms");
        out.engineTimeoutMs = timeout;

        out.engines = [];
        if (!Array.isArray(v.engines) || !v.engines.length || v.engines.length > 10) {
            errors.push("there must be 1 to 10 search engines");
        } else {
            v.engines.forEach((e, k) => {
                const name = String(e && e.name || "").trim();
                const type = e && e.type;
                const url = type === "remote" ? String(e.url || "").trim().replace(/\/+$/, "") : null;
                if (!name || name.length > 60) errors.push(`engine ${k + 1}: name must be 1 to 60 characters`);
                if (!ENGINE_TYPES.includes(type)) errors.push(`engine ${k + 1}: type must be ${ENGINE_TYPES.join(" or ")}`);
                if (type === "remote") {
                    const problem = this.#checkUrl(url);
                    if (problem) errors.push(`engine ${k + 1}: ${problem}`);
                }
                out.engines.push({ name, type, url, enabled: e && e.enabled !== false });
            });
            if (!out.engines.some(e => e.enabled)) errors.push("at least one search engine must be enabled");
        }
        return { values: out, errors };
    }

    #checkNoiseWords(list) {
        if (!Array.isArray(list) || list.length > 500) return "noise words must be a list of at most 500 words";
        const words = [...new Set(list.map(w => String(w).trim().toLowerCase()).filter(Boolean))];
        if (words.some(w => /\s/.test(w) || w.length > 40)) return "each noise word must be one word of at most 40 characters";
        return words;
    }

    static #writeJson(path, value) {
        const temp = `${path}.${process.pid}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n");
        fs.renameSync(temp, path);
    }
}

module.exports = Settings;
