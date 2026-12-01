# Proposal: Streamlining Supplier Worker Mobilization with SAS_SUBCON

**Prepared for:** Company Management  
**Date:** 1 December 2026  
**Purpose:** Proposal to use SAS_SUBCON to coordinate supplier worker documents, Medic and HSE reviews, corrections, approvals, and Subcon ID issuance.

## Executive summary

Today, supplier worker documents arrive by email, are forwarded to Medical and HSE, and then require repeated follow-up. When a document is missing or does not meet requirements, the supplier must send a corrected version, which is forwarded again. With multiple email threads and attachments, requests and follow-ups can be missed or handled using different document versions. Once the checks are complete, the worker is issued an ID.

SAS_SUBCON provides a shared, role-based workflow for this process. Suppliers submit worker details and compliance documents through a portal. Medical and HSE reviewers work from their own queues, record a decision and comments, and request a correction when needed. The supplier can upload the replacement document against the same request. The request keeps its review status and history, and, once the required reviews are complete, Head Office can approve it and issue a unique Subcon ID.

The proposal is to use SAS_SUBCON as the primary tracking record for mobilization instead of relying on email as the record of progress. Email can continue for communication where needed, but the request status, reviewer comments, documents, and decision history should be maintained in the application.

## The current challenge

The current email-based process relies on people to:

- Receive and identify the correct documents for each worker.
- Forward the right files to the appropriate Medical and HSE reviewers.
- Remember which team has reviewed each request and follow up on outstanding decisions.
- Communicate missing, incomplete, or failed requirements to the supplier.
- Ensure the supplier's corrected file reaches the same reviewer and is not confused with an earlier version.
- Confirm every review is complete before issuing an ID.

This creates avoidable administration and makes it harder to answer basic questions quickly: What is still pending? Who needs to act next? Was a corrected file received? What was the final decision? Has an ID been issued?

## Proposed process using SAS_SUBCON

1. **Supplier submits a worker request.** The supplier enters worker and assignment details and uploads the required Medical and HSE PDFs. A WQT document is required for welder designations. Each request is recorded with its own status.
2. **Medical and HSE review the request.** Each team uses its review queue to access the relevant documents, record approval or request resubmission, and add comments explaining any required correction.
3. **Supplier corrects and resubmits.** The supplier uploads the replacement document against the existing request. The request returns to review, keeping the correction connected to the worker's record rather than starting an unrelated email chain.
4. **Reviewers complete outstanding checks.** The request advances when Medical, HSE, and any applicable WQT review are approved. Non-welder requests do not require WQT approval.
5. **Head Office approves and issues the Subcon ID.** Once the review gates are complete, an authorized Head Office user gives final approval and assigns a unique Subcon ID. The application checks that the ID is not already in use and records it on the request and worker profile.
6. **Teams use the request history for follow-up.** The request details show current gate statuses, reviewer comments, uploaded documents, the assigned ID, and a chronological submission and approval history.

## Application evidence

The following screenshots were captured from the running SAS_SUBCON application. Worker identity and assignment details are redacted in the supplier registry image.

![SAS_SUBCON sign-in page](proposal-assets/proposal-login.png)

*Figure 1. SAS_SUBCON sign-in page, captured from the running application.*

![SAS_SUBCON supplier mobilization submissions](proposal-assets/proposal-supplier-portal.png)

*Figure 2. Supplier portal showing submission filters, Medical/HSE/WQT gate statuses, lifecycle status, and request actions. Worker and assignment details are redacted.*

![SAS_SUBCON worker submission form](proposal-assets/proposal-worker-submission.png)

*Figure 3. Supplier worker submission form for worker details, deployment information, and required Medical and HSE PDFs.*

## How the application helps

| Current process concern | SAS_SUBCON support |
|---|---|
| Documents are spread across email threads and inboxes | Worker information and PDF documents are attached to a structured mobilization request. |
| It is difficult to know whose action is pending | Separate role-based review queues and visible request/gate statuses help teams see pending work. |
| Missing or failed items require repeated forwarding | Reviewers can record comments and request resubmission; suppliers can upload corrections against the request. |
| Corrected files can be confused with earlier copies | The request retains its review state and submission history as corrections are submitted. |
| Approval evidence is difficult to reconstruct | Decisions, comments, timestamps, and actions are recorded in the request history. |
| ID issuance depends on manually checking every approval | Head Office approval is gated on the required review outcomes, and Subcon IDs are checked for uniqueness. |
| Management lacks a consolidated view | An administrative report and global Head Office queue provide an overview of request status. |

## Expected operational benefits

Adopting the application is expected to:

- Reduce reliance on manual email forwarding and individual follow-up.
- Make outstanding actions more visible to suppliers, reviewers, and administrators.
- Reduce the risk of a request being overlooked when staff are busy or away.
- Keep review comments and corrected submissions connected to the worker request.
- Provide clearer accountability for decisions and approval progress.
- Support more consistent handover between supplier, Medical, HSE, and Head Office teams.
- Make it easier to find request status and Subcon ID details without searching multiple inboxes.

These are expected benefits, not guaranteed measured savings. A pilot should establish the company's baseline and measure actual improvements.

## Implementation and adoption proposal

### Phase 1 — Confirm the operating procedure

- Confirm which document types and worker details are required for each designation.
- Agree how reviewers should distinguish **approve**, **request resubmission**, and **reject**.
- Confirm which roles are authorized to review, administer requests, and issue Subcon IDs.
- Confirm company rules for document access, retention, and handling of sensitive Medical information.

### Phase 2 — Pilot with a limited group

- Configure the participating suppliers, sites, designations, and user accounts.
- Train supplier representatives and Medical, HSE, and Head Office users on their portal or review desk.
- Run new requests through the application for selected suppliers or one site.
- Keep the existing process available during the pilot as a fallback, while avoiding duplicate records where possible.

### Phase 3 — Review results and expand

- Collect feedback from suppliers and internal reviewers.
- Review incomplete submissions, resubmission cycles, queue ageing, and time to ID issuance.
- Resolve process or configuration issues before adding more suppliers or sites.
- Publish a short operating guide and name an internal application owner.

## Suggested pilot measures

The company can compare the pilot with its current process using:

- Time from initial submission to completion of Medical and HSE reviews.
- Time from complete review to Subcon ID issuance.
- Number of requests awaiting supplier correction or internal review.
- Number of resubmission cycles per request.
- Number of requests delayed because an email or follow-up was missed.
- User feedback on finding the correct file, comment, and current status.

Capture a baseline before the pilot and review the same measures at the end. Set targets after the baseline is known rather than assuming savings in advance.

## Important operating note

SAS_SUBCON provides the workflow and tracking record; it should not be represented as automatically sending and delivering email notifications. The current project does not include a configured corporate email delivery service. During adoption, teams should use the application's queues and request records as the authoritative source of status and continue any necessary communication through approved company channels. Automatic email alerts can be considered as a later enhancement, subject to company IT and security approval.

Before production rollout, the company should also confirm hosting, access permissions, backup and recovery, document-retention policy, and handling of confidential medical records with its IT and HSE/Medical governance teams.

## Recommendation

Approve a limited SAS_SUBCON pilot for supplier worker mobilization. Use the application to collect documents, manage Medical and HSE review and resubmission, track completion, and record final Subcon ID issuance. Evaluate the pilot using the measures above, then decide whether to expand the process company-wide and whether automatic email notifications are required.
