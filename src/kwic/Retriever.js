"use strict";

// Retriever — hides how a multi-keyword query is turned into a set of lines (URLs)
// with the OR, AND and NOT search modes (FR14, FR15).
// A line "contains" a term when one of its index entries starts with the term's
// words (whole words, the same rule as phrase search). It only reads the sorted
// index through Alphabetizer's public operations.
//   OR:  lines containing at least one term
//   AND: lines containing every term
//   NOT: lines containing none of the terms

class Retriever {
    #alphabetizer;
    #lineCount;         // function returning the number of stored lines

    constructor(alphabetizer, lineCount) {
        this.#alphabetizer = alphabetizer;
        this.#lineCount = lineCount;
    }

    // PUBLIC — [{ line, terms: [matched term indexes], positions: [sorted positions] }]
    // in line order. terms is [[word, ...], ...] as given by Input.getQueryTerms.
    retrieve(terms, mode, caseSensitive = false) {
        const found = new Map();        // line -> { terms: Set, positions: [] }
        terms.forEach((words, t) => {
            for (const i of this.#alphabetizer.getMatches(words, caseSensitive)) {
                const l = this.#alphabetizer.getLineOf(i);
                if (!found.has(l)) found.set(l, { terms: new Set(), positions: [] });
                found.get(l).terms.add(t);
                found.get(l).positions.push(i);
            }
        });

        const lines = [];
        if (mode === "not") {
            for (let l = 1; l <= this.#lineCount(); l++) if (!found.has(l)) lines.push({ line: l, terms: [], positions: [] });
            return terms.length ? lines : [];
        }
        for (const [l, hit] of found) {
            if (mode === "and" && hit.terms.size < terms.length) continue;
            lines.push({ line: l, terms: [...hit.terms].sort((a, b) => a - b), positions: hit.positions.sort((a, b) => a - b) });
        }
        return lines.sort((a, b) => a.line - b.line);
    }
}

module.exports = Retriever;
