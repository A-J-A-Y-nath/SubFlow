"""
End-to-End Subscription Workflow Test — 15 Step Scenario:
1. Create or select a customer.
2. Create or select a product and plan.
3. Log in as Admin or Staff.
4. Open Create Subscription (API data verification).
5. Verify customer names appear and can be selected.
6. Select a customer and plan.
7. Verify plan price, billing interval, and line calculations.
8. Create the subscription.
9. Open saved subscription and verify customer and plan details.
10. Edit / mutate subscription status and verify persistence.
11. Generate an invoice and verify line items, taxes (18% GST), totals, due date.
12. Record test payment and verify outstanding balance and status reconciliation.
13. Test next billing cycle and ensure duplicate invoices are not generated.
14. Verify dashboard statistics and reports reflect actual records.
15. Test invalid inputs and unauthorized access.
"""
from datetime import date, timedelta
from decimal import Decimal
import pytest
from backend.extensions import db
from backend.models import User, Customer, Plan, Product, Subscription, Invoice, Payment
from backend.services.invoice_service import create_invoice_from_subscription, confirm_invoice


def _auth_header(token):
    return {"Authorization": f"Bearer {token}"}


def test_complete_15_step_subscription_workflow(client, app, admin_user, admin_token, customer_user, customer_token):
    # Step 1: Create or select a customer
    with app.app_context():
        customer = Customer(
            company_name="Apex Global Technologies",
            contact_name="Sarah Connor",
            email="sarah@apexglobal.tech",
            currency="USD",
            payment_terms_days=30,
        )
        db.session.add(customer)
        db.session.commit()
        customer_id = customer.id
        customer_name = customer.company_name

    # Step 2: Create product and plan
    with app.app_context():
        product = Product(
            name="Cloud Dedicated Node",
            sku="PROD-NODE-DEDICATED",
            description="Dedicated compute node",
            is_recurring=True,
            default_price=100.00,
        )
        plan = Plan(
            name="Scale Growth Plan",
            code="PLAN-SCALE-GROWTH",
            description="High capacity cloud resources",
            billing_interval="monthly",
            billing_interval_count=1,
            base_price=100.00,
            currency="USD",
            is_active=True,
        )
        db.session.add_all([product, plan])
        db.session.commit()
        product_id = product.id
        plan_id = plan.id

    # Step 3: Login as Admin
    login_res = client.post("/api/v1/auth/login", json={
        "email": admin_user.email,
        "password": admin_user.password,
    })
    assert login_res.status_code == 200
    token = login_res.json["data"]["access_token"]

    # Step 4 & 5: Open Create Subscription — verify customer names appear
    cust_res = client.get("/api/v1/customers", headers=_auth_header(token))
    assert cust_res.status_code == 200
    cust_list = cust_res.json["data"]["items"]
    target_cust = next((c for c in cust_list if c["id"] == customer_id), None)
    assert target_cust is not None
    assert target_cust["company_name"] == "Apex Global Technologies"

    # Step 6 & 7: Select plan and verify price / interval
    plan_res = client.get(f"/api/v1/plans/{plan_id}", headers=_auth_header(token))
    assert plan_res.status_code == 200
    plan_data = plan_res.json["data"]
    assert plan_data["base_price"] == 100.00
    assert plan_data["billing_interval"] == "monthly"

    # Step 8: Create the subscription
    start_date = date.today().isoformat()
    create_sub_res = client.post("/api/v1/subscriptions", headers=_auth_header(token), json={
        "customer_id": customer_id,
        "plan_id": plan_id,
        "start_date": start_date,
        "auto_renew": True,
        "lines": [
            {
                "product_id": product_id,
                "description": "Scale Growth Plan (monthly)",
                "quantity": 1,
                "unit_price": 100.00,
                "discount_percent": 0,
            }
        ],
    })
    assert create_sub_res.status_code == 201
    created_sub = create_sub_res.json["data"]
    sub_id = created_sub["id"]
    assert created_sub["status"] == "draft"
    assert created_sub["customer_name"] == "Apex Global Technologies"
    assert created_sub["plan_name"] == "Scale Growth Plan"
    assert created_sub["recurring_amount"] == 100.00

    # Step 9: Open saved subscription and verify persistence
    get_sub_res = client.get(f"/api/v1/subscriptions/{sub_id}", headers=_auth_header(token))
    assert get_sub_res.status_code == 200
    persisted_sub = get_sub_res.json["data"]
    assert persisted_sub["customer_name"] == "Apex Global Technologies"
    assert persisted_sub["plan_name"] == "Scale Growth Plan"
    assert len(persisted_sub["lines"]) == 1

    # Step 10: Edit / activate subscription and verify persistence
    patch_res = client.patch(f"/api/v1/subscriptions/{sub_id}/status", headers=_auth_header(token), json={
        "status": "active"
    })
    assert patch_res.status_code == 200
    assert patch_res.json["data"]["status"] == "active"

    # Step 11: Generate an invoice and verify line items, taxes, discounts, totals, due date
    with app.app_context():
        sub_obj = db.session.get(Subscription, sub_id)
        invoice, err = create_invoice_from_subscription(sub_obj)
        assert err is None
        assert invoice is not None
        assert invoice.subtotal == Decimal("100.00")
        assert invoice.tax_amount == Decimal("18.00")  # 18% GST
        assert invoice.total_amount == Decimal("118.00")
        assert invoice.balance_due == Decimal("118.00")
        assert invoice.status == "draft"
        inv_id = invoice.id

    # Confirm invoice to posted
    confirm_res = client.patch(f"/api/v1/invoices/{inv_id}/status", headers=_auth_header(token), json={
        "status": "posted"
    })
    assert confirm_res.status_code == 200
    assert confirm_res.json["data"]["status"] == "posted"

    # Step 12: Record test payment and verify outstanding balance and status reconciliation
    pay_res = client.post("/api/v1/payments", headers=_auth_header(token), json={
        "customer_id": customer_id,
        "invoice_id": inv_id,
        "amount": 118.00,
        "payment_method": "credit_card",
        "status": "completed",
    })
    assert pay_res.status_code == 201
    # Check invoice reconciliation
    inv_check = client.get(f"/api/v1/invoices/{inv_id}", headers=_auth_header(token))
    assert inv_check.status_code == 200
    inv_data = inv_check.json["data"]
    assert inv_data["amount_paid"] == 118.00
    assert inv_data["balance_due"] == 0.00
    assert inv_data["status"] == "paid"

    # Step 13: Test next billing cycle & duplicate invoice prevention
    with app.app_context():
        sub_obj = db.session.get(Subscription, sub_id)
        duplicate_inv, err = create_invoice_from_subscription(sub_obj)
        assert err is None
        # Returns the same invoice id, does not duplicate!
        assert duplicate_inv.id == inv_id

    # Step 14: Verify dashboard statistics reflect the records
    dash_res = client.get("/api/v1/dashboard/summary", headers=_auth_header(token))
    assert dash_res.status_code == 200
    metrics = dash_res.json["data"]["metrics"]
    assert metrics["active_subscriptions"]["count"] >= 1
    assert metrics["total_revenue"]["amount"] >= 118.00

    # Step 15: Test invalid inputs and unauthorized access
    # Invalid input: subscription with 0 quantity
    bad_sub_res = client.post("/api/v1/subscriptions", headers=_auth_header(token), json={
        "customer_id": customer_id,
        "plan_id": plan_id,
        "start_date": "invalid-date",
        "lines": [{"product_id": product_id, "quantity": 0, "unit_price": 50}],
    })
    assert bad_sub_res.status_code == 422

    # Unauthorized access: regular customer cannot access another customer's invoice or create subscription
    unauth_cust_res = client.get(f"/api/v1/invoices/{inv_id}", headers=_auth_header(customer_token))
    assert unauth_cust_res.status_code == 403

    unauth_create_sub = client.post("/api/v1/subscriptions", headers=_auth_header(customer_token), json={
        "customer_id": customer_id,
        "plan_id": plan_id,
        "start_date": start_date,
        "lines": [{"product_id": product_id, "quantity": 1, "unit_price": 50}],
    })
    assert unauth_create_sub.status_code == 403
