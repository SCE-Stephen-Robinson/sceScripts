/* ================================================================
   Risk Ranking — spreadsheet viewer / editor
   ================================================================ */

// ── State ──────────────────────────────────────────────────────
const state = {
    headers: [],
    rows: [],           // 2-D array of raw values
    formats: {},        // key "r,c" → {bold,italic,underline,color,bg}
    hiddenCols: new Set(),
    frozenCols: new Set(),   // set of column indices to freeze
    frozenRows: 0,
    condRules: [],      // [{col,op,v1,v2,textColor,bgColor}]
    selection: null,     // {r,c}  anchor
    selEnd: null,        // {r,c}  end of range (shift-click)
};

// ── DOM refs ───────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const uploadArea    = $("upload-area");
const workspace     = $("workspace");
const dropZone      = $("drop-zone");
const fileInput     = $("file-input");
const thead         = $("sheet-thead");
const tbody         = $("sheet-tbody");
const fbSelection   = $("fb-selection");
const fbInfo        = $("fb-info");

// ── Upload handling ────────────────────────────────────────────
dropZone.addEventListener("click", () => fileInput.click());
dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
});
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener("change", () => {
    if (fileInput.files.length) handleFile(fileInput.files[0]);
});

function handleFile(file) {
    if (!file.name.endsWith(".xlsx")) {
        showUploadError("Only .xlsx files are supported.");
        return;
    }
    const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
    hideUploadError();
    showProgress(`Uploading… 0%  (${sizeMB} MB)`, 0);

    const form = new FormData();
    form.append("file", file);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/tools/risk-ranking/upload/");

    xhr.upload.addEventListener("progress", (e) => {
        if (e.lengthComputable) {
            const pct = Math.round((e.loaded / e.total) * 100);
            showProgress(`Uploading… ${pct}%`, pct);
        }
    });

    xhr.upload.addEventListener("load", () => {
        showProgress("Processing file…", 100, true);
    });

    xhr.addEventListener("load", () => {
        hideProgress();
        let data;
        try { data = JSON.parse(xhr.responseText); } catch {
            showUploadError("Invalid response from server.");
            return;
        }
        if (xhr.status !== 200) {
            showUploadError(data.error || "Upload failed.");
            return;
        }

        state.headers = data.headers;
        state.rows = data.rows;
        state.formats = {};
        state.hiddenCols.clear();
        state.frozenCols.clear();
        state.frozenRows = 0;
        state.condRules = [];
        state.selection = null;
        state.selEnd = null;
        $("file-name").textContent = data.filename;
        $("file-stats").textContent = `${data.totalRows} rows × ${data.totalCols} cols`;

        uploadArea.hidden = true;
        workspace.hidden = false;
        renderTable();
        updateFeedback();
    });

    xhr.addEventListener("error", () => {
        hideProgress();
        showUploadError("Upload failed. Please check your connection and try again.");
    });

    xhr.addEventListener("timeout", () => {
        hideProgress();
        showUploadError("Upload timed out. The file may be too large.");
    });

    xhr.timeout = 120000;
    xhr.send(form);
}

function showProgress(text, pct, indeterminate = false) {
    const el = $("upload-progress");
    const fill = $("progress-fill");
    const status = $("progress-status");
    el.hidden = false;
    status.textContent = text;
    if (indeterminate) {
        fill.style.width = "";
        fill.classList.add("indeterminate");
    } else {
        fill.classList.remove("indeterminate");
        fill.style.width = pct + "%";
    }
}

function hideProgress() {
    $("upload-progress").hidden = false;
    $("progress-fill").classList.remove("indeterminate");
    $("progress-fill").style.width = "100%";
    $("progress-status").textContent = "Done!";
    setTimeout(() => { $("upload-progress").hidden = true; }, 400);
}

function showUploadError(msg) {
    const el = $("upload-error");
    el.textContent = msg;
    el.hidden = false;
}
function hideUploadError() {
    $("upload-error").hidden = true;
}

function resetWorkspace() {
    workspace.hidden = true;
    uploadArea.hidden = false;
    fileInput.value = "";
    thead.innerHTML = "";
    tbody.innerHTML = "";
}

// ── Table rendering ────────────────────────────────────────────
const CHUNK_SIZE = 100;
let renderAbort = null;

function renderTable() {
    renderHead();
    renderBody();
}

function renderHead() {
    thead.innerHTML = "";
    const tr = document.createElement("tr");

    const corner = document.createElement("th");
    corner.className = "row-num";
    corner.textContent = "#";
    tr.appendChild(corner);

    state.headers.forEach((h, ci) => {
        if (state.hiddenCols.has(ci)) return;
        const th = document.createElement("th");
        th.textContent = h;
        th.dataset.col = ci;

        const handle = document.createElement("div");
        handle.className = "col-resize-handle";
        handle.addEventListener("mousedown", (e) => startColResize(e, ci));
        th.appendChild(handle);

        tr.appendChild(th);
    });
    thead.appendChild(tr);
}

