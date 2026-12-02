"use strict";

const path = require("path");
const { createWorker } = require("tesseract.js");
const englishData = require("@tesseract.js-data/eng");

const MAX_PAGES_PER_PDF = 30;
const MAX_ROWS_PER_EXPORT = 300;
const MIN_SELECTABLE_TEXT_ITEMS = 12;
const DEFAULT_KEYWORDS = Object.freeze({
    ptw: ["PTWH", "PTWH SCAFFOLDING SUPERVISOR", "PTW SCAFFOLDING SUPERVISOR", "PTW SUPERVISOR"],
    scaffolder: [
        "SCAFFOLDER",
        "SCAFFOLDER LVL 1", "SCAFFOLDER LEVEL 1",
        "SCAFFOLDER LVL 2", "SCAFFOLDER LEVEL 2",
        "SCAFFOLDER LVL 3", "SCAFFOLDER LEVEL 3"
    ],
    inspector: ["INSPECTOR"],
    crewCab: ["CREW CAB", "DRIVER"],
    pickup: ["PICKUP", "CANTER"],
    department: ["WATER", "DEHY", "STEAM"]
});

const EXPORT_HEADERS = Object.freeze([
    "Time sheet Date", "Claim Mth", "PO number", "WO Number",
    "PTW", "Scaffolder", "Inspector", "Crew Cab", "Pickup",
    "", "", "", "", "", "",
    "Remarks", "SAS Ref Number", "Dept"
]);

function normalizeKeywordSettings(input) {
    if (input === undefined || input === null) {
        return Object.fromEntries(Object.entries(DEFAULT_KEYWORDS).map(([key, values]) => [key, [...values]]));
    }
    if (typeof input !== "object" || Array.isArray(input)) {
        throw new TypeError("Keyword settings must be an object.");
    }

    return Object.fromEntries(Object.entries(DEFAULT_KEYWORDS).map(([key, defaults]) => {
        const source = input[key] === undefined ? defaults : input[key];
        const values = Array.isArray(source)
            ? source
            : typeof source === "string" ? source.split(/[,\n;]/) : null;
        if (!values || values.length > 30 || values.some(value => typeof value !== "string" || value.length > 80)) {
            throw new TypeError(`Enter up to 30 valid keywords for ${key}.`);
        }
        return [key, values.map(value => value.trim()).filter(Boolean)];
    }));
}

function normalizeForMatch(value) {
    return String(value || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
}

function hasSufficientSelectableText(items) {
    const textItems = Array.isArray(items)
        ? items.filter(item => item && typeof item.str === "string" && item.str.trim())
        : [];
    if (textItems.length < MIN_SELECTABLE_TEXT_ITEMS) return false;

    const text = normalizeForMatch(textItems.map(item => item.str).join(" "));
    const anchors = [
        /\bDATE\b/,
        /\b(?:PO NUMBER|PURCHASE ORDER)\b/,
        /\bWORK ORDER\b/,
        /\bBASIC HOURS?\b/,
        /\bSAS TRACK NO\b/
    ];
    return anchors.filter(anchor => anchor.test(text)).length >= 2;
}

function groupItemsByRow(items) {
    if (!Array.isArray(items) || items.length > 40000) return [];
    const positioned = items
        .filter(item => item && typeof item.str === "string" && item.str.trim() && Array.isArray(item.transform))
        .map(item => ({
            str: item.str.replace(/\s+/g, " ").trim(),
            x: Number(item.transform[4]),
            y: Number(item.transform[5]),
            width: Number(item.width) || 0,
            pageTop: Number.isFinite(item.pageTop) ? item.pageTop : undefined,
            confidence: Number.isFinite(item.ocrConfidence) ? item.ocrConfidence : 100
        }))
        .filter(item => Number.isFinite(item.x) && Number.isFinite(item.y))
        .sort((left, right) => right.y - left.y || left.x - right.x);

    const rows = [];
    positioned.forEach(item => {
        let row = rows[rows.length - 1];
        if (!row || Math.abs(row.y - item.y) > 3.5) {
            row = { y: item.y, items: [] };
            rows.push(row);
        }
        row.items.push(item);
        row.text = row.items.slice().sort((left, right) => left.x - right.x).map(entry => entry.str).join(" ");
    });
    return rows;
}

function parseDateCandidate(value) {
    const text = String(value || "");
    let day;
    let month;
    let year;
    let match = text.match(/\b(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ](\d{2,4})\b/);

    if (match) {
        day = Number(match[1]);
        const monthText = match[2].slice(0, 3).toLowerCase();
        month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(monthText) + 1;
        year = Number(match[3]);
    } else {
        match = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/);
        if (!match) return null;
        day = Number(match[1]);
        month = Number(match[2]);
        year = Number(match[3]);
    }

    if (year < 100) year += year >= 50 ? 1900 : 2000;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return date;
}

