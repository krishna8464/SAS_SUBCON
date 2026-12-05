// BULK EXCEL UPLOAD WORKFLOW (3-Step: Parse -> Attach PDFs -> Submit)
let bulkParsedData = null;
let bulkUploadedFiles = new Map();
let bulkAvailableSites = [];
let bulkAvailableDesignations = [];
let bulkEditingRowIndex = -1;

function getAuthToken() {
    if (typeof token !== 'undefined' && token) return token;
    return localStorage.getItem('token') || '';
}

async function ensureBulkMasterData() {
    const authToken = getAuthToken();
    if (!bulkAvailableSites || !bulkAvailableSites.length) {
        try {
            const res = await fetch('/site/all', { headers: { 'Authorization': 'Bearer ' + authToken } });
            const d = await res.json();
            bulkAvailableSites = (d.sites || []).filter(s => s.status === 'Active');
        } catch (_) {}
    }
    if (!bulkAvailableDesignations || !bulkAvailableDesignations.length) {
        try {
            const res = await fetch('/designation/all', { headers: { 'Authorization': 'Bearer ' + authToken } });
            const d = await res.json();
            bulkAvailableDesignations = (d.designations || []).filter(des => des.status !== 'Inactive');
        } catch (_) {}
    }
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, (m) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
}

function goToBulkStep(step) {
    [1, 2, 3].forEach(s => {
        const stepDiv = document.getElementById('bulkStep' + s);
        const indicator = document.getElementById('step' + s + 'Indicator');
        const progress = document.getElementById('stepProgress' + s);
        if (stepDiv) {
            if (s === step) {
                stepDiv.classList.remove('hidden');
            } else {
                stepDiv.classList.add('hidden');
            }
        }
        if (indicator) {
            const circle = indicator.querySelector('span');
            const label = indicator.querySelector('span:last-child');
            if (s <= step) {
                if (circle) circle.className = 'w-8 h-8 flex items-center justify-center rounded-full bg-emerald-500 text-white font-bold text-xs';
                if (label) label.className = 'text-sm font-bold text-emerald-300';
            } else {
                if (circle) circle.className = 'w-8 h-8 flex items-center justify-center rounded-full bg-slate-700 text-slate-500 font-bold text-xs';
                if (label) label.className = 'text-sm font-bold text-slate-500';
            }
        }
        if (progress && s < step) {
            progress.className = 'flex-1 h-1 bg-emerald-500';
        } else if (progress) {
            progress.className = 'flex-1 h-1 bg-slate-800';
        }
    });
}