function buildRowHTML(row, ri) {
    const visibleCols = [];
    state.headers.forEach((_, ci) => {
        if (state.hiddenCols.has(ci)) return;
        const val = row[ci] ?? "";
        const escaped = String(val).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
        visibleCols.push(`<td data-row="${ri}" data-col="${ci}">${escaped}</td>`);
    });
    return `<tr><td class="row-num">${ri + 1}</td>${visibleCols.join("")}</tr>`;
}

function renderBody() {
    if (renderAbort) renderAbort.abort();
    const controller = new AbortController();
    renderAbort = controller;

    tbody.innerHTML = "";
    const total = state.rows.length;

    if (total === 0) {
        fbSelection.textContent = "No data rows found.";
        return;
    }

    let offset = 0;
    const chunks = [];

    const hasFormats = Object.keys(state.formats).length > 0;
    const hasCondRules = state.condRules.length > 0;

    function renderChunk() {
        if (controller.signal.aborted) return;

        const start = offset;
        const end = Math.min(offset + CHUNK_SIZE, total);
        const htmlParts = [];
        for (let i = offset; i < end; i++) {
            htmlParts.push(buildRowHTML(state.rows[i], i));
        }
        tbody.insertAdjacentHTML("beforeend", htmlParts.join(""));
        offset = end;

        if (hasFormats || hasCondRules) {
            for (let ri = start; ri < end; ri++) {
                state.headers.forEach((_, ci) => {
                    if (state.hiddenCols.has(ci)) return;
                    const needsFmt = hasFormats && state.formats[fmtKey(ri, ci)];
                    const needsCond = hasCondRules && state.condRules.some((r) => r.col === ci);
                    if (!needsFmt && !needsCond) return;
                    const td = getCellTd(ri, ci);
                    if (!td) return;
                    if (needsFmt) applyCellFormat(td, ri, ci);
                    if (needsCond) applyConditionalFormat(td, ri, ci);
                });
            }
        }

        const pct = Math.round((offset / total) * 100);
        fbSelection.textContent = `Rendering… ${pct}%  (${offset} / ${total} rows)`;

        if (offset < total) {
            setTimeout(renderChunk, 0);
        } else {
            fbSelection.textContent = "No selection";
            fbInfo.textContent = "";
        }
    }

    renderChunk();
}

// ── Inline cell editing ────────────────────────────────────────
function startCellEdit(td, ri, ci) {
    if (td.querySelector("input")) return;
    const old = state.rows[ri][ci] ?? "";
    const input = document.createElement("input");
    input.type = "text";
    input.value = old;
    input.className = "input";
    Object.assign(input.style, {
        width: "100%", padding: ".2rem", margin: "-.2rem",
        fontSize: "inherit", fontFamily: "inherit",
        border: `.0625rem solid var(--accent)`, borderRadius: ".25rem",
    });
    td.textContent = "";
    td.appendChild(input);
    input.focus();
    input.select();

    const commit = () => {
        state.rows[ri][ci] = input.value;
        td.textContent = input.value;
        applyCellFormat(td, ri, ci);
        applyConditionalFormat(td, ri, ci);
        updateFeedback();
    };
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); input.blur(); }
        if (e.key === "Escape") { input.value = old; input.blur(); }
    });
}

// ── Cell formatting helpers ────────────────────────────────────
function fmtKey(r, c) { return `${r},${c}`; }

function getCellFormat(r, c) {
    return state.formats[fmtKey(r, c)] || {};
}

function setCellFormat(r, c, props) {
    const key = fmtKey(r, c);
    state.formats[key] = { ...(state.formats[key] || {}), ...props };
}

function applyCellFormat(td, r, c) {
    const f = getCellFormat(r, c);
    td.style.fontWeight = f.bold ? "700" : "";
    td.style.fontStyle = f.italic ? "italic" : "";
    td.style.textDecoration = f.underline ? "underline" : "";
    td.style.color = f.color || "";
    td.style.backgroundColor = f.bg || "";
}

// ── Conditional formatting ─────────────────────────────────────
function evalCondition(value, rule) {
    const v = String(value).trim();
    const num = parseFloat(v);
    const v1 = parseFloat(rule.v1);
    const v2 = parseFloat(rule.v2);

    switch (rule.op) {
        case "gt":        return !isNaN(num) && num > v1;
        case "lt":        return !isNaN(num) && num < v1;
        case "eq":        return v === rule.v1 || (!isNaN(num) && num === v1);
        case "neq":       return v !== rule.v1 && (isNaN(num) || num !== v1);
        case "contains":  return v.toLowerCase().includes(rule.v1.toLowerCase());
        case "between":   return !isNaN(num) && num >= v1 && num <= v2;
        case "empty":     return v === "";
        case "not_empty": return v !== "";
        default:          return false;
    }
}

