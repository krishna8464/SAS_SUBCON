const XLSX = require("xlsx");

const normalize = value => String(value == null ? "" : value).trim().replace(/\s+/g, " ").toUpperCase();
const text = value => value == null ? "" : String(value).trim();
const header = value => normalize(value).replace(/[^A-Z0-9]/g, "");

function dateText(value) {
    if (value == null || value === "") return "";
    if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
    if (typeof value === "number") {
        const parts = XLSX.SSF.parse_date_code(value);
        if (parts && parts.y >= 2000 && parts.y <= 2100) return `${parts.y}-${String(parts.m).padStart(2, "0")}-${String(parts.d).padStart(2, "0")}`;
    }
    const raw = text(value);
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
    const local = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/.exec(raw);
    if (!iso && !local) return null;
    const result = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : `${local[3].length === 2 ? `20${local[3]}` : local[3]}-${local[2].padStart(2, "0")}-${local[1].padStart(2, "0")}`;
    const date = new Date(`${result}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === result && result.slice(0, 4) >= "2000" && result.slice(0, 4) <= "2100" ? result : null;
}

function parseWorkbook(buffer) {
    const workbook = XLSX.read(buffer, { type: "buffer", cellDates: true, sheetRows: 10003 });
    const sheetName = workbook.SheetNames.find(name => normalize(name) === "MPR-RR STATUS");
    if (!sheetName) throw new Error('Workbook must contain the "MPR-RR STATUS" sheet.');
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: "", raw: true });
    if (rows.length > 10001) throw new Error("The tracker sheet exceeds the 10,000 row limit.");
    const columns = new Map((rows[0] || []).map((value, index) => [header(value), index]));
    for (const required of ["REQUESTMPRRR", "MPRRRCODE", "LOCATION", "PROJECTGROUP", "ITEMNAME", "PURPOSE", "REQUESTEDQTY"]) {
        if (!columns.has(required)) throw new Error(`Missing required column: ${required}.`);
    }
    const get = (row, key) => columns.has(key) ? row[columns.get(key)] : "";
    const parsed = [];
    const issues = [];
    rows.slice(1).forEach((row, index) => {
        if (normalize(get(row, "REQUESTMPRRR")) !== "RR") return;
        const rr = text(get(row, "MPRRRCODE"));
        const site = text(get(row, "LOCATION"));
        const item = text(get(row, "ITEMNAME"));
        const purpose = text(get(row, "PURPOSE"));
        const project = text(get(row, "PROJECTGROUP"));
        const rowNumber = index + 2;
        if (!rr || !site || !item || !purpose) {
            issues.push(`Row ${rowNumber}: missing RR, site, item or purpose; skipped.`);
            return;
        }
        const source = {
            rr, site, item, purpose, project,
            contract: text(get(row, "SASCONTRACT")), requester: text(get(row, "REQUESTEDBY")),
            priority: text(get(row, "PRIORITY")), duration: text(get(row, "DURATIONINMONTH")),
            approval: text(get(row, "MPRRRAPPROVALSTATUS")), status: text(get(row, "STATUSCLOSEDOPEN")),
            allocation: text(get(row, "ALLOCATIONDETAILS")), remarks: text(get(row, "REMARK")),
            hoRemarks: text(get(row, "HOREMARKS"))
        };
        for (const [field, column] of [["requestedDate", "REQUESTEDDATE"], ["requiredDate", "REQUIREDDATE"], ["approvalDate", "MPRRRAPPROVALDATEINERP"]]) {
            const value = dateText(get(row, column));
            if (value === null) issues.push(`Row ${rowNumber}: invalid ${field}; imported as unknown.`);
            source[field] = value || "";
        }
        let invalid = false;
        for (const [field, column] of [["requestedQty", "REQUESTEDQTY"], ["allocatedQty", "ALLOCATEDQTY"], ["pendingQty", "PENDINGQTY"]]) {
            const value = get(row, column);
            if (value === "" || value == null) { source[field] = null; continue; }
            const number = Number(value);
            if (!Number.isInteger(number) || number < 0) { issues.push(`Row ${rowNumber}: invalid ${field}; skipped.`); invalid = true; break; }
            source[field] = number;
        }
        if (invalid || source.requestedQty === null) {
            if (!invalid) issues.push(`Row ${rowNumber}: missing requested quantity; skipped.`);
            return;
        }
        for (const [field, column] of [
            ["contract", "SASCONTRACT"], ["requester", "REQUESTEDBY"], ["priority", "PRIORITY"],
            ["duration", "DURATIONINMONTH"], ["approval", "MPRRRAPPROVALSTATUS"], ["status", "STATUSCLOSEDOPEN"],
            ["allocation", "ALLOCATIONDETAILS"], ["remarks", "REMARK"], ["hoRemarks", "HOREMARKS"],
            ["requestedDate", "REQUESTEDDATE"], ["requiredDate", "REQUIREDDATE"],
            ["approvalDate", "MPRRRAPPROVALDATEINERP"], ["allocatedQty", "ALLOCATEDQTY"], ["pendingQty", "PENDINGQTY"]
        ]) if (!columns.has(column)) delete source[field];
        const matchKey = JSON.stringify([rr, site, project, item].map(normalize));
        parsed.push({ matchKey, purposeKey: normalize(purpose), source, rowNumber });
    });
    return { rows: parsed, issues };
}

module.exports = { parseWorkbook, dateText, normalize };
