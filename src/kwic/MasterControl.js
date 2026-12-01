"use strict";

const path = require("path");
const Input = require("./Input");
const LineStorage = require("./LineStorage");
const CircularShift = require("./CircularShift");
const Alphabetizer = require("./Alphabetizer");
const Output = require("./Output");
const Settings = require("./Settings");
const AccessLog = require("./AccessLog");
const Retriever = require("./Retriever");
const Suggester = require("./Suggester");
const ResultOrganizer = require("./ResultOrganizer");
const SearchEngines = require("./SearchEngines");

// MasterControl — owns the order of calls. The web server only calls this module.
// Two indexing modes (FR13):
//   initial      store every line of a collection, make all their shifts, then sort
//                them in one alph() call (used at start-up and after a delete or a
//                settings change, so the index always matches the data files, NFR13)
//   incremental  store, shift and merge one line at a time into the existing index
//                (used when lines are added, unless the initial mode is chosen)

const MODES = ["phrase", "or", "and", "not"];
const SORTS = ["alpha", "frequency"];

class MasterControl {
    #paths;             // { corpus, savedLines, noiseWords, settings, accessCounts, deletedLines }
    #settings;
    #accessLog;
    #organizer;
    #engines;
    #lineStorage;
    #input;
    #circularShift;
    #alphabetizer;
    #output;
    #retriever;
    #suggester;
    #firstUserLine = 1; // lines from here on were added by users and get saved