function applyConditionalFormat(td, r, c) {
    for (const rule of state.condRules) {
        if (rule.col !== c) continue;
        const matches = rule.op === "neq_col"
            ? String(state.rows[r][c] ?? "").trim() !== String(state.rows[r][rule.refCol] ?? "").trim()
            : evalCondition(state.rows[r][c], rule);
        if (matches) {
            if (rule.textColor) td.style.color = rule.textColor;
            if (rule.bgColor)   td.style.backgroundColor = rule.bgColor;
        }
    }
}

function reapplyAllConditional() {
    const affectedCols = new Set(state.condRules.map((r) => r.col));
    if (affectedCols.size === 0) {
        // Rules were cleared — refresh all visible rows via targeted queries
        for (let ri = 0; ri < state.rows.length; ri++) {
            state.headers.forEach((_, ci) => {
                const td = getCellTd(ri, ci);
                if (td) { applyCellFormat(td, ri, ci); }
            });
        }
        return;
    }
    for (let ri = 0; ri < state.rows.length; ri++) {
        for (const ci of affectedCols) {
            const td = getCellTd(ri, ci);
            if (td) {
                applyCellFormat(td, ri, ci);
                applyConditionalFormat(td, ri, ci);
            }
        }
    }
}

// ── Selection ──────────────────────────────────────────────────
let isSelecting = false;
let prevSelRange = null;   // cached {rMin,rMax,cMin,cMax} for fast clear

function onCellMouseDown(e, r, c) {
    if (e.target.tagName === "INPUT") return;
    e.preventDefault();
    if (e.shiftKey && state.selection) {
        state.selEnd = { r, c };
    } else {
        state.selection = { r, c };
        state.selEnd = null;
    }
    isSelecting = true;
    document.addEventListener("mouseup", onMouseUp, { once: true });
    paintSelection();
    updateFeedback();
}

function onCellMouseOver(e, r, c) {
    if (!isSelecting) return;
    if (state.selEnd && state.selEnd.r === r && state.selEnd.c === c) return;
    state.selEnd = { r, c };
    paintSelection();
    updateFeedback();
}

function onMouseUp() {
    isSelecting = false;
}

function getCellTd(r, c) {
    return tbody.querySelector(`td[data-row="${r}"][data-col="${c}"]`);
}

function clearPrevSelection() {
    if (!prevSelRange) return;
    const { rMin, rMax, cMin, cMax } = prevSelRange;
    for (let r = rMin; r <= rMax; r++) {
        for (let c = cMin; c <= cMax; c++) {
            const td = getCellTd(r, c);
            if (td) td.classList.remove("selected", "sel-range");
        }
    }
    prevSelRange = null;
}

function paintSelection() {
    clearPrevSelection();
    if (!state.selection) return;

    const { r: r1, c: c1 } = state.selection;
    const { r: r2, c: c2 } = state.selEnd || state.selection;
    const rMin = Math.min(r1, r2), rMax = Math.max(r1, r2);
    const cMin = Math.min(c1, c2), cMax = Math.max(c1, c2);

    for (let r = rMin; r <= rMax; r++) {
        for (let c = cMin; c <= cMax; c++) {
            if (state.hiddenCols.has(c)) continue;
            const td = getCellTd(r, c);
            if (td) td.classList.add(r === r1 && c === c1 ? "selected" : "sel-range");
        }
    }
    prevSelRange = { rMin, rMax, cMin, cMax };
}

function forEachSelected(fn) {
    if (!state.selection) return;
    const { r: r1, c: c1 } = state.selection;
    const { r: r2, c: c2 } = state.selEnd || state.selection;
    const rMin = Math.min(r1, r2), rMax = Math.max(r1, r2);
    const cMin = Math.min(c1, c2), cMax = Math.max(c1, c2);
    for (let r = rMin; r <= rMax; r++) {
        for (let c = cMin; c <= cMax; c++) {
            fn(r, c);
        }
    }
}

