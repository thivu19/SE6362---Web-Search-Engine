"use strict";

// Unit tests for each ADT, through public methods only.
// Test names start with the test-case ID used in the report.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const Input = require("../src/kwic/Input");
const LineStorage = require("../src/kwic/LineStorage");
const CircularShift = require("../src/kwic/CircularShift");
const Alphabetizer = require("../src/kwic/Alphabetizer");
const MasterControl = require("../src/kwic/MasterControl");
const Retriever = require("../src/kwic/Retriever");

const NOISE = ["a", "an", "the", "of", "to"];

function buildIndex(lines) {
    const ls = new LineStorage();
    const cs = new CircularShift(ls, NOISE);
    const alpha = new Alphabetizer(cs);
    for (const text of lines) {
        const { first, last } = cs.setShifts(ls.setLine(text.split(/\s+/), null));
        alpha.alph(first, last);
    }
    return { ls, cs, alpha };
}

function sortedTexts(alpha) {
    const out = [];
    for (let i = 1; i <= alpha.getCount(); i++) {
        const words = [];
        for (let w = 1; w <= alpha.getWordCount(i); w++) words.push(alpha.getWord(i, w));
        out.push(words.join(" "));
    }
    return out;
}

// Reference order: word by word, ignoring case, shorter prefix first.
function compareWords(a, b) {
    const x = a.toLowerCase().split(" "), y = b.toLowerCase().split(" ");
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return x.length - y.length;
}

function storeAll(input) {
    const stored = [];
    let l;
    while ((l = input.getNextLine()) > 0) stored.push(l);
    return stored;
}

test("TC-16 LineStorage: getWordCount(l) returns the word count, getWord(l, w) the w-th word (1-based)", () => {
    const ls = new LineStorage();
    assert.equal(ls.setLine(["Clouds", "are", "white"], "https://x.test"), 1);
    assert.equal(ls.getLineCount(), 1);
    assert.equal(ls.getWordCount(1), 3);
    assert.equal(ls.getWord(1, 1), "Clouds");
    assert.equal(ls.getWord(1, 3), "white");
    assert.equal(ls.getWord(1, 4), undefined);
    assert.equal(ls.getWordCount(2), 0);
    assert.equal(ls.getUrl(1), "https://x.test");
});

test("TC-02 CircularShift: a line of n words yields n shifts (no noise words)", () => {
    const { cs } = buildIndex(["Clouds are white"]);
    assert.equal(cs.getShiftCount(), 3);
    const shifts = [1, 2, 3].map(s => [1, 2, 3].map(w => cs.getWord(s, w)).join(" "));
    assert.deepEqual(shifts, ["Clouds are white", "are white Clouds", "white Clouds are"]);
});

test("TC-03 CircularShift: shifts starting with a noise word are dropped, the word stays in context", () => {
    const { cs, alpha } = buildIndex(["The cat sat"]);
    assert.equal(cs.getShiftCount(), 2);
    assert.equal(cs.getNoiseCount(), 1);
    assert.deepEqual(sortedTexts(alpha), ["cat sat The", "sat The cat"]);
});

test("TC-04 / TC-05 Alphabetizer: ascending, case-insensitive order", () => {
    const { alpha } = buildIndex(["banana Apple", "cherry"]);
    assert.deepEqual(sortedTexts(alpha), ["Apple banana", "banana Apple", "cherry"]);
});

test("TC-17 Alphabetizer: incremental merge gives the same order as sorting everything at once", () => {
    const incremental = sortedTexts(buildIndex(["Pipes and filters", "Shared data store",
        "Implicit invocation of events", "Abstract data types hide data"]).alpha);
    assert.deepEqual(incremental, incremental.slice().reverse().sort(compareWords));
});

test("TC-18 Alphabetizer: ties are ordered by line number", () => {
    const { alpha } = buildIndex(["Data flow", "data flow diagram", "DATA FLOW"]);
    assert.deepEqual([alpha.getLineOf(1), alpha.getLineOf(2)], [1, 3]);
});