function formatDate(date) {
    const day = String(date.getUTCDate()).padStart(2, "0");
    const shortMonth = date.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
    const fullMonth = date.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
    const year = String(date.getUTCFullYear()).slice(-2);
    return {
        date: `${day}-${shortMonth}-${year}`,
        claimMonth: `${fullMonth}-${year}`
    };
}

function findDate(rows) {
    for (let index = 0; index < rows.length; index += 1) {
        if (!/\bDATE\b/i.test(rows[index].text)) continue;
        for (let offset = 0; offset <= 2 && index + offset < rows.length; offset += 1) {
            const date = parseDateCandidate(rows[index + offset].text);
            if (date) return formatDate(date);
            if (offset > 0 && rows[index].y - rows[index + offset].y > 24) break;
        }
    }
    return null;
}

function findLabeledNumber(rows, labelPattern) {
    for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index];
        const match = labelPattern.exec(row.text);
        if (!match) continue;

        let labelX = row.items[0]?.x || 0;
        let characterOffset = 0;
        for (const item of row.items) {
            if (match.index <= characterOffset + item.str.length) {
                labelX = item.x;
                break;
            }
            characterOffset += item.str.length + 1;
        }

        const candidates = [];
        for (let offset = 0; offset <= 2 && index + offset < rows.length; offset += 1) {
            const candidateRow = rows[index + offset];
            const verticalDistance = Math.abs(row.y - candidateRow.y);
            if (offset > 0 && verticalDistance > 40) break;
            candidateRow.items.forEach(item => {
                const number = item.str.match(/^\d{8,12}$/);
                if (!number) return;
                candidates.push({
                    number: number[0],
                    score: Math.abs(item.x - labelX) + verticalDistance * 0.25
                });
            });
        }
        candidates.sort((left, right) => left.score - right.score);
        if (candidates.length) return candidates[0].number;
    }
    return "";
}

function findSasReference(rows) {
    for (const row of rows) {
        const match = row.text.match(/\b[A-Z0-9]{2,6}\s*-\s*S\s*\d{3,5}\b/i);
        if (match) return match[0].replace(/\s+/g, "").toUpperCase();
    }
    return "";
}

function findDepartment(rows, keywordSettings) {
    const workOrderIndex = rows.findIndex(row => /\bWORK\s+ORDER\b/i.test(row.text));
    if (workOrderIndex < 0) return "";
    const descriptionIndex = rows.findIndex((row, index) =>
        index >= workOrderIndex && /\bDESCRIPTION\b/i.test(row.text)
    );
    if (descriptionIndex < 0) return "";

    const descriptionText = normalizeForMatch(
        rows.slice(descriptionIndex, descriptionIndex + 6).map(row => row.text).join(" ")
    );
    return keywordSettings.department.find(keyword =>
        descriptionText.includes(normalizeForMatch(keyword))
    ) || "";
}

