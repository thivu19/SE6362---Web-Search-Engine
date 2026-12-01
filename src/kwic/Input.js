"use strict";

const fs = require("fs");

// Input — hides where lines come from and how text is turned into words.
// Lines are read into a private queue; getNextLine() stores them in LineStorage
// one at a time, which is what makes the pipeline incremental.
// Also hides the URL format (FR12), which symbols are meaningless (FR20) and how
// a query is split into words and quoted phrases (FR6, FR14, FR21).

const MAX_WORDS = 60;
const MAX_LINES = 100;
const MAX_URL_LENGTH = 2048;
const DEFAULT_SYMBOLS = "!\"#%&()*+,./:;<=>?@[\\]^_`{|}~“”‘’…";

class Input {
    #lineStorage;
    #symbols = new Set(DEFAULT_SYMBOLS);
    #queue = [];        // { words, url }
    #rejected = [];     // { text, reason }
    #skip = new Set();  // keys of lines the next readFile must not queue (deleted lines)

    constructor(lineStorage, symbols) {
        this.#lineStorage = lineStorage;
        if (typeof symbols === "string") this.#symbols = new Set(symbols);
    }

    // PUBLIC — queues the lines of a data file: JSON [{ text, url }], or plain text
    // with one line per row (optional URL at the end). A missing file adds nothing.
    // Lines listed in the JSON file skipPath ([{ text }]) are left out.
    readFile(path, skipPath) {
        this.#rejected = [];
        this.#skip = new Set();
        if (skipPath && fs.existsSync(skipPath)) {
            for (const e of JSON.parse(fs.readFileSync(skipPath, "utf8"))) this.#skip.add(this.#key(this.#toWords(e.text)));
        }
        if (fs.existsSync(path)) {
            const content = fs.readFileSync(path, "utf8");
            if (path.endsWith(".txt")) this.#readRows(content.split(/\r?\n/), false);
            else for (const e of JSON.parse(content)) this.#addEntry(e.text, e.url || null, e.text);
        }
        this.#skip = new Set();
    }

    // PUBLIC — queues lines typed in the text area (newline or "$" separated,
    // optional URL at the end of a line). Blank lines are skipped.
    readText(text) {
        this.#rejected = [];
        this.#readRows(String(text || "").split(/\r?\n|\$/), true);
    }

    // PUBLIC — stores the next queued line in LineStorage and returns its line number,
    // or 0 when no lines are left. Duplicates are skipped and reported in getRejected().
    getNextLine() {
        while (this.#queue.length) {
            const { words, url } = this.#queue.shift();
            if (!this.#lineStorage.hasLine(words)) return this.#lineStorage.setLine(words, url);
            this.#rejected.push({ text: words.join(" "), reason: "duplicate of a stored line" });
        }
        return 0;
    }

    // PUBLIC — lines rejected by the last readFile/readText
    getRejected() {
        return this.#rejected.slice();
    }

    // PUBLIC — a query cleaned with the same rules as a line; lowercase unless
    // caseSensitive (FR21)
    getQueryWords(query, caseSensitive = false) {
        const words = this.#toWords(query);
        return caseSensitive ? words : words.map(w => w.toLowerCase());
    }

    // PUBLIC — the terms of a multi-keyword query (FR14, FR15): each word is a term,
    // and words in "double quotes" form one phrase term. Returns [[word, ...], ...].
    getQueryTerms(query, caseSensitive = false) {
        const terms = [];
        const parts = String(query || "").split("\"");
        parts.forEach((part, k) => {
            const words = this.getQueryWords(part, caseSensitive);
            if (k % 2 === 1) { if (words.length) terms.push(words); }
            else words.forEach(w => terms.push([w]));
        });
        const seen = new Set();
        return terms.filter(t => !seen.has(t.join(" ")) && seen.add(t.join(" ")));
    }

    // PUBLIC — the noise-word list (JSON array of strings)
    getNoiseWords(path) {
        return JSON.parse(fs.readFileSync(path, "utf8")).map(w => String(w).toLowerCase());
    }

    // PUBLIC — null when url follows the supported format (FR12), else the reason it does not.
    // Supported: an absolute http:// or https:// URL with a host name such as example.com,
    // localhost or an IP address, and no spaces.
    checkUrl(url) {
        const text = String(url || "");
        if (text.length > MAX_URL_LENGTH) return `URL longer than ${MAX_URL_LENGTH} characters`;
        if (!/^https?:\/\//i.test(text)) return "URL must start with http:// or https://";
        let parsed;
        try {
            parsed = new URL(text);
        } catch (e) {
            return "URL is not well formed";
        }
        const host = parsed.hostname;
        const ipv4 = host.split(".");
        const isIp = (ipv4.length === 4 && ipv4.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255))
            || host.startsWith("[");
        const isName = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i.test(host);
        if (!(isIp || isName || host === "localhost")) return "URL host name is not valid";
        return null;
    }

    // Splits rows into lines; a last token that looks like a URL is taken as the line's URL
    // and validated (FR12). checkLimit caps the number of lines in one submission.
    #readRows(rows, checkLimit) {
        rows.filter(r => r.trim()).forEach((row, k) => {
            const original = row.trim();
            if (checkLimit && k >= MAX_LINES) return this.#rejected.push({ text: original, reason: `more than ${MAX_LINES} lines` });
            const tokens = original.split(/\s+/);
            const last = tokens[tokens.length - 1];
            const url = this.#looksLikeUrl(last) ? tokens.pop() : null;
            if (tokens.some(t => this.#looksLikeUrl(t))) {
                return this.#rejected.push({ text: original, reason: "invalid URL: a URL may only appear at the end of a line" });
            }
            this.#addEntry(tokens.join(" "), url, original);
        });
    }

    #addEntry(text, url, original) {
        const words = this.#toWords(text);
        const urlProblem = url ? this.checkUrl(url) : null;
        if (urlProblem) this.#rejected.push({ text: original || text, reason: `invalid URL: ${urlProblem}` });
        else if (!words.length) this.#rejected.push({ text: original || text, reason: "no words (punctuation or URL only)" });
        else if (words.length > MAX_WORDS) this.#rejected.push({ text: original || text, reason: `more than ${MAX_WORDS} words` });
        else if (this.#skip.has(this.#key(words))) return;          // a deleted line: left out silently
        else this.#queue.push({ words, url: url || null });
    }

    #looksLikeUrl(token) {
        return /^[a-z][a-z0-9+.-]*:\/\//i.test(token) || /^www\./i.test(token);
    }

    // Splits on spaces and removes the configured meaningless symbols (FR20) from
    // each word; a word with no letter or digit left is dropped.
    #toWords(text) {
        return String(text || "")
            .split(/\s+/)
            .map(t => [...t].filter(ch => !this.#symbols.has(ch)).join(""))
            .filter(t => /[\p{L}\p{N}]/u.test(t));
    }

    #key(words) {
        return words.join(" ").toLowerCase();
    }
}

Input.DEFAULT_SYMBOLS = DEFAULT_SYMBOLS;

module.exports = Input;
