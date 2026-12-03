(function () {
    const actionLabels = {
        "ho approved": "Head Office Approved",
        "ho rejected": "Head Office Rejected",
        "bulk submitted": "Submitted from Spreadsheet",
        "resubmitted": "Documents Resubmitted",
        "resubmit for medic": "Medical Changes Requested",
        "resubmit for hse": "Safety Changes Requested",
        "resubmit for wqt": "Welder Qualification Changes Requested"
    };
    const roleLabels = {
        "developer": "Developer",
        "erp_team": "ERP Team",
        "ho": "Head Office",
        "gm": "General Manager",
        "site_manager": "Site Manager",
        "site_medic": "Medical Reviewer",
        "site_hse": "HSE Reviewer",
        "supplier": "Supplier"
    };

    function formatHistoryAction(action) {
        const value = String(action || "Update").trim();
        return actionLabels[value.toLowerCase()]
            || value.replace(/_/g, " ").replace(/\s+/g, " ").toLowerCase()
                .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    }

    function formatRoleLabel(role) {
        const value = String(role || "").trim();
        return roleLabels[value.toLowerCase()]
            || value.replace(/_/g, " ").replace(/\s+/g, " ").toLowerCase()
                .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    }

    function formatHistoryNote(note) {
        let value = String(note || "No additional details were recorded.").trim();
        const replacementDocument = value.match(/Resubmitted fresh correction document file for gate path channel:\s*(MEDICAL_FILE|HSE_FILE|WQT_FILE)/i);
        if (replacementDocument) {
            const label = {
                MEDICAL_FILE: "medical",
                HSE_FILE: "safety",
                WQT_FILE: "welder qualification"
            }[replacementDocument[1].toUpperCase()];
            return `Replacement ${label} document received from the supplier and sent for review.`;
        }

        value = value
            .replace(/Medical tier evaluation logged:/gi, "Medical review:")
            .replace(/HSE tier evaluation logged:/gi, "Safety review:")
            .replace(/WQT tier evaluation logged:/gi, "Welder qualification review:")
            .replace(/Medic Evaluation logged:/gi, "Medical review:")
            .replace(/HSE Evaluation logged:/gi, "Safety review:")
            .replace(/WQT_Team Evaluation logged:/gi, "Welder qualification review:")
            .replace(/\s*\[(Approved|Resubmit|Rejected)\]/gi, " $1")
            .replace(/Notes:\s*CLEAR\b\.?/gi, "")
            .replace(/Comments:\s*None\b/gi, "No additional comment was provided.")
            .replace(/ -> 3-Way Site Review Sequence Cleared: Advanced to Head Office Dashboard\./gi, " All required reviews are complete. Sent to Head Office for final approval.")
            .replace(/ -> Review captured\. Clearance matrix state:.*$/gi, " This review is complete; other required reviews are still in progress.")
            .replace(/ -> Correction requested\. Request remains in active review queue for the next review pass\./gi, " A correction was requested. The application is waiting for updated documents.")
            .replace(/Application rejected by Medic department review lines\./gi, "Application rejected during the medical review.")
            .replace(/Application rejected by HSE department review lines\./gi, "Application rejected during the safety review.")
            .replace(/Application rejected by WQT_Team department review lines\./gi, "Application rejected during the welder qualification review.")
            .replace(/Rejected at Head Office level dashboard\./gi, "Application rejected by Head Office.")
            .replace(/Head Office clearance validation success\. Issued final Subcon ID:\s*([^.]+)\. Document retention window started: 10 days before file purge\./gi, "Head Office approved the application and issued Subcon ID $1. Uploaded documents will be kept for 10 days after approval.")
            .replace(/Initial package cataloged with physical documents\./gi, "Worker application and required documents submitted.")
            .replace(/Submitted through non-technical Excel bulk loader\./gi, "Worker details were submitted using the spreadsheet upload.")
            .replace(/\bMEDICAL_FILE\b/gi, "medical document")
            .replace(/\bHSE_FILE\b/gi, "safety document")
            .replace(/\bWQT_FILE\b/gi, "welder qualification document")
            .replace(/\bgate path channel\b/gi, "review section")
            .replace(/\s{2,}/g, " ")
            .replace(/\s+\./g, ".")
            .trim();

        return value || "No additional details were recorded.";
    }

    function formatReviewerComment(comment) {
        const value = String(comment || "").trim();
        return value.replace(/^(?:MEDICAL|HSE|WQT|APPLICATION)\s+(?:PASSED|REJECTED):\s*/i, "").trim();
    }

    function escapeHtml(value) {
        return String(value == null ? "" : value).replace(/[&<>"']/g, (character) => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            "\"": "&quot;",
            "'": "&#39;"
        }[character]));
    }

    function renderHistory(container, history) {
        if (!container) return;
        container.replaceChildren();

        const entries = Array.isArray(history)
            ? history.filter(entry => entry && typeof entry === "object").slice().reverse()
            : [];
        if (!entries.length) {
            const emptyMessage = document.createElement("p");
            emptyMessage.className = "text-xs text-slate-500 italic";
            emptyMessage.textContent = "No activity has been recorded yet.";
            container.appendChild(emptyMessage);
            return;
        }

        entries.forEach(entry => {
            const card = document.createElement("div");
            card.className = "rounded-xl border border-slate-800 bg-slate-900 p-3";

            const header = document.createElement("div");
            header.className = "mb-2 flex items-center justify-between gap-3";
            const action = document.createElement("span");
            action.className = "text-[10px] font-bold uppercase tracking-wider text-emerald-400";
            action.textContent = formatHistoryAction(entry.action);

            const timestamp = new Date(entry.timestamp);
            const date = document.createElement("span");
            date.className = "text-[10px] text-slate-500";
            date.textContent = Number.isNaN(timestamp.getTime())
                ? "Date unavailable"
                : timestamp.toLocaleString("en-GB", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit"
                });
            header.append(action, date);

            const note = document.createElement("p");
            note.className = "text-xs text-slate-300";
            note.textContent = formatHistoryNote(entry.notes);
            card.append(header, note);
            container.appendChild(card);
        });
    }

    function renderDocumentHistory(container, request, onOpen) {
        if (!container) return;
        container.replaceChildren();

        const gates = [
            { key: "medical", label: "Medical certificate", currentUrl: request && request.medical_file_url },
            { key: "hse", label: "Safety clearance", currentUrl: request && request.hse_file_url },
            { key: "wqt", label: "Welder qualification", currentUrl: request && request.wqt_file_url }
        ];
        let versionCount = 0;

        gates.forEach(gate => {
            const versions = (request && Array.isArray(request.document_history) ? request.document_history : [])
                .filter(entry => entry && entry.gate === gate.key)
                .map(entry => ({ ...entry, isCurrent: Boolean(gate.currentUrl && entry.file_url === gate.currentUrl) }));
            if (gate.currentUrl && !versions.some(entry => entry.file_url === gate.currentUrl)) {
                const maxVersion = versions.reduce((max, entry) => Math.max(max, Number(entry.version) || 0), 0);
                versions.push({
                    gate: gate.key,
                    file_url: gate.currentUrl,
                    version: maxVersion + 1,
                    uploaded_at: request.updatedAt || request.createdAt,
                    uploader_label: "Latest file",
                    isCurrent: true
                });
            }
            if (!versions.length) return;
            if (!versions.some(entry => entry.isCurrent)) {
                const latest = versions.reduce((current, entry) =>
                    Number(entry.version) > Number(current.version) ? entry : current, versions[0]);
                latest.isCurrent = true;
            }
            versions.sort((first, second) => Number(first.version) - Number(second.version));
            versionCount += versions.length;

            const section = document.createElement("section");
            section.className = "rounded-xl border border-slate-800 bg-slate-900 p-3";
            const heading = document.createElement("h4");
            heading.className = "mb-2 text-[10px] font-black uppercase tracking-wider text-slate-300";
            heading.textContent = gate.label;
            section.appendChild(heading);

            versions.forEach(entry => {
                const row = document.createElement("div");
                row.className = "flex items-center justify-between gap-3 border-t border-slate-800 py-2";
                const metadata = document.createElement("div");
                metadata.className = "min-w-0";
                const title = document.createElement("p");
                title.className = "text-[11px] font-bold text-slate-200";
                title.textContent = `Version ${entry.version || 1} - ${entry.isCurrent ? "Latest" : "Previous"}`;
                const timestamp = entry.uploaded_at ? new Date(entry.uploaded_at) : null;
                const dateText = timestamp && !Number.isNaN(timestamp.getTime())
                    ? timestamp.toLocaleString("en-GB")
                    : "Date not recorded";
                const details = document.createElement("p");
                details.className = "mt-0.5 text-[9px] text-slate-500";
                details.textContent = `${entry.uploader_label || "Application user"} · ${dateText}`;
                metadata.append(title, details);

                const button = document.createElement("button");
                button.type = "button";
                button.className = "shrink-0 rounded-lg border border-blue-500/30 bg-blue-500/10 px-2.5 py-1.5 text-[9px] font-bold text-blue-200 hover:bg-blue-500/20";
                button.textContent = "View PDF";
                button.disabled = !entry.file_url || typeof onOpen !== "function";
                if (!button.disabled) {
                    button.addEventListener("click", () => onOpen(gate.key, entry.file_url, title.textContent));
                }
                row.append(metadata, button);
                section.appendChild(row);
            });
            container.appendChild(section);
        });

        if (!versionCount) {
            const emptyMessage = document.createElement("p");
            emptyMessage.className = "text-xs text-slate-500 italic";
            emptyMessage.textContent = "No document versions have been recorded.";
            container.appendChild(emptyMessage);
        }
    }

    const userMessages = Object.freeze({
        formatHistoryAction,
        formatRoleLabel,
        formatHistoryNote,
        formatReviewerComment,
        escapeHtml,
        renderHistory,
        renderDocumentHistory
    });

    if (typeof window !== "undefined") window.SASUserMessages = userMessages;
    if (typeof module !== "undefined" && module.exports) module.exports = userMessages;
})();