function getBasicHoursRange(header) {
    const basicItems = header.items.filter(item => /\bBASIC\b|\bHOURS?\b/i.test(item.str));
    const basicWord = basicItems.filter(item => /\bBASIC\b/i.test(item.str));
    const start = Math.min(...(basicWord.length ? basicWord : basicItems).map(item => item.x));
    if (!Number.isFinite(start)) return null;

    const end = Math.max(...basicItems.map(item => item.x + Math.max(item.width, item.str.length * 3)));
    const nextHeaderItem = header.items
        .filter(item => item.x > end + 1 && !/\bBASIC\b|\bHOURS?\b/i.test(item.str))
        .sort((left, right) => left.x - right.x)[0];
    const descriptor = header.items
        .filter(item => item.x < start && /\b(?:DESIGNATION|DESCRIPTION)\b/i.test(item.str))
        .sort((left, right) => right.x - left.x)[0];
    return {
        start,
        end: nextHeaderItem ? nextHeaderItem.x : start + 120,
        descriptorStart: descriptor ? descriptor.x : Number.NEGATIVE_INFINITY
    };
}

function parseBasicHours(rows, keywordSettings) {
    const headers = rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => /\bBASIC\s*HOURS?\b/i.test(row.text));
    if (!headers.length) {
        return { totals: { ptw: "", scaffolder: "", inspector: "", crewCab: "", pickup: "" }, recognized: false };
    }

    const totals = { ptw: 0, scaffolder: 0, inspector: 0, crewCab: 0, pickup: 0 };
    const found = { ptw: false, scaffolder: false, inspector: false, crewCab: false, pickup: false };
    headers.forEach(({ row: header, index: headerIndex }, headerPosition) => {
        const range = getBasicHoursRange(header);
        if (!range) return;
        const nextHeaderIndex = headers[headerPosition + 1]?.index ?? rows.length;

        for (let index = headerIndex + 1; index < nextHeaderIndex; index += 1) {
            const row = rows[index];
            const labelText = row.items
                .filter(item => item.x >= range.descriptorStart - 10 && item.x < range.start - 2)
                .map(item => item.str)
                .join(" ");
            const normalizedLabel = normalizeForMatch(labelText);
            const category = ["ptw", "scaffolder", "inspector", "pickup", "crewCab"].find(key =>
                keywordSettings[key].some(keyword => {
                    const normalizedKeyword = normalizeForMatch(keyword);
                    return normalizedKeyword && normalizedLabel.includes(normalizedKeyword);
                })
            );
            if (!category) continue;

            const values = row.items
                .filter(item => item.x >= range.start - 8 && item.x < range.end)
                .map(item => item.str.replace(/,/g, "."))
                .filter(value => /^\d+(?:\.\d+)?$/.test(value))
                .map(Number);
            if (!values.length) continue;
            totals[category] += values[0];
            found[category] = true;
        }
    });

    if (!Object.values(found).some(Boolean)) {
        return { totals: { ptw: "", scaffolder: "", inspector: "", crewCab: "", pickup: "" }, recognized: false };
    }
    Object.keys(totals).forEach(key => {
        totals[key] = found[key] ? Math.round((totals[key] / 10) * 100) / 100 : "";
    });
    return { totals, recognized: true };
}

