"use strict";

const fs = require("fs");

// AccessLog — hides how often each URL has been opened from the results and where
// those counts are kept (data/access-counts.json). Used for the "most frequently
// accessed" result order (FR18).

class AccessLog {
    #path;
    #counts = new Map();    // url -> times opened

    constructor(path) {
        this.#path = path;
        if (fs.existsSync(path)) {
            for (const [url, n] of Object.entries(JSON.parse(fs.readFileSync(path, "utf8")))) {
                if (Number.isInteger(n) && n > 0) this.#counts.set(url, n);
            }
        }
    }

    // PUBLIC — counts one visit to url and saves the counts
    record(url) {
        this.#counts.set(url, this.getCount(url) + 1);
        const temp = `${this.#path}.${process.pid}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(Object.fromEntries(this.#counts), null, 2) + "\n");
        fs.renameSync(temp, this.#path);
        return this.getCount(url);
    }

    // PUBLIC — times url has been opened (0 if never)
    getCount(url) {
        return (url && this.#counts.get(url)) || 0;
    }
}

module.exports = AccessLog;