test("TC-06 Alphabetizer.getMatches: phrase query, including a shift that wraps around", () => {
    const { alpha } = buildIndex(["Software architecture matters", "Architecture of software", "Software design"]);
    const hits = alpha.getMatches(["software", "architecture"]).map(i => sortedTexts(alpha)[i - 1]);
    assert.deepEqual(hits, ["Software architecture matters", "software Architecture of"]);
});

test("TC-19 Alphabetizer.getMatches: whole words — 'index' does not match 'Indexing'", () => {
    const { alpha } = buildIndex(["Indexing speeds queries", "An inverted index maps terms"]);
    const hits = alpha.getMatches(["index"]).map(i => sortedTexts(alpha)[i - 1]);
    assert.deepEqual(hits, ["index maps terms An inverted"]);
});

test("TC-07 Alphabetizer.getMatches: unknown word returns nothing", () => {
    assert.deepEqual(buildIndex(["Clouds are white"]).alpha.getMatches(["zebra"]), []);
});

test("TC-20 Input: punctuation stripped, blank lines skipped, trailing URL kept", () => {
    const ls = new LineStorage();
    const input = new Input(ls);
    input.readText("Hello, world!\n\n   \n(KWIC) index's role https://kwic.test/x\n!!!");
    assert.deepEqual(storeAll(input), [1, 2]);
    assert.deepEqual([1, 2].map(w => ls.getWord(1, w)), ["Hello", "world"]);
    assert.deepEqual([1, 2, 3].map(w => ls.getWord(2, w)), ["KWIC", "index's", "role"]);
    assert.equal(ls.getUrl(2), "https://kwic.test/x");
    assert.equal(input.getRejected().length, 1);
    assert.match(input.getRejected()[0].reason, /no words/);
});

test("TC-21 Input: '$' also separates lines", () => {
    const input = new Input(new LineStorage());
    input.readText("one line$two line");
    assert.deepEqual(storeAll(input), [1, 2]);
});

test("TC-22 Input: duplicates (ignoring case and punctuation) are skipped and reported", () => {
    const input = new Input(new LineStorage());
    input.readText("Pipes and filters\npipes AND filters!");
    assert.deepEqual(storeAll(input), [1]);
    assert.match(input.getRejected()[0].reason, /duplicate/);
});

test("TC-08 Input: an empty query has no words", () => {
    assert.deepEqual(new Input(new LineStorage()).getQueryWords("   ?! "), []);
});

test("TC-12 Information hiding: module data is not reachable from outside", () => {
    const { ls, cs, alpha } = buildIndex(["Clouds are white"]);
    for (const obj of [ls, cs, alpha]) assert.deepEqual(Object.keys(obj), []);
    assert.equal(ls.lines, undefined);
    assert.equal(cs.shifts, undefined);
});

function temporaryDirectory(t, prefix = "kwic-phase2-") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function createSystem(t, { corpus = [], noiseWords = NOISE } = {}) {
    const dir = temporaryDirectory(t);
    const paths = {
        corpus: path.join(dir, "corpus.json"),
        savedLines: path.join(dir, "user-lines.json"),
        noiseWords: path.join(dir, "noise-words.json"),
        settings: path.join(dir, "settings.json"),
        accessCounts: path.join(dir, "access-counts.json"),
        deletedLines: path.join(dir, "deleted-lines.json")
    };
    fs.writeFileSync(paths.corpus, JSON.stringify(corpus));
    fs.writeFileSync(paths.noiseWords, JSON.stringify(noiseWords));
    const mc = new MasterControl(paths);
    mc.start();
    return { mc, paths, dir };
}

function lineDescriptions(result) {
    return result.results.map(row => row.description);
}

function listen(server) {
    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            server.removeListener("error", reject);
            resolve(server.address().port);
        });
    });
}

function closeServer(server) {
    return new Promise(resolve => {
        server.closeAllConnections?.();
        server.close(() => resolve());
    });
}