    constructor(paths) {
        const dir = path.dirname(paths.savedLines);
        this.#paths = {
            settings: path.join(dir, "settings.json"),
            accessCounts: path.join(dir, "access-counts.json"),
            deletedLines: path.join(dir, "deleted-lines.json"),
            ...paths
        };
        const urlRule = new Input(new LineStorage());
        this.#settings = new Settings(this.#paths.settings, this.#paths.noiseWords, Input.DEFAULT_SYMBOLS, url => urlRule.checkUrl(url));
        this.#accessLog = new AccessLog(this.#paths.accessCounts);
        this.#organizer = new ResultOrganizer(url => this.#accessLog.getCount(url));
        this.#engines = new SearchEngines((query, options) => this.#searchIndex(query, options));
        this.#lineStorage = new LineStorage();
        this.#input = new Input(this.#lineStorage, this.#settings.get().symbols);
        this.#createIndex();
    }

    // PUBLIC — builds the index from the corpus (minus deleted lines) and the lines users
    // saved earlier, in the initial (batch) mode
    start() {
        this.#lineStorage = new LineStorage();
        this.#input = new Input(this.#lineStorage, this.#settings.get().symbols);
        this.#input.readFile(this.#paths.corpus, this.#paths.deletedLines);
        this.#storeLines();
        this.#firstUserLine = this.#lineStorage.getLineCount() + 1;
        this.#input.readFile(this.#paths.savedLines);
        this.#storeLines();
        this.#createIndex();
    }

    // PUBLIC — indexes lines from the text area and saves them. mode is "incremental"
    // (merge each line into the existing index) or "initial" (re-create the whole index
    // from all stored lines, including these, in one pass).
    addLines(text, mode = "incremental") {
        const started = process.hrtime.bigint();
        this.#input.readText(text);
        let added;
        if (mode === "initial") {
            added = this.#storeLines();
            this.#createIndex();
        } else {
            mode = "incremental";
            added = this.#indexLines();
        }
        if (added.length) this.#output.saveLines(this.#paths.savedLines, this.#firstUserLine);
        return {
            mode,
            added: added.map(l => this.#output.getLine(l)),
            rejected: this.#input.getRejected(),
            stats: this.#output.getStats(),
            elapsedMs: MasterControl.#since(started)
        };
    }

    // PUBLIC — deletes stored lines with their URL and description (FR17): the line
    // numbered `line`, or every line whose URL is `url`. The index is then re-created
    // from the data files, so it stays consistent (NFR13).
    deleteLines({ line, url } = {}) {
        const count = this.#lineStorage.getLineCount();
        const targets = [];
        if (line !== undefined && line !== null) {
            if (Number.isInteger(line) && line >= 1 && line <= count) targets.push(line);
        } else if (url) {
            for (let l = 1; l <= count; l++) if (this.#lineStorage.getUrl(l) === url) targets.push(l);
        }
        if (!targets.length) return { deleted: [], error: line !== undefined && line !== null ? `There is no line ${line}.` : "No stored line has that URL.", stats: this.#output.getStats() };

        const deleted = targets.map(l => this.#output.getLine(l));
        for (const l of targets) if (l < this.#firstUserLine) this.#output.saveDeletedLine(this.#paths.deletedLines, l);
        if (targets.some(l => l >= this.#firstUserLine)) this.#output.saveLines(this.#paths.savedLines, this.#firstUserLine, targets);
        this.start();
        return { deleted, error: null, stats: this.#output.getStats() };
    }

    // PUBLIC — searches this server's index only. options: { mode, caseSensitive, sort,
    // page, pageSize }; missing options come from the settings.
    search(query, options = {}) {
        const started = process.hrtime.bigint();
        const opts = this.#options(options);
        const local = this.#searchIndex(query, opts);
        const engines = [{ name: "Local KWIC index", type: "kwic", status: "ok", count: local.results.length, ms: null, error: null }];
        const results = local.results.map(r => ({ ...r, engines: [engines[0].name] }));
        return this.#respond(query, opts, results, engines, started);
    }

    // PUBLIC — searches through every enabled search engine at the same time and
    // combines their results (FR23); a failing engine does not stop the others (NFR15)
    async searchAll(query, options = {}) {
        const started = process.hrtime.bigint();
        const opts = this.#options(options);
        const s = this.#settings.get();
        const { results, engines } = await this.#engines.run(s.engines, query, opts, s.engineTimeoutMs);
        return this.#respond(query, opts, results, engines, started);
    }

    // PUBLIC — suggestions that complete the last word typed (FR22). In phrase mode the
    // earlier words are part of the phrase; in OR / AND / NOT mode each word is its own
    // keyword (a word inside an open "quote" continues that phrase).
    getSuggestions(text, mode) {
        const typed = String(text || "");
        const match = typed.match(/(\S*)$/);
        const last = this.#input.getQueryWords(match[1]);
        if (!last.length) return { suggestions: [] };
        const head = typed.slice(0, typed.length - match[1].length);
        const quoteOpen = (typed.split("\"").length - 1) % 2 === 1;
        let before = [];
        if ((mode || this.#settings.get().search.mode) === "phrase") before = this.#input.getQueryWords(head);
        else if (quoteOpen) before = this.#input.getQueryWords(head.slice(head.lastIndexOf("\"") + 1));
        const lead = match[1].startsWith("\"") ? `${head}"` : head;
        return {
            suggestions: this.#suggester.suggest(last[0], 8, before).map(s => ({ text: lead + s.keyword, keyword: s.keyword, count: s.count }))
        };
    }

    // PUBLIC — all stored lines and the full sorted index
    getIndex() {
        return { lines: this.#output.getLines(), entries: this.#output.getIndex(), stats: this.#output.getStats() };
    }

    // PUBLIC — counts one visit to a result URL (for the "most frequently accessed" order)
    recordAccess(url) {
        const problem = this.#input.checkUrl(url);
        if (problem) return { error: problem };
        return { url, count: this.#accessLog.record(url), error: null };
    }

    // PUBLIC — the configurable settings, the noise-word list and the allowed choices
    getSettings() {
        return {
            ...this.#settings.get(),
            noiseWords: this.#input.getNoiseWords(this.#paths.noiseWords),
            choices: this.#settings.getChoices()
        };
    }

    // PUBLIC — changes settings (NFR11). When the noise words or symbols change, the
    // index is re-created so every entry follows the new rules.
    updateSettings(changes) {
        const { errors, changed } = this.#settings.update(changes || {});
        if (errors.length) return { errors };
        if (changed.length) this.start();
        return { errors: [], rebuilt: changed.length > 0, settings: this.getSettings(), stats: this.#output.getStats() };
    }

    // Stores every queued line without indexing it; returns the new line numbers.
    #storeLines() {
        const added = [];
        let l;
        while ((l = this.#input.getNextLine()) > 0) added.push(l);
        return added;
    }

    // The initial mode: new shift and sort modules over the stored lines; every line is
    // shifted, then all shifts are sorted in one alph() call.
    #createIndex() {
        this.#circularShift = new CircularShift(this.#lineStorage, this.#input.getNoiseWords(this.#paths.noiseWords));
        this.#alphabetizer = new Alphabetizer(this.#circularShift);
        this.#output = new Output(this.#lineStorage, this.#circularShift, this.#alphabetizer);
        this.#retriever = new Retriever(this.#alphabetizer, () => this.#lineStorage.getLineCount());
        this.#suggester = new Suggester(this.#alphabetizer, this.#input.getNoiseWords(this.#paths.noiseWords));
        for (let l = 1; l <= this.#lineStorage.getLineCount(); l++) this.#circularShift.setShifts(l);
        if (this.#circularShift.getShiftCount()) this.#alphabetizer.alph(1, this.#circularShift.getShiftCount());
    }

    // The incremental mode: store one line, shift it, merge its shifts; repeat.
    #indexLines() {
        const added = [];
        let l;
        while ((l = this.#input.getNextLine()) > 0) {
            const { first, last } = this.#circularShift.setShifts(l);
            this.#alphabetizer.alph(first, last);
            added.push(l);
        }
        return added;
    }

    // The local search engine: phrase search returns index entries (FR6); OR / AND / NOT
    // return one URL result per line (FR14, FR15).
    #searchIndex(query, opts) {
        if (opts.mode === "phrase") {
            const words = this.#input.getQueryWords(query, opts.caseSensitive);
            return { results: this.#alphabetizer.getMatches(words, opts.caseSensitive).map(i => this.#output.getEntry(i)) };
        }
        const terms = this.#input.getQueryTerms(query, opts.caseSensitive);
        const hits = this.#retriever.retrieve(terms, opts.mode, opts.caseSensitive);
        return { results: hits.map(h => this.#output.getUrlResult(h.line, h.terms.map(t => terms[t].join(" ")), h.positions)) };
    }

    #respond(query, opts, results, engines, started) {
        const page = this.#organizer.organize(results, opts);
        const lineNumbers = [...new Set(page.results.map(r => r.line).filter(l => l))].sort((a, b) => a - b);
        const matched = new Set(lineNumbers);
        const terms = opts.mode === "phrase"
            ? [this.#input.getQueryWords(query, opts.caseSensitive).join(" ")].filter(Boolean)
            : this.#input.getQueryTerms(query, opts.caseSensitive).map(t => t.join(" "));
        return {
            query,
            mode: opts.mode,
            caseSensitive: opts.caseSensitive,
            terms,
            ...page,
            lines: lineNumbers.map(l => ({ ...this.#output.getLine(l), shifts: this.#output.getShifts(l) })),
            sortedEntries: this.#output.getIndex().filter(e => matched.has(e.line)),
            correction: this.#correction(query),
            engines,
            stats: this.#output.getStats(),
            elapsedMs: MasterControl.#since(started)
        };
    }

    // "Did you mean" (FR22): the query with each possible typo replaced
    #correction(query) {
        const { typos } = this.#suggester.correct(this.#input.getQueryWords(query, true));
        if (!typos.length) return null;
        let corrected = String(query);
        for (const { word, suggestion } of typos) {
            const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            corrected = corrected.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, "gu"), `$1${suggestion}`);
        }
        return { query: corrected, typos };
    }

    #options(options) {
        const d = this.#settings.get().search;
        const pageSize = Number.isInteger(options.pageSize) && options.pageSize >= 0 && options.pageSize <= 1000 ? options.pageSize : d.pageSize;
        return {
            mode: MODES.includes(options.mode) ? options.mode : d.mode,
            caseSensitive: typeof options.caseSensitive === "boolean" ? options.caseSensitive : d.caseSensitive,
            sort: SORTS.includes(options.sort) ? options.sort : d.sort,
            page: Number.isInteger(options.page) && options.page > 0 ? options.page : 1,
            pageSize
        };
    }

    static #since(started) {
        return Number(process.hrtime.bigint() - started) / 1e6;
    }
}

module.exports = MasterControl;
