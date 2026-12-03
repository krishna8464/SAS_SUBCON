const mongoose = require("mongoose");
const { normalizeCivilId } = require("../utils/civil_id");
const Site = require("../models/sites"); // Ensure this path matches your file structure exactly

// 1. CREATE A NEW PHYSICAL OPERATIONAL SITE (With Site Code & Case-Insensitive Checks)
const createSite = async (req, res) => {
    try {
        if (req.user.scopeType !== "global") {
            return res.status(403).json({ message: "Only global-scope accounts can create sites." });
        }
        const { site_code, site_name, location, status } = req.body;

        // Basic validation check
        if (!site_code || !site_name || !location) {
            return res.status(400).json({ message: "Site Code, Site Name, and Location are all required." });
        }

        const trimmedCode = site_code.trim().toUpperCase();
        const trimmedName = site_name.trim();

        // Check A: Verify if the short Site Code already exists
        const existingCode = await Site.findOne({ site_code: trimmedCode });
        if (existingCode) {
            return res.status(400).json({ message: `Site Code '${trimmedCode}' is already taken.` });
        }

        // Check B: Case-insensitive verify for the full descriptive Site Name
        const existingName = await Site.findOne({ 
            site_name: { $regex: new RegExp(`^${trimmedName}$`, "i") } 
        });
        if (existingName) {
            return res.status(400).json({ message: `A site with the name '${trimmedName}' already exists.` });
        }

        // Build and save the clean record
        const newSite = new Site({
            site_code: trimmedCode,
            site_name: trimmedName,
            location: location.trim(),
            status: status || "Active"
        });

        await newSite.save();
        res.status(201).json({ message: "Site registered successfully", site: newSite });

    } catch (error) {
        res.status(500).json({ message: "Error creating site", error: error.message });
    }
};

// 2. GET ALL SITES (Sorted Alphabetically by Site Code)
const getAllSites = async (req, res) => {
    try {
        const filter = {};
        if (req.user.scopeType === "site") {
            if (!req.user.site_id) return res.status(403).json({ message: "Assigned site context is missing." });
            filter._id = req.user.site_id;
        }
        const sites = await Site.find(filter).sort({ site_code: 1 });
        res.status(200).json({ count: sites.length, sites });
    } catch (error) {
        res.status(500).json({ message: "Error fetching sites", error: error.message });
    }
};

// 3. GET A SINGLE SITE BY ID
const getSiteById = async (req, res) => {
    try {
        const site = await Site.findById(req.params.id);
        if (!site) {
            return res.status(404).json({ message: "Site not found" });
        }
        if (req.user.isCustomRole && req.user.scopeType === "site"
            && String(site._id) !== String(req.user.site_id)) {
            return res.status(403).json({ message: "This site is outside your assigned scope." });
        }
        res.status(200).json(site);
    } catch (error) {
        res.status(500).json({ message: "Error fetching site details", error: error.message });
    }
};

// 4. UPDATE SITE DETAILS (With Code and Name Collision Check Protection)
const updateSite = async (req, res) => {
    try {
        const { site_code, site_name, location, status } = req.body;
        const currentSiteId = req.params.id;
        if (req.user.scopeType === "site" && String(currentSiteId) !== String(req.user.site_id)) {
            return res.status(403).json({ message: "You can only edit your assigned site." });
        }
        if (req.user.scopeType === "supplier") {
            return res.status(403).json({ message: "Supplier-scoped accounts cannot edit site records." });
        }

        // Object to hold fields that need to be updated
        const updateFields = {};

        // If site code is being updated, verify it is unique across other entries
        if (site_code) {
            const cleanCode = site_code.trim().toUpperCase();
            const codeCollision = await Site.findOne({ site_code: cleanCode, _id: { $ne: currentSiteId } });
            if (codeCollision) {
                return res.status(400).json({ message: `Site Code '${cleanCode}' is already used by another site.` });
            }
            updateFields.site_code = cleanCode;
        }

        // If site name is being updated, run case-insensitive collision checks
        if (site_name) {
            const cleanName = site_name.trim();
            const nameCollision = await Site.findOne({ 
                site_name: { $regex: new RegExp(`^${cleanName}$`, "i") }, 
                _id: { $ne: currentSiteId } 
            });
            if (nameCollision) {
                return res.status(400).json({ message: `Site name '${cleanName}' is already used by another site.` });
            }
            updateFields.site_name = cleanName;
        }

        if (location) updateFields.location = location.trim();
        if (status) updateFields.status = status;

        const updatedSite = await Site.findByIdAndUpdate(
            currentSiteId,
            { $set: updateFields },
            { returnDocument: 'after', runValidators: true } // Modified here
        );

        if (!updatedSite) {
            return res.status(404).json({ message: "Site not found or update failed" });
        }

        res.status(200).json({ message: "Site updated successfully", site: updatedSite });

    } catch (error) {
        res.status(500).json({ message: "Error updating site details", error: error.message });
    }
};