async function createStub(t, handler) {
    const server = http.createServer(handler);
    const port = await listen(server);
    t.after(() => closeServer(server));
    return { server, url: `http://127.0.0.1:${port}` };
}

function requestJson(port, method, requestPath, body, headers = {}) {
    return new Promise((resolve, reject) => {
        const data = body === undefined ? null : JSON.stringify(body);
        const req = http.request({
            hostname: "127.0.0.1",
            port,
            method,
            path: requestPath,
            headers: {
                ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}),
                ...headers
            }
        }, res => {
            let response = "";
            res.setEncoding("utf8");
            res.on("data", chunk => response += chunk);
            res.on("end", () => {
                let parsed;
                try {
                    parsed = JSON.parse(response);
                } catch {
                    return reject(new Error(`Invalid JSON response: ${response}`));
                }
                resolve({ status: res.statusCode, body: parsed });
            });
        });
        req.on("error", reject);
        if (data) req.write(data);
        req.end();
    });
}

async function startHttpServer(t) {
    const dataDir = temporaryDirectory(t, "kwic-http-");
    fs.writeFileSync(path.join(dataDir, "corpus.json"), "[]");
    fs.writeFileSync(path.join(dataDir, "noise-words.json"), JSON.stringify(NOISE));
    const probe = net.createServer();
    const port = await listen(probe);
    await closeServer(probe);
    const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
        cwd: path.join(__dirname, ".."),
        env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ADMIN_KEY: "phase2-test-admin-key" },
        stdio: ["ignore", "ignore", "ignore"]
    });
    t.after(async () => {
        if (child.exitCode === null) {
            child.kill();
            await new Promise(resolve => {
                child.once("exit", resolve);
                setTimeout(resolve, 1000).unref();
            });
        }
    });
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
        if (child.exitCode !== null) throw new Error(`Test server exited with code ${child.exitCode}`);
        try {
            const response = await requestJson(port, "GET", "/api/settings");
            ready = response.status === 200;
        } catch {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
    assert.ok(ready, "test server did not become ready");
    return { port, dataDir };
}

function writeSystemFiles(dir, { corpus = [], noiseWords = NOISE } = {}) {
    const paths = {
        corpus: path.join(dir, "corpus.json"),
        savedLines: path.join(dir, "user-lines.json"),
        noiseWords: path.join(dir, "noise-words.json"),
        settings: path.join(dir, "settings.json"),
        accessCounts: path.join(dir, "access-counts.json"),
        deletedLines: path.join(dir, "deleted-lines.json")
    };
    fs.writeFileSync(paths.corpus, JSON.stringify(corpus));
    fs.writeFileSync(paths.noiseWords, JSON.stringify(noiseWords));
    return paths;
}

