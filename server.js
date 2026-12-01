"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const MasterControl = require("./src/kwic/MasterControl");

// Web server: serves the page and exposes MasterControl's public operations as a JSON API.
//   GET    /api/search?q=...&mode=&case=&sort=&page=&pageSize=&local=
//                              search (phrase, or / and / not keywords) through every
//                              enabled search engine; local=1 searches this index only
//   GET    /api/suggest?q=...&mode=   suggestions that complete the last word typed
//   GET    /api/index           all stored lines + the full sorted index
//   POST   /api/lines {text, mode}   add lines (newline- or $-separated); mode is
//                              "incremental" (default) or "initial"
//   DELETE /api/lines?line=N   delete a stored line (or ?url=... for every line with that URL)
//   POST   /api/access {url}    count a visit to a result URL
//   GET    /api/settings        the configurable settings
//   PUT    /api/settings        change settings; needs the X-Admin-Key header

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, "data");
const MAX_BODY_BYTES = 100 * 1024;
const ADMIN_KEY = process.env.ADMIN_KEY || crypto.randomBytes(9).toString("base64url");

const STATIC_FILES = {
    "/": ["home.html", "text/html; charset=utf-8"],
    "/home.html": ["home.html", "text/html; charset=utf-8"],
    "/styles.css": ["styles.css", "text/css; charset=utf-8"],
    "/script.js": ["script.js", "text/javascript; charset=utf-8"]
};

fs.mkdirSync(DATA, { recursive: true });
if (!fs.existsSync(path.join(DATA, "noise-words.json"))) {
    fs.copyFileSync(path.join(ROOT, "data", "noise-words.json"), path.join(DATA, "noise-words.json"));
}
const kwic = new MasterControl({
    corpus: path.join(fs.existsSync(path.join(DATA, "corpus.json")) ? DATA : path.join(ROOT, "data"), "corpus.json"),
    savedLines: path.join(DATA, "user-lines.json"),
    noiseWords: path.join(DATA, "noise-words.json"),
    settings: path.join(DATA, "settings.json"),
    accessCounts: path.join(DATA, "access-counts.json"),
    deletedLines: path.join(DATA, "deleted-lines.json")
});
kwic.start();

function sendJson(res, status, body) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on("data", chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(new Error("Request body too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

async function readJson(req) {
    return JSON.parse(await readBody(req) || "{}");
}

function isAdmin(req) {
    const given = Buffer.from(String(req.headers["x-admin-key"] || ""));
    const expected = Buffer.from(ADMIN_KEY);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function searchOptions(params) {
    const int = name => (params.has(name) && /^\d+$/.test(params.get(name)) ? Number(params.get(name)) : undefined);
    const flag = params.get("case");
    return {
        mode: (params.get("mode") || "").toLowerCase() || undefined,
        caseSensitive: flag === null || flag === "" ? undefined : flag === "1" || flag === "true",
        sort: params.get("sort") || undefined,
        page: int("page"),
        pageSize: int("pageSize")
    };
}

async function handleApi(req, res, url) {
    const route = `${req.method} ${url.pathname}`;
    const params = url.searchParams;

    if (route === "GET /api/search") {
        const q = params.get("q") || "";
        if (!q.trim()) return sendJson(res, 400, { error: "Enter a keyword or phrase." });
        if (q.length > 500) return sendJson(res, 400, { error: "The query is too long (500 characters at most)." });
        const options = searchOptions(params);
        return sendJson(res, 200, params.get("local") === "1" ? kwic.search(q, options) : await kwic.searchAll(q, options));
    }
    if (route === "GET /api/suggest") {
        const mode = (params.get("mode") || "").toLowerCase() || undefined;
        return sendJson(res, 200, kwic.getSuggestions((params.get("q") || "").slice(0, 500), mode));
    }
    if (route === "GET /api/index") {
        return sendJson(res, 200, kwic.getIndex());
    }
    if (route === "POST /api/lines") {
        let body;
        try {
            body = await readJson(req);
        } catch (e) {
            return sendJson(res, 400, { error: "Request must be JSON: { \"text\": \"...\" }" });
        }
        if (typeof body.text !== "string" || !body.text.trim()) {
            return sendJson(res, 400, { error: "Enter at least one line." });
        }
        if (body.mode !== undefined && !["incremental", "initial"].includes(body.mode)) {
            return sendJson(res, 400, { error: "mode must be \"incremental\" or \"initial\"." });
        }
        return sendJson(res, 200, kwic.addLines(body.text, body.mode));
    }
    if (route === "DELETE /api/lines") {
        const target = params.has("line")
            ? { line: /^\d+$/.test(params.get("line")) ? Number(params.get("line")) : -1 }
            : { url: params.get("url") || "" };
        if (target.url === "") return sendJson(res, 400, { error: "Give the line number or URL to delete." });
        const result = kwic.deleteLines(target);
        return sendJson(res, result.error ? 404 : 200, result);
    }
    if (route === "POST /api/access") {
        let body;
        try {
            body = await readJson(req);
        } catch (e) {
            return sendJson(res, 400, { error: "Request must be JSON: { \"url\": \"...\" }" });
        }
        const result = kwic.recordAccess(typeof body.url === "string" ? body.url : "");
        return sendJson(res, result.error ? 400 : 200, result);
    }
    if (route === "GET /api/settings") {
        return sendJson(res, 200, kwic.getSettings());
    }
    if (route === "PUT /api/settings") {
        if (!isAdmin(req)) return sendJson(res, 403, { error: "Only authorized users can change settings: enter the admin key." });
        let body;
        try {
            body = await readJson(req);
        } catch (e) {
            return sendJson(res, 400, { error: "Request must be JSON." });
        }
        const result = kwic.updateSettings(body);
        return sendJson(res, result.errors.length ? 400 : 200, result);
    }
    return sendJson(res, 404, { error: "Not found" });
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    try {
        if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);

        const file = STATIC_FILES[url.pathname];
        if (req.method !== "GET" || !file) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            return res.end("Not found");
        }
        res.writeHead(200, { "Content-Type": file[1] });
        fs.createReadStream(path.join(ROOT, file[0])).pipe(res);
    } catch (err) {
        console.error(err);
        sendJson(res, 500, { error: "Server error" });
    }
});

server.listen(PORT, () => {
    const s = kwic.getIndex().stats;
    console.log(`KWIC server on http://localhost:${PORT} — ${s.lines} lines, ${s.entries} index entries`);
    if (!process.env.ADMIN_KEY) console.log(`Admin key for changing settings: ${ADMIN_KEY} (set ADMIN_KEY to choose your own)`);
});