function parseOcrBasicHours(items, keywordSettings, pageWidth, pageHeight) {
    const positioned = items.filter(item =>
        item && typeof item.str === "string" &&
        Number.isFinite(item.pageTop) &&
        Array.isArray(item.transform) &&
        Number.isFinite(Number(item.transform[4]))
    );
    const basicHeaderItems = positioned.filter(item =>
        normalizeForMatch(item.str).includes("BASIC") &&
        item.pageTop >= pageHeight * 0.14 &&
        item.pageTop <= pageHeight * 0.25 &&
        item.transform[4] >= pageWidth * 0.5
    );
    const fallbackTop = pageHeight * (122 / 612);
    const headerTop = basicHeaderItems.length
        ? Math.min(...basicHeaderItems.map(item => item.pageTop))
        : fallbackTop;
    const hourColumnStart = basicHeaderItems.length
        ? Math.min(...basicHeaderItems.map(item => item.transform[4]))
        : pageWidth * (538 / 792);
    const labelItems = positioned.filter(item =>
        item.transform[4] >= pageWidth * 0.42 &&
        item.transform[4] < hourColumnStart - 2 &&
        item.pageTop >= headerTop + 8 &&
        item.pageTop <= headerTop + 125
    );
    const labelRows = [];
    labelItems.sort((left, right) => left.pageTop - right.pageTop || left.transform[4] - right.transform[4])
        .forEach(item => {
            let row = labelRows[labelRows.length - 1];
            if (!row || item.pageTop - row.top > 8) {
                row = { top: item.pageTop, items: [] };
                labelRows.push(row);
            }
            row.items.push(item);
        });

    const valueItems = positioned.filter(item =>
        item.transform[4] >= hourColumnStart - 8 &&
        item.transform[4] <= pageWidth * 0.77 &&
        item.pageTop >= headerTop + 5 &&
        item.pageTop <= headerTop + 130 &&
        /^\d+(?:[.,]\d+)?$/.test(item.str.trim())
    ).map(item => ({
        value: Number(item.str.replace(",", ".")),
        x: item.transform[4],
        top: item.pageTop,
        confidence: Number.isFinite(item.ocrConfidence) ? item.ocrConfidence : 0
    })).filter(item => Number.isFinite(item.value));

    const totals = { ptw: 0, scaffolder: 0, inspector: 0, crewCab: 0, pickup: 0 };
    const found = { ptw: false, scaffolder: false, inspector: false, crewCab: false, pickup: false };
    const matches = [];
    labelRows.forEach(row => {
        const label = normalizeForMatch(row.items.map(item => item.str).join(" "));
        const category = ["ptw", "scaffolder", "inspector", "crewCab"].find(key =>
            keywordSettings[key].some(keyword => {
                const normalizedKeyword = normalizeForMatch(keyword);
                return normalizedKeyword && label.includes(normalizedKeyword);
            })
        );
        if (!category) return;

        const candidates = valueItems.map((item, index) => ({
            ...item,
            index,
            distance: Math.abs(item.top - row.top)
        })).filter(item => item.distance <= 10)
            .sort((left, right) =>
                right.confidence - left.confidence ||
                left.distance - right.distance ||
                Math.abs(left.x - hourColumnStart) - Math.abs(right.x - hourColumnStart)
            );
        if (!candidates.length) return;
        matches.push({
            category,
            top: row.top,
            value: candidates[0].value,
            valueIndex: candidates[0].index,
            distance: candidates[0].distance,
            confidence: candidates[0].confidence
        });
    });
    const uniqueMatches = [];
    matches.sort((left, right) => left.top - right.top).forEach(match => {
        const duplicateIndex = uniqueMatches.findIndex(existing =>
            existing.category === match.category && Math.abs(existing.top - match.top) <= 10
        );
        if (duplicateIndex < 0) {
            uniqueMatches.push(match);
            return;
        }
        const existing = uniqueMatches[duplicateIndex];
        if (match.distance < existing.distance ||
            (match.distance === existing.distance && match.confidence > existing.confidence)) {
            uniqueMatches[duplicateIndex] = match;
        }
    });
    const usedValues = new Set();
    uniqueMatches.forEach(match => {
        if (usedValues.has(match.valueIndex)) return;
        usedValues.add(match.valueIndex);
        totals[match.category] += match.value;
        found[match.category] = true;
    });

    const pickupLabels = positioned.filter(item =>
        keywordSettings.pickup.some(keyword =>
            normalizeForMatch(item.str).includes(normalizeForMatch(keyword))
        ) &&
        item.transform[4] < pageWidth * 0.35 &&
        item.pageTop >= pageHeight * (245 / 612) &&
        item.pageTop <= pageHeight * (280 / 612)
    );
    const uniquePickupLabels = [];
    pickupLabels.sort((left, right) => left.pageTop - right.pageTop).forEach(label => {
        const duplicateIndex = uniquePickupLabels.findIndex(existing =>
            Math.abs(existing.pageTop - label.pageTop) <= 10
        );
        if (duplicateIndex < 0) {
            uniquePickupLabels.push(label);
            return;
        }
        if ((label.ocrConfidence || 0) > (uniquePickupLabels[duplicateIndex].ocrConfidence || 0)) {
            uniquePickupLabels[duplicateIndex] = label;
        }
    });
    uniquePickupLabels.forEach(label => {
        const candidates = positioned.filter(item =>
            item.transform[4] >= hourColumnStart - 8 &&
            item.transform[4] <= pageWidth * 0.77 &&
            item.pageTop >= pageHeight * (245 / 612) &&
            item.pageTop <= pageHeight * (280 / 612) &&
            /^\d+(?:[.,]\d+)?$/.test(item.str.trim())
        ).map(item => ({
            item,
            value: Number(item.str.replace(",", ".")),
            distance: Math.abs(item.pageTop - label.pageTop),
            confidence: Number.isFinite(item.ocrConfidence) ? item.ocrConfidence : 0
        })).filter(candidate => candidate.distance <= 12 && Number.isFinite(candidate.value))
            .sort((left, right) => right.confidence - left.confidence || left.distance - right.distance);
        if (!candidates.length) return;
        totals.pickup += candidates[0].value;
        found.pickup = true;
    });

    if (!Object.values(found).some(Boolean)) {
        return { totals: { ptw: "", scaffolder: "", inspector: "", crewCab: "", pickup: "" }, recognized: false };
    }
    Object.keys(totals).forEach(key => {
        totals[key] = found[key] ? Math.round((totals[key] / 10) * 100) / 100 : "";
    });
    return { totals, recognized: true };
}

