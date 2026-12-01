const fs = require("fs");
const path = require("path");
const vm = require("vm");

const loginTemplate = fs.readFileSync(path.join(__dirname, "..", "views", "login.ejs"), "utf8");
const sessionScriptMatch = loginTemplate.match(/<script>\s*(\(function \(\) \{[\s\S]*?\}\)\(\);)\s*<\/script>/);

if (!sessionScriptMatch) {
    throw new Error("Could not locate the saved-session check in the login template.");
}

const sessionScript = sessionScriptMatch[1];

const runSessionCheck = async (fetchResponse) => {
    const removeItem = jest.fn();
    const replace = jest.fn();
    const statusBox = { innerText: "", className: "" };
    const context = {
        localStorage: {
            getItem: () => "saved-session-token",
            removeItem
        },
        fetch: () => fetchResponse,
        window: {
            location: { replace },
            addEventListener: jest.fn()
        },
        document: {
            readyState: "complete",
            cookie: "",
            getElementById: () => statusBox,
            addEventListener: jest.fn()
        }
    };

    vm.runInNewContext(sessionScript, context);
    await new Promise((resolve) => setImmediate(resolve));

    return { removeItem, replace, statusBox };
};

describe("saved login session validation", () => {
    it("preserves saved credentials after a network failure", async () => {
        const result = await runSessionCheck(Promise.reject(new Error("offline")));

        expect(result.removeItem).not.toHaveBeenCalled();
        expect(result.statusBox.innerText).toMatch(/Unable to verify your saved session/);
    });

    it("preserves saved credentials when the server is temporarily unavailable", async () => {
        const result = await runSessionCheck(Promise.resolve({ ok: false, status: 503 }));

        expect(result.removeItem).not.toHaveBeenCalled();
    });

    it("clears saved credentials when the server rejects the session", async () => {
        const result = await runSessionCheck(Promise.resolve({ ok: false, status: 401 }));

        expect(result.removeItem).toHaveBeenCalledWith("token");
        expect(result.removeItem).toHaveBeenCalledWith("role");
    });
});