async function parseBulkExcel() {
    const fileInput = document.getElementById('bulkExcelFile');
    if (!fileInput || !fileInput.files.length) {
        if (typeof showAlert === 'function') showAlert('Please select an Excel file first.', 'error');
        return;
    }
    if (fileInput.files[0].size > 10 * 1024 * 1024) {
        if (typeof showAlert === 'function') showAlert('The spreadsheet is larger than 10 MB. Please choose a smaller .xlsx file and try again.', 'error');
        fileInput.value = '';
        const parseButton = document.getElementById('btnParseExcel');
        if (parseButton) parseButton.disabled = true;
        return;
    }
    const btn = document.getElementById('btnParseExcel');
    if (btn) {
        btn.disabled = true;
        btn.innerText = 'Parsing & Validating...';
    }
    const formData = new FormData();
    formData.append('excel_file', fileInput.files[0]);

    try {
        const authToken = getAuthToken();
        const res = await fetch('/mobilization/bulk-parse-excel', {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + authToken },
            body: formData
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Failed to parse Excel file.');

        bulkParsedData = data.rows || [];
        bulkAvailableSites = data.availableSites || [];
        bulkAvailableDesignations = data.availableDesignations || [];
        bulkUploadedFiles.clear();
        await ensureBulkMasterData();
        renderBulkChecklist(bulkParsedData);
        goToBulkStep(2);
        if (typeof showAlert === 'function') {
            showAlert(`${data.validCount || 0} valid rows found. Please attach required PDFs for each worker.`, 'success');
        }
    } catch (err) {
        if (typeof showAlert === 'function') showAlert(err.message, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerText = 'Parse & Validate Rows';
        }
    }
}

function renderBulkChecklist(rows) {
    const tbody = document.getElementById('bulkChecklistBody');
    if (!tbody) return;
    tbody.innerHTML = '';

    if (!rows || !rows.length) {
        tbody.innerHTML = '<tr><td colspan="10" class="px-4 py-8 text-center text-slate-500 italic text-xs">No worker rows loaded.</td></tr>';
        updateSubmitAllButton();
        return;
    }

    rows.forEach((row, index) => {
        const isWelder = row.is_welder === true || row.isWelder === true || (row.designation_title && /welder/i.test(row.designation_title));
        const files = bulkUploadedFiles.get(index) || { medical: null, hse: null, wqt: null };
        const hasMedical = !!files.medical;
        const hasHSE = !!files.hse;
        const hasWQT = !!files.wqt;
        const wqtRequired = isWelder;
        const allRequired = hasMedical && hasHSE && (wqtRequired ? hasWQT : true);

        const issuesList = (row.issues && row.issues.length) ? row.issues.join('; ') : (row.error || '');
        const hasErrors = !row.valid || !!issuesList;

        const medicalCell = hasMedical 
            ? `<div class="flex items-center justify-center gap-1">
                 <span class="text-emerald-400 font-bold text-xs" title="${escapeHtml(files.medical.name)}">✓ <span class="max-w-[70px] truncate inline-block align-bottom text-[10px] text-emerald-300">${escapeHtml(files.medical.name)}</span></span>
                 <button type="button" onclick="clearBulkFile(${index}, 'medical')" class="text-slate-400 hover:text-rose-400 text-xs px-1" title="Change/Remove PDF">✕</button>
               </div>`
            : `<input type="file" accept=".pdf,application/pdf" data-row="${index}" data-type="medical" class="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-[10px] text-white focus:ring-1 focus:ring-emerald-500 cursor-pointer" />`;

        const hseCell = hasHSE
            ? `<div class="flex items-center justify-center gap-1">
                 <span class="text-emerald-400 font-bold text-xs" title="${escapeHtml(files.hse.name)}">✓ <span class="max-w-[70px] truncate inline-block align-bottom text-[10px] text-emerald-300">${escapeHtml(files.hse.name)}</span></span>
                 <button type="button" onclick="clearBulkFile(${index}, 'hse')" class="text-slate-400 hover:text-rose-400 text-xs px-1" title="Change/Remove PDF">✕</button>
               </div>`
            : `<input type="file" accept=".pdf,application/pdf" data-row="${index}" data-type="hse" class="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-[10px] text-white focus:ring-1 focus:ring-emerald-500 cursor-pointer" />`;

        let wqtCell = '<span class="text-slate-500 text-xs">Not Required</span>';
        if (wqtRequired) {
            wqtCell = hasWQT
                ? `<div class="flex items-center justify-center gap-1">
                     <span class="text-emerald-400 font-bold text-xs" title="${escapeHtml(files.wqt.name)}">✓ <span class="max-w-[70px] truncate inline-block align-bottom text-[10px] text-emerald-300">${escapeHtml(files.wqt.name)}</span></span>
                     <button type="button" onclick="clearBulkFile(${index}, 'wqt')" class="text-slate-400 hover:text-rose-400 text-xs px-1" title="Change/Remove PDF">✕</button>
                   </div>`
                : `<input type="file" accept=".pdf,application/pdf" data-row="${index}" data-type="wqt" class="w-full bg-slate-800 border border-rose-900/60 rounded px-2 py-1 text-[10px] text-white focus:ring-1 focus:ring-rose-500 cursor-pointer" />`;
        }

        let statusCell = '';
        if (hasErrors) {
            statusCell = `<span class="text-rose-400 text-xs font-bold" title="${escapeHtml(issuesList)}">⚠ ${escapeHtml(issuesList)}</span>`;
        } else if (allRequired) {
            statusCell = '<span class="text-emerald-400 font-bold text-xs">✓ Ready</span>';
        } else {
            const missing = [];
            if (!hasMedical) missing.push('Medical');
            if (!hasHSE) missing.push('HSE');
            if (wqtRequired && !hasWQT) missing.push('WQT');
            statusCell = `<span class="text-amber-400 font-bold text-xs" title="Missing: ${missing.join(', ')}">⚠ Needs ${missing.join(', ')}</span>`;
        }

        const actionCell = `
            <div class="flex items-center justify-center gap-2">
                <button type="button" onclick="openBulkEditModal(${index})" class="bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/30 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider transition flex items-center gap-1" title="Edit row & match site or designation">
                    <span>✏️</span> Edit
                </button>
                <button type="button" onclick="removeBulkRow(${index})" class="text-rose-400 hover:text-rose-300 text-xs font-bold underline" title="Remove worker row">Remove</button>
            </div>
        `;

        const tr = document.createElement('tr');
        tr.className = hasErrors ? 'bg-rose-500/10 border-b border-slate-800/40 text-xs' : 'hover:bg-slate-900/40 border-b border-slate-800/40 text-xs transition';
        tr.innerHTML = `
            <td class="px-3 py-3 font-mono text-[10px] text-slate-400">${index + 1}</td>
            <td class="px-3 py-3 font-mono text-slate-200 font-bold">${escapeHtml(row.civil_id || '')}</td>
            <td class="px-3 py-3 text-white font-semibold">${escapeHtml(row.employee_name || '')}</td>
            <td class="px-3 py-3 text-slate-300">
                ${escapeHtml(row.designation_title || '')}
                ${isWelder ? '<span class="ml-1 text-[9px] bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded border border-amber-500/30 font-bold">WELDER</span>' : ''}
            </td>
            <td class="px-3 py-3 text-slate-300 font-mono text-[11px]">${escapeHtml(row.site_code || '')}</td>
            <td class="px-3 py-3 text-center">${medicalCell}</td>
            <td class="px-3 py-3 text-center">${hseCell}</td>
            <td class="px-3 py-3 text-center">${wqtCell}</td>
            <td class="px-3 py-3 text-center">${statusCell}</td>
            <td class="px-3 py-3 text-center">${actionCell}</td>
        `;
        tbody.appendChild(tr);
    });

    tbody.querySelectorAll('input[type="file"]').forEach(input => input.addEventListener('change', handleBulkFileSelect));
    updateBulkErrorReportButton();
    updateSubmitAllButton();
}

function getBulkValidationErrors() {
    return (bulkParsedData || []).map((row, index) => {
        const issues = [...(row.issues || [])];
        const files = bulkUploadedFiles.get(index) || { medical: null, hse: null, wqt: null };
        const isWelder = row.is_welder === true || row.isWelder === true
            || (row.designation_title && /welder/i.test(row.designation_title));
        if (!files.medical) issues.push('Missing Medical PDF');
        if (!files.hse) issues.push('Missing HSE PDF');
        if (isWelder && !files.wqt) issues.push('Missing WQT PDF');
        return { row, issues };
    }).filter(item => item.issues.length || item.row.valid === false);
}

function updateBulkErrorReportButton() {
    const button = document.getElementById('btnDownloadBulkErrors');
    if (!button) return;
    const errors = getBulkValidationErrors();
    button.classList.toggle('hidden', errors.length === 0);
    button.textContent = `Download error report (${errors.length})`;
}

function refreshBulkWorkbookDuplicates() {
    const firstRows = new Map();
    (bulkParsedData || []).forEach((row, index) => {
        row.issues = (row.issues || []).filter(issue => !String(issue).startsWith('Duplicate Civil ID in this workbook'));
        const normalizedCivilId = String(row.civil_id || '').trim().replace(/[\s-]/g, '');
        if (!normalizedCivilId) return;
        if (firstRows.has(normalizedCivilId)) {
            row.issues.push(`Duplicate Civil ID in this workbook (row ${firstRows.get(normalizedCivilId)})`);
        } else {
            firstRows.set(normalizedCivilId, row.rowNumber || index + 2);
        }
        row.valid = row.issues.length === 0;
        row.error = row.issues.length ? row.issues.join('; ') : undefined;
    });
}

function downloadBulkErrorReport() {
    const errors = getBulkValidationErrors();
    if (!errors.length) {
        if (typeof showAlert === 'function') showAlert('There are no validation errors to download.', 'info');
        return;
    }

    const escapeCsv = value => {
        const raw = String(value === undefined || value === null ? '' : value);
        const safe = /^[\u0000-\u0020]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
        return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const rows = [
        ['Excel Row', 'Civil ID', 'Worker Name', 'Trade', 'Site', 'Validation Errors'],
        ...errors.map(({ row, issues }) => [
            row.rowNumber || '',
            row.civil_id || '',
            row.employee_name || '',
            row.designation_title || '',
            row.site_code || '',
            (issues.length ? issues : [row.error || 'Invalid row']).join('; ')
        ])
    ];
    const csv = '\uFEFF' + rows.map(row => row.map(escapeCsv).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `SAS_Bulk_Import_Errors_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

function handleBulkFileSelect(e) {
    const file = e.target.files[0];
    const rowIndex = parseInt(e.target.dataset.row, 10);
    const type = e.target.dataset.type;
    if (!file) return;

    const isPdf = file.type === 'application/pdf' || file.type === 'application/x-pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
        if (typeof showAlert === 'function') showAlert('Only PDF files are allowed.', 'error');
        e.target.value = '';
        return;
    }
    if (file.size > 5 * 1024 * 1024) {
        if (typeof showAlert === 'function') showAlert('This PDF is larger than 5 MB. Please choose a smaller file and try again.', 'error');
        e.target.value = '';
        return;
    }

    if (!bulkUploadedFiles.has(rowIndex)) {
        bulkUploadedFiles.set(rowIndex, { medical: null, hse: null, wqt: null });
    }
    bulkUploadedFiles.get(rowIndex)[type] = file;
    if (bulkParsedData) renderBulkChecklist(bulkParsedData);
}

function clearBulkFile(rowIndex, type) {
    if (bulkUploadedFiles.has(rowIndex)) {
        bulkUploadedFiles.get(rowIndex)[type] = null;
        if (bulkParsedData) renderBulkChecklist(bulkParsedData);
    }
}

function removeBulkRow(index) {
    bulkUploadedFiles.delete(index);
    const newMap = new Map();
    bulkUploadedFiles.forEach((files, key) => {
        if (key < index) {
            newMap.set(key, files);
        } else if (key > index) {
            newMap.set(key - 1, files);
        }
    });
    bulkUploadedFiles = newMap;

    if (bulkParsedData) {
        bulkParsedData.splice(index, 1);
        renderBulkChecklist(bulkParsedData);
    }
}

function updateSubmitAllButton() {
    const btn = document.getElementById('btnSubmitAll');
    if (!btn) return;
    if (!bulkParsedData || !bulkParsedData.length) {
        btn.disabled = true;
        return;
    }
    const allReady = bulkParsedData.every((row, index) => {
        if (!row.valid && row.valid !== undefined) return false;
        if (row.error) return false;
        if (row.issues && row.issues.length) return false;
        const files = bulkUploadedFiles.get(index) || { medical: null, hse: null, wqt: null };
        const isWelder = row.is_welder === true || row.isWelder === true || (row.designation_title && /welder/i.test(row.designation_title));
        return !!files.medical && !!files.hse && (isWelder ? !!files.wqt : true);
    });
    btn.disabled = !allReady;
}

async function submitBulkWorkers() {
    if (!bulkParsedData || !bulkParsedData.length) return;
    goToBulkStep(3);
    const progressBar = document.getElementById('bulkProgressBar');
    const progressText = document.getElementById('bulkProgressText');
    const progressDetail = document.getElementById('bulkProgressDetail');
    const resultsDiv = document.getElementById('bulkResults');
    const finishActions = document.getElementById('bulkFinishActions');

    if (resultsDiv) {
        resultsDiv.classList.add('hidden');
        resultsDiv.innerHTML = '';
    }
    if (finishActions) finishActions.classList.add('hidden');

    const formData = new FormData();
    formData.append('supplierId', localStorage.getItem('supplierId') || '');
    formData.append('workers', JSON.stringify(bulkParsedData));
    formData.append('rows', JSON.stringify(bulkParsedData));

    bulkUploadedFiles.forEach((files, index) => {
        const prefix = index + '_';
        if (files.medical) formData.append(prefix + 'medical_file', files.medical);
        if (files.hse) formData.append(prefix + 'hse_file', files.hse);
        if (files.wqt) formData.append(prefix + 'wqt_file', files.wqt);
    });

    try {
        const authToken = getAuthToken();
        const res = await fetch('/mobilization/bulk-submit', {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + authToken },
            body: formData
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Bulk submission failed.');

        if (progressBar) progressBar.style.width = '100%';
        if (progressDetail) progressDetail.innerText = (data.count || bulkParsedData.length) + ' / ' + bulkParsedData.length + ' workers submitted';
        if (progressText) progressText.innerText = '✅ Submission Complete!';
        
        if (resultsDiv) {
            resultsDiv.classList.remove('hidden');
            const submittedIds = (data.requests || []).map(r => r._id || r.civil_id).join(', ');
            resultsDiv.innerHTML = `
                <div class="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-4 text-left">
                    <p class="text-emerald-300 font-bold">${data.message}</p>
                    ${submittedIds ? `<p class="text-slate-400 text-xs mt-1">Submitted Request IDs: ${submittedIds}</p>` : ''}
                    <div class="mt-3">
                        <button type="button" onclick="setPortalTab('Review'); if (typeof loadSupplierDashboard === 'function') loadSupplierDashboard();" class="bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-1.5 px-4 rounded-lg text-xs uppercase tracking-wider transition">
                            View Submissions Registry →
                        </button>
                    </div>
                </div>`;
        }
        if (finishActions) finishActions.classList.remove('hidden');
    } catch (err) {
        if (progressText) progressText.innerText = '❌ Submission Failed';
        if (progressBar) progressBar.style.backgroundColor = '#ef4444';
        if (resultsDiv) {
            resultsDiv.classList.remove('hidden');
            resultsDiv.innerHTML = `
                <div class="bg-rose-500/10 border border-rose-500/20 rounded-xl p-4 text-left">
                    <p class="text-rose-300 font-bold">Error: ${err.message}</p>
                    <div class="mt-3">
                        <button type="button" onclick="goToBulkStep(2)" class="bg-slate-700 hover:bg-slate-600 text-white font-bold py-1.5 px-4 rounded-lg text-xs uppercase tracking-wider transition">
                            ← Return to PDF Checklist
                        </button>
                    </div>
                </div>`;
        }
        if (finishActions) finishActions.classList.remove('hidden');
    }
}

function resetBulkUpload() {
    bulkParsedData = null;
    bulkUploadedFiles.clear();
    const excelInput = document.getElementById('bulkExcelFile');
    if (excelInput) excelInput.value = '';
    const nameDiv = document.getElementById('excelFileName');
    if (nameDiv) {
        nameDiv.classList.add('hidden');
        nameDiv.innerText = 'No file selected';
    }
    const btnParse = document.getElementById('btnParseExcel');
    if (btnParse) btnParse.disabled = true;
    const btnSubmit = document.getElementById('btnSubmitAll');
    if (btnSubmit) btnSubmit.disabled = true;
    const tbody = document.getElementById('bulkChecklistBody');
    if (tbody) tbody.innerHTML = '';
    const resultsDiv = document.getElementById('bulkResults');
    if (resultsDiv) resultsDiv.classList.add('hidden');
    const finishActions = document.getElementById('bulkFinishActions');
    if (finishActions) finishActions.classList.add('hidden');
    const progressBar = document.getElementById('bulkProgressBar');
    if (progressBar) {
        progressBar.style.width = '0%';
        progressBar.style.backgroundColor = '';
    }
    const progressText = document.getElementById('bulkProgressText');
    if (progressText) progressText.innerText = 'Submitting workers...';
    const progressDetail = document.getElementById('bulkProgressDetail');
    if (progressDetail) progressDetail.innerText = '0 / 0 workers submitted';
    goToBulkStep(1);
}

document.addEventListener('DOMContentLoaded', () => {
    const excelInput = document.getElementById('bulkExcelFile');
    if (excelInput) {
        excelInput.addEventListener('change', (e) => {
            const nameDiv = document.getElementById('excelFileName');
            if (e.target.files.length) {
                if (nameDiv) {
                    nameDiv.classList.remove('hidden');
                    nameDiv.innerText = e.target.files[0].name;
                }
                const btn = document.getElementById('btnParseExcel');
                if (btn) btn.disabled = false;
            } else {
                if (nameDiv) {
                    nameDiv.classList.add('hidden');
                    nameDiv.innerText = 'No file selected';
                }
                const btn = document.getElementById('btnParseExcel');
                if (btn) btn.disabled = true;
            }
        });
    }
});

async function openBulkEditModal(index) {
    bulkEditingRowIndex = index;
    if (!bulkParsedData || !bulkParsedData[index]) return;
    const row = bulkParsedData[index];

    await ensureBulkMasterData();

    // Populate Site Select
    const siteSelect = document.getElementById('bulkEditSite');
    if (siteSelect) {
        siteSelect.innerHTML = '<option value="">-- Select Target Deployment Site --</option>' +
            bulkAvailableSites.map(s => {
                const isSelected = (row.target_site_id && String(row.target_site_id) === String(s._id)) ||
                                   (row.site_code && s.site_code && s.site_code.toUpperCase() === String(row.site_code).toUpperCase());
                return `<option value="${s._id}" ${isSelected ? 'selected' : ''}>📍 ${escapeHtml(s.site_name)} [${escapeHtml(s.site_code)}]</option>`;
            }).join('');
    }

    // Populate Designation Select
    const desigSelect = document.getElementById('bulkEditDesignation');
    if (desigSelect) {
        desigSelect.innerHTML = '<option value="">-- Select Trade Designation --</option>' +
            bulkAvailableDesignations.map(d => {
                const isSelected = (row.designation_id && String(row.designation_id) === String(d._id)) ||
                                   (row.designation_title && d.title && d.title.toUpperCase() === String(row.designation_title).toUpperCase());
                return `<option value="${d._id}" ${isSelected ? 'selected' : ''}>🛠️ ${escapeHtml(d.title)} [Risk: ${escapeHtml(d.risk_level || 'Normal')}]</option>`;
            }).join('');
    }

    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = val || '';
    };

    setVal('bulkEditRowNumber', index + 1);
    setVal('bulkEditCivilId', row.civil_id || '');
    setVal('bulkEditName', row.employee_name || '');
    setVal('bulkEditNationality', row.nationality || 'Omani');
    setVal('bulkEditDob', row.dob ? row.dob.substring(0, 10) : '');
    setVal('bulkEditMobile', row.mobile_number || '');
    setVal('bulkEditCivilExpiry', row.civil_expiry ? row.civil_expiry.substring(0, 10) : '');
    setVal('bulkEditAccommodation', row.accommodation_type || '2SS');
    setVal('bulkEditSponsor', row.sponsor_company || '');
    setVal('bulkEditUrgency', row.urgency || 'Normal');
    setVal('bulkEditRemarks', row.remarks || '');

    const modal = document.getElementById('bulkEditWorkerModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        modal.style.display = 'flex';
    }
}

function closeBulkEditModal() {
    const modal = document.getElementById('bulkEditWorkerModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
        modal.style.display = 'none';
    }
    bulkEditingRowIndex = -1;
}

async function saveBulkRowEdit() {
    if (bulkEditingRowIndex < 0 || !bulkParsedData || !bulkParsedData[bulkEditingRowIndex]) return;
    const row = bulkParsedData[bulkEditingRowIndex];

    const getVal = (id) => (document.getElementById(id) ? document.getElementById(id).value.trim() : '');
    row.civil_id = getVal('bulkEditCivilId');
    row.employee_name = getVal('bulkEditName');
    row.nationality = getVal('bulkEditNationality');
    row.dob = getVal('bulkEditDob');
    row.mobile_number = getVal('bulkEditMobile');
    row.civil_expiry = getVal('bulkEditCivilExpiry');
    row.accommodation_type = getVal('bulkEditAccommodation') || '2SS';
    row.sponsor_company = getVal('bulkEditSponsor');
    row.urgency = getVal('bulkEditUrgency') || 'Normal';
    row.remarks = getVal('bulkEditRemarks');

    const selectedSiteId = getVal('bulkEditSite');
    const matchedSite = bulkAvailableSites.find(s => String(s._id) === String(selectedSiteId));
    if (matchedSite) {
        row.target_site_id = matchedSite._id;
        row.site_code = matchedSite.site_code;
        row.site_name = matchedSite.site_name;
    }

    const selectedDesigId = getVal('bulkEditDesignation');
    const matchedDesig = bulkAvailableDesignations.find(d => String(d._id) === String(selectedDesigId));
    if (matchedDesig) {
        row.designation_id = matchedDesig._id;
        row.designation_title = matchedDesig.title;
        row.is_welder = /welder/i.test(matchedDesig.title);
        row.isWelder = row.is_welder;
    }

    // Re-evaluate issues
    const issues = [];
    const normalizedCivilId = String(row.civil_id || '').trim().replace(/[\s-]+/g, '');
    row.civil_id = normalizedCivilId;
    if (!row.civil_id) issues.push('Missing civil_id');
    else if (!/^[0-9]{8}$/.test(row.civil_id)) issues.push('Civil ID must contain exactly 8 digits');
    if (!row.employee_name) issues.push('Missing employee_name');
    else if (!/^[A-Za-z]+(?: +[A-Za-z]+)*$/.test(row.employee_name.trim())) {
        issues.push('Worker name must contain English letters and spaces only');
    }
    if (!row.nationality) issues.push('Missing nationality');
    if (!row.dob) issues.push('Missing dob');
    if (!row.mobile_number) issues.push('Missing mobile_number');
    else if (!/^[0-9]{8}$/.test(row.mobile_number.trim())) {
        issues.push('Oman mobile number must be exactly 8 digits without +968');
    }
    if (!row.civil_expiry) issues.push('Missing civil_expiry');
    if (!row.designation_id) issues.push('Please select Trade Designation');
    if (!row.target_site_id) issues.push('Please select Target Site');
    if (!row.accommodation_type) issues.push('Missing accommodation_type');
    if (!row.sponsor_company) issues.push('Missing sponsor_company');

    if (row.civil_expiry && new Date(row.civil_expiry) <= new Date()) {
        issues.push('Civil ID expiry date is in the past');
    }

    try {
        const response = await fetch('/mobilization/bulk-check-civil-ids', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + getAuthToken()
            },
            body: JSON.stringify({
                rows: bulkParsedData.map(item => ({
                    rowNumber: item.rowNumber,
                    civil_id: item.civil_id
                }))
            })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || 'Civil ID validation failed.');
        const rowResult = (data.results || []).find(item => Number(item.rowNumber) === Number(row.rowNumber));
        row.civil_id_issues = rowResult ? rowResult.issues || [] : ['Civil ID validation did not return this row.'];
        issues.push(...row.civil_id_issues);
    } catch (error) {
        row.civil_id_issues = [`Civil ID could not be rechecked: ${error.message || 'retry validation'}`];
        issues.push(...row.civil_id_issues);
    }

    row.issues = issues;
    row.valid = issues.length === 0;
    row.error = issues.length > 0 ? issues.join('; ') : undefined;

    refreshBulkWorkbookDuplicates();
    renderBulkChecklist(bulkParsedData);
    closeBulkEditModal();

    if (typeof showAlert === 'function') {
        showAlert(row.valid ? 'Worker row updated & verified!' : 'Updated with notes: ' + issues.join(', '), row.valid ? 'success' : 'error');
    }
}