function parseTimesheetPage(items, { fileName, pageNumber, ocrUsed = false, settings, pageWidth, pageHeight }) {
    const keywordSettings = normalizeKeywordSettings(settings);
    const rows = groupItemsByRow(items);
    const pageText = rows.map(row => row.text).join(" ");
    const dateParts = findDate(rows);
    const poNumber = findLabeledNumber(rows, /\b(?:P\.?\s*O\.?|PURCHASE\s+ORDER)\s*(?:NO\.?|NUMBER)?\b/i);
    const woNumber = findLabeledNumber(rows, /\b(?:WORK\s+ORDER|W\.?\s*O\.?)\s*(?:NO\.?|NUMBER)?\b/i);
    const hours = ocrUsed && Number.isFinite(pageWidth) && Number.isFinite(pageHeight)
        ? parseOcrBasicHours(items, keywordSettings, pageWidth, pageHeight)
        : parseBasicHours(rows, keywordSettings);
    const remarksMatch = pageText.match(/\b(ERECTION|DISMANTLING|MAINTENANCE|INSPECTION)\b/i);
    const dept = findDepartment(rows, keywordSettings);
    const warnings = [];

    if (!dateParts) warnings.push("Date not detected.");
    if (!poNumber) warnings.push("PO number not detected; enter it manually if known.");
    if (!woNumber) warnings.push("WO number not detected.");
    if (!hours.recognized) warnings.push("Basic-hours values were not detected; verify the hour fields.");
    else {
        const labels = {
            ptw: "PTW", scaffolder: "Scaffolder", inspector: "Inspector",
            crewCab: "Crew Cab", pickup: "Pickup"
        };
        Object.entries(labels).forEach(([key, label]) => {
            if (hours.totals[key] === "") warnings.push(`${label} hours were not detected; verify this field.`);
        });
    }
    if (!remarksMatch) warnings.push("Activity status not detected.");
    if (!findSasReference(rows)) warnings.push("SAS reference number not detected.");
    if (!dept) warnings.push("Department not detected.");
    if (ocrUsed) warnings.push("Local OCR was used; verify the extracted values.");

    return {
        sourceFile: path.basename(String(fileName || "timesheet.pdf")).slice(0, 120),
        pageNumber,
        timeSheetDate: dateParts ? dateParts.date : "",
        claimMonth: dateParts ? dateParts.claimMonth : "",
        poNumber,
        woNumber,
        ptw: hours.totals.ptw,
        scaffolder: hours.totals.scaffolder,
        inspector: hours.totals.inspector,
        crewCab: hours.totals.crewCab,
        pickup: hours.totals.pickup,
        remarks: remarksMatch ? remarksMatch[1][0].toUpperCase() + remarksMatch[1].slice(1).toLowerCase() : "",
        sasRefNumber: findSasReference(rows),
        dept,
        ocrUsed,
        status: warnings.length ? "Review" : "Ready",
        warnings
    };
}

