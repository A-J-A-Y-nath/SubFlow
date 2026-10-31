# SubFlow — User & Administrator Manual

SubFlow is an enterprise subscription lifecycle management and recurring billing platform engineered with strict role-based access control (RBAC), multi-currency support, automated invoicing, payment reconciliation, and real-time revenue analytics.

---

## 1. Getting Started & Running Locally

### Starting the Backend
From the repository root (`e:\SubFlow`):
```bash
# In PowerShell:
backend\venv\Scripts\python.exe -m backend.app
```
The Flask API server starts on **http://127.0.0.1:5000** (API prefix: `/api/v1`).

### Starting the Frontend
From the `frontend` directory:
```bash
cd frontend
npm run dev
```
The Vite development server starts on **http://localhost:5173**.

### Testing the Application
```bash
# Run the complete test suite (107 tests):
backend\venv\Scripts\python.exe -m pytest

# Test the full 15-step end-to-end subscription workflow:
backend\venv\Scripts\python.exe -m pytest backend/tests/test_e2e_subscription_workflow.py

# Verify frontend build:
cd frontend && npm run build
```

---

## 2. User Roles & Access Hierarchy

SubFlow provides three distinct operational roles:

1. **Admin (`admin`)**:
   - Complete operational control across all modules.
   - Can create and manage Staff accounts (`Create Staff`).
   - Access to Product Catalog, Plan Management, Customers, Quotations, Subscriptions, Invoices, Payments, Discount Rules, and Analytics.

2. **Staff (`staff`)**:
   - Daily operational workflows: customer onboarding, creating proposals, managing subscriptions, issuing invoices, recording payments.
   - Cannot create other Staff accounts or alter system-wide root configurations.

3. **Customer (`customer`)**:
   - Customer Self-Service Portal.
   - Strictly isolated to view **only** their own subscriptions, invoices, and payment receipts.
   - Cannot access internal management modules (`/customers`, `/products`, `/quotations`, `/discounts`, `/reports`). Direct URL navigation is automatically redirected to the dashboard.

---

## 3. Module Guides & Workflows

### 3.1 Customer Management (`/customers`)
*Available to Admin and Staff.*

1. **View Customers**: Browse all registered client profiles, search by company name, contact name, or email, and filter by Active/Inactive status.
2. **Create Customer**:
   - Click **+ New Customer** in the top right.
   - Fill in **Company / Account Name**, **Contact Person**, **Email Address**, **Phone**, **Billing Address**, **Currency** (USD, EUR, GBP, INR), and **Payment Terms** (e.g. Net 30).
   - Click **Create Customer**. The customer is immediately available across all subscription, quotation, and invoice dropdowns.
3. **Edit Customer**: Click the edit pencil icon to update contact or billing information.
4. **Deactivate/Reactivate**: Use the toggle button to activate or suspend accounts.

---

### 3.2 Product Catalog & Plans (`/products` & `/plans`)
*Products available to Admin/Staff; Plans viewable by all roles.*

1. **Products**: Define billable items (e.g. user seats, storage add-ons, computing instances).
   - Enter Product Name, unique SKU, Unit Price, and Billing Type (Recurring or One-Time).
2. **Plans**: Define subscription packages.
   - Specify Plan Name, Code, Billing Cadence (Daily, Weekly, Monthly, Quarterly, Yearly), Base Price, Currency, and Trial Period.
   - When a plan is created or updated, its base pricing and interval automatically populate in the Subscription and Quotation forms.

---

### 3.3 Quotations & Proposals (`/quotations`)
*Available to Admin and Staff.*

1. **Create Proposal**:
   - Click **+ New Quotation**.
   - Select Customer and (optional) Plan.
   - Set Issue Date and Valid Until date.
   - Review auto-calculated subtotal, 18% GST tax, and total proposal value.
2. **Send Proposal**: Change quotation status from `draft` to `sent`.
3. **Confirm & Convert to Subscription**:
   - When a client accepts a proposal, click **Confirm Quotation**.
   - SubFlow automatically provisions an active Subscription matching the proposal line items, maintaining complete audit traceability.