// 5. SOFT-DELETE SITE (Toggles status to Inactive to preserve audit integrity)
// 5. INTELLIGENT TOGGLE SITE STATUS (Fixed Double-Click Toggle Bug)
const deleteSite = async (req, res) => {
    try {
        // 1. Fetch the target site profile first to assess its current state value
        const targetSite = await Site.findById(req.params.id);
        if (!targetSite) {
            return res.status(404).json({ message: "Operational site profile not found." });
        }
        if (req.user.scopeType !== "global"
            && (req.user.scopeType !== "site" || String(targetSite._id) !== String(req.user.site_id))) {
            return res.status(403).json({ message: "You can only change site status within your assigned scope." });
        }

        // 2. Compute the exact opposite binary state value toggle parameter
        const nextStatusState = targetSite.status === "Active" ? "Inactive" : "Active";

        // 3. Execute the single-run modification swap block using the new returnDocument standard
        const toggledSite = await Site.findByIdAndUpdate(
            req.params.id,
            { $set: { status: nextStatusState } },
            { returnDocument: 'after' } // Returns the brand new updated document state variables instantly
        );

        res.status(200).json({ 
            message: `Site successfully flipped to ${nextStatusState} status.`, 
            site: toggledSite 
        });
    } catch (error) {
        res.status(500).json({ message: "Error changing site operational indicator state", error: error.message });
    }
};


// 6. SEARCH SUBCONTRACTOR EMPLOYEES (By Civil ID, Subcon ID, or Site)
const searchActiveWorkers = async (req, res) => {
    try {
        const { q, search, query, site_id, status } = req.query;
        const searchTerm = (q || search || query || "").trim();

        const SubcontractorEmployee = require("../models/subcontractor_employee");

        const filter = {};

        // Status filter: default to "Active" if not specified or if status === "Active"
        if (status === "Active") {
            filter.employment_status = { $in: ["Active", "Pending Allocation"] };
        } else if (status && status !== "All") {
            filter.employment_status = status;
        } else if (!status) {
            filter.employment_status = { $in: ["Active", "Pending Allocation"] };
        }

        // Site filter: if SITE_MANAGER has an assigned site or site_id is passed
        if (req.user.isCustomRole && req.user.scopeType === "site") {
            if (!req.user.site_id) return res.status(403).json({ message: "Assigned site context is missing." });
            filter.current_site_id = req.user.site_id;
        } else if (site_id && mongoose.Types.ObjectId.isValid(site_id)) {
            filter.current_site_id = site_id;
        } else if (req.user.role === 'SITE_MANAGER' && req.user.site_id && mongoose.Types.ObjectId.isValid(req.user.site_id)) {
            filter.current_site_id = req.user.site_id;
        }

        // Search by Civil ID or Subcon ID (or Name)
        if (searchTerm) {
            const sanitizedSearch = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const regex = new RegExp(sanitizedSearch, 'i');
            filter.$or = [
                { civil_id: regex },
                { subcon_id: regex },
                { employee_name: regex }
            ];
        }

        const workers = await SubcontractorEmployee.find(filter)
            .populate("current_site_id", "site_name site_code location")
            .populate("supplier_id", "supplier_name registration_number contact_person cell_number")
            .populate("designation_id", "title risk_level")
            .populate("dehired_by", "name role email")
            .sort({ updatedAt: -1, mobilized_at: -1 })
            .limit(100);

        const unlinkedWorkers = workers.filter(worker =>
            !worker.mobilization_request_id && worker.subcon_id && worker.civil_id
        );
        if (unlinkedWorkers.length) {
            const MobilizationRequest = require("../models/mobilization_request");
            const matchingRequests = await MobilizationRequest.find({
                subcon_id: { $in: unlinkedWorkers.map(worker => worker.subcon_id) }
            }).select("_id subcon_id civil_id");

            await Promise.all(unlinkedWorkers.map(async worker => {
                const linkedRequest = matchingRequests.find(request =>
                    String(request.subcon_id || "").trim().toUpperCase() === String(worker.subcon_id).trim().toUpperCase()
                    && normalizeCivilId(request.civil_id) === normalizeCivilId(worker.civil_id)
                );
                if (!linkedRequest) return;
                worker.mobilization_request_id = linkedRequest._id;
                await worker.save();
            }));
        }

        return res.status(200).json({
            count: workers.length,
            workers
        });
    } catch (error) {
        console.error("Search active workers error:", error);
        return res.status(500).json({ message: "Error searching active subcontractor records", error: error.message });
    }
};