function wordsToTextItems(data, viewport, scale, region, upscale = 1) {
    const pageHeight = viewport.height / scale;
    const regionX = region ? region.x : 0;
    const regionY = region ? region.y : 0;
    const divisor = scale * upscale;
    const entries = [];
    (data.blocks || []).forEach(block => {
        (block.paragraphs || []).forEach(paragraph => {
            (paragraph.lines || []).forEach(line => {
                (line.words || []).forEach(word => entries.push({ word, line }));
            });
        });
    });
    if (!entries.length && Array.isArray(data.words)) {
        data.words.forEach(word => entries.push({ word, line: null }));
    }

    return entries.filter(({ word }) =>
        word.text && word.bbox && word.confidence >= 20
    ).map(({ word, line }) => {
        const pageTop = regionY + word.bbox.y0 / divisor;
        const lineBottom = regionY + (line && line.bbox ? line.bbox.y1 : word.bbox.y1) / divisor;
        return {
            str: word.text,
            width: Math.max(1, word.bbox.x1 - word.bbox.x0) / divisor,
            transform: [
                1, 0, 0, 1,
                regionX + word.bbox.x0 / divisor,
                pageHeight - lineBottom
            ],
            pageTop,
            ocrConfidence: word.confidence
        };
    });
}

async function createOfflineOcrWorker(onStatus) {
    return createWorker("eng", 1, {
        langPath: englishData.langPath,
        gzip: englishData.gzip,
        cacheMethod: "none",
        logger: message => {
            if (onStatus) onStatus(message);
        }
    });
}

async function recognizeRegion(canvas, pageCanvas, viewport, scale, worker, region, upscale = 3) {
    const cropWidth = Math.ceil(region.w * scale * upscale);
    const cropHeight = Math.ceil(region.h * scale * upscale);
    const context = canvas.getContext("2d");
    context.drawImage(
        pageCanvas,
        region.x * scale,
        region.y * scale,
        region.w * scale,
        region.h * scale,
        0,
        0,
        cropWidth,
        cropHeight
    );
    try {
        const { data } = await worker.recognize(
            canvas.toBuffer("image/png"),
            { tessedit_pageseg_mode: "6" },
            { blocks: true }
        );
        return wordsToTextItems(data, viewport, scale, region, upscale);
    } finally {
        canvas.width = 0;
        canvas.height = 0;
    }
}