test("TC-27 Input URL validation: supported URLs accepted and invalid URLs rejected", t => {
    const urls = [
        "http://example.test/a",
        "https://example.test/b",
        "http://localhost:3000/c",
        "https://127.0.0.1/d",
        "http://192.168.1.1/e"
    ];
    const input = new Input(new LineStorage());
    for (const url of urls) assert.equal(input.checkUrl(url), null, url);

    const longUrl = `https://example.test/${"x".repeat(2050)}`;
    const invalid = [
        ["ftp://example.test/path", /http:\/\/ or https:\/\//],
        ["http://bad_host.test/path", /host name is not valid/],
        ["http://999.1.1.1/path", /well formed|host name is not valid/],
        [longUrl, /longer than 2048/]
    ];
    const storage = new LineStorage();
    const rows = [
        ...urls.map((url, index) => `accepted${index} ${url}`),
        ...invalid.map(([url], index) => `rejected${index} ${url}`)
    ];
    const submitted = new Input(storage);
    submitted.readText(rows.join("\n"));
    assert.deepEqual(storeAll(submitted), [1, 2, 3, 4, 5]);
    assert.equal(storage.getLineCount(), urls.length);
    assert.equal(submitted.getRejected().length, invalid.length);
    invalid.forEach(([url, reason], index) => {
        assert.match(submitted.getRejected()[index].text, new RegExp(url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
        assert.match(submitted.getRejected()[index].reason, reason);
    });
});

test("TC-28 Input rejects URLs before the final token and multiple URLs in one line", () => {
    const input = new Input(new LineStorage());
    input.readText("first https://one.test middle\nsecond https://one.test https://two.test");
    assert.deepEqual(storeAll(input), []);
    assert.equal(input.getRejected().length, 2);
    for (const rejected of input.getRejected()) assert.match(rejected.reason, /URL may only appear at the end/);
});

test("TC-30 Input query parsing: punctuation, quoted phrases, and repeated terms", () => {
    const input = new Input(new LineStorage());
    assert.deepEqual(input.getQueryTerms('Alpha, beta! "Gamma DELTA" alpha "gamma delta"'), [
        ["alpha"], ["beta"], ["gamma", "delta"]
    ]);
});

test("TC-31 Alphabetizer case-sensitive search: exact-case match only", t => {
    const { mc } = createSystem(t, {
        corpus: [
            { text: "Apple orchard", url: "https://case.test/upper" },
            { text: "apple orchard", url: "https://case.test/lower" },
            { text: "APPLE orchard", url: "https://case.test/caps" }
        ]
    });
    const result = mc.search("Apple", { caseSensitive: true, pageSize: 0 });
    assert.deepEqual(result.results.map(row => row.url), ["https://case.test/upper"]);
});

test("TC-32 Retriever OR: exact results with overlapping terms returned once", t => {
    const { mc } = createSystem(t);
    mc.addLines([
        "red blue https://or.test/both",
        "red green https://or.test/red",
        "blue yellow https://or.test/blue",
        "green yellow https://or.test/neither"
    ].join("\n"));
    const result = mc.search("red blue", { mode: "or", pageSize: 0 });
    assert.deepEqual(lineDescriptions(result), [
        "blue yellow", "red blue", "red green"
    ]);
    const both = result.results.find(row => row.description === "red blue");
    assert.deepEqual(both.matched, ["red", "blue"]);
    assert.equal(result.results.filter(row => row.description === "red blue").length, 1);
});

test("TC-33 Retriever AND: only lines matching every term are returned", t => {
    const { mc } = createSystem(t);
    mc.addLines([
        "red blue https://and.test/both",
        "red green https://and.test/red",
        "blue yellow https://and.test/blue",
        "red blue green https://and.test/three"
    ].join("\n"));
    assert.deepEqual(lineDescriptions(mc.search("red blue", { mode: "and", pageSize: 0 })), [
        "red blue green", "red blue"
    ]);
});

test("TC-34 Retriever NOT and HTTP: no-term retrieval is empty and blank query is 400", async t => {
    const index = buildIndex(["red blue", "green yellow"]);
    const retriever = new Retriever(index.alpha, () => 2);
    assert.deepEqual(retriever.retrieve([], "not"), []);
    const { port } = await startHttpServer(t);
    const response = await requestJson(port, "GET", "/api/search?q=%20%20");
    assert.equal(response.status, 400);
    assert.match(response.body.error, /Enter a keyword or phrase/);
});

test("TC-35 MasterControl result shape: URL remains attached to its description", t => {
    const { mc } = createSystem(t);
    mc.addLines("alpha beta phrase https://shape.test/item");
    const result = mc.search("alpha beta", { mode: "and", pageSize: 0 });
    assert.equal(result.results.length, 1);
    assert.deepEqual(result.results[0], {
        kind: "url",
        line: 1,
        url: "https://shape.test/item",
        description: "alpha beta phrase",
        matched: ["alpha", "beta"],
        entries: [
            { position: 1, keyword: "alpha", context: "beta phrase", before: "", after: "beta phrase" },
            { position: 2, keyword: "beta", context: "phrase alpha", before: "alpha", after: "phrase" }
        ],
        accessCount: 0,
        engines: ["Local KWIC index"]
    });
});

test("TC-36 MasterControl indexing modes: equivalent index, stats, and reported mode", t => {
    const lines = "Pipes and filters\nShared data store\nImplicit invocation of events";
    const incremental = createSystem(t).mc;
    const initial = createSystem(t).mc;
    const incrementalResponse = incremental.addLines(lines, "incremental");
    const initialResponse = initial.addLines(lines, "initial");
    assert.equal(incrementalResponse.mode, "incremental");
    assert.equal(initialResponse.mode, "initial");
    assert.deepEqual(incremental.getIndex().entries, initial.getIndex().entries);
    assert.deepEqual(incremental.getIndex().stats, initial.getIndex().stats);
});

test("TC-37 Output context window: exact bounded words at start, middle, and end", t => {
    const { mc } = createSystem(t);
    mc.addLines([
        "needle a b c d e f",
        "a b c d e needle f g h i j k",
        "a b c d e f needle",
        "tiny needle end"
    ].join("\n"));
    const results = mc.search("needle", { pageSize: 0 }).results;
    const byText = text => results.find(row => row.description === text);
    assert.deepEqual([byText("needle a b c d e f").before, byText("needle a b c d e f").after], ["", "a b c d e"]);
    assert.deepEqual([byText("a b c d e needle f g h i j k").before, byText("a b c d e needle f g h i j k").after],
        ["a b c d e", "f g h i j"]);
    assert.deepEqual([byText("a b c d e f needle").before, byText("a b c d e f needle").after], ["b c d e f", ""]);
    assert.deepEqual([byText("tiny needle end").before, byText("tiny needle end").after], ["tiny", "end"]);
});

test("TC-38 MasterControl delete user line: file and reloaded URL survive renumbering", t => {
    const system = createSystem(t);
    system.mc.addLines("first record https://delete.test/first\nsecond record https://delete.test/second");
    const second = system.mc.getIndex().lines[1];
    assert.equal(system.mc.deleteLines({ line: 1 }).error, null);
    assert.deepEqual(JSON.parse(fs.readFileSync(system.paths.savedLines, "utf8")), [
        { text: "second record", url: "https://delete.test/second" }
    ]);
    const reloaded = new MasterControl(system.paths);
    reloaded.start();
    assert.deepEqual(reloaded.getIndex().lines, [{
        line: 1, text: second.text, words: second.words, url: "https://delete.test/second"
    }]);
});

test("TC-39 MasterControl delete corpus line: deletion persists after reload", t => {
    const system = createSystem(t, {
        corpus: [
            { text: "corpus first", url: "https://corpus.test/first" },
            { text: "corpus second", url: "https://corpus.test/second" }
        ]
    });
    assert.equal(system.mc.deleteLines({ line: 1 }).error, null);
    assert.deepEqual(JSON.parse(fs.readFileSync(system.paths.deletedLines, "utf8")), [
        { text: "corpus first", url: "https://corpus.test/first" }
    ]);
    const reloaded = new MasterControl(system.paths);
    reloaded.start();
    assert.deepEqual(reloaded.getIndex().lines.map(row => [row.text, row.url]), [
        ["corpus second", "https://corpus.test/second"]
    ]);
});

test("TC-40 MasterControl deletion by URL removes all matches; unknown targets preserve state", t => {
    const { mc, paths } = createSystem(t);
    mc.addLines("first shared https://same.test/url\nsecond shared https://same.test/url\nthird other https://same.test/other");
    assert.equal(mc.deleteLines({ url: "https://same.test/url" }).deleted.length, 2);
    assert.deepEqual(mc.getIndex().lines.map(row => row.url), ["https://same.test/other"]);
    const beforeIndex = mc.getIndex();
    const beforeLines = fs.readFileSync(paths.savedLines, "utf8");
    assert.ok(mc.deleteLines({ line: 999 }).error);
    assert.ok(mc.deleteLines({ url: "https://unknown.test/" }).error);
    assert.deepEqual(mc.getIndex(), beforeIndex);
    assert.equal(fs.readFileSync(paths.savedLines, "utf8"), beforeLines);
});

test("TC-41 AccessLog persists counts and rejects invalid URLs without incrementing", t => {
    const system = createSystem(t);
    system.mc.addLines("apple first https://access.test/first\napple second https://access.test/second");
    assert.equal(system.mc.recordAccess("https://access.test/second").count, 1);
    assert.equal(system.mc.recordAccess("https://access.test/second").count, 2);
    const before = fs.readFileSync(system.paths.accessCounts, "utf8");
    assert.ok(system.mc.recordAccess("http://999.1.1.1/").error);
    assert.equal(fs.readFileSync(system.paths.accessCounts, "utf8"), before);
    const reloaded = new MasterControl(system.paths);
    reloaded.start();
    assert.deepEqual(reloaded.search("apple", { sort: "frequency", pageSize: 0 }).results.map(row => row.url), [
        "https://access.test/second", "https://access.test/first"
    ]);
});

test("TC-42 ResultOrganizer: frequency descending, alphabetical ties, and alphabetical sort", t => {
    const { mc } = createSystem(t);
    mc.addLines("needle Zebra https://sort.test/zebra\nneedle Alpha https://sort.test/alpha\nneedle Beta https://sort.test/beta");
    mc.recordAccess("https://sort.test/beta");
    mc.recordAccess("https://sort.test/alpha");
    mc.recordAccess("https://sort.test/beta");
    assert.deepEqual(lineDescriptions(mc.search("needle", { sort: "frequency", pageSize: 0 })), [
        "needle Beta", "needle Alpha", "needle Zebra"
    ]);
    assert.deepEqual(lineDescriptions(mc.search("needle", { sort: "alpha", pageSize: 0 })), [
        "needle Alpha", "needle Beta", "needle Zebra"
    ]);
});

test("TC-43 ResultOrganizer pagination: first, last, out-of-range, and all results", t => {
    const { mc } = createSystem(t);
    mc.addLines(["alpha one", "alpha two", "alpha three", "alpha four", "alpha five"].map((text, i) =>
        `${text} https://pages.test/${i + 1}`).join("\n"));
    const first = mc.search("alpha", { page: 1, pageSize: 2 });
    assert.deepEqual(lineDescriptions(first), ["alpha five", "alpha four"]);
    assert.equal(first.page, 1);
    assert.equal(first.totalPages, 3);
    const last = mc.search("alpha", { page: 3, pageSize: 2 });
    const allDescriptions = lineDescriptions(mc.search("alpha", { pageSize: 0 }));
    assert.deepEqual(lineDescriptions(first), allDescriptions.slice(0, 2));
    assert.deepEqual(lineDescriptions(last), allDescriptions.slice(4));
    assert.equal(last.page, 3);
    const outOfRange = mc.search("alpha", { page: 99, pageSize: 2 });
    assert.equal(outOfRange.page, 3);
    assert.deepEqual(lineDescriptions(outOfRange), allDescriptions.slice(4));
    const all = mc.search("alpha", { page: 1, pageSize: 0 });
    assert.equal(all.results.length, 5);
    assert.equal(all.pageSize, 0);
});

test("TC-44 Suggester: excludes exact prefix, ranks by frequency then alphabetically, respects limit", t => {
    const { mc } = createSystem(t);
    const counts = { apple: 3, apricot: 3, apex: 2, apathy: 1, apollo: 1, apply: 1, apron: 1, apogee: 1, applet: 1, ap: 1 };
    let n = 0;
    const rows = [];
    for (const [word, count] of Object.entries(counts)) {
        for (let i = 0; i < count; i++) rows.push(`${word} item${n++}`);
    }
    mc.addLines(rows.join("\n"));
    const suggestions = mc.getSuggestions("ap").suggestions;
    assert.equal(suggestions.length, 8);
    assert.ok(suggestions.every(row => row.keyword !== "ap"));
    assert.deepEqual(suggestions.slice(0, 3).map(row => [row.keyword, row.count]), [
        ["apple", 3], ["apricot", 3], ["apex", 2]
    ]);
});

test("TC-46 Suggester typo correction: near miss, known word, noise word, number, and distant miss", t => {
    const { mc } = createSystem(t, { noiseWords: ["the"] });
    mc.addLines("apple existing orchard");
    const result = mc.search("applf existing the 12345 zzzzzzzzz");
    assert.deepEqual(result.correction, {
        query: "apple existing the 12345 zzzzzzzzz",
        typos: [{ word: "applf", suggestion: "apple" }]
    });
});

test("TC-47 Settings rejected update: memory and both files remain unchanged", t => {
    const system = createSystem(t);
    const beforeSettings = system.mc.getSettings();
    const beforeSettingsFile = fs.existsSync(system.paths.settings) ? fs.readFileSync(system.paths.settings, "utf8") : null;
    const beforeNoiseFile = fs.readFileSync(system.paths.noiseWords, "utf8");
    const result = system.mc.updateSettings({
        symbols: "@",
        search: { mode: "and" },
        noiseWords: ["custom"],
        engineTimeoutMs: 99
    });
    assert.ok(result.errors.length > 0);
    assert.deepEqual(system.mc.getSettings(), beforeSettings);
    assert.equal(fs.existsSync(system.paths.settings) ? fs.readFileSync(system.paths.settings, "utf8") : null, beforeSettingsFile);
    assert.equal(fs.readFileSync(system.paths.noiseWords, "utf8"), beforeNoiseFile);
});

test("TC-48 Settings valid update: reload persists and symbols/noise words affect indexing and queries", t => {
    const system = createSystem(t, {
        corpus: [
            { text: "alpha@beta searchable", url: "https://settings.test/alpha" },
            { text: "filterme hidden", url: "https://settings.test/noise" }
        ]
    });
    const update = system.mc.updateSettings({ symbols: "@", noiseWords: ["filterme"] });
    assert.deepEqual(update.errors, []);
    const reloaded = new MasterControl(system.paths);
    reloaded.start();
    assert.deepEqual(reloaded.getSettings().noiseWords, ["filterme"]);
    assert.ok(reloaded.getIndex().stats.noiseShifts > 0);
    assert.ok(reloaded.getIndex().lines.some(line => line.text === "alphabeta searchable"));
    assert.equal(reloaded.search("alpha@beta").results[0].description, "alphabeta searchable");
});

test("TC-49 Settings HTTP authorization: missing and wrong keys get 403; valid key succeeds", async t => {
    const { port } = await startHttpServer(t);
    const before = (await requestJson(port, "GET", "/api/settings")).body;
    const payload = { search: { mode: "and" } };
    const missing = await requestJson(port, "PUT", "/api/settings", payload);
    assert.equal(missing.status, 403);
    assert.deepEqual((await requestJson(port, "GET", "/api/settings")).body, before);
    const wrong = await requestJson(port, "PUT", "/api/settings", payload, { "X-Admin-Key": "wrong-key" });
    assert.equal(wrong.status, 403);
    assert.deepEqual((await requestJson(port, "GET", "/api/settings")).body, before);
    const valid = await requestJson(port, "PUT", "/api/settings", payload, { "X-Admin-Key": "phase2-test-admin-key" });
    assert.equal(valid.status, 200);
    assert.equal((await requestJson(port, "GET", "/api/settings")).body.search.mode, "and");
});

test("TC-51 SearchEngines concurrency: combines unique and overlapping results from two stubs", async t => {
    const requested = [];
    const shared = {
        kind: "entry", keyword: "alpha", context: "shared", before: "", after: "",
        description: "shared description", url: "https://remote.test/shared"
    };
    const first = await createStub(t, (req, res) => {
        requested.push(new URL(req.url, "http://stub").toString());
        setTimeout(() => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ results: [
                shared,
                { ...shared, keyword: "beta", description: "first only", url: "https://remote.test/first" }
            ] }));
        }, 300);
    });
    const second = await createStub(t, (req, res) => {
        requested.push(new URL(req.url, "http://stub").toString());
        setTimeout(() => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ results: [
                shared,
                { ...shared, keyword: "gamma", description: "second only", url: "https://remote.test/second" }
            ] }));
        }, 300);
    });
    const { mc } = createSystem(t);
    assert.deepEqual(mc.updateSettings({
        engines: [
            { name: "First", type: "remote", url: first.url, enabled: true },
            { name: "Second", type: "remote", url: second.url, enabled: true }
        ]
    }).errors, []);
    const result = await mc.searchAll("alpha");
    assert.ok(result.elapsedMs < 450, `parallel search took ${result.elapsedMs} ms`);
    assert.equal(result.results.length, 3);
    const overlap = result.results.find(row => row.url === shared.url);
    assert.deepEqual(overlap.engines, ["First", "Second"]);
    assert.equal(requested.length, 2);
    for (const raw of requested) {
        const url = new URL(raw);
        assert.equal(url.pathname, "/api/search");
        assert.equal(url.searchParams.get("local"), "1");
        assert.equal(url.searchParams.get("pageSize"), "0");
    }
});

