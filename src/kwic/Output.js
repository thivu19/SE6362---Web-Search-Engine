"use strict";

const fs = require("fs");

// Output — hides the output format: what the web page receives, and how
// added and deleted lines are saved to the output files.
// Each entry carries a fixed number of words of context on each side of its keyword,
// taken from the original line (NFR8).

const CONTEXT_WORDS = 5;

class Output {
    #lineStorage;
    #circularShift;
    #alphabetizer;

    constructor(lineStorage, circularShift, alphabetizer) {
        this.#lineStorage = lineStorage;
        this.#circularShift = circularShift;
        this.#alphabetizer = alphabetizer;
    }

    // PUBLIC — line l: { line, text, words, url }
    getLine(l) {
        const ls = this.#lineStorage;
        const words = [];
        for (let w = 1; w <= ls.getWordCount(l); w++) words.push(ls.getWord(l, w));
        return { line: l, text: words.join(" "), words, url: ls.getUrl(l) };
    }

    // PUBLIC — every stored line
    getLines() {
        const lines = [];
        for (let l = 1; l <= this.#lineStorage.getLineCount(); l++) lines.push(this.getLine(l));
        return lines;
    }

    // PUBLIC — the circular shifts made from line l: [{ shift, text }]
    getShifts(l) {
        const cs = this.#circularShift;
        const shifts = [];
        for (let s = 1; s <= cs.getShiftCount(); s++) {
            if (cs.getLineOf(s) !== l) continue;
            const words = [];
            for (let w = 1; w <= cs.getWordCount(s); w++) words.push(cs.getWord(s, w));
            shifts.push({ shift: s, text: words.join(" ") });
        }
        return shifts;
    }

    // PUBLIC — sorted entry i: keyword, context (the rest of the shift), the fixed
    // context window before and after the keyword in the line, URL and the original
    // line (description)
    getEntry(i) {
        const alpha = this.#alphabetizer;
        const words = [];
        for (let w = 1; w <= alpha.getWordCount(i); w++) words.push(alpha.getWord(i, w));
        const l = alpha.getLineOf(i);
        const line = this.getLine(l);
        const k = alpha.getOffsetOf(i) - 1;      // index of the keyword in the line's words
        return {
            kind: "entry",
            position: i,
            keyword: words[0],
            context: words.slice(1).join(" "),
            before: line.words.slice(Math.max(0, k - CONTEXT_WORDS), k).join(" "),
            after: line.words.slice(k + 1, k + 1 + CONTEXT_WORDS).join(" "),
            line: l,
            url: this.#lineStorage.getUrl(l),
            description: line.text
        };
    }

    // PUBLIC — a URL result of a keyword search (FR14): the line's URL and description
    // (FR11), the query terms it matched, and its matching index entries
    getUrlResult(l, matched, positions) {
        const line = this.getLine(l);
        return {
            kind: "url",
            line: l,
            url: line.url,
            description: line.text,
            matched,
            entries: positions.map(i => {
                const e = this.getEntry(i);
                return { position: e.position, keyword: e.keyword, context: e.context, before: e.before, after: e.after };
            })
        };
    }

    // PUBLIC — the full sorted index
    getIndex() {
        const entries = [];
        for (let i = 1; i <= this.#alphabetizer.getCount(); i++) entries.push(this.getEntry(i));
        return entries;
    }

    // PUBLIC — counts shown on the page
    getStats() {
        return {
            lines: this.#lineStorage.getLineCount(),
            shifts: this.#circularShift.getShiftCount(),
            noiseShifts: this.#circularShift.getNoiseCount(),
            entries: this.#alphabetizer.getCount()
        };
    }

    // PUBLIC — writes lines fromLine..last to a JSON file [{ text, url }], leaving out
    // the line numbers in exceptLines (used when lines are deleted, FR17)
    saveLines(path, fromLine, exceptLines = []) {
        const saved = [];
        for (let l = fromLine; l <= this.#lineStorage.getLineCount(); l++) {
            if (exceptLines.includes(l)) continue;
            const line = this.getLine(l);
            saved.push({ text: line.text, url: line.url });
        }
        Output.#writeJson(path, saved);
    }

    // PUBLIC — adds line l to the JSON file of deleted predefined lines [{ text, url }],
    // so the line stays deleted after a restart (FR17, NFR13)
    saveDeletedLine(path, l) {
        const deleted = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : [];
        const line = this.getLine(l);
        deleted.push({ text: line.text, url: line.url });
        Output.#writeJson(path, deleted);
    }

    // Writes to a temporary file, then renames it over the target, so a crash while
    // writing never leaves a half-written data file (NFR13).
    static #writeJson(path, value) {
        const temp = `${path}.${process.pid}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n");
        fs.renameSync(temp, path);
    }
}

module.exports = Output;
