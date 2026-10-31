# SubFlow Comprehensive Bug Audit & Resolution Report

This document records the exhaustive audit, root cause analysis, code modifications, and verification results conducted across the SubFlow recurring billing and subscription management platform.

---

## 1. High-Priority Issues: Subscription Creation & Customer Resolution

### BUG-001: Missing Customer Records in Subscription Modal Dropdown
- **Category:** API & Backend Routing / Frontend State
- **Severity:** Critical
- **Symptoms:** When Admin or Staff opened the "New Subscription" modal, the Customer dropdown showed only "Select customer…" with no customer names available to select.
- **Root Cause:**
  1. The backend completely lacked a `/api/v1/customers` endpoint. `subflowService.getCustomers()` made a GET request to `/customers`, which returned HTTP 404 Not Found.
  2. The `Promise.all` catch handler in `CreateSubscriptionModal.jsx` swallowed the 404 error and set state to `{ data: { items: [] } }`, hiding the backend failure silently.
- **Fix:**
  1. Created `backend/routes/customers.py` providing full CRUD endpoints:
     - `GET /api/v1/customers`: Paginated, searchable by company/contact/email, filterable by active status, and enforced with strict customer data isolation.
     - `GET /api/v1/customers/<id>`: Single customer profile retriever.
     - `POST /api/v1/customers`: Customer registration endpoint for Admin/Staff.
     - `PUT /api/v1/customers/<id>`: Customer profile update and activation toggle.
     - `DELETE /api/v1/customers/<id>`: Soft-delete/deactivate customer.
  2. Registered `customers_bp` into the Flask application in `backend/routes/__init__.py`.
  3. Updated `subflowService.js` to properly support `getCustomers`, `getCustomer`, `createCustomer`, `updateCustomer`, and `deleteCustomer`.
  4. Updated `CreateSubscriptionModal.jsx`, `CreateQuotationModal.jsx`, and `CreateInvoiceModal.jsx` to unpack both array responses and `{ items: [...] }` envelopes safely.
- **Verification:** Verified via `backend/tests/test_customers.py` and `test_e2e_subscription_workflow.py`.

---

### BUG-002: Blank or Invisible Customer Names in Dropdown Options
- **Category:** Frontend Data Presentation
- **Severity:** High
- **Symptoms:** Even when customer records were loaded, options in `<select>` elements displayed blank text for individual customers or accounts where `company_name` was null/empty.
- **Root Cause:**
  - The dropdown rendered `<option key={c.id} value={c.id}>{c.company_name}</option>`. When `company_name` was null, the option label was literally empty string `""`.
- **Fix:**
  - Refactored customer option rendering across all modals to dynamically fall back:
    `const label = c.company_name || c.contact_name || c.email || \`Customer #${c.id}\`;`
    `const detail = c.company_name && c.contact_name ? \` (\${c.contact_name})\` : (c.email && c.email !== label ? \` (\${c.email})\` : "");`
  - Rendered: `<option key={c.id} value={c.id}>{label}{detail}</option>`.
- **Verification:** Verified in `CreateSubscriptionModal.jsx`, `CreateQuotationModal.jsx`, `CreateInvoiceModal.jsx`, and `CustomersPage.jsx`.

---

### BUG-003: Plan Auto-Population & Dependent Pricing Reactive Updates
- **Category:** Frontend Business Logic & UX
- **Severity:** High
- **Symptoms:** Selecting a plan from the Plan dropdown only updated `form.plan_id`. The subscription line items remained unpopulated or required manual entry of base price and description, leading to human errors and mismatched pricing.
- **Root Cause:**
  - `onChange` in `CreateSubscriptionModal.jsx` did not look up the selected plan object, did not auto-fill `unit_price` from `plan.base_price`, did not populate line description with plan interval/name, and did not synchronize `auto_renew`.
- **Fix:**
  - Implemented `handlePlanChange(selectedPlanId)` in `CreateSubscriptionModal.jsx`:
    1. Looks up the plan in `plans` by ID.
    2. Auto-populates line 1 with `unit_price: plan.base_price`, `quantity: plan.min_quantity || 1`, and `description: \`\${plan.name} (\${plan.billing_interval})\``.
    3. Auto-assigns the first available matching product from `products` catalog.
    4. Synchronizes `auto_renew` with plan default.
    5. Added a dedicated Plan Details Summary Card below the select displaying Billing Interval, Base Price, Currency, and Trial days.
    6. Updates live recurring total dynamically.
- **Verification:** Verified in `CreateSubscriptionModal.jsx` and tested in `test_e2e_subscription_workflow.py`.

---

### BUG-004: Customer Name Resolution in Saved Subscriptions and Invoices
- **Category:** Backend Model Serialization
- **Severity:** Medium
- **Symptoms:** Subscription, invoice, and payment list/detail screens displayed raw IDs or "—" when the linked customer had no `company_name`.
- **Root Cause:**
  - `Subscription.to_dict()`, `Invoice.to_dict()`, `Payment.to_dict()`, and `Quotation.to_dict()` did `self.customer.company_name if self.customer else None`. If `company_name` was null, it returned `None`.