// ── Feedback bar ───────────────────────────────────────────────
function updateFeedback() {
    if (!state.selection) {
        fbSelection.textContent = "No selection";
        fbInfo.textContent = "";
        return;
    }
    const { r: r1, c: c1 } = state.selection;
    const { r: r2, c: c2 } = state.selEnd || state.selection;
    const rMin = Math.min(r1, r2), rMax = Math.max(r1, r2);
    const cMin = Math.min(c1, c2), cMax = Math.max(c1, c2);

    if (rMin === rMax && cMin === cMax) {
        fbSelection.textContent = `Cell ${colLabel(c1)}${r1 + 1}`;
        const val = state.rows[r1]?.[c1];
        fbInfo.textContent = val !== undefined ? `Value: ${val}` : "";
    } else {
        const count = (rMax - rMin + 1) * (cMax - cMin + 1);
        fbSelection.textContent = `${colLabel(cMin)}${rMin + 1}:${colLabel(cMax)}${rMax + 1}  (${count} cells)`;

        let sum = 0, numCount = 0;
        forEachSelected((r, c) => {
            const n = parseFloat(state.rows[r]?.[c]);
            if (!isNaN(n)) { sum += n; numCount++; }
        });
        fbInfo.textContent = numCount ? `Sum: ${round(sum)}  Avg: ${round(sum / numCount)}  Count: ${numCount}` : "";
    }
}

function colLabel(i) {
    let s = "";
    i++;
    while (i > 0) { i--; s = String.fromCharCode(65 + (i % 26)) + s; i = Math.floor(i / 26); }
    return s;
}
function round(n) { return Math.round(n * 1000) / 1000; }

// ── Column resizing ────────────────────────────────────────────
// Uses a dynamic <style> tag to set column width — affects header
// and all body cells instantly via CSS, no DOM walk needed.

let resizeCol = null;
let resizeStart = 0;
let resizeInitW = 0;
let resizeStyleEl = null;
const colWidths = {};

function startColResize(e, ci) {
    e.preventDefault();
    e.stopPropagation();
    resizeCol = ci;
    resizeStart = e.clientX;
    const th = thead.querySelector(`th[data-col="${ci}"]`);
    resizeInitW = th.offsetWidth;
    th.querySelector(".col-resize-handle").classList.add("active");
    document.addEventListener("mousemove", onColResize);
    document.addEventListener("mouseup", endColResize, { once: true });
}

function onColResize(e) {
    const diff = e.clientX - resizeStart;
    const newW = Math.max(48, resizeInitW + diff);
    colWidths[resizeCol] = newW;
    applyColWidthStyles();
}

function endColResize() {
    document.removeEventListener("mousemove", onColResize);
    const handle = thead.querySelector(`th[data-col="${resizeCol}"] .col-resize-handle`);
    if (handle) handle.classList.remove("active");
    resizeCol = null;
}

function applyColWidthStyles() {
    if (resizeStyleEl) resizeStyleEl.remove();
    resizeStyleEl = document.createElement("style");
    const rules = [];
    for (const [col, w] of Object.entries(colWidths)) {
        rules.push(`.sheet-table th[data-col="${col}"],
                     .sheet-table td[data-col="${col}"] {
                         width: ${w}px; min-width: ${w}px; max-width: ${w}px;
                     }`);
    }
    resizeStyleEl.textContent = rules.join("\n");
    document.head.appendChild(resizeStyleEl);
}

// ── Freeze panes ───────────────────────────────────────────────
// Uses a dynamic <style> tag — O(1) regardless of row count.

let freezeStyleEl = null;

// frozenRows is now only set programmatically (no toolbar input)

function applyFreezeStyles() {
    if (freezeStyleEl) freezeStyleEl.remove();
    freezeStyleEl = document.createElement("style");
    const rules = [];

    rules.push(`
        .sheet-table .row-num {
            position: sticky;
            left: 0;
            z-index: 5;
            background: var(--bg);
        }
        .sheet-table thead .row-num {
            z-index: 20;
        }
    `);

    // Frozen columns — arbitrary set, sticky in display order
    if (state.frozenCols.size > 0) {
        const headerThs = thead.querySelectorAll("th:not(.row-num)");
        const rowNumW = thead.querySelector(".row-num")?.offsetWidth || 48;
        let left = rowNumW;

        for (const th of headerThs) {
            const col = +th.dataset.col;
            if (!state.frozenCols.has(col)) continue;
            const w = th.offsetWidth || 80;

            rules.push(`
                .sheet-table th[data-col="${col}"],
                .sheet-table td[data-col="${col}"] {
                    position: sticky;
                    left: ${left}px;
                    z-index: 5;
                    background: var(--surface);
                }
                .sheet-table thead th[data-col="${col}"] {
                    z-index: 20;
                }
            `);
            left += w;
        }
    }

    // Frozen rows
    if (state.frozenRows > 0) {
        const headerH = thead.offsetHeight || 30;
        const rowH = tbody.querySelector("tr")?.offsetHeight || 28;

        for (let i = 0; i < state.frozenRows; i++) {
            const top = headerH + i * rowH;
            rules.push(`
                .sheet-table tbody tr:nth-child(${i + 1}) td {
                    position: sticky;
                    top: ${top}px;
                    z-index: 4;
                    background: var(--surface);
                }
            `);
            if (i === state.frozenRows - 1) {
                rules.push(`
                    .sheet-table tbody tr:nth-child(${i + 1}) td {
                        box-shadow: 0 .125rem 0 0 var(--accent);
                    }
                `);
            }
        }
    }

    freezeStyleEl.textContent = rules.join("\n");
    document.head.appendChild(freezeStyleEl);
}

