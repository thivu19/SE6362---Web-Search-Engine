"use strict";

// Suggester — hides how keyword suggestions and spelling corrections are found (FR22).
// The vocabulary is the set of keywords in the sorted index (the first word of each
// entry), read through Alphabetizer's public operations, so noise words are never
// suggested. Suggestions complete the last word typed (in phrase mode, only with words
// that follow the earlier words somewhere in the index); a query word that is not a
// keyword is a possible typo, corrected to the closest keyword by edit distance.

class Suggester {
    #alphabetizer;
    #noiseWords;

    constructor(alphabetizer, noiseWords) {
        this.#alphabetizer = alphabetizer;
        this.#noiseWords = new Set(noiseWords);
    }

    // PUBLIC — up to limit words that complete the partial word `prefix`, most frequent
    // first: [{ keyword, count }]. With no `before` words the completions are keywords.
    // With `before` words (a phrase being typed), they are the words that follow those
    // words in the index, so every suggested phrase exists in the index.
    suggest(prefix, limit = 8, before = []) {
        const p = String(prefix || "").toLowerCase();
        if (!p) return [];
        const counts = new Map();
        if (before.length) {
            for (const i of this.#alphabetizer.getMatches(before)) {
                if (this.#alphabetizer.getWordCount(i) <= before.length) continue;
                const next = this.#alphabetizer.getWord(i, before.length + 1).toLowerCase();
                counts.set(next, (counts.get(next) || 0) + 1);
            }
        } else {
            for (const k of this.#vocabulary().values()) counts.set(k.lower, k.count);
        }
        return [...counts]
            .filter(([word]) => word.startsWith(p) && word !== p)
            .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1))
            .slice(0, limit)
            .map(([keyword, count]) => ({ keyword, count }));
    }

    // PUBLIC — for query words that are not keywords, the closest keyword:
    // { words: corrected word list, typos: [{ word, suggestion }] }; typos is empty
    // when every word is a keyword (or a noise word, which is never a keyword).
    correct(words) {
        const vocab = this.#vocabulary();
        const typos = [];
        const corrected = words.map(word => {
            const lower = String(word).toLowerCase();
            if (vocab.has(lower) || this.#noiseWords.has(lower) || /^\d+$/.test(lower)) return word;
            const best = this.#closest(lower, vocab);
            if (!best) return word;
            typos.push({ word, suggestion: best.keyword });
            return best.keyword;
        });
        return { words: corrected, typos };
    }

    // keyword (lowercase) -> { keyword, lower, count }
    #vocabulary() {
        const vocab = new Map();
        const alpha = this.#alphabetizer;
        for (let i = 1; i <= alpha.getCount(); i++) {
            const keyword = alpha.getWord(i, 1);
            const lower = keyword.toLowerCase();
            if (vocab.has(lower)) vocab.get(lower).count++;
            else vocab.set(lower, { keyword: lower, lower, count: 1 });
        }
        return vocab;
    }

    // closest keyword within 1 edit (words up to 4 letters) or 2 edits (longer words)
    #closest(word, vocab) {
        const limit = word.length <= 4 ? 1 : 2;
        let best = null;
        for (const k of vocab.values()) {
            if (Math.abs(k.lower.length - word.length) > limit) continue;
            const d = Suggester.#distance(word, k.lower, limit);
            if (d <= limit && (!best || d < best.d || (d === best.d && k.count > best.k.count))) best = { d, k };
        }
        return best ? best.k : null;
    }

    // Damerau-Levenshtein (optimal string alignment) distance, stopping early past limit
    static #distance(a, b, limit) {
        let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
        for (let i = 1; i <= a.length; i++) {
            const cur = [i];
            let rowMin = i;
            for (let j = 1; j <= b.length; j++) {
                const cost = a[i - 1] === b[j - 1] ? 0 : 1;
                cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
                if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
                rowMin = Math.min(rowMin, cur[j]);
            }
            if (rowMin > limit) return limit + 1;
            prev2 = prev;
            prev = cur;
        }
        return prev[b.length];
    }
}

module.exports = Suggester;