// 7. MARK SUBCONTRACTOR EMPLOYEE AS DEHIRED WITH REASON
const dehireWorker = async (req, res) => {
    try {
        const workerId = req.params.id;
        const { reason, dehire_reason } = req.body;
        const finalReason = (reason || dehire_reason || "").trim();

        if (!finalReason) {
            return res.status(400).json({ message: "A valid reason for dehiring the worker is mandatory." });
        }

        if (!mongoose.Types.ObjectId.isValid(workerId)) {
            return res.status(400).json({ message: "Invalid worker record ID format." });
        }

        const SubcontractorEmployee = require("../models/subcontractor_employee");
        const MobilizationRequest = require("../models/mobilization_request");

        const employee = await SubcontractorEmployee.findById(workerId)
            .populate("current_site_id", "site_name site_code");

        if (!employee) {
            return res.status(404).json({ message: "Subcontractor employee record not found." });
        }

        // Check SITE_MANAGER site scope if applicable
        if ((req.user.role === 'SITE_MANAGER' || (req.user.isCustomRole && req.user.scopeType === 'site')) && req.user.site_id) {
            const userSiteId = req.user.site_id.toString();
            const empSiteId = employee.current_site_id ? employee.current_site_id._id.toString() : null;
            if (empSiteId && empSiteId !== userSiteId) {
                return res.status(403).json({ message: "Access denied. You can only dehire workers deployed to your assigned site." });
            }
        }

        if (employee.employment_status === "Dehired") {
            return res.status(400).json({ message: `Worker ${employee.employee_name} is already marked as Dehired.` });
        }

        const previousStatus = employee.employment_status || "Active";
        const wasPendingAllocation = previousStatus === "Pending Allocation";
        const userId = req.user.id || req.user.userid;
        const userName = req.user.name || req.user.role || "Authorized Officer";

        employee.employment_status = "Dehired";
        employee.dehire_reason = finalReason;
        employee.dehired_at = new Date();
        employee.dehired_by = userId;

        if (!Array.isArray(employee.history)) {
            employee.history = [];
        }

        employee.history.push({
            event_type: wasPendingAllocation ? "Pending Assignment Resolved" : "Dehired",
            from_state: previousStatus,
            to_state: "Dehired",
            authorized_by: userId,
            date: new Date().toISOString(),
            notes: `Worker marked as Dehired by ${userName}. Reason: ${finalReason}`
        });

        await employee.save();

        // Also add entry to the original mobilization request history for audit synchronization
        if (employee.mobilization_request_id) {
            try {
                const updatedRequest = await MobilizationRequest.findByIdAndUpdate(employee.mobilization_request_id, {
                    $push: {
                        submission_history: {
                            action: wasPendingAllocation ? "Worker Assignment Resolved" : "Worker Dehired",
                            by_user: userId,
                            timestamp: new Date().toISOString(),
                            notes: `${wasPendingAllocation ? "Pending worker assignment resolved" : "Worker marked as Dehired from site"}. Reason: ${finalReason}`
                        }
                    }
                });
                if (!updatedRequest) {
                    console.error("Worker assignment ended but the linked mobilization request was not found for audit logging.");
                    return res.status(500).json({
                        message: "The assignment was ended, but its application history could not be updated. Contact an administrator.",
                        employee
                    });
                }
            } catch (historyError) {
                console.error("Worker assignment ended but application history logging failed:", historyError);
                return res.status(500).json({
                    message: "The assignment was ended, but its application history could not be updated. Contact an administrator.",
                    employee
                });
            }
        }

        return res.status(200).json({
            message: wasPendingAllocation
                ? `Pending assignment for ${employee.employee_name} (${employee.civil_id}) was resolved.`
                : `Worker ${employee.employee_name} (${employee.subcon_id || employee.civil_id}) successfully marked as Dehired.`,
            employee
        });
    } catch (error) {
        console.error("Dehire worker error:", error);
        return res.status(500).json({ message: "Error marking worker as dehired", error: error.message });
    }
};

module.exports = {
    createSite,
    getAllSites,
    getSiteById,
    updateSite,
    deleteSite,
    searchActiveWorkers,
    dehireWorker
};
