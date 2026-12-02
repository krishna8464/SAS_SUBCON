const assert = require("assert");
const { createCanvas } = require("@napi-rs/canvas");
const {
    DEFAULT_KEYWORDS,
    extractTimesheetPdf
} = require("../services/timesheet_extractor_service");

function makeImageOnlyPdf(image) {
    const pageContent = Buffer.from("q\n612 0 0 792 0 0 cm\n/Im0 Do\nQ\n", "ascii");
    const objects = [
        Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "ascii"),
        Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "ascii"),
        Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>", "ascii"),
        Buffer.concat([
            Buffer.from(`<< /Type /XObject /Subtype /Image /Width 1200 /Height 1600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`, "ascii"),
            image,
            Buffer.from("\nendstream", "ascii")
        ]),
        Buffer.concat([
            Buffer.from(`<< /Length ${pageContent.length} >>\nstream\n`, "ascii"),
            pageContent,
            Buffer.from("endstream", "ascii")
        ])
    ];
    const chunks = [Buffer.from("%PDF-1.4\n", "ascii")];
    const offsets = [0];
    objects.forEach((object, index) => {
        offsets.push(Buffer.concat(chunks).length);
        chunks.push(Buffer.from(`${index + 1} 0 obj\n`, "ascii"), object, Buffer.from("\nendobj\n", "ascii"));
    });

    const xrefOffset = Buffer.concat(chunks).length;
    const xref = ["xref\n0 6\n0000000000 65535 f \n"];
    for (let index = 1; index < offsets.length; index += 1) {
        xref.push(`${String(offsets[index]).padStart(10, "0")} 00000 n \n`);
    }
    chunks.push(
        Buffer.from(xref.join(""), "ascii"),
        Buffer.from(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`, "ascii")
    );
    return Buffer.concat(chunks);
}

async function main() {
    const canvas = createCanvas(1200, 1600);
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, 1200, 1600);
    context.fillStyle = "#000000";
    context.font = "58px Arial";
    ["DATE 27-Aug-26", "PO NUMBER 4503381496", "WORK ORDER 4003051049", "SAS TRACK NO 157M-S031"]
        .forEach((text, index) => context.fillText(text, 100, 260 + index * 150));

    const progressEvents = [];
    const result = await extractTimesheetPdf(
        makeImageOnlyPdf(canvas.toBuffer("image/jpeg", 0.95)),
        "synthetic-scan.pdf",
        DEFAULT_KEYWORDS,
        progress => progressEvents.push(progress)
    );

    assert.strictEqual(result.pageCount, 1);
    assert.strictEqual(result.ocrPages, 1);
    assert.deepStrictEqual(
        {
            date: result.rows[0].timeSheetDate,
            poNumber: result.rows[0].poNumber,
            woNumber: result.rows[0].woNumber,
            sasReference: result.rows[0].sasRefNumber
        },
        {
            date: "27-Aug-26",
            poNumber: "4503381496",
            woNumber: "4003051049",
            sasReference: "157M-S031"
        }
    );
    assert(progressEvents.some(event => event.stage === "ocr" && event.progress > 0));
    console.log("Synthetic scanned-PDF OCR smoke check passed.");
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
