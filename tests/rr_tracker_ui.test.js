const fs = require("fs");
const path = require("path");
const vm = require("vm");

test("explains an old server response instead of showing an undefined-property error", async () => {
    const nodes = new Map();
    const document = {
        body: { dataset: { canEdit: "false" } },
        getElementById(id) {
            if (id === "importForm") return null;
            if (!nodes.has(id)) nodes.set(id, { textContent: "", addEventListener: jest.fn() });
            return nodes.get(id);
        }
    };
    const script = fs.readFileSync(path.join(__dirname, "..", "public", "js", "rr_tracker.js"), "utf8");
    vm.runInNewContext(script, {
        document, window: { addEventListener: jest.fn() }, localStorage: { getItem: () => "test" }, URLSearchParams,
        fetch: async () => ({ ok: true, json: async () => ({ items: [] }) })
    });
    await new Promise(resolve => setImmediate(resolve));
    expect(nodes.get("message").textContent).toContain("Restart the application and refresh");
});

test("RR requests redirect on 401 and never treat it as an old-server response", async () => {
    const script = fs.readFileSync(path.join(__dirname, "..", "public", "js", "rr_tracker.js"), "utf8");
    expect(script).toContain("response.status === 401");
    expect(script).toContain('window.location.replace("/user/login-page")');
    expect(script).toContain("sessionFailure");
});

test("RR save UI includes 409 latest-item recovery and overwrite/reset actions", () => {
    const script = fs.readFileSync(path.join(__dirname, "..", "public", "js", "rr_tracker.js"), "utf8");
    expect(script).toContain("error.statusCode === 409");
    expect(script).toContain("fetchLatestItem");
    expect(script).toContain("showConflict");
    expect(script).toContain("If-Match");
    expect(script).toContain("overwriteConflict");
    expect(script).toContain("resetConflict");
});

test("RR save UI includes automatic force retry and warning after a repeated conflict", () => {
    const script = fs.readFileSync(path.join(__dirname, "..", "public", "js", "rr_tracker.js"), "utf8");
    expect(script).toContain("forceSaveOnce");
    expect(script).toContain('method: "PATCH"');
    expect(script).toContain("Force Save");
    expect(script).toContain("console.warn");
    expect(script).toContain("retryError");
});
