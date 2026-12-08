(function () {
    const token = localStorage.getItem("token");
    const canEdit = document.body.dataset.canEdit === "true";
    const $ = id => document.getElementById(id);
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    const fields = ["workflowStatus", "statusReason", "nextReviewDate", "rrApproval", "prStatus", "prNumber", "sourcing", "poStatus", "poNumber", "blocker", "actionBy", "nextAction", "followUpDate"];
    const vehicleFields = ["identifier", "source", "operator", "vehicleDocs", "operatorDocs", "inspection", "location", "arrivalDate", "notes"];
    let selected = null;
    let applied = new URLSearchParams();
    let page = 1;
    let pages = 1;
    let tab = "all";
    let requestNumber = 0;
    let dirty = false;
    let saving = false;

    async function request(url, options = {}) {
        const response = await fetch(url, { credentials: "same-origin", ...options, headers: { ...headers, ...(options.headers || {}) } });
        if (!response.ok) {
            const result = await response.json().catch(() => ({ message: "Request failed." }));
            const error = new Error(result.message || "Request failed.");
            error.issues = result.issues || [];
            throw error;
        }
        return response;
    }
    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }
    function icon(name, className = "icon") {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
        svg.setAttribute("class", className); svg.setAttribute("aria-hidden", "true");
        use.setAttribute("href", `#icon-${name}`); svg.appendChild(use);
        return svg;
    }
    function tag(label, text, className = "") {
        const node = element("div", `remark ${className}`);
        node.append(element("span", "remark-label", label), element("span", "remark-text", text));
        return node;
    }
    function render(data) {
        const list = $("items");
        list.replaceChildren();
        $("totalCount").textContent = data.total;
        $("importantCount").textContent = data.summary.important;
        $("dueCount").textContent = data.summary.due;
        $("inspectionCount").textContent = data.summary.inspectionPending;
        $("openCount").textContent = data.summary.openCount;
        $("closedCount").textContent = data.summary.closedCount;
        $("allTabCount").textContent = data.summary.allCount;
        $("pendingTabCount").textContent = data.summary.pendingCount;
        $("completedTabCount").textContent = data.summary.completedCount;
        $("openTabCount").textContent = data.summary.openCount;
        $("closedTabCount").textContent = data.summary.closedCount;
        $("holdTabCount").textContent = data.summary.holdCount;
        $("awaitingTabCount").textContent = data.summary.awaitingCount;
        page = data.page; pages = data.pages;
        const first = data.total ? (page - 1) * data.pageSize + 1 : 0;
        const last = first ? first + data.items.length - 1 : 0;
        $("pageInfo").textContent = `${first}–${last} of ${data.total} items · Page ${page} of ${pages}`;
        $("previousPage").disabled = page <= 1;
        $("nextPage").disabled = page >= pages;
        if (!data.items.length) {
            list.appendChild(element("p", "empty-queue", `No ${tab === "all" ? "" : `${tab} `}requests match these filters.`));
            return;
        }
        data.items.forEach(item => {
            const s = item.source, t = item.tracking, p = item.progress;
            const button = element("button", `item-card${selected && selected._id === item._id ? " selected" : ""}`);
            button.type = "button";
            const top = element("div", "item-top");
            const heading = element("div", "item-heading");
            const title = element("h3", "item-title");
            if (t.important) title.appendChild(icon("star", "icon important-icon"));
            title.appendChild(document.createTextNode(`${s.site || "Site unknown"} · ${s.item || "Equipment unknown"}`));
            heading.append(title, element("div", "item-reference", `${s.rr} · Qty ${s.requestedQty == null ? "unknown" : s.requestedQty}`));
            top.append(heading, element("span", `status-tag workflow-${String(t.workflowStatus || "Open").toLowerCase().replace(/\s+/g, "-")}`, t.workflowStatus || "Open"));
            const dates = element("p", "item-meta", `Requested: ${s.requestedDate || "unknown"}  ·  Required: ${s.requiredDate || "unknown"}`);
            if (t.followUpDate) {
                const today = new Date();
                const todayText = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
                if (t.followUpDate < todayText) dates.textContent += `  ·  OVERDUE follow-up: ${t.followUpDate}`;
                else dates.textContent += `  ·  Follow-up: ${t.followUpDate}`;
            }
            const progress = element("div", "item-progress");
            progress.append(element("span", "", `RR: ${t.rrApproval || s.approval || "Unknown"}`), element("span", "", `PR: ${t.prStatus || "Unknown"}`), element("span", "", `Completed: ${p.completed == null ? "unconfirmed" : p.completed} / ${s.requestedQty == null ? "unknown" : s.requestedQty}`), element("span", "", `Pending: ${p.pending == null ? "unconfirmed" : p.pending}`));
            const notes = element("div", "card-remarks");
            if (t.important) notes.appendChild(element("span", "status-tag important", "Important"));
            if (t.working) notes.appendChild(element("span", "status-tag working", `Working${t.workingBy ? ` · ${t.workingBy}` : ""}`));
            if (t.nextReviewDate) notes.appendChild(element("span", "status-tag", `Review · ${t.nextReviewDate}`));
            if (t.evidence && t.evidence.length) notes.appendChild(element("span", "status-tag", `${t.evidence.length} evidence`));
            if (t.blocker) notes.appendChild(tag("Blocker", t.blocker));
            if (s.remarks) notes.appendChild(tag("Excel remark", s.remarks));
            if (s.hoRemarks) notes.appendChild(tag("HO remark", s.hoRemarks));
            button.append(top, dates, progress, notes);
            button.addEventListener("click", () => {
                if (selected && !mayDiscard()) return;
                list.querySelectorAll(".item-card").forEach(card => card.classList.remove("selected"));
                button.classList.add("selected");
                showDetails(item, true);
            });
            list.appendChild(button);
        });
    }
    async function load() {
        const currentRequest = ++requestNumber;
        $("message").textContent = "Loading requests...";
        const query = new URLSearchParams(applied);
        query.set("page", String(page));
        query.set("tab", tab);
        try {
            const data = await (await request(`/rr-tracker/items?${query}`)).json();
            if (currentRequest !== requestNumber) return;
            if (!data || !Array.isArray(data.items) || !Number.isInteger(data.total) ||
                !Number.isInteger(data.page) || !Number.isInteger(data.pages) || !Number.isInteger(data.pageSize) ||
                !data.summary || !Number.isInteger(data.summary.important) ||
                !Number.isInteger(data.summary.due) || !Number.isInteger(data.summary.inspectionPending) ||
                !Number.isInteger(data.summary.allCount) || !Number.isInteger(data.summary.pendingCount) || !Number.isInteger(data.summary.completedCount) ||
                !Number.isInteger(data.summary.openCount) || !Number.isInteger(data.summary.closedCount) || !Number.isInteger(data.summary.workingCount) ||
                !Number.isInteger(data.summary.holdCount) || !Number.isInteger(data.summary.awaitingCount)) {
                throw new Error("The tracker server returned an incompatible response. Restart the application and refresh this page. If the problem continues, contact the administrator.");
            }
            render(data); $("message").textContent = "";
        } catch (error) {
            if (currentRequest === requestNumber) $("message").textContent = error.message;
        }
    }
    function addVehicle(value = {}) {
        const node = $("vehicleTemplate").content.firstElementChild.cloneNode(true);
        vehicleFields.forEach(name => { if (value[name] != null) node.querySelector(`[name="${name}"]`).value = value[name]; });
        const completed = node.querySelector('[name="completed"]');
        const included = node.querySelector('[name="includedInBaseline"]');
        completed.checked = Boolean(value.completed); included.checked = Boolean(value.includedInBaseline);
        included.disabled = !completed.checked;
        completed.addEventListener("change", () => {
            included.disabled = !completed.checked;
            if (!completed.checked) included.checked = false;
        });
        if (value.demobPlanId) {
            node.querySelector('[name="identifier"]').readOnly = true;
            node.querySelector(".remove-vehicle").disabled = true;
            node.querySelector(".remove-vehicle").title = "Release this allocation from demobilization planning.";
        }
        node.querySelector(".remove-vehicle").addEventListener("click", () => {
            if (value.identifier && !window.confirm(`Remove vehicle ${value.identifier} from this RR?`)) return;
            node.remove(); dirty = true; showQuantityPreview();
        });
        $("vehicles").appendChild(node);
    }
    function mayDiscard() {
        return !saving && (!dirty || window.confirm("Discard unsaved tracking changes?"));
    }
    function syncWorkflowButtons() {
        const status = $("trackingForm").elements.workflowStatus.value;
        if (!document.querySelectorAll) return;
        document.querySelectorAll("#workflowButtons button").forEach(button => {
            const active = button.dataset.status === status;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", String(active));
        });
    }
    function renderEvidence(evidence) {
        const list = $("evidenceList");
        list.replaceChildren();
        if (!evidence.length) {
            list.appendChild(element("p", "muted", "No photos or voice notes attached."));
            return;
        }
        evidence.forEach(entry => {
            const item = element("article", "evidence-item");
            const link = element("a");
            link.href = `/rr-tracker/items/${encodeURIComponent(selected._id)}/evidence/${encodeURIComponent(entry._id)}`;
            link.target = "_blank";
            link.rel = "noopener";
            link.textContent = entry.name;
            if (entry.mimeType && entry.mimeType.startsWith("image/")) {
                const image = element("img", "evidence-preview");
                image.src = link.href;
                image.alt = entry.name;
                item.append(image);
            } else {
                const audio = document.createElement("audio");
                audio.controls = true;
                audio.src = link.href;
                item.append(audio);
            }
            const meta = element("p", "muted", `${entry.kind} · ${entry.uploadedBy || "User"} · ${entry.uploadedAt ? new Date(entry.uploadedAt).toLocaleString() : ""}`);
            item.append(link, meta);
            if (entry.caption) item.appendChild(element("p", "evidence-caption", entry.caption));
            if (canEdit) {
                const actions = element("div", "evidence-actions");
                const caption = element("input");
                caption.type = "text"; caption.maxLength = 500; caption.value = entry.caption || ""; caption.placeholder = "Evidence caption";
                const saveCaption = element("button", "button secondary compact", "Save caption"); saveCaption.type = "button";
                saveCaption.addEventListener("click", async () => {
                    try {
                        await request(`/rr-tracker/items/${encodeURIComponent(selected._id)}/evidence/${encodeURIComponent(entry._id)}`, {
                            method: "PATCH", headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ caption: caption.value })
                        });
                        entry.caption = caption.value;
                        renderEvidence(selected.tracking.evidence || []);
                    } catch (error) { $("saveMessage").textContent = error.message; }
                });
                const remove = element("button", "button secondary compact", "Delete"); remove.type = "button";
                remove.addEventListener("click", async () => {
                    if (!window.confirm(`Delete evidence ${entry.name}?`)) return;
                    try {
                        await request(`/rr-tracker/items/${encodeURIComponent(selected._id)}/evidence/${encodeURIComponent(entry._id)}`, { method: "DELETE" });
                        selected.tracking.evidence = (selected.tracking.evidence || []).filter(value => String(value._id) !== String(entry._id));
                        renderEvidence(selected.tracking.evidence);
                    } catch (error) { $("saveMessage").textContent = error.message; }
                });
                actions.append(caption, saveCaption, remove); item.appendChild(actions);
            }
            list.appendChild(item);
        });
    }
    function addStatus(label, value, complete) {
        const box = element("div", `status-box${complete ? " complete" : ""}`);
        const mark = icon(complete ? "check" : "clock");
        const text = element("div");
        text.append(element("span", "", label), element("strong", "", value || "Unknown"));
        box.append(mark, text); $("statusStrip").appendChild(box);
    }
    function showDetails(item, scroll = false) {
        selected = item;
        dirty = false;
        const s = item.source, t = item.tracking, form = $("trackingForm");
        $("detailTitle").textContent = `${s.site || "Site unknown"} · ${s.item || "Equipment unknown"}`;
        $("statusStrip").replaceChildren();
        const approval = t.rrApproval || s.approval;
        addStatus("Workflow", t.workflowStatus || "Open", ["Closed", "Cancelled"].includes(t.workflowStatus));
        addStatus("RR approval", approval, /^approved$/i.test(approval || ""));
        addStatus("PR status", t.prStatus, ["Created", "Sent to procurement"].includes(t.prStatus));
        addStatus("PO status", t.poStatus, t.poStatus === "Created");
        $("sourceDetails").textContent =
            `RR: ${s.rr} · Project: ${s.project || "Unknown"} · Contract: ${s.contract || "Unknown"}\n` +
            `Site: ${s.site || "Unknown"} · Requester: ${s.requester || "Unknown"} · Priority: ${s.priority || "Unknown"}\n` +
            `Purpose: ${s.purpose || "Unknown"} · Duration: ${s.duration || "Unknown"}\n` +
            `Requested quantity: ${s.requestedQty == null ? "Unknown" : s.requestedQty} · Allocated: ${s.allocatedQty == null ? "Unknown" : s.allocatedQty} · Pending: ${s.pendingQty == null ? "Unknown" : s.pendingQty}\n` +
            `Requested: ${s.requestedDate || "Unknown"} · Required: ${s.requiredDate || "Unknown"} · Approval date: ${s.approvalDate || "Unknown"}\n` +
            `Excel status: ${s.status || "Unknown"} · Excel approval: ${s.approval || "Unknown"}\n` +
            `PR: ${t.prNumber || "Not recorded"} · PO: ${t.poNumber || "Not recorded"} · Working: ${t.working ? `Yes (${t.workingBy || "Unknown user"})` : "No"}\n` +
            `Last imported: ${s.importedAt ? new Date(s.importedAt).toLocaleString() : "Unknown"}`;
        $("remarks").replaceChildren();
        for (const [label, value] of [["Excel remark", s.remarks], ["HO remark", s.hoRemarks], ["Allocation", s.allocation]]) {
            if (value) $("remarks").appendChild(tag(label, value));
        }
        if (!$("remarks").childElementCount) $("remarks").appendChild(element("p", "muted", "No remarks or allocation recorded."));
        form.elements.important.checked = Boolean(t.important);
        form.elements.workflowStatus.value = t.workflowStatus || "Open";
        fields.forEach(name => {
            if (name !== "workflowStatus") form.elements[name].value = t[name] || (["prStatus", "sourcing", "poStatus"].includes(name) ? "Unknown" : "");
        });
        form.elements.baselineCompleted.value = t.baselineCompleted == null ? "" : t.baselineCompleted;
        form.elements.note.value = "";
        $("vehicles").replaceChildren(); (t.vehicles || []).forEach(addVehicle);
        showQuantityPreview();
        const stateAction = $("stateAction");
        if (stateAction) {
            stateAction.hidden = !item.progress.isCompleted && !(t.reopened && item.progress.fullyCompleted);
            stateAction.dataset.action = item.progress.isCompleted ? "reopen" : "complete";
            stateAction.textContent = item.progress.isCompleted ? "Reopen RR" : "Mark complete again";
        }
        $("history").replaceChildren();
        const entries = (item.history || []).slice().sort((a, b) => (new Date(a.at).getTime() || 0) - (new Date(b.at).getTime() || 0));
        entries.forEach(entry => {
            const li = element("li");
            const meta = element("div", "timeline-meta");
            const date = new Date(entry.at);
            meta.append(element("span", "status-tag timeline-tag", entry.kind || "Update"), element("time", "", Number.isNaN(date.getTime()) ? "Date unknown" : date.toLocaleString()), element("span", "", entry.by || "Unknown"));
            li.append(meta, element("p", "timeline-note", entry.note || ""));
            $("history").appendChild(li);
        });
        if (!entries.length) $("history").appendChild(element("li", "muted", "No activity recorded yet."));
        renderEvidence(t.evidence || []);
        syncWorkflowButtons();
        $("saveMessage").textContent = "";
        $("emptyDetails").hidden = true; $("details").hidden = false;
        if (scroll) $("details").scrollIntoView({ behavior: "smooth", block: "start" });
    }
    function showQuantityPreview() {
        if (!selected) return;
        const raw = $("trackingForm").elements.baselineCompleted.value;
        const baseline = raw === "" ? null : Number(raw);
        const vehicles = [...$("vehicles").querySelectorAll(".vehicle")];
        const completed = vehicles.filter(node => node.querySelector('[name="completed"]').checked);
        const included = completed.filter(node => node.querySelector('[name="includedInBaseline"]').checked).length;
        const requested = selected.source.requestedQty;
        let text = dirty ? "Preview — save tracking to apply\n" : "Saved tracker progress\n";
        if (baseline === null || !Number.isSafeInteger(baseline) || baseline < 0) {
            text += `Requested: ${requested == null ? "unknown" : requested} · Completed: unconfirmed · Pending: unconfirmed\nEnter previously completed units (0 if none) to calculate progress.`;
        } else {
            const total = baseline + completed.length - included;
            text += `Requested: ${requested == null ? "unknown" : requested} · Completed: ${total} · Pending: ${Number.isInteger(requested) && requested > 0 && total <= requested && included <= baseline ? requested - total : "unconfirmed"}`;
            if (included > baseline) text += "\nVehicles included in the baseline exceed the confirmed baseline quantity.";
            else if (Number.isInteger(requested) && total > requested) text += "\nCompleted quantity exceeds the requested quantity.";
            else text += "\nPreviously completed units and vehicles marked completed count towards completion.";
        }
        if (selected.tracking.reopened) text += "\nThis RR is reopened for follow-up.";
        $("quantityProgress").textContent = text;
    }
    function closeDetails() {
        $("details").hidden = true; $("emptyDetails").hidden = false; selected = null;
        dirty = false;
        $("items").querySelectorAll(".item-card").forEach(card => card.classList.remove("selected"));
    }
    $("closeDetails").addEventListener("click", () => { if (mayDiscard()) closeDetails(); });
    $("addVehicle").addEventListener("click", () => { addVehicle(); dirty = true; showQuantityPreview(); });
    $("trackingForm").addEventListener("input", () => { dirty = true; showQuantityPreview(); syncWorkflowButtons(); });
    $("trackingForm").addEventListener("change", () => { dirty = true; showQuantityPreview(); syncWorkflowButtons(); });
    if (document.querySelectorAll) document.querySelectorAll("#workflowButtons button").forEach(button => {
        button.addEventListener("click", async () => {
            if (!canEdit) return;
            if (!selected) return;
            const status = button.dataset.status;
            let reason = $("trackingForm").elements.statusReason.value || "";
            if (["Hold", "Closed", "Cancelled"].includes(status) && !reason.trim()) {
                reason = window.prompt(`Enter a reason for changing this RR to ${status}:`, "") || "";
                if (!reason.trim()) return;
            }
            if (["Closed", "Cancelled"].includes(status) && !window.confirm(`Change this RR workflow to ${status}?`)) return;
            try {
                $("saveMessage").textContent = "Changing workflow...";
                const result = await (await request(`/rr-tracker/items/${encodeURIComponent(selected._id)}/workflow`, {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        status,
                        reason,
                        nextReviewDate: $("trackingForm").elements.nextReviewDate.value,
                        version: selected.__v
                    })
                })).json();
                $("trackingForm").elements.workflowStatus.value = status;
                $("trackingForm").elements.statusReason.value = reason;
                dirty = false;
                syncWorkflowButtons();
                showDetails(result.item);
                $("saveMessage").textContent = result.message;
                await load();
            } catch (error) { $("saveMessage").textContent = error.message; }
        });
    });
    async function uploadEvidence(file) {
        if (!canEdit || !selected) return;
        if (!file.type.startsWith("image/") && !file.type.startsWith("audio/")) {
            $("saveMessage").textContent = "Only images or voice recordings can be attached.";
            return;
        }
        const form = new FormData();
        form.append("evidence", file);
        $("saveMessage").textContent = "Uploading evidence...";
        try {
            const result = await (await request(`/rr-tracker/items/${encodeURIComponent(selected._id)}/evidence`, { method: "POST", body: form })).json();
            selected.tracking.evidence = selected.tracking.evidence || [];
            selected.tracking.evidence.push(result.attachment);
            renderEvidence(selected.tracking.evidence);
            $("saveMessage").textContent = result.message;
        } catch (error) {
            $("saveMessage").textContent = error.message;
        }
    }
    const evidenceDrop = $("evidenceDrop");
    evidenceDrop.addEventListener("click", () => $("evidenceFile").click());
    evidenceDrop.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); $("evidenceFile").click(); }
    });
    $("evidenceFile").addEventListener("change", event => {
        if (event.target.files[0]) uploadEvidence(event.target.files[0]);
        event.target.value = "";
    });
    evidenceDrop.addEventListener("dragover", event => { event.preventDefault(); evidenceDrop.classList.add("dragging"); });
    evidenceDrop.addEventListener("dragleave", () => evidenceDrop.classList.remove("dragging"));
    evidenceDrop.addEventListener("drop", event => {
        event.preventDefault(); evidenceDrop.classList.remove("dragging");
        const file = [...(event.dataTransfer.files || [])].find(entry => entry.type.startsWith("image/") || entry.type.startsWith("audio/"));
        if (file) uploadEvidence(file);
    });
    if (document.addEventListener) document.addEventListener("paste", event => {
        if (!selected || !canEdit) return;
        const file = [...(event.clipboardData?.files || [])].find(entry => entry.type.startsWith("image/"));
        if (file) { event.preventDefault(); uploadEvidence(file); }
    });
    let mediaRecorder = null;
    let voiceChunks = [];
    $("startVoice").addEventListener("click", async () => {
        if (!canEdit || !selected) return;
        if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
            $("voiceStatus").textContent = "Voice recording is not supported by this browser.";
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            mediaRecorder = new MediaRecorder(stream);
            voiceChunks = [];
            mediaRecorder.addEventListener("dataavailable", event => { if (event.data.size) voiceChunks.push(event.data); });
            mediaRecorder.addEventListener("stop", () => {
                stream.getTracks().forEach(track => track.stop());
                const blob = new Blob(voiceChunks, { type: mediaRecorder.mimeType || "audio/webm" });
                const file = new File([blob], `voice-note-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`, { type: blob.type });
                uploadEvidence(file);
            });
            mediaRecorder.start();
            $("startVoice").hidden = true; $("stopVoice").hidden = false;
            $("voiceStatus").textContent = "Recording...";
        } catch (error) {
            $("voiceStatus").textContent = "Microphone access was not allowed.";
        }
    });
    $("stopVoice").addEventListener("click", () => {
        if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
        $("startVoice").hidden = false; $("stopVoice").hidden = true;
        $("voiceStatus").textContent = "Preparing voice note...";
    });
    function updateTabs() {
        for (const [name, id] of [["all", "allTab"], ["open", "openTab"], ["closed", "closedTab"], ["hold", "holdTab"], ["awaiting", "awaitingTab"], ["pending", "pendingTab"], ["completed", "completedTab"]]) {
            $(id).classList.toggle("active", tab === name);
            $(id).setAttribute("aria-pressed", String(tab === name));
        }
    }
    function switchTab(next) {
        if (tab === next || !mayDiscard()) return;
        closeDetails(); tab = next; page = 1; updateTabs(); load();
    }
    $("allTab").addEventListener("click", () => switchTab("all"));
    $("openTab").addEventListener("click", () => switchTab("open"));
    $("closedTab").addEventListener("click", () => switchTab("closed"));
    $("holdTab").addEventListener("click", () => switchTab("hold"));
    $("awaitingTab").addEventListener("click", () => switchTab("awaiting"));
    $("pendingTab").addEventListener("click", () => switchTab("pending"));
    $("completedTab").addEventListener("click", () => switchTab("completed"));
    $("filters").addEventListener("submit", event => {
        event.preventDefault();
        const form = event.currentTarget;
        applied = new URLSearchParams();
        for (const key of ["search", "site", "status", "workflowStatus", "followUp"]) if (form.elements[key].value.trim()) applied.set(key, form.elements[key].value.trim());
        if (form.elements.important.checked) applied.set("important", "true");
        page = 1; load();
    });
    $("previousPage").addEventListener("click", () => { if (page > 1) { page--; load(); } });
    $("nextPage").addEventListener("click", () => { if (page < pages) { page++; load(); } });
    $("trackingForm").addEventListener("submit", async event => {
        event.preventDefault(); if (!canEdit || !selected || saving) return;
        const form = event.currentTarget, tracking = { important: form.elements.important.checked, working: false };
        fields.forEach(name => { tracking[name] = form.elements[name].value; });
        tracking.baselineCompleted = form.elements.baselineCompleted.value === "" ? null : Number(form.elements.baselineCompleted.value);
        tracking.vehicles = [...$("vehicles").querySelectorAll(".vehicle")].map(node => {
            const vehicle = {}; vehicleFields.forEach(name => { vehicle[name] = node.querySelector(`[name="${name}"]`).value; });
            vehicle.completed = node.querySelector('[name="completed"]').checked;
            vehicle.includedInBaseline = node.querySelector('[name="includedInBaseline"]').checked;
            return vehicle;
        });
        saving = true;
        form.querySelector("fieldset").disabled = true;
        $("saveMessage").textContent = "Saving...";
        try {
            const result = await (await request(`/rr-tracker/items/${encodeURIComponent(selected._id)}`, {
                method: "PUT", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ tracking, note: form.elements.note.value, version: selected.__v })
            })).json();
            const nextTab = result.item.progress.isCompleted ? "completed" : "pending";
            if (tab !== "all" && tab !== nextTab) { tab = nextTab; page = 1; updateTabs(); }
            showDetails(result.item); $("saveMessage").textContent = result.message; await load();
        } catch (error) { $("saveMessage").textContent = error.message; }
        finally { saving = false; form.querySelector("fieldset").disabled = false; }
    });
    const stateAction = $("stateAction");
    if (stateAction) stateAction.addEventListener("click", async () => {
        if (!selected || !mayDiscard()) return;
        const action = stateAction.dataset.action;
        saving = true;
        const fieldset = $("trackingForm").querySelector("fieldset");
        fieldset.disabled = true; stateAction.disabled = true;
        $("saveMessage").textContent = "Saving...";
        try {
            const result = await (await request(`/rr-tracker/items/${encodeURIComponent(selected._id)}/state`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action, version: selected.__v })
            })).json();
            tab = action === "reopen" ? "pending" : "completed"; page = 1; updateTabs();
            showDetails(result.item); $("saveMessage").textContent = result.message; await load();
        } catch (error) { $("saveMessage").textContent = error.message; }
        finally { saving = false; fieldset.disabled = false; stateAction.disabled = false; }
    });
    const importForm = $("importForm");
    if (importForm) importForm.addEventListener("submit", async event => {
        event.preventDefault();
        if (!mayDiscard()) return;
        closeDetails();
        const button = importForm.querySelector("button"); button.disabled = true; $("importResult").textContent = "Importing...";
        try {
            const result = await (await request("/rr-tracker/import", { method: "POST", body: new FormData(importForm) })).json();
            $("filters").reset(); applied = new URLSearchParams(); tab = "all"; page = 1; updateTabs();
            $("importResult").textContent = [result.message, "Filters cleared; showing all saved RR items.", ...result.issues].join("\n");
            await load();
        } catch (error) { $("importResult").textContent = [error.message, ...error.issues].join("\n"); await load(); }
        finally { button.disabled = false; }
    });
    $("backupDownload").addEventListener("click", async event => {
        const button = event.currentTarget;
        button.disabled = true; $("backupMessage").textContent = "Preparing full backup...";
        try {
            const blob = await (await request("/rr-tracker/backup")).blob();
            const url = URL.createObjectURL(blob), link = document.createElement("a");
            link.href = url; link.download = "rr-tracker-backup.json"; link.click(); URL.revokeObjectURL(url);
            $("backupMessage").textContent = "Backup downloaded. Store it securely.";
        } catch (error) { $("backupMessage").textContent = error.message; }
        finally { button.disabled = false; }
    });
    const restoreForm = $("restoreForm");
    if (restoreForm) restoreForm.addEventListener("submit", async event => {
        event.preventDefault();
        if (!window.confirm("Restore missing RR tracker items from this backup? Existing items will not be overwritten.")) return;
        const button = restoreForm.querySelector("button");
        button.disabled = true; $("backupMessage").textContent = "Restoring missing items...";
        try {
            const result = await (await request("/rr-tracker/restore", { method: "POST", body: new FormData(restoreForm) })).json();
            $("backupMessage").textContent = result.message;
            await load();
        } catch (error) { $("backupMessage").textContent = error.message; await load(); }
        finally { button.disabled = false; }
    });
    $("export").addEventListener("click", async () => {
        $("message").textContent = "Preparing download...";
        try {
            const query = new URLSearchParams(applied); query.set("tab", tab);
            const blob = await (await request(`/rr-tracker/export?${query}`)).blob();
            const url = URL.createObjectURL(blob), link = document.createElement("a");
            link.href = url; link.download = `rr-tracker-${tab}.xlsx`; link.click(); URL.revokeObjectURL(url);
            $("message").textContent = "";
        } catch (error) { $("message").textContent = error.message; }
    });
    window.addEventListener("rr-tracker-changed", event => {
        if (selected && event.detail && selected._id === event.detail) $("saveMessage").textContent = "This RR changed through demobilization planning. Close and reopen it before saving; unsaved edits have not been discarded.";
        load();
    });
    if ($("openCreateRr")) $("openCreateRr").addEventListener("click", () => $("createRrDialog").showModal());
    if ($("closeCreateRr")) $("closeCreateRr").addEventListener("click", () => $("createRrDialog").close());
    if ($("createRrForm")) $("createRrForm").addEventListener("submit", async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const status = form.elements.workflowStatus.value;
        if (["Hold", "Closed", "Cancelled"].includes(status) && !form.elements.statusReason.value.trim()) {
            $("createRrMessage").textContent = "A status reason is required for this workflow status.";
            return;
        }
        const source = {
            rr: form.elements.rr.value, site: form.elements.site.value, project: form.elements.project.value,
            contract: form.elements.contract.value, item: form.elements.item.value, purpose: form.elements.purpose.value,
            requester: form.elements.requester.value, priority: form.elements.priority.value,
            requestedQty: Number(form.elements.requestedQty.value),
            allocatedQty: form.elements.allocatedQty.value === "" ? null : Number(form.elements.allocatedQty.value),
            pendingQty: form.elements.pendingQty.value === "" ? null : Number(form.elements.pendingQty.value),
            requestedDate: form.elements.requestedDate.value, requiredDate: form.elements.requiredDate.value,
            status: "", remarks: form.elements.remarks.value
        };
        const tracking = {
            workflowStatus: status,
            statusReason: form.elements.statusReason.value,
            nextReviewDate: form.elements.nextReviewDate.value
        };
        try {
            $("createRrMessage").textContent = "Creating RR...";
            const result = await (await request("/rr-tracker/items", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ source, tracking })
            })).json();
            $("createRrDialog").close();
            form.reset();
            $("createRrMessage").textContent = "";
            await load();
            showDetails(result.item, true);
        } catch (error) { $("createRrMessage").textContent = error.message; }
    });
    load();
})();