---

### 3.4 Creating Subscriptions (`/subscriptions`)
*Available to Admin and Staff; Customers view their own.*

1. Click **+ New Subscription**.
2. **Select Customer**: Choose from the searchable dropdown. Both corporate and individual customer names with email addresses are displayed.
3. **Select Plan**:
   - Selecting a plan immediately loads the plan's base price, billing interval (e.g., Monthly), currency, and trial days.
   - Line items automatically populate with the plan name and base price.
   - A dedicated Plan Summary Card displays billing details.
4. **Start Date & Auto-Renew**: Configure when the billing cycle commences and whether auto-renewal is enabled.
5. **Line Items**: Add or adjust seats, add-on products, and discount percentages. The recurring total updates in real-time.
6. Click **Create Subscription**.
7. The subscription is saved and appears immediately in the subscription directory with status `draft`.

---

### 3.5 Managing Subscription Lifecycle
Open any subscription from the table to view its full details modal:

- **Activate**: Moves status `draft` → `active`. Sets the current period start/end and schedules next billing date.
- **Pause**: Temporarily suspends recurring charges (`active` → `paused`).
- **Resume**: Restores an active schedule (`paused` → `active`).
- **Cancel**: Terminates the contract (`active`/`paused` → `cancelled`) with recorded cancellation reason.
- **Renew**: Advances the subscription period to the next billing interval and schedules the subsequent billing date.

---

### 3.6 Invoicing & Duplicate Prevention (`/invoices`)
1. **Manual Invoicing**: Click **+ New Invoice** to bill for ad-hoc products or one-time services.
2. **Subscription Invoicing**: Automatically generated during billing runs or directly from active subscriptions.
   - Invoices calculate subtotal, line discounts, and statutory 18% GST tax.
   - Due dates automatically follow the customer's payment terms (e.g., Net 30).
3. **Duplicate Prevention**: SubFlow enforces strict idempotency on `(subscription_id, billing_period_start)`. Re-running billing cycles for a previously invoiced period safely returns the existing invoice without duplicate charges.
4. **Confirm Invoice**: Transition `draft` → `posted` to finalize the charge.

---

### 3.7 Payment Receipts & Reconciliation (`/payments`)
1. **Record Payment**:
   - Click **+ Record Payment**.
   - Select Customer and enter Amount, Payment Method (Credit Card, Bank Transfer, Stripe, Cash), and Transaction Reference.
   - Optionally select a specific Invoice to allocate funds immediately.
2. **Payment Allocation**:
   - For unallocated payments, open the payment modal and click **Allocate Funds** to distribute the payment across outstanding invoices.
3. **Automatic Status Reconciliation**:
   - When allocated payments equal total invoice balance, the invoice status automatically updates to **Paid** and balance due drops to **0.00**.
   - Partial payments update invoice status to **Partial** and track the remaining balance due.

---

### 3.8 Dashboard & Performance Analytics (`/dashboard` & `/reports`)
1. **Executive Dashboard**:
   - High-level KPI cards: Active Subscriptions, Total Revenue, Outstanding Invoices, and Overdue Invoices.
   - Recent activity lists for invoices and subscriptions.
   - **Customer Isolation**: When a customer logs in, the dashboard automatically filters all metrics and lists to reflect only their own accounts.
2. **Financial Reports (`/reports`)**:
   - MRR (Monthly Recurring Revenue) estimation.
   - Revenue timeline trends over 7d, 30d, month, and year ranges.
   - Plan distribution bar charts and invoice payment method breakdowns.
   - Accounts Receivable Aging report.

---

### 3.9 Password Management & Recovery
1. **Reset Forgotten Password**:
   - Send a `POST` request to `/api/v1/auth/reset-password` with `email` and `new_password`.
   - Passwords require at least 8 characters, an uppercase letter, a lowercase letter, and a special character.
2. **Change Password (Logged In)**:
   - Authenticated users can update their password via `POST /api/v1/auth/change-password` supplying `old_password` and `new_password`.
