# SAS_SUBCON

A subcontractor management application for workforce onboarding, site compliance, supplier management, and mobilization review workflows.

## Features
- User authentication and admin account management
- Site and supplier records
- Designation tracking
- Mobilization and review workflows
- Equipment RR tracker with daily Excel imports, vehicle follow-up, and filtered Excel exports
- Document upload handling and compliance checks
- EJS-based admin and portal views

## Prerequisites
- Node.js 18+
- MongoDB running locally or a reachable MongoDB connection string

## Setup
1. Install dependencies:
   npm install
2. Copy the sample environment file:
   copy .env.example .env
3. Update the values in `.env` if needed.
4. Start the app:
   npm start

The app listens on port 9002 by default.

## Install as a Progressive Web App

Serve SAS_SUBCON over HTTPS in production (localhost is supported for development). On supported browsers, choose **Install App** when the browser offers installation. On iOS/iPadOS, open the site in Safari and use **Share → Add to Home Screen**.

The service worker caches static interface assets and provides an offline fallback page. Application pages are fetched from the server on each navigation; API requests, form submissions, uploads, approvals, and GridFS PDFs are not cached and require a network connection. This keeps workflow data and document handling live rather than using stale offline copies.

When changing the service worker's precached static assets, increment the cache version in `public/sw.js` so installed clients replace the previous cache.

## Common routes
- /
- /user/login-page
- /user/manage-users
- /site
- /supplier
- /designation
- /mobilization
- /admin-review
- /rr-tracker

## Equipment RR tracker

Grant **Equipment RR Tracker** permissions in Access Control: `view` allows the page and filtered download, `create` allows Excel import and new demobilization plans, and `edit` allows follow-up, vehicle updates and demobilization allocation. Access to this tracker is global for every user granted these permissions, including site- and supplier-scoped users. By default only developers have access.

Upload an `.xlsx` workbook (up to 10 MB) containing the `MPR-RR STATUS` sheet. Only RR rows are imported. Requests match on RR number, site, project, item and purpose; duplicate or potentially changed identifying details are skipped and reported. Review warnings against the source workbook and existing tracker before correcting and re-uploading. Missing rows are never deleted; missing optional columns do not erase existing imported values. An upload can partially complete if a database error occurs, and the result reports how many rows were saved.

Excel updates do not overwrite recorded RR approval, previously completed quantities, manual PR/PO, follow-ups or vehicles. Tracker items, vehicles and activity are stored in MongoDB through the application's configured connection. An RR is pending when it is open in Excel or has been started or reopened in the tracker, unless its confirmed completed quantity equals its requested quantity. Unstarted Excel-closed or unknown-status records are retained but are not assumed completed. Imports warn when a row's status is unknown. A concurrent edit can cause an import row to be skipped for review.

Record RR approval in the tracker only after it has actually been obtained; this does not approve it in ERP. For each RR, enter the number of units completed before using the tracker (enter `0` if none); until confirmed, the completed and pending quantities remain unknown. Mark each vehicle **Unit completed at site** only after site collection or site confirmation. If that vehicle is already included in the previously completed quantity, select **Already included in previously completed units** to avoid counting it twice. Excel allocation is shown separately and is not proof of site arrival. The RR moves automatically to Completed when the confirmed total equals the requested quantity. Use **Reopen RR** to return it to Pending; a fully supplied reopened RR can be completed again explicitly.

The All, Pending and Completed tabs are paginated at 20 items, ordered by requested date newest first (missing dates last). All includes imported closed and on-hold rows, which are not treated as tracker-completed without confirmed quantities. Successful imports clear filters and reload the All tab and counts. Search and apply filters before downloading; the Excel report includes all matching items in the selected tab, not just the current page, and their vehicles in separate sheets. The activity timeline is oldest first and shows when an update was recorded; Excel remarks and allocation changes are recorded from the time this feature is deployed, not reconstructed from older workbooks. Document and inspection statuses are tracking entries only and do not replace the required approvals or inspection.

**Demobilization planning** records the asset number, equipment description, source site and planned date. Find possible pending RR matches, search manually, and verify specifications before reserving; important requests appear first. Unconfirmed RR approval or PR triggers a warning, not an approval. A reservation adds an incomplete internal-transfer vehicle to the RR; documents, inspection and actual arrival must still be tracked separately. Release an incomplete reservation from the plan, rather than deleting its linked vehicle in the RR. Completing the unit at site marks the plan transferred; undoing completion reserves it again and can fail if the vehicle is already reserved elsewhere. A MongoDB replica set or sharded cluster with transaction support and permission to create the reservation index are required for allocations, releases, and edits to RRs with linked vehicles; a standalone MongoDB cannot perform these operations.

**Full tracker backup** downloads a separate JSON file containing all tracker records, demobilization plans, vehicles and activity, including records outside the current tab and filters. Pause tracker edits while downloading, store the file securely, and test the restore procedure. Users with both `create` and `edit` permissions can restore missing tracker records from this file; matching existing records are skipped and never overwritten. Linked RR items and their plans are restored together, or skipped together if either conflicts; linked restores require MongoDB transactions. Version 1 backups without demobilization plans remain supported. A restore validates the entire file before writing, but a database failure can still leave a partial restore across independent groups, which is reported. The file is limited to 50 MB. This is not a backup of users, other application collections or GridFS; use the normal MongoDB backup for complete disaster recovery or larger tracker datasets.

## Detailed operations documentation

See `SAS_SUBCON_OPERATIONS_AND_HOSTING_GUIDE.md` for:
- Complete page and route reference.
- Workforce approval lifecycle.
- Role matrix and security model.
- Problems replaced by the system.
- Windows/IIS, VM, Linux/container, and cloud hosting options.
- Backup, monitoring, rollback, and safe deployment procedures.

## Development note
This project uses Express, Mongoose, EJS, and MongoDB. The server is designed to work with a local MongoDB instance at MongoDB URI from the `.env` file.