test("TC-52 SearchEngines failures: HTTP 500, malformed response, and timeout do not stop healthy engine", async t => {
    const healthyResult = {
        kind: "entry", keyword: "healthy", context: "result", description: "healthy result",
        url: "https://healthy.test/result"
    };
    const healthy = await createStub(t, (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ results: [healthyResult] }));
    });
    const failure = await createStub(t, (_req, res) => {
        res.writeHead(500);
        res.end("failure");
    });
    const malformed = await createStub(t, (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{not-json");
    });
    const hanging = await createStub(t, () => {});
    const { mc } = createSystem(t);
    assert.deepEqual(mc.updateSettings({
        engineTimeoutMs: 150,
        engines: [
            { name: "Healthy", type: "remote", url: healthy.url, enabled: true },
            { name: "HTTP 500", type: "remote", url: failure.url, enabled: true },
            { name: "Malformed", type: "remote", url: malformed.url, enabled: true },
            { name: "Timeout", type: "remote", url: hanging.url, enabled: true }
        ]
    }).errors, []);
    const result = await mc.searchAll("healthy");
    assert.deepEqual(result.results.map(row => row.description), ["healthy result"]);
    assert.deepEqual(result.engines.map(engine => [engine.name, engine.status]), [
        ["Healthy", "ok"], ["HTTP 500", "failed"], ["Malformed", "failed"], ["Timeout", "failed"]
    ]);
});

test("TC-54 Persistence writes: settings, user, deleted, and access JSON reload without temp files", t => {
    const system = createSystem(t, {
        corpus: [{ text: "corpus line", url: "https://persist.test/corpus" }]
    });
    system.mc.updateSettings({ symbols: "@" });
    system.mc.addLines("user line https://persist.test/user");
    system.mc.deleteLines({ line: 1 });
    system.mc.recordAccess("https://persist.test/user");
    const persistedPaths = [
        system.paths.settings, system.paths.savedLines,
        system.paths.deletedLines, system.paths.accessCounts
    ];
    for (const file of persistedPaths) {
        assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, "utf8")), file);
    }
    assert.deepEqual(fs.readdirSync(system.dir).filter(name => name.endsWith(".tmp")), []);
    const reloaded = new MasterControl(system.paths);
    reloaded.start();
    assert.deepEqual(reloaded.getIndex().lines.map(row => [row.text, row.url]), [
        ["user line", "https://persist.test/user"]
    ]);
    assert.equal(reloaded.getSettings().symbols, "@");
    assert.deepEqual(JSON.parse(fs.readFileSync(system.paths.accessCounts, "utf8")), {
        "https://persist.test/user": 1
    });
});