// ── Toolbar: formatting ────────────────────────────────────────
document.querySelectorAll(".tb-fmt").forEach((btn) => {
    btn.addEventListener("click", () => {
        const prop = btn.dataset.fmt;
        if (!state.selection) return;

        // Determine toggle value from anchor cell
        const anchor = getCellFormat(state.selection.r, state.selection.c);
        const newVal = !anchor[prop];

        forEachSelected((r, c) => setCellFormat(r, c, { [prop]: newVal }));
        refreshSelectedCells();
        btn.classList.toggle("active", newVal);
    });
});

$("fmt-text-color").addEventListener("input", (e) => {
    if (!state.selection) return;
    forEachSelected((r, c) => setCellFormat(r, c, { color: e.target.value }));
    refreshSelectedCells();
});

$("fmt-bg-color").addEventListener("input", (e) => {
    if (!state.selection) return;
    forEachSelected((r, c) => setCellFormat(r, c, { bg: e.target.value }));
    refreshSelectedCells();
});

function refreshSelectedCells() {
    forEachSelected((r, c) => {
        const td = tbody.querySelector(`td[data-row="${r}"][data-col="${c}"]`);
        if (td) {
            applyCellFormat(td, r, c);
            applyConditionalFormat(td, r, c);
        }
    });
}

// ── Toolbar: column management ─────────────────────────────────
$("btn-add-col").addEventListener("click", () => {
    const sel = $("new-col-pos");
    sel.innerHTML = "";
    state.headers.forEach((h, i) => {
        const opt = document.createElement("option");
        opt.value = i;
        opt.textContent = `Before "${h}"`;
        sel.appendChild(opt);
    });
    const optEnd = document.createElement("option");
    optEnd.value = state.headers.length;
    optEnd.textContent = "At the end";
    optEnd.selected = true;
    sel.appendChild(optEnd);
    $("new-col-name").value = "";
    openModal("modal-add-col");
});

function insertColumn(name, pos) {
    state.headers.splice(pos, 0, name);
    state.rows.forEach((row) => row.splice(pos, 0, ""));

    const newFormats = {};
    for (const [key, val] of Object.entries(state.formats)) {
        const [r, c] = key.split(",").map(Number);
        newFormats[fmtKey(r, c >= pos ? c + 1 : c)] = val;
    }
    state.formats = newFormats;

    state.condRules.forEach((rule) => { if (rule.col >= pos) rule.col++; });

    const newHidden = new Set();
    state.hiddenCols.forEach((c) => newHidden.add(c >= pos ? c + 1 : c));
    state.hiddenCols = newHidden;

    const newFrozen = new Set();
    state.frozenCols.forEach((c) => newFrozen.add(c >= pos ? c + 1 : c));
    state.frozenCols = newFrozen;
}

$("confirm-add-col").addEventListener("click", () => {
    const name = $("new-col-name").value.trim();
    if (!name) return;
    insertColumn(name, parseInt($("new-col-pos").value));
    closeModal("modal-add-col");
    renderTable();
    updateFeedback();
});

$("auto-add-cols").addEventListener("click", () => {
    const anchor = state.headers.findIndex(
        (h) => h.toLowerCase().trim() === "total risk score"
    );
    if (anchor === -1) {
        alert('Column "Total Risk Score" not found in the spreadsheet.');
        return;
    }
    insertColumn("New Risk Score", anchor + 1);
    insertColumn("Notes", anchor + 2);

    // Pre-fill New Risk Score with Total Risk Score values
    const trsIdx = anchor;
    const nrsIdx = anchor + 1;
    for (let ri = 0; ri < state.rows.length; ri++) {
        state.rows[ri][nrsIdx] = state.rows[ri][trsIdx] ?? "";
    }

    closeModal("modal-add-col");
    renderTable();
    updateFeedback();
});

// ── Column Manager ─────────────────────────────────────────────
$("btn-col-mgr").addEventListener("click", openColumnManager);