async function recognizePage(page, worker, onRendering, setProgressReporting, settings) {
    const { createCanvas } = require("@napi-rs/canvas");
    const pageBounds = page.getViewport({ scale: 1 });
    const landscapeTimesheet = pageBounds.width > pageBounds.height &&
        pageBounds.width / pageBounds.height >= 1.2 &&
        pageBounds.width / pageBounds.height <= 1.4;
    const scale = landscapeTimesheet ? 4 : 2;
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    try {
        if (onRendering) onRendering();
        await page.render({
            canvas,
            canvasContext: canvas.getContext("2d"),
            viewport
        }).promise;
        if (setProgressReporting) setProgressReporting(true);
        const { data } = await worker.recognize(
            canvas.toBuffer("image/png"),
            landscapeTimesheet ? { tessedit_pageseg_mode: "6" } : {},
            { blocks: true }
        );
        const items = wordsToTextItems(data, viewport, scale);
        if (!landscapeTimesheet) {
            return {
                items,
                pageWidth: undefined,
                pageHeight: undefined
            };
        }
        const text = normalizeForMatch(items.map(item => item.str).join(" "));
        if (!/\bSAS\b/.test(text) || !/\bDESIGNATION\b/.test(text)) {
            return {
                items,
                pageWidth: undefined,
                pageHeight: undefined
            };
        }
        const pageWidth = viewport.width / scale;
        const pageHeight = viewport.height / scale;
        const keywordSettings = normalizeKeywordSettings(settings);
        const needsMetadata = !/\bDATE\b/.test(text) ||
            !/\b(?:PO NUMBER|PURCHASE ORDER)\b/.test(text) ||
            !/\bWORK ORDER\b/.test(text) ||
            !/\bSAS\b/.test(text) ||
            !/\b(?:ERECTION|DISMANTLING|MAINTENANCE|INSPECTION)\b/.test(text);
        const hasResourceHours = items.some(item =>
            /^\d+(?:[.,]\d+)?$/.test(item.str.trim()) &&
            item.ocrConfidence >= 70 &&
            item.transform[4] >= pageWidth * 0.65 &&
            item.transform[4] <= pageWidth * 0.77 &&
            item.pageTop >= pageHeight * (245 / 612) &&
            item.pageTop <= pageHeight * (280 / 612)
        );
        const needsPickupRecovery = !keywordSettings.pickup.some(keyword =>
            text.includes(normalizeForMatch(keyword))
        ) || !hasResourceHours;

        if (setProgressReporting) setProgressReporting(false);
        const cropCanvas = createCanvas(1, 1);
        const scaleX = pageWidth / 792;
        const scaleY = pageHeight / 612;
        const crop = async region => {
            const scaledRegion = {
                x: region.x * scaleX,
                y: region.y * scaleY,
                w: Math.min(region.w * scaleX, pageWidth - region.x * scaleX),
                h: Math.min(region.h * scaleY, pageHeight - region.y * scaleY)
            };
            if (scaledRegion.w <= 0 || scaledRegion.h <= 0) return [];
            cropCanvas.width = Math.ceil(scaledRegion.w * scale * 3);
            cropCanvas.height = Math.ceil(scaledRegion.h * scale * 3);
            return recognizeRegion(cropCanvas, canvas, viewport, scale, worker, scaledRegion, 3);
        };

        if (needsMetadata) {
            items.push(...await crop({ x: 500, y: 55, w: 280, h: 70 }));
            items.push(...await crop({ x: 45, y: 280, w: 700, h: 75 }));
        }
        items.push(...await crop({ x: 360, y: 110, w: 230, h: 130 }));
        for (const y of [124, 138, 152, 166, 180, 194, 208, 218]) {
            const x = y === 124 ? 350 : 360;
            const width = y === 124 ? 245 : 230;
            items.push(...await crop({ x, y, w: width, h: 20 }));
        }
        if (needsPickupRecovery) {
            items.push(...await crop({ x: 100, y: 250, w: 490, h: 25 }));
        }
        return { items, pageWidth, pageHeight };
    } finally {
        canvas.width = 0;
        canvas.height = 0;
    }
}

async function extractTimesheetPdf(buffer, fileName, settings, onProgress) {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loadingTask = pdfjs.getDocument({
        data: Uint8Array.from(buffer),
        isEvalSupported: false,
        verbosity: 0
    });
    let ocrWorker;
    let activeOcrPage = 0;
    let reportOcrProgress = true;
    const rows = [];
    let ocrPages = 0;
    const reportProgress = (stage, pageNumber, progress = 0) => {
        if (onProgress) {
            onProgress({ stage, pageNumber, pageCount: 0, progress });
        }
    };

    try {
        reportProgress("opening-pdf", 0);
        const document = await loadingTask.promise;
        const reportPageProgress = (stage, pageNumber, progress = 0) => {
            if (onProgress) onProgress({ stage, pageNumber, pageCount: document.numPages, progress });
        };
        reportPageProgress("pdf-opened", 0);
        if (document.numPages > MAX_PAGES_PER_PDF) {
            const error = new TypeError(`Each PDF may contain up to ${MAX_PAGES_PER_PDF} pages.`);
            error.code = "PDF_PAGE_LIMIT";
            throw error;
        }

        for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
            reportPageProgress("reading-page", pageNumber, 0);
            const page = await document.getPage(pageNumber);
            const content = await page.getTextContent();
            let items = content.items.filter(item => item.str && item.str.trim() && item.transform);
            let ocrUsed = false;

            if (!hasSufficientSelectableText(items)) {
                activeOcrPage = pageNumber;
                reportPageProgress("ocr-preparing", pageNumber, 0);
                if (!ocrWorker) {
                    ocrWorker = await createOfflineOcrWorker(message => {
                        if (message.status === "recognizing text") {
                            if (reportOcrProgress) {
                                reportPageProgress("ocr", activeOcrPage, message.progress * 0.85);
                            }
                        } else if (message.status && /loading|initializing/i.test(message.status)) {
                            reportPageProgress("ocr-loading", activeOcrPage, 0);
                        }
                    });
                }
                const recognized = await recognizePage(
                    page,
                    ocrWorker,
                    () => reportPageProgress("rendering-page", pageNumber, 0),
                    enabled => { reportOcrProgress = enabled; },
                    settings
                );
                items = recognized.items;
                ocrUsed = true;
                reportPageProgress("ocr", pageNumber, 0.95);
                rows.push(parseTimesheetPage(items, {
                    fileName, pageNumber, ocrUsed, settings,
                    pageWidth: recognized.pageWidth,
                    pageHeight: recognized.pageHeight
                }));
                reportPageProgress("page-complete", pageNumber, 1);
                ocrPages += 1;
                activeOcrPage = 0;
                continue;
            }

            rows.push(parseTimesheetPage(items, { fileName, pageNumber, ocrUsed, settings }));
            reportPageProgress("page-complete", pageNumber, 1);
        }
        return { rows, pageCount: document.numPages, ocrPages };
    } finally {
        try {
            if (ocrWorker) await ocrWorker.terminate();
        } finally {
            await loadingTask.destroy();
        }
    }
}

