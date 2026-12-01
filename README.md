# SAS_SUBCON

A subcontractor management application for workforce onboarding, site compliance, supplier management, and mobilization review workflows.

## Features
- User authentication and admin account management
- Site and supplier records
- Designation tracking
- Mobilization and review workflows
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
