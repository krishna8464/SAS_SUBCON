(function () {
    const $ = id => document.getElementById(id);
    const canEdit = document.body.dataset.canEdit === "true";
    const canCreate = document.body.dataset.canImport === "true";
    const form = $("demobForm");
    const token = localStorage.getItem("token");
    let planPage = 1, planPages = 1, matchPage = 1, matchPages = 1, selectedPlan = null, editing = null;
    let planRequest = 0, matchRequest = 0;
    let planFilters = new URLSearchParams(), matchSearch = "";

    async function request(url, options = {}) {
        const response = await fetch(url, { credentials: "same-origin", ...options, headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(options.headers || {}) } });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || "Request failed.");
        return data;
    }
    function node(tag, className, text) {
        const result = document.createElement(tag);
        result.className = className || "";
        result.textContent = text || "";
        return result;
    }
    function button(label, action) {
        const result = node("button", "button secondary compact", label);
        result.type = "button";
        result.addEventListener("click", action);
        return result;
    }
    function resetForm() {
        if (!form) return;
        form.reset(); editing = null;
        $("demobSave").hidden = !canCreate;
        $("demobSave").textContent = "Add plan";
        $("demobCancelEdit").hidden = true;
    }
    async function loadPlans() {
        const current = ++planRequest;
        const query = new URLSearchParams(planFilters); query.set("page", String(planPage));
        try {
            const data = await request(`/rr-tracker/demobilizations?${query}`);
            if (current !== planRequest) return;
            planPage = data.page; planPages = data.pages;
            $("demobPageInfo").textContent = `${data.total} plans · Page ${data.page} of ${data.pages}`;
            $("demobPrevious").disabled = planPage <= 1; $("demobNext").disabled = planPage >= planPages;
            const list = $("demobList"); list.replaceChildren();
            if (!data.plans.length) list.appendChild(node("p", "muted", "No plans match these filters."));
            data.plans.forEach(plan => {
                const card = node("article", "demob-card");
                const title = node("h3", "", `${plan.identifier} · ${plan.description}`);
                const status = node("span", "status-tag neutral", plan.status);
                const detail = node("p", "", `From ${plan.fromSite} · Planned ${plan.demobDate}${plan.notes ? ` · ${plan.notes}` : ""}`);
                card.append(title, status, detail);
                if (plan.allocatedRequest) card.appendChild(node("p", "", `RR ${plan.allocatedRequest.rr} · ${plan.allocatedRequest.site} · ${plan.allocatedRequest.item}`));
                const actions = node("div", "demob-actions");
                if (plan.status === "Available") {
                    actions.appendChild(button("Find pending RRs", () => { selectedPlan = plan; matchPage = 1; matchSearch = ""; $("demobMatchFilter").reset(); loadMatches(); }));
                    if (canEdit) actions.appendChild(button("Edit", () => {
                        editing = plan;
                        ["identifier", "description", "fromSite", "demobDate", "notes"].forEach(key => { form.elements[key].value = plan[key] || ""; });
                        $("demobSave").hidden = false; $("demobSave").textContent = "Save changes"; $("demobCancelEdit").hidden = false;
                        form.scrollIntoView({ behavior: "smooth", block: "start" });
                    }));
                }
                if (canEdit && ["Available", "Cancelled"].includes(plan.status)) actions.appendChild(button(plan.status === "Available" ? "Cancel plan" : "Restore plan", () => changePlan(plan, "cancel")));
                if (canEdit && plan.status === "Allocated") actions.appendChild(button("Release allocation", () => changePlan(plan, "release")));
                card.appendChild(actions); list.appendChild(card);
            });
        } catch (error) { if (current === planRequest) $("demobMessage").textContent = error.message; }
    }
    async function changePlan(plan, action) {
        const prompt = action === "release" ? `Release ${plan.identifier} from its RR? The incomplete vehicle entry will be removed.` : `${plan.status === "Cancelled" ? "Restore" : "Cancel"} plan ${plan.identifier}?`;
        if (!window.confirm(prompt)) return;
        try {
            const result = await request(`/rr-tracker/demobilizations/${encodeURIComponent(plan._id)}/${action}`, {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: plan.__v })
            });
            $("demobMessage").textContent = result.message;
            selectedPlan = null; $("demobMatches").hidden = true;
            await loadPlans();
            if (result.item) window.dispatchEvent(new CustomEvent("rr-tracker-changed", { detail: result.item._id }));
        } catch (error) { $("demobMessage").textContent = error.message; await loadPlans(); }
    }
    async function loadMatches() {
        if (!selectedPlan) return;
        const plan = selectedPlan, current = ++matchRequest;
        $("demobMatches").hidden = false;
        $("demobMatchTitle").textContent = `Possible pending RRs for ${plan.identifier} · ${plan.description}`;
        $("demobMatchMessage").textContent = "Loading possible matches...";
        $("demobMatchList").replaceChildren();
        const query = new URLSearchParams({ page: String(matchPage), search: matchSearch });
        try {
            const data = await request(`/rr-tracker/demobilizations/${encodeURIComponent(plan._id)}/matches?${query}`);
            if (current !== matchRequest || selectedPlan !== plan) return;
            matchPage = data.page; matchPages = data.pages;
            $("demobMatchPageInfo").textContent = `${data.total} RRs · Page ${data.page} of ${data.pages}`;
            $("demobMatchPrevious").disabled = matchPage <= 1; $("demobMatchNext").disabled = matchPage >= matchPages;
            const list = $("demobMatchList"); list.replaceChildren();
            if (!data.items.length) list.appendChild(node("p", "muted", data.message || "No matches found. Search by RR, site or equipment."));
            data.items.forEach(item => {
                const s = item.source, t = item.tracking;
                const card = node("article", "demob-card");
                card.append(node("h4", "", `${t.important ? "★ Important · " : ""}${s.site} · ${s.item}`),
                    node("p", "", `${s.rr} · ${s.purpose || ""} · Pending: ${item.progress.pending == null ? "unconfirmed" : item.progress.pending}`),
                    node("p", "", `RR approval: ${t.rrApproval || s.approval || "Unknown"} · PR: ${t.prStatus || "Unknown"}`));
                if (canEdit) card.appendChild(button("Reserve for this RR", () => allocate(item)));
                list.appendChild(card);
            });
            $("demobMatchMessage").textContent = "Suggestions are not a specification check.";
        } catch (error) { if (current === matchRequest && selectedPlan === plan) $("demobMatchMessage").textContent = error.message; }
    }
    async function allocate(item) {
        const approval = item.tracking.rrApproval || item.source.approval || "";
        const warning = !/^\s*approved\s*$/i.test(approval) || !["Created", "Sent to procurement"].includes(item.tracking.prStatus);
        const message = `${warning ? "Warning: RR approval or PR is not confirmed. " : ""}Reserve ${selectedPlan.identifier} for ${item.source.rr} at ${item.source.site}? Verify the equipment specifications first. This does not mark the unit complete.`;
        if (!window.confirm(message)) return;
        try {
            const result = await request(`/rr-tracker/demobilizations/${encodeURIComponent(selectedPlan._id)}/allocate`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ rrId: item._id, rrVersion: item.__v, planVersion: selectedPlan.__v, acknowledgeWarnings: warning })
            });
            $("demobMessage").textContent = result.message; selectedPlan = null; $("demobMatches").hidden = true;
            await loadPlans();
            window.dispatchEvent(new CustomEvent("rr-tracker-changed", { detail: result.item._id }));
        } catch (error) { $("demobMatchMessage").textContent = error.message; }
    }
    if (form) {
        resetForm();
        $("demobCancelEdit").addEventListener("click", resetForm);
        form.addEventListener("submit", async event => {
            event.preventDefault();
            if (!editing && !canCreate) return;
            const body = {};
            ["identifier", "description", "fromSite", "demobDate", "notes"].forEach(key => { body[key] = form.elements[key].value; });
            if (editing) body.version = editing.__v;
            const submit = $("demobSave"); submit.disabled = true;
            try {
                const result = await request(editing ? `/rr-tracker/demobilizations/${encodeURIComponent(editing._id)}` : "/rr-tracker/demobilizations", {
                    method: editing ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
                });
                $("demobMessage").textContent = result.message; resetForm(); selectedPlan = null; $("demobMatches").hidden = true; await loadPlans();
            } catch (error) { $("demobMessage").textContent = error.message; }
            finally { submit.disabled = false; }
        });
    }
    $("demobFilters").addEventListener("submit", event => {
        event.preventDefault(); planFilters = new URLSearchParams();
        ["search", "status"].forEach(key => { if (event.currentTarget.elements[key].value.trim()) planFilters.set(key, event.currentTarget.elements[key].value.trim()); });
        planPage = 1; loadPlans();
    });
    $("demobMatchFilter").addEventListener("submit", event => { event.preventDefault(); matchSearch = event.currentTarget.elements.search.value.trim(); matchPage = 1; loadMatches(); });
    $("demobPrevious").addEventListener("click", () => { if (planPage > 1) { planPage--; loadPlans(); } });
    $("demobNext").addEventListener("click", () => { if (planPage < planPages) { planPage++; loadPlans(); } });
    $("demobMatchPrevious").addEventListener("click", () => { if (matchPage > 1) { matchPage--; loadMatches(); } });
    $("demobMatchNext").addEventListener("click", () => { if (matchPage < matchPages) { matchPage++; loadMatches(); } });
    loadPlans();
})();