function normalizeExportRows(input) {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_ROWS_PER_EXPORT) {
        throw new TypeError(`Export between 1 and ${MAX_ROWS_PER_EXPORT} extracted rows at a time.`);
    }
    return input.map((row, index) => {
        if (!row || typeof row !== "object" || Array.isArray(row)) {
            throw new TypeError(`Row ${index + 1} is invalid.`);
        }
        const text = (key, label, maxLength) => {
            const value = row[key] === undefined || row[key] === null ? "" : row[key];
            if (typeof value !== "string" && typeof value !== "number") {
                throw new TypeError(`${label} in row ${index + 1} must be text.`);
            }
            const normalized = String(value).replace(/[\t\r\n]+/g, " ").trim();
            if (normalized.length > maxLength || /^[\s]*[=+\-@]/.test(normalized)) {
                throw new TypeError(`${label} in row ${index + 1} is invalid.`);
            }
            return normalized;
        };
        const hours = key => {
            const value = row[key] === undefined || row[key] === null ? "" : row[key];
            if (value === "") return "";
            const parsed = typeof value === "number" ? value : Number(String(value).trim());
            if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000) {
                throw new TypeError(`Hour value in row ${index + 1} is invalid.`);
            }
            return parsed;
        };

        return {
            timeSheetDate: text("timeSheetDate", "Time sheet date", 30),
            claimMonth: text("claimMonth", "Claim month", 30),
            poNumber: text("poNumber", "PO number", 40),
            woNumber: text("woNumber", "WO number", 40),
            ptw: hours("ptw"),
            scaffolder: hours("scaffolder"),
            inspector: hours("inspector"),
            crewCab: hours("crewCab"),
            pickup: hours("pickup"),
            remarks: text("remarks", "Remarks", 120),
            sasRefNumber: text("sasRefNumber", "SAS reference number", 40),
            dept: text("dept", "Department", 40)
        };
    });
}

function toExcelRow(row) {
    return [
        row.timeSheetDate, row.claimMonth, row.poNumber, row.woNumber,
        row.ptw, row.scaffolder, row.inspector, row.crewCab, row.pickup,
        "", "", "", "", "", "",
        row.remarks, row.sasRefNumber, row.dept
    ];
}

module.exports = {
    DEFAULT_KEYWORDS,
    EXPORT_HEADERS,
    MAX_PAGES_PER_PDF,
    extractTimesheetPdf,
    findDepartment,
    hasSufficientSelectableText,
    normalizeExportRows,
    normalizeKeywordSettings,
    parseTimesheetPage,
    toExcelRow,
    wordsToTextItems
};
