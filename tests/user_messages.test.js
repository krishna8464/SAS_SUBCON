const {
    formatHistoryAction,
    formatRoleLabel,
    formatHistoryNote,
    formatReviewerComment,
    escapeHtml
} = require("../public/js/user_messages");

describe("user-facing activity history", () => {
    it("translates old document field names into plain language", () => {
        expect(formatHistoryNote(
            "Resubmitted fresh correction document file for gate path channel: MEDICAL_FILE"
        )).toBe("Replacement medical document received from the supplier and sent for review.");
    });

    it("removes internal review wording and empty status codes from old records", () => {
        expect(formatHistoryNote("Medical tier evaluation logged: Approved. Notes: CLEAR"))
            .toBe("Medical review: Approved.");
        expect(formatReviewerComment("MEDICAL REJECTED: Missing doctor stamp."))
            .toBe("Missing doctor stamp.");
    });

    it("uses readable action labels and escapes history text before rendering", () => {
        expect(formatHistoryAction("HO Approved")).toBe("Head Office Approved");
        expect(formatRoleLabel("SITE_MEDIC")).toBe("Medical Reviewer");
        expect(escapeHtml("<script>alert('x')</script>"))
            .toBe("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
    });
});
