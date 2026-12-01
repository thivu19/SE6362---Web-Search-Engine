// Front end only: sends requests to the KWIC server and renders the responses.
// All KWIC processing (storage, circular shift, alphabetizing, search, ordering,
// paging, suggestions, settings) runs on the server in src/kwic/.

const Api = {
    search(query, options) {
        const params = new URLSearchParams({
            q: query,
            mode: options.mode,
            case: options.caseSensitive ? "1" : "0",
            sort: options.sort,
            page: String(options.page),
            pageSize: String(options.pageSize)
        });
        return request(`/api/search?${params}`);
    },
    suggest(text, mode) {
        return request(`/api/suggest?q=${encodeURIComponent(text)}&mode=${encodeURIComponent(mode)}`);
    },
    addLines(text, mode) {
        return request("/api/lines", jsonOptions("POST", { text, mode }));
    },
    deleteLine(line) {
        return request(`/api/lines?line=${encodeURIComponent(line)}`, { method: "DELETE" });
    },
    index() {
        return request("/api/index");
    },
    settings() {
        return request("/api/settings");
    },
    saveSettings(changes, adminKey) {
        const options = jsonOptions("PUT", changes);
        options.headers["X-Admin-Key"] = adminKey;
        return request("/api/settings", options);
    },
    recordAccess(url) {
        const body = JSON.stringify({ url });
        if (navigator.sendBeacon && navigator.sendBeacon("/api/access", new Blob([body], { type: "application/json" }))) return;
        fetch("/api/access", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
    }
};

function jsonOptions(method, body) {
    return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

async function request(url, options) {
    const res = await fetch(url, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
        const message = body.error || (body.errors && body.errors.join("; ")) || `Request failed (${res.status})`;
        throw new Error(message);
    }
    return body;
}

// Rendering helpers

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function table(headers, rows) {
    return `<div class="kwic-table"><table><thead><tr>${headers.map(h => `<th>${h}</th>`).join("")}</tr></thead>` +
        `<tbody>${rows.join("")}</tbody></table></div>`;
}

function row(cells, className) {
    return `<tr${className ? ` class="${className}"` : ""}>${cells.map(c => `<td>${c}</td>`).join("")}</tr>`;
}

// A clickable hyperlink to the result's website (FR16); opening it is counted for the
// "most frequently accessed" order (FR18).
function link(url) {
    return url
        ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener" data-track="1">${escapeHtml(url)}</a>`
        : "—";
}

function shiftHtml(keyword, context) {
    return `<b>${escapeHtml(keyword)}</b> ${escapeHtml(context)}`;
}

// KWIC line (NFR8): a fixed number of words before and after the keyword, keyword in bold
function kwicHtml(e) {
    return `<span class="kwic-line"><span class="kwic-before">${escapeHtml(e.before)}</span>` +
        `<b>${escapeHtml(e.keyword)}</b><span class="kwic-after">${escapeHtml(e.after)}</span></span>`;
}

function step(title, call, body) {
    return `<h3>${title}</h3><p class="kwic-call">${call}</p>${body}`;
}

function plural(n, word) {
    if (n === 1) return `${n} ${word}`;
    return `${n} ${word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;
}

const MODE_TEXT = {
    phrase: "Phrase: results start with these words in order.",
    or: "OR: URLs whose line contains at least one of the keywords. Use \"quotes\" for a phrase.",
    and: "AND: URLs whose line contains every keyword. Use \"quotes\" for a phrase.",
    not: "NOT: URLs whose line contains none of the keywords. Use \"quotes\" for a phrase."
};

const SORT_TEXT = { alpha: "alphabetical order", frequency: "most frequently accessed first" };

// Search

const searchState = { query: "", page: 1 };

function currentOptions() {
    return {
        mode: document.getElementById("modeSelect").value,
        caseSensitive: document.getElementById("caseCheckbox").checked,
        sort: document.getElementById("sortSelect").value,
        pageSize: Number(document.getElementById("pageSizeSelect").value),
        page: searchState.page
    };
}

function renderEngines(engines) {
    if (!engines || engines.length < 2 && engines.every(e => e.status === "ok")) return "";
    const items = engines.map(e => e.status === "ok"
        ? `<li class="engine-ok">${escapeHtml(e.name)}: ${plural(e.count, "result")}${e.ms !== null ? ` in ${e.ms} ms` : ""}</li>`
        : `<li class="engine-failed">${escapeHtml(e.name)}: unavailable (${escapeHtml(e.error)}) — results from the other engines are shown</li>`);
    return `<ul class="engine-status" aria-label="Search engines">${items.join("")}</ul>`;
}

function renderCorrection(correction) {
    if (!correction) return "";
    const typos = correction.typos.map(t => `"${escapeHtml(t.word)}"`).join(", ");
    return `<p class="kwic-correction">Did you mean <a href="#search" data-correction="${escapeHtml(correction.query)}">` +
        `${escapeHtml(correction.query)}</a>? Possible typo: ${typos} ` +
        `${correction.typos.length === 1 ? "is not a keyword" : "are not keywords"} in the index.</p>`;
}

function renderPager(data) {
    if (data.totalPages <= 1) return "";
    const buttons = [];
    buttons.push(`<button type="button" data-page="${data.page - 1}" ${data.page === 1 ? "disabled" : ""}>‹ Previous</button>`);
    for (let p = 1; p <= data.totalPages; p++) {
        if (p !== 1 && p !== data.totalPages && Math.abs(p - data.page) > 2) {
            if (Math.abs(p - data.page) === 3) buttons.push(`<span class="pager-gap">…</span>`);
            continue;
        }
        buttons.push(`<button type="button" data-page="${p}" ${p === data.page ? "aria-current=\"page\" class=\"current\"" : ""}>${p}</button>`);
    }
    buttons.push(`<button type="button" data-page="${data.page + 1}" ${data.page === data.totalPages ? "disabled" : ""}>Next ›</button>`);
    return `<nav class="pager" aria-label="Result pages">${buttons.join("")}</nav>`;
}

function renderSearch(data) {
    const container = document.getElementById("kwicResults");
    const q = escapeHtml(data.query.trim());
    const s = data.stats;
    const modeName = data.mode === "phrase" ? "phrase" : `${data.mode.toUpperCase()} keywords`;
    const meta = `<p class="kwic-meta">${escapeHtml(modeName)} · whole words, ${data.caseSensitive ? "case-sensitive" : "ignoring case"} · ` +
        `${escapeHtml(SORT_TEXT[data.sort])} · ${data.elapsedMs.toFixed(2)} ms on the server · ` +
        `index holds ${s.lines} lines and ${s.entries} entries</p>`;
    const header = renderCorrection(data.correction) + renderEngines(data.engines);

    if (!data.total) {
        container.innerHTML = `<p class="kwic-summary">No results for "${q}"</p>${meta}${header}` +
            `<p class="kwic-message">No index entry matches these words. ` +
            `Noise words (such as "the" or "of") are never keywords. Try fewer words, a different keyword or another search mode.</p>`;
        return;
    }

    const first = data.pageSize ? (data.page - 1) * data.pageSize + 1 : 1;
    const last = first + data.results.length - 1;
    const range = data.totalPages > 1 ? ` (showing ${first}–${last}, page ${data.page} of ${data.totalPages})` : "";
    const unit = data.mode === "phrase" ? "result" : "URL";

    const lineRows = data.lines.map(l =>
        row([l.line, l.words.length, l.words.map(escapeHtml).join(" | "), link(l.url)]));

    const shiftRows = [];
    data.lines.forEach(l => l.shifts.forEach(sh => {
        const [firstWord, ...rest] = sh.text.split(" ");
        shiftRows.push(row([l.line, sh.shift, shiftHtml(firstWord, rest.join(" "))]));
    }));

    const sortedRows = data.sortedEntries.map(e => row([e.position, e.line, shiftHtml(e.keyword, e.context)]));
    const multiEngine = data.engines && data.engines.length > 1;
    const engineCell = r => (multiEngine ? [escapeHtml((r.engines || []).join(", "))] : []);
    const engineHead = multiEngine ? ["Engines"] : [];

    let output;
    if (data.mode === "phrase") {
        const rows = data.results.map(r =>
            row([`<b>${escapeHtml(r.keyword)}</b>`, escapeHtml(r.context), kwicHtml(r), escapeHtml(r.description), link(r.url), r.accessCount, ...engineCell(r)]));
        output = step("Step 4: Output", "Alphabetizer.getMatches(words) → ResultOrganizer.organize → Output.getEntry(i)",
            table(["Keyword", "Context", "Keyword in context", "Description", "URL", "Visits", ...engineHead], rows));
    } else {
        const rows = data.results.map(r => {
            const entries = r.entries.length
                ? r.entries.map(kwicHtml).join("")
                : "<span class=\"muted\">— (contains none of the keywords)</span>";
            const matched = r.matched.length ? r.matched.map(m => `<code>${escapeHtml(m)}</code>`).join(" ") : "—";
            return row([escapeHtml(r.description), link(r.url), matched, entries, r.accessCount, ...engineCell(r)]);
        });
        output = step("Step 4: Output", "Retriever.retrieve(terms, mode) → ResultOrganizer.organize → Output.getUrlResult(l)",
            table(["Description", "URL", "Matched", "KWIC entries", "Visits", ...engineHead], rows));
    }

    const steps = data.lines.length ? `
        ${step("Step 1: Input", "Input.getNextLine() → LineStorage.setLine(words, url)",
            `<p>${plural(s.lines, "line")} stored. Lines of the results on this page:</p>` +
            table(["Line", "Words", "Stored words", "URL"], lineRows))}
        ${step("Step 2: Circular Shift", "CircularShift.setShifts(l)",
            `<p>${s.shifts} shifts kept, ${s.noiseShifts} dropped for starting with a noise word. Kept shifts of these lines:</p>` +
            table(["Line", "Shift #", "Shift"], shiftRows))}
        ${step("Step 3: Alphabetize", "Alphabetizer.alph(first, last) — merged into the sorted index",
            `<p>Sorted positions of these lines' shifts (full index is in the Index section below):</p>` +
            table(["Position", "Line", "Shift"], sortedRows))}` : "";

    container.innerHTML = `
        <p class="kwic-summary">${plural(data.total, unit)} for "${q}"${range}</p>
        ${meta}
        ${header}
        ${renderPager(data)}
        ${steps}
        ${output}
        ${renderPager(data)}
    `;
}

async function runSearch(query, page = 1, scroll = true) {
    if (!query || !query.trim()) return;
    hideSuggestions();
    searchState.query = query;
    searchState.page = page;
    const container = document.getElementById("kwicResults");
    try {
        renderSearch(await Api.search(query, currentOptions()));
    } catch (err) {
        container.innerHTML = `<p class="kwic-message">${escapeHtml(err.message)}</p>`;
    }
    if (scroll) container.scrollIntoView({ behavior: "smooth", block: "start" });
}

// Suggestions as you type (FR22)

let suggestTimer = null;
let suggestIndex = -1;

function hideSuggestions() {
    const list = document.getElementById("suggestList");
    list.hidden = true;
    list.innerHTML = "";
    suggestIndex = -1;
    document.getElementById("searchInput").setAttribute("aria-expanded", "false");
    document.getElementById("searchInput").removeAttribute("aria-activedescendant");
}

function showSuggestions(items) {
    const list = document.getElementById("suggestList");
    const input = document.getElementById("searchInput");
    if (!items.length) return hideSuggestions();
    list.innerHTML = items.map((s, k) =>
        `<li role="option" id="suggest-${k}" data-text="${escapeHtml(s.text)}">${escapeHtml(s.text)}` +
        `<span class="suggest-count">${plural(s.count, "entry")}</span></li>`).join("");
    list.hidden = false;
    suggestIndex = -1;
    input.setAttribute("aria-expanded", "true");
}

function moveSuggestion(delta) {
    const options = [...document.querySelectorAll("#suggestList li")];
    if (!options.length) return false;
    suggestIndex = (suggestIndex + delta + options.length) % options.length;
    options.forEach((o, k) => o.setAttribute("aria-selected", String(k === suggestIndex)));
    document.getElementById("searchInput").setAttribute("aria-activedescendant", options[suggestIndex].id);
    return true;
}

function chooseSuggestion(text) {
    const input = document.getElementById("searchInput");
    input.value = text;
    hideSuggestions();
    runSearch(text);
}

function requestSuggestions() {
    clearTimeout(suggestTimer);
    const text = document.getElementById("searchInput").value;
    if (!text.trim()) return hideSuggestions();
    suggestTimer = setTimeout(async () => {
        try {
            const data = await Api.suggest(text, document.getElementById("modeSelect").value);
            if (document.getElementById("searchInput").value === text) showSuggestions(data.suggestions);
        } catch (err) {
            hideSuggestions();
        }
    }, 150);
}

// Add lines

async function submitLines() {
    const textarea = document.getElementById("linesInput");
    const status = document.getElementById("addStatus");
    const button = document.getElementById("addButton");
    const mode = document.querySelector("input[name=indexMode]:checked").value;
    if (!textarea.value.trim()) {
        status.textContent = "Enter at least one line.";
        return;
    }
    button.disabled = true;
    try {
        const data = await Api.addLines(textarea.value, mode);
        let html = `${plural(data.added.length, "line")} added and indexed` +
            (data.added.length ? ` (lines ${data.added.map(l => l.line).join(", ")})` : "") +
            ` · ${data.mode} mode, ${data.elapsedMs.toFixed(1)} ms.`;
        if (data.rejected.length) {
            html += ` ${plural(data.rejected.length, "line")} skipped:<ul>` +
                data.rejected.map(r => `<li>${escapeHtml(r.text)} — ${escapeHtml(r.reason)}</li>`).join("") + "</ul>";
        }
        status.innerHTML = html;
        if (data.added.length) textarea.value = "";
        refreshIndexViews();
    } catch (err) {
        status.textContent = err.message;
    } finally {
        button.disabled = false;
    }
}

// Delete a line with its URL and description (FR17)

async function deleteLine(line, text) {
    const status = document.getElementById("deleteStatus");
    if (!window.confirm(`Delete line ${line} and its URL?\n\n"${text}"`)) return;
    try {
        const data = await Api.deleteLine(line);
        status.textContent = `Deleted line ${line}: "${data.deleted[0].text}". Lines after it were renumbered.`;
        refreshIndexViews();
        if (searchState.query) runSearch(searchState.query, searchState.page, false);
    } catch (err) {
        status.textContent = err.message;
    }
}

// Index contents (all stored lines + full sorted index)

async function refreshIndexViews() {
    const statsEl = document.getElementById("indexStats");
    try {
        const data = await Api.index();
        document.getElementById("linesBody").innerHTML = table(["Line", "Text", "Words", "URL", ""],
            data.lines.map(l => row([l.line, escapeHtml(l.text), l.words.length, link(l.url),
                `<button type="button" class="delete-button" data-line="${l.line}" data-text="${escapeHtml(l.text)}" ` +
                `aria-label="Delete line ${l.line}">Delete</button>`])));
        document.getElementById("indexBody").innerHTML = table(["Position", "Keyword", "Context", "Keyword in context", "Line", "URL"],
            data.entries.map(e => row([e.position, `<b>${escapeHtml(e.keyword)}</b>`, escapeHtml(e.context), kwicHtml(e), e.line, link(e.url)])));
        const stats = data.stats;
        statsEl.textContent = `${plural(stats.lines, "line")} stored · ${stats.shifts} circular shifts kept · ` +
            `${stats.noiseShifts} dropped as noise · ${stats.entries} entries in the sorted index.`;
    } catch (err) {
        statsEl.textContent = `Could not load the index: ${err.message}`;
    }
}

// Settings (NFR11)

function engineRow(engine) {
    const div = document.createElement("div");
    div.className = "engine-row";
    div.innerHTML = `
        <label><span>Name</span><input type="text" class="engine-name" maxlength="60" value="${escapeHtml(engine.name)}"></label>
        <label><span>Type</span><select class="engine-type">
            <option value="kwic" ${engine.type === "kwic" ? "selected" : ""}>This KWIC index</option>
            <option value="remote" ${engine.type === "remote" ? "selected" : ""}>Remote KWIC server</option>
        </select></label>
        <label><span>URL</span><input type="url" class="engine-url" placeholder="http://localhost:3001" value="${escapeHtml(engine.url || "")}"></label>
        <label class="check-option"><input type="checkbox" class="engine-enabled" ${engine.enabled ? "checked" : ""}><span>On</span></label>
        <button type="button" class="delete-button engine-remove" aria-label="Remove engine">Remove</button>`;
    const type = div.querySelector(".engine-type");
    const url = div.querySelector(".engine-url");
    const sync = () => { url.disabled = type.value !== "remote"; };
    type.addEventListener("change", sync);
    sync();
    div.querySelector(".engine-remove").addEventListener("click", () => div.remove());
    return div;
}

function applySearchDefaults(search) {
    document.getElementById("modeSelect").value = search.mode;
    document.getElementById("sortSelect").value = search.sort;
    document.getElementById("pageSizeSelect").value = String(search.pageSize);
    document.getElementById("caseCheckbox").checked = search.caseSensitive;
    updateModeHint();
}

function fillSettings(s) {
    document.getElementById("noiseInput").value = s.noiseWords.join("\n");
    document.getElementById("symbolsInput").value = s.symbols;
    document.getElementById("defaultMode").value = s.search.mode;
    document.getElementById("defaultSort").value = s.search.sort;
    document.getElementById("defaultPageSize").value = String(s.search.pageSize);
    document.getElementById("defaultCase").checked = s.search.caseSensitive;
    document.getElementById("timeoutInput").value = s.engineTimeoutMs;
    const list = document.getElementById("enginesList");
    list.innerHTML = "";
    s.engines.forEach(e => list.appendChild(engineRow(e)));
}

async function loadSettings() {
    try {
        const s = await Api.settings();
        fillSettings(s);
        applySearchDefaults(s.search);
    } catch (err) {
        document.getElementById("settingsStatus").textContent = `Could not load the settings: ${err.message}`;
    }
}

async function saveSettings() {
    const status = document.getElementById("settingsStatus");
    const button = document.getElementById("saveSettingsButton");
    const changes = {
        noiseWords: document.getElementById("noiseInput").value.split(/[\s,]+/).filter(Boolean),
        symbols: document.getElementById("symbolsInput").value,
        search: {
            mode: document.getElementById("defaultMode").value,
            sort: document.getElementById("defaultSort").value,
            pageSize: Number(document.getElementById("defaultPageSize").value),
            caseSensitive: document.getElementById("defaultCase").checked
        },
        engines: [...document.querySelectorAll("#enginesList .engine-row")].map(r => ({
            name: r.querySelector(".engine-name").value,
            type: r.querySelector(".engine-type").value,
            url: r.querySelector(".engine-type").value === "remote" ? r.querySelector(".engine-url").value : null,
            enabled: r.querySelector(".engine-enabled").checked
        })),
        engineTimeoutMs: Number(document.getElementById("timeoutInput").value)
    };
    button.disabled = true;
    try {
        const data = await Api.saveSettings(changes, document.getElementById("adminKeyInput").value);
        fillSettings(data.settings);
        applySearchDefaults(data.settings.search);
        status.textContent = data.rebuilt
            ? `Settings saved. The index was re-created: ${data.stats.lines} lines, ${data.stats.entries} entries.`
            : "Settings saved.";
        refreshIndexViews();
    } catch (err) {
        status.textContent = err.message;
    } finally {
        button.disabled = false;
    }
}

function updateModeHint() {
    document.getElementById("modeHint").textContent = MODE_TEXT[document.getElementById("modeSelect").value];
}

// Page wiring

document.addEventListener("DOMContentLoaded", () => {
    const input = document.getElementById("searchInput");

    document.getElementById("searchForm").addEventListener("submit", e => {
        e.preventDefault();
        if (suggestIndex >= 0) {
            const chosen = document.querySelectorAll("#suggestList li")[suggestIndex];
            if (chosen) input.value = chosen.dataset.text;
        }
        runSearch(input.value);
    });

    input.addEventListener("input", requestSuggestions);
    input.addEventListener("keydown", e => {
        if (e.key === "ArrowDown" && moveSuggestion(1)) e.preventDefault();
        else if (e.key === "ArrowUp" && moveSuggestion(-1)) e.preventDefault();
        else if (e.key === "Escape") hideSuggestions();
    });
    input.addEventListener("blur", () => setTimeout(hideSuggestions, 150));
    document.getElementById("suggestList").addEventListener("mousedown", e => {
        const li = e.target.closest("li[data-text]");
        if (li) {
            e.preventDefault();
            chooseSuggestion(li.dataset.text);
        }
    });

    // Changing an option re-runs the current search from page 1
    ["modeSelect", "sortSelect", "pageSizeSelect", "caseCheckbox"].forEach(id => {
        document.getElementById(id).addEventListener("change", () => {
            updateModeHint();
            if (searchState.query) runSearch(searchState.query, 1, false);
        });
    });

    document.querySelectorAll(".suggestions a[data-query]").forEach(a => {
        a.addEventListener("click", e => {
            e.preventDefault();
            input.value = a.dataset.query;
            document.getElementById("modeSelect").value = "phrase";
            updateModeHint();
            runSearch(a.dataset.query);
        });
    });

    document.getElementById("kwicResults").addEventListener("click", e => {
        const pageButton = e.target.closest("button[data-page]");
        if (pageButton) return runSearch(searchState.query, Number(pageButton.dataset.page));
        const correction = e.target.closest("a[data-correction]");
        if (correction) {
            e.preventDefault();
            input.value = correction.dataset.correction;
            runSearch(correction.dataset.correction);
        }
    });

    // Count opened result links (FR18); middle-click opens count too
    const track = e => {
        const a = e.target.closest("a[data-track]");
        if (a && (e.type === "click" || e.button === 1)) Api.recordAccess(a.getAttribute("href"));
    };
    document.addEventListener("click", track);
    document.addEventListener("auxclick", track);

    document.getElementById("linesBody").addEventListener("click", e => {
        const button = e.target.closest("button[data-line]");
        if (button) deleteLine(Number(button.dataset.line), button.dataset.text);
    });

    document.getElementById("addForm").addEventListener("submit", e => {
        e.preventDefault();
        submitLines();
    });

    document.getElementById("addEngineButton").addEventListener("click", () => {
        document.getElementById("enginesList").appendChild(engineRow({ name: "", type: "remote", url: "", enabled: true }));
    });

    document.getElementById("settingsForm").addEventListener("submit", e => {
        e.preventDefault();
        saveSettings();
    });

    updateModeHint();
    loadSettings();
    refreshIndexViews();
});
