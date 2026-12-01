"use strict";

// ResultOrganizer — hides the order search results are shown in and how they are
// split into pages (FR18, FR19). Results are combined first (possibly from several
// search engines), then ordered, then paged.
//   alpha:     alphabetical — entries by keyword and context, URL results by description
//   frequency: most frequently accessed URL first; ties in alphabetical order

class ResultOrganizer {
    #accessCount;       // function url -> times opened (AccessLog.getCount)

    constructor(accessCount) {
        this.#accessCount = accessCount;
    }

    // PUBLIC — { results (this page), total, page, pageSize, totalPages, sort }.
    // pageSize 0 shows every result on one page.
    organize(results, { sort = "alpha", page = 1, pageSize = 10 } = {}) {
        const rows = results.map(r => ({ ...r, accessCount: this.#accessCount(r.url) }));
        const alpha = (a, b) => ResultOrganizer.#compareText(ResultOrganizer.#sortKey(a), ResultOrganizer.#sortKey(b))
            || (a.position || 0) - (b.position || 0);
        rows.sort(sort === "frequency" ? (a, b) => (b.accessCount - a.accessCount) || alpha(a, b) : alpha);

        const total = rows.length;
        const size = pageSize > 0 ? pageSize : Math.max(total, 1);
        const totalPages = Math.max(1, Math.ceil(total / size));
        const current = Math.min(Math.max(1, Math.floor(Number(page) || 1)), totalPages);
        return {
            results: rows.slice((current - 1) * size, current * size),
            total,
            page: current,
            pageSize: pageSize > 0 ? pageSize : 0,
            totalPages,
            sort
        };
    }

    static #sortKey(r) {
        return r.kind === "url" ? `${r.description} ${r.url || ""}` : `${r.keyword} ${r.context}`;
    }

    // word by word, ignoring case (the same order as the Alphabetizer)
    static #compareText(x, y) {
        const a = x.toLowerCase().split(/\s+/), b = y.toLowerCase().split(/\s+/);
        for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
        return a.length - b.length;
    }
}

module.exports = ResultOrganizer;
