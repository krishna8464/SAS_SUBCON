"use strict";

(() => {
  const form = document.getElementById("timesheetUploadForm");
  const fileInput = document.getElementById("timesheetFiles");
  const message = document.getElementById("extractorMessage");
  const fileResults = document.getElementById("fileResults");
  const progressPanel = document.getElementById("processingProgress");
  const progressBar = document.getElementById("processingProgressBar");
  const progressLabel = document.getElementById("processingProgressLabel");
  const progressPercent = document.getElementById("processingProgressPercent");
  const resultsSection = document.getElementById("extractorResults");
  const rowsBody = document.getElementById("timesheetRows");
  const summary = document.getElementById("resultsSummary");
  const saveSettingsButton = document.getElementById("saveKeywordSettings");
  const copyButton = document.getElementById("copyForExcel");
  const exportButton = document.getElementById("exportRawExcel");
  const clearButton = document.getElementById("clearResults");
  const canEdit = document.body.dataset.canEdit === "true";
  const maxFileSize = 25 * 1024 * 1024;
  const maxFileSizeLabel = "25 MB";
  const settingsStorageKey = "sas-timesheet-extractor-keywords-v1";
  const exportFields = [
    "timeSheetDate", "claimMonth", "poNumber", "woNumber",
    "ptw", "scaffolder", "inspector", "crewCab", "pickup",
    "", "", "", "", "", "",
    "remarks", "sasRefNumber", "dept"
  ];
  const fields = [
    ["timeSheetDate", "Time sheet Date"],
    ["claimMonth", "Claim Mth"],
    ["poNumber", "PO number"],
    ["woNumber", "WO Number"],
    ["ptw", "PTW"],
    ["scaffolder", "Scaffolder"],
    ["inspector", "Inspector"],
    ["crewCab", "Crew Cab"],
    ["pickup", "Pickup"],
    ["remarks", "Remarks"],
    ["sasRefNumber", "SAS Ref Number"],
    ["dept", "Dept"]
  ];
  let extractedRows = [];

  function showMessage(text, isError) {
    message.textContent = text;
    message.classList.toggle("is-visible", Boolean(text));
    message.classList.toggle("is-error", Boolean(isError));
  }

  function updateProgress(percent, label) {
    if (!progressPanel || !progressBar || !progressLabel || !progressPercent) return;
    progressPanel.hidden = false;
    progressBar.value = Math.max(0, Math.min(100, percent));
    progressPercent.textContent = `${Math.round(progressBar.value)}%`;
    progressLabel.textContent = label;
  }

  async function readProgressStream(response) {
    if (!response.body || typeof response.body.getReader !== "function") {
      throw new Error("This browser cannot display extraction progress. Update your browser and try again.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let completion;
    const consumeLine = line => {
      if (!line.trim()) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch (error) {
        throw new Error("The extractor sent an invalid progress update. Please try again.");
      }

      if (event.type === "progress") updateProgress(event.percent, event.message);
      if (event.type === "complete") {
        completion = event;
        updateProgress(100, event.message || "Extraction complete.");
      }
      if (event.type === "error") throw new Error(event.message || "PDF extraction failed.");
    };

    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      lines.forEach(consumeLine);
      if (done) break;
    }
    if (pending.trim()) consumeLine(pending);
    if (!completion) throw new Error("PDF processing ended before the results were received.");
    return completion;
  }

  function getKeywordSettings() {
    const settings = {};
    document.querySelectorAll("[data-setting]").forEach((field) => {
      settings[field.dataset.setting] = field.value;
    });
    return settings;
  }

  function loadSavedSettings() {
    let stored;
    try {
      stored = localStorage.getItem(settingsStorageKey);
    } catch (error) {
      showMessage("Browser storage is unavailable. The default keyword settings will be used.", true);
      return;
    }
    if (!stored) return;
    try {
      const settings = JSON.parse(stored);
      if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
        throw new TypeError("Saved keyword settings have an invalid format.");
      }
      document.querySelectorAll("[data-setting]").forEach((field) => {
        if (typeof settings[field.dataset.setting] === "string") {
          field.value = settings[field.dataset.setting];
        }
      });
    } catch (error) {
      showMessage("Saved keyword settings could not be read. The defaults are shown.", true);
    }
  }

  function displayFileResults(files) {
    fileResults.replaceChildren();
    (files || []).forEach((file) => {
      const item = document.createElement("p");
      item.className = `extractor-file-result${file.error ? " is-error" : ""}`;
      item.textContent = file.error
        ? `${file.fileName}: ${file.error}`
        : `${file.fileName}: ${file.pageCount} page(s), ${file.ocrPages} OCR page(s).`;
      fileResults.appendChild(item);
    });
  }

  function createCellInput(row, rowIndex, fieldName) {
    const cell = document.createElement("td");
    if (!canEdit) {
      const text = document.createElement("span");
      text.className = "extractor-cell-text";
      text.textContent = row[fieldName] === null || row[fieldName] === undefined ? "" : String(row[fieldName]);
      cell.appendChild(text);
      return cell;
    }

    const input = document.createElement("input");
    input.type = ["ptw", "scaffolder", "inspector", "crewCab", "pickup"].includes(fieldName) ? "number" : "text";
    if (input.type === "number") {
      input.min = "0";
      input.step = "any";
    }
    input.value = row[fieldName] === null || row[fieldName] === undefined ? "" : String(row[fieldName]);
    input.dataset.rowIndex = String(rowIndex);
    input.dataset.field = fieldName;
    input.setAttribute("aria-label", `${fields.find(([key]) => key === fieldName)[1]}, row ${rowIndex + 1}`);
    cell.appendChild(input);
    return cell;
  }

  function renderRows() {
    rowsBody.replaceChildren();
    extractedRows.forEach((row, rowIndex) => {
      const tr = document.createElement("tr");
      const sourceCell = document.createElement("td");
      sourceCell.className = "extractor-source";
      sourceCell.textContent = row.sourceFile || "PDF";
      const page = document.createElement("small");
      page.textContent = `Page ${row.pageNumber || rowIndex + 1}${row.ocrUsed ? " · OCR" : ""}`;
      sourceCell.appendChild(page);
      tr.appendChild(sourceCell);

      fields.forEach(([fieldName]) => tr.appendChild(createCellInput(row, rowIndex, fieldName)));

      const reviewCell = document.createElement("td");
      reviewCell.className = `extractor-review${row.status === "Ready" ? " is-ready" : ""}`;
      reviewCell.textContent = Array.isArray(row.warnings) && row.warnings.length
        ? row.warnings.join(" ")
        : "Ready to export.";
      tr.appendChild(reviewCell);
      rowsBody.appendChild(tr);
    });

    summary.textContent = `${extractedRows.length} page row(s). Confirm each date, order number, hour total and department before export.`;
    resultsSection.hidden = extractedRows.length === 0;
    if (copyButton) copyButton.disabled = extractedRows.length === 0;
    if (exportButton) exportButton.disabled = extractedRows.length === 0;
  }

  function readEditedRows() {
    document.querySelectorAll("#timesheetRows input[data-row-index]").forEach((input) => {
      const rowIndex = Number(input.dataset.rowIndex);
      const field = input.dataset.field;
      if (!Number.isInteger(rowIndex) || !extractedRows[rowIndex] || !field) return;
      if (input.type === "number" && input.value.trim() !== "") {
        const value = Number(input.value);
        if (!Number.isFinite(value) || value < 0 || value > 10000) {
          throw new TypeError(`Enter a valid non-negative hour value in row ${rowIndex + 1}.`);
        }
        extractedRows[rowIndex][field] = value;
      } else {
        extractedRows[rowIndex][field] = input.value.trim();
      }
    });
    return extractedRows;
  }

  function cellForSpreadsheet(value) {
    const text = value === null || value === undefined ? "" : String(value);
    return /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text;
  }

  function getAuthorizationHeaders() {
    const headers = {};
    const token = localStorage.getItem("token");
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  async function responseJson(response) {
    try {
      return await response.json();
    } catch (error) {
      throw new Error("The server returned an unreadable response. Please try again.");
    }
  }

  if (saveSettingsButton) {
    saveSettingsButton.addEventListener("click", () => {
      try {
        localStorage.setItem(settingsStorageKey, JSON.stringify(getKeywordSettings()));
        showMessage("Keyword settings saved in this browser.", false);
      } catch (error) {
        showMessage("Unable to save settings in this browser. Check the browser storage settings.", true);
      }
    });
  }

  loadSavedSettings();

  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      showMessage("", false);
      fileResults.replaceChildren();
      if (progressPanel) progressPanel.hidden = true;
      const files = Array.from(fileInput.files || []);
      if (files.length === 0) {
        showMessage("Select at least one PDF timesheet.", true);
        return;
      }
      if (files.length > 10) {
        showMessage("Select no more than 10 PDF files per batch.", true);
        return;
      }
      const invalidFile = files.find(file => file.size > maxFileSize || !/\.pdf$/i.test(file.name));
      if (invalidFile) {
        showMessage(`${invalidFile.name} is not a PDF within the ${maxFileSizeLabel} per-file limit.`, true);
        return;
      }

      const formData = new FormData();
      files.forEach(file => formData.append("timesheets", file));
      formData.append("settings", JSON.stringify(getKeywordSettings()));
      const submitButton = document.getElementById("extractTimesheets");
      submitButton.disabled = true;
      submitButton.textContent = "Processing...";
      updateProgress(1, "Uploading PDFs and preparing extraction…");

      try {
        const response = await fetch("/admin-review/timesheet-extractor/parse", {
          method: "POST",
          credentials: "same-origin",
          headers: getAuthorizationHeaders(),
          body: formData
        });
        if (!response.ok) {
          const error = await responseJson(response);
          displayFileResults(error.files);
          if (progressPanel) progressPanel.hidden = true;
          throw new Error(error.message || "Unable to process these PDF files.");
        }
        const contentType = response.headers.get("content-type") || "";
        if (!contentType.includes("application/x-ndjson")) {
          throw new Error("The extractor returned an unexpected response. Please refresh and try again.");
        }
        const data = await readProgressStream(response);
        displayFileResults(data.files);
        extractedRows = Array.isArray(data.rows) ? data.rows : [];
        renderRows();
        showMessage(data.message || "Extraction complete.", !data.success);
      } catch (error) {
        if (progressPanel && !progressPanel.hidden && progressBar.value < 100) {
          updateProgress(progressBar.value, "Processing stopped before completion.");
        }
        showMessage(error.message || "Unable to reach the extractor. Please try again.", true);
      } finally {
        submitButton.disabled = false;
        submitButton.textContent = "Extract timesheets";
      }
    });
  }

  if (copyButton) {
    copyButton.addEventListener("click", async () => {
      try {
        const rows = readEditedRows();
        const tsv = rows.map(row => exportFields
          .map(field => cellForSpreadsheet(field ? row[field] : ""))
          .join("\t")
        ).join("\n");
        await navigator.clipboard.writeText(tsv);
        showMessage("Rows copied. Paste into cell A7 in the SES workbook and review the result.", false);
      } catch (error) {
        showMessage(error.message || "Unable to copy the rows to the clipboard.", true);
      }
    });
  }

  if (exportButton) {
    exportButton.addEventListener("click", async () => {
      try {
        const rows = readEditedRows().map(row =>
          Object.fromEntries(fields.map(([fieldName]) => [fieldName, row[fieldName]]))
        );
        const response = await fetch("/admin-review/timesheet-extractor/export", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            ...getAuthorizationHeaders(),
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ rows })
        });
        if (!response.ok) {
          const data = await responseJson(response);
          throw new Error(data.message || "Unable to export the extracted rows.");
        }
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `timesheet-extractor-${new Date().toISOString().slice(0, 10)}.xlsx`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        showMessage("Excel file created. J–O remain blank in the exported workbook.", false);
      } catch (error) {
        showMessage(error.message || "Unable to export the extracted rows.", true);
      }
    });
  }

  if (clearButton) {
    clearButton.addEventListener("click", () => {
      extractedRows = [];
      fileResults.replaceChildren();
      if (fileInput) fileInput.value = "";
      renderRows();
      showMessage("Preview cleared. Uploaded files were not retained.", false);
    });
  }
})();
