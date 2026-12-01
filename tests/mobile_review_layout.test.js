const fs = require("fs");
const path = require("path");

describe("mobile review drawer layout", () => {
    test.each(["medic_dashboard.ejs", "hse_dashboard.ejs"])("%s allows scrolling on small screens", (filename) => {
        const template = fs.readFileSync(path.join(__dirname, "..", "views", filename), "utf8");

        expect(template).toContain("overflow-y-auto lg:overflow-hidden");
        expect(template).toContain("h-[94dvh]");
    });
});