- **Fix:**
  - Updated all model `.to_dict()` methods to resolve:
    `(self.customer.company_name or self.customer.contact_name or self.customer.email) if self.customer else None`
- **Verification:** Tested in `test_subscriptions.py::test_subscription_customer_and_plan_names_serialized`.

---

## 2. Data Consistency & Integrity Issues

### BUG-005: Silent AuditLog Failures in Core Services
- **Category:** Backend Database Integrity & Logging
- **Severity:** High
- **Symptoms:** Audit logs were not being recorded for subscription creation/status changes, quotation lifecycle events, or invoice posting. No errors were raised because they were wrapped in `try: ... except Exception: pass`.
- **Root Cause:**
  - Services (`subscription_service.py`, `quotation_service.py`, `invoice_service.py`) called `AuditLog(actor_id=actor_id, metadata=meta)`. However, the SQLAlchemy model `AuditLog` in `backend/models/audit_log.py` defines columns `user_id` and `new_values`, and has no `actor_id` or `metadata` columns.
- **Fix:**
  - Corrected all `_audit(...)` helper implementations to instantiate:
    ```python
    AuditLog(
        user_id=actor_id,
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id) if entity_id is not None else None,
        new_values=meta or {},
    )
    ```
- **Verification:** Verified across all lifecycle tests in pytest.

---

### BUG-006: Customer Data Leakage in Dashboard Metrics
- **Category:** RBAC & Multi-Tenant Data Isolation
- **Severity:** High
- **Symptoms:** A Customer user logging in and viewing the dashboard saw the platform's aggregate revenue, all customers' active subscriptions, and other customers' recent invoices.
- **Root Cause:**
  - `backend/routes/dashboard.py` queried global counts and sums across `Subscription`, `Invoice`, and `Payment` without checking if `g.current_user.role == ROLE_CUSTOMER`.
- **Fix:**
  - Added `_get_customer_id_for_current_user()` helper in `backend/routes/dashboard.py`.
  - Scoped all queries (`active_subscriptions`, `total_revenue`, `outstanding_invoices`, `overdue_invoices`, `recent_invoices`, `recent_subscriptions`) by `customer_id` when accessed by a customer account.
- **Verification:** Verified in `backend/tests/test_e2e_subscription_workflow.py`.

---

### BUG-007: Missing Customer Management Interface in Frontend
- **Category:** Missing Feature
- **Severity:** Medium
- **Symptoms:** Admin and Staff users could not view, search, create, or edit customers from the frontend UI.
- **Fix:**
  - Created `frontend/src/pages/CustomersPage.jsx` with full customer directory, search by name/email, status filtering, customer creation modal with full billing address and currency, customer edit modal, and status toggles.
  - Added Customers link to `Sidebar.jsx` (accessible by Admin and Staff).
  - Registered `/customers` route and role guard in `App.jsx`.
- **Verification:** Verified via Vite production build and API tests.

---

### BUG-008: Missing Password Reset & Change Password Endpoints
- **Category:** Missing Feature / Security
- **Severity:** Medium
- **Symptoms:** No endpoints existed for password recovery or updating passwords.
- **Fix:**
  - Added `POST /api/v1/auth/reset-password`: Public/admin password reset with password complexity validation and audit logging.
  - Added `POST /api/v1/auth/change-password`: Authenticated password change validating old password, verifying complexity, and logging audit trail.
- **Verification:** Verified in `backend/tests/test_password_reset.py`.

---

### BUG-009: Missing REST PATCH Status Endpoint for Invoices
- **Category:** API Consistency
- **Severity:** Medium
- **Symptoms:** Invoices supported individual action endpoints (`/issue`, `/confirm`, `/cancel`) but lacked standard REST status mutation `PATCH /api/v1/invoices/:id/status`.
- **Fix:**
  - Added `@invoices_bp.route("/<int:invoice_id>/status", methods=["PATCH"])` supporting `"posted"`, `"issued"`, and `"cancelled"`.
- **Verification:** Verified in `backend/tests/test_e2e_subscription_workflow.py`.

---

### BUG-010: Duplicate Invoice Prevention in Recurring Billing
- **Category:** Financial Integrity
- **Severity:** High
- **Symptoms:** Generating recurring invoices for a subscription whose period was already billed could raise database integrity errors or roll back transactions.
- **Fix:**
  - Added explicit pre-insertion check in `create_invoice_from_subscription` in `backend/services/invoice_service.py` to check for existing invoice matching `subscription_id` and `billing_period_start`, returning the existing invoice idempotently.
- **Verification:** Verified in `backend/tests/test_e2e_subscription_workflow.py` Step 13.