function openColumnManager() {
    const body = $("col-mgr-body");
    body.innerHTML = "";
    state.headers.forEach((h, i) => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
            <td>
                <span class="col-mgr-col-name">${h}</span>
                <span class="col-mgr-col-idx">(${colLabel(i)})</span>
            </td>
            <td><input type="checkbox" data-col="${i}" data-prop="visible" ${state.hiddenCols.has(i) ? "" : "checked"}></td>
            <td><input type="checkbox" data-col="${i}" data-prop="frozen" ${state.frozenCols.has(i) ? "checked" : ""}></td>
        `;
        body.appendChild(tr);
    });

    body.onclick = (e) => {
        const cb = e.target.closest("input[type=checkbox]");
        if (!cb) return;
        const ci = +cb.dataset.col;
        if (cb.dataset.prop === "visible") {
            if (cb.checked) state.hiddenCols.delete(ci);
            else {
                state.hiddenCols.add(ci);
                state.frozenCols.delete(ci);
                const frozenCb = body.querySelector(`input[data-col="${ci}"][data-prop="frozen"]`);
                if (frozenCb) frozenCb.checked = false;
            }
        } else {
            if (cb.checked) {
                state.frozenCols.add(ci);
                state.hiddenCols.delete(ci);
                const visCb = body.querySelector(`input[data-col="${ci}"][data-prop="visible"]`);
                if (visCb) visCb.checked = true;
            } else {
                state.frozenCols.delete(ci);
            }
        }
        renderTable();
        applyFreezeStyles();
    };

    openModal("modal-col-mgr");
}

$("col-auto").addEventListener("click", () => {
    const hideLetters = [0,1,3,4,5,6,7,12,13,14,15,16,17]; // A,B,D,E,F,G,H,M,N,O,P,Q,R
    const freezeLetters = [2,8,9,10,11];                     // C,I,J,K,L

    state.hiddenCols.clear();
    state.frozenCols.clear();
    hideLetters.forEach((i) => { if (i < state.headers.length) state.hiddenCols.add(i); });
    freezeLetters.forEach((i) => { if (i < state.headers.length) state.frozenCols.add(i); });

    renderTable();
    applyFreezeStyles();
    openColumnManager();
});

$("col-show-all").addEventListener("click", () => {
    state.hiddenCols.clear();
    renderTable();
    openColumnManager();
});
$("col-show-none").addEventListener("click", () => {
    state.headers.forEach((_, i) => state.hiddenCols.add(i));
    state.frozenCols.clear();
    renderTable();
    applyFreezeStyles();
    openColumnManager();
});
$("col-freeze-none").addEventListener("click", () => {
    state.frozenCols.clear();
    applyFreezeStyles();
    openColumnManager();
});

// ── Right-click context menu on column headers ─────────────────
let ctxTargetCol = null;
const ctxMenu = $("col-context-menu");

thead.addEventListener("contextmenu", (e) => {
    const th = e.target.closest("th[data-col]");
    if (!th) return;
    e.preventDefault();
    ctxTargetCol = +th.dataset.col;

    const isFrozen = state.frozenCols.has(ctxTargetCol);
    $("ctx-freeze-col").hidden = isFrozen;
    $("ctx-unfreeze-col").hidden = !isFrozen;

    ctxMenu.style.left = e.clientX + "px";
    ctxMenu.style.top = e.clientY + "px";
    ctxMenu.hidden = false;
});

document.addEventListener("click", () => { ctxMenu.hidden = true; });
document.addEventListener("contextmenu", (e) => {
    if (!e.target.closest("th[data-col]")) ctxMenu.hidden = true;
});

$("ctx-hide-col").addEventListener("click", () => {
    if (ctxTargetCol === null) return;
    state.hiddenCols.add(ctxTargetCol);
    state.frozenCols.delete(ctxTargetCol);
    renderTable();
    applyFreezeStyles();
});
$("ctx-freeze-col").addEventListener("click", () => {
    if (ctxTargetCol === null) return;
    state.frozenCols.add(ctxTargetCol);
    applyFreezeStyles();
});
$("ctx-unfreeze-col").addEventListener("click", () => {
    if (ctxTargetCol === null) return;
    state.frozenCols.delete(ctxTargetCol);
    applyFreezeStyles();
});
$("ctx-open-mgr").addEventListener("click", openColumnManager);

// ── Toolbar: conditional formatting ────────────────────────────
$("cond-op").addEventListener("change", () => {
    $("cond-val2-wrap").hidden = $("cond-op").value !== "between";
});

$("btn-cond-fmt").addEventListener("click", () => {
    const sel = $("cond-col");
    sel.innerHTML = "";
    state.headers.forEach((h, i) => {
        const opt = document.createElement("option");
        opt.value = i;
        opt.textContent = h;
        sel.appendChild(opt);
    });
    renderCondRulesList();
    openModal("modal-cond-fmt");
});

$("confirm-cond-rule").addEventListener("click", () => {
    const col = parseInt($("cond-col").value);
    const op = $("cond-op").value;
    const v1 = $("cond-val1").value;
    const v2 = $("cond-val2").value;
    const textColor = $("cond-text-color").value;
    const bgColor = $("cond-bg-color").value;

    if (["gt", "lt", "eq", "neq", "contains", "between"].includes(op) && !v1) return;
    if (op === "between" && !v2) return;

    state.condRules.push({ col, op, v1, v2, textColor, bgColor });
    renderCondRulesList();
    reapplyAllConditional();
    $("cond-val1").value = "";
    $("cond-val2").value = "";
});

// ── Auto conditional formatting: risk score comparison ─────────
$("auto-cond-apply").addEventListener("click", () => {
    const trsIdx = state.headers.findIndex(
        (h) => h.toLowerCase().trim() === "total risk score"
    );
    const nrsIdx = state.headers.findIndex(
        (h) => h.toLowerCase().trim() === "new risk score"
    );

    if (trsIdx === -1 || nrsIdx === -1) {
        alert(
            'Could not find both columns. Make sure "Total Risk Score" and ' +
            '"New Risk Score" exist. Use the Add Column Auto button first.'
        );
        return;
    }

    const trsColor = $("auto-trs-color").value;
    const mismatchColor = $("auto-mismatch-color").value;

    // 1. Highlight the entire Total Risk Score column
    for (let ri = 0; ri < state.rows.length; ri++) {
        setCellFormat(ri, trsIdx, { bg: trsColor });
    }

    // 3. Add a conditional rule: if New Risk Score != Total Risk Score → highlight
    //    We use a special "auto_neq_col" operation for column-vs-column comparison
    state.condRules.push({
        col: nrsIdx,
        op: "neq_col",
        refCol: trsIdx,
        v1: "", v2: "",
        textColor: "#ffffff",
        bgColor: mismatchColor,
    });

    // Re-render the table to show copied values + formatting
    renderTable();
    renderCondRulesList();
    reapplyAllConditional();
});

function renderCondRulesList() {
    const list = $("cond-rules-list");
    list.innerHTML = "";
    if (!state.condRules.length) {
        list.innerHTML = '<p style="color:var(--muted);font-size:.85rem">No rules defined yet.</p>';
        return;
    }
    state.condRules.forEach((rule, i) => {
        const opLabels = {
            gt: ">", lt: "<", eq: "=", neq: "≠",
            contains: "contains", between: "between", empty: "is empty", not_empty: "is not empty",
            neq_col: "≠",
        };
        let desc;
        if (rule.op === "neq_col") {
            desc = `${state.headers[rule.col]} ≠ ${state.headers[rule.refCol]}`;
        } else {
            desc = `${state.headers[rule.col]} ${opLabels[rule.op]}` +
                (["empty", "not_empty"].includes(rule.op) ? "" : ` ${rule.v1}`) +
                (rule.op === "between" ? ` and ${rule.v2}` : "");
        }

        const div = document.createElement("div");
        div.className = "cond-rule-item";
        div.innerHTML = `
            <span>${desc}</span>
            <span class="cond-rule-preview" style="color:${rule.textColor};background:${rule.bgColor}">Aa</span>
            <button class="btn btn-sm btn-danger-outline" data-idx="${i}" title="Remove rule">&times;</button>
        `;
        div.querySelector("button").addEventListener("click", () => {
            state.condRules.splice(i, 1);
            renderCondRulesList();
            reapplyAllConditional();
        });
        list.appendChild(div);
    });
}

// ── Modals ─────────────────────────────────────────────────────
function openModal(id) { $(id).hidden = false; }
function closeModal(id) { $(id).hidden = true; }

document.querySelectorAll(".modal-overlay").forEach((overlay) => {
    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) overlay.hidden = true;
    });
});

// ── Delegated table events (one listener instead of per-cell) ──
function cellFromEvent(e) {
    const td = e.target.closest("td:not(.row-num)");
    if (!td || !td.dataset.row) return null;
    return { td, r: +td.dataset.row, c: +td.dataset.col };
}

tbody.addEventListener("mousedown", (e) => {
    const hit = cellFromEvent(e);
    if (hit) onCellMouseDown(e, hit.r, hit.c);
});
tbody.addEventListener("mouseover", (e) => {
    const hit = cellFromEvent(e);
    if (hit) onCellMouseOver(e, hit.r, hit.c);
});
tbody.addEventListener("dblclick", (e) => {
    const hit = cellFromEvent(e);
    if (hit) startCellEdit(hit.td, hit.r, hit.c);
});

// ── Keyboard shortcuts ─────────────────────────────────────────
document.addEventListener("keydown", (e) => {
    if (!state.selection) return;
    if (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "SELECT") return;

    if (e.ctrlKey && e.key === "b") {
        e.preventDefault();
        document.querySelector('.tb-fmt[data-fmt="bold"]').click();
    }
    if (e.ctrlKey && e.key === "i") {
        e.preventDefault();
        document.querySelector('.tb-fmt[data-fmt="italic"]').click();
    }
    if (e.ctrlKey && e.key === "u") {
        e.preventDefault();
        document.querySelector('.tb-fmt[data-fmt="underline"]').click();
    }
});

// ── Download ───────────────────────────────────────────────────
$("btn-download").addEventListener("click", async () => {
    const btn = $("btn-download");
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Exporting…';

    try {
        const payload = {
            headers: state.headers,
            rows: state.rows,
            formats: state.formats,
            hiddenCols: [...state.hiddenCols],
            frozenCols: [...state.frozenCols],
            frozenRows: state.frozenRows,
            filename: $("file-name").textContent.replace(/\.xlsx$/i, "") + "_edited.xlsx",
        };
        const res = await fetch("/tools/risk-ranking/download/", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("Export failed");

        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = payload.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    } catch (err) {
        alert("Download failed. Please try again.");
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-download"></i> Download';
    }
});

// ── Run All Auto ───────────────────────────────────────────────
$("btn-run-all-auto").addEventListener("click", () => {
    const prog = $("auto-progress");
    const fill = $("auto-progress-fill");
    const status = $("auto-progress-status");
    prog.hidden = false;

    function setProgress(pct, msg) {
        fill.style.width = pct + "%";
        status.textContent = `${msg}  (${pct}%)`;
    }

    setProgress(0, "Starting…");

    setTimeout(() => {
        // Step 1: Add columns
        setProgress(10, "Adding columns…");
        const anchor = state.headers.findIndex(
            (h) => h.toLowerCase().trim() === "total risk score"
        );
        if (anchor === -1) {
            prog.hidden = true;
            alert('Column "Total Risk Score" not found.');
            return;
        }
        insertColumn("New Risk Score", anchor + 1);
        insertColumn("Notes", anchor + 2);
        const trsIdx = anchor;
        const nrsIdx = anchor + 1;

        setTimeout(() => {
            // Step 2: Copy values
            setProgress(30, "Copying risk scores…");
            for (let ri = 0; ri < state.rows.length; ri++) {
                state.rows[ri][nrsIdx] = state.rows[ri][trsIdx] ?? "";
            }

            setTimeout(() => {
                // Step 3: Hide columns
                setProgress(50, "Hiding columns…");
                const hideIdxs = [0,1,3,4,5,6,7,12,13,14,15,16,17];
                const freezeIdxs = [2,8,9,10,11];
                // Shift indices to account for the 2 inserted columns
                state.hiddenCols.clear();
                state.frozenCols.clear();
                // Recalculate: columns after anchor+1 shifted by 2
                hideIdxs.forEach((i) => {
                    const shifted = i > anchor ? i + 2 : i;
                    if (shifted < state.headers.length) state.hiddenCols.add(shifted);
                });
                freezeIdxs.forEach((i) => {
                    const shifted = i > anchor ? i + 2 : i;
                    if (shifted < state.headers.length) state.frozenCols.add(shifted);
                });
                // Also show and freeze the new columns
                state.hiddenCols.delete(nrsIdx);
                state.hiddenCols.delete(nrsIdx + 1);

                setTimeout(() => {
                    // Step 4: Highlight Total Risk Score column
                    setProgress(70, "Applying formatting…");
                    const trsColor = $("auto-trs-color")?.value || "#d4a017";
                    const mismatchColor = $("auto-mismatch-color")?.value || "#dc3545";

                    for (let ri = 0; ri < state.rows.length; ri++) {
                        setCellFormat(ri, trsIdx, { bg: trsColor });
                    }

                    // Step 5: Add conditional rule
                    state.condRules.push({
                        col: nrsIdx,
                        op: "neq_col",
                        refCol: trsIdx,
                        v1: "", v2: "",
                        textColor: "#ffffff",
                        bgColor: mismatchColor,
                    });

                    setTimeout(() => {
                        // Step 6: Render
                        setProgress(85, "Rendering table…");
                        renderTable();
                        applyFreezeStyles();
                        updateFeedback();

                        setTimeout(() => {
                            setProgress(100, "Done!");
                            setTimeout(() => { prog.hidden = true; }, 600);
                        }, 200);
                    }, 50);
                }, 50);
            }, 50);
        }, 50);
    }, 50);
});
