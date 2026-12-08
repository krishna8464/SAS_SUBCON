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
