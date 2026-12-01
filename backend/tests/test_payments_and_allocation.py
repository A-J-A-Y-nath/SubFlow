import pytest
from datetime import date
from decimal import Decimal
from backend.models import Customer, Invoice, Payment, PaymentAllocation
from backend.services.billing_service import BillingService
from backend.services.payment_service import PaymentService
from backend.extensions import db


@pytest.fixture
def posted_invoice(customer_user):
    inv = BillingService.create_invoice(
        customer_id=customer_user.customer_id,
        invoice_date=date.today(),
        due_date=date.today(),
        lines=[{"description": "Service Subscription", "quantity": 1, "unit_price": 100.00}],
        status="posted"
    )
    db.session.commit()
    return inv


def test_record_payment_with_auto_allocation(customer_user, posted_invoice):
    """Test recording a completed payment that allocates immediately to a target invoice."""
    payment = PaymentService.record_payment(
        customer_id=customer_user.customer_id,
        amount=Decimal("100.00"),
        payment_method="credit_card",
        status="completed",
        invoice_id=posted_invoice.id,
        transaction_reference="ch_test_12345"
    )
    db.session.commit()

    assert payment.payment_number.startswith("PAY-")
    assert payment.amount == Decimal("100.00")

    # Verify invoice was reconciled to Paid
    inv = db.session.get(Invoice, posted_invoice.id)
    assert inv.status == "paid"
    assert inv.amount_paid == Decimal("100.00")
    assert inv.balance_due == Decimal("0.00")

    # Verify allocation record
    alloc = PaymentAllocation.query.filter_by(payment_id=payment.id, invoice_id=inv.id).first()
    assert alloc is not None
    assert alloc.amount_allocated == Decimal("100.00")


def test_partial_payment_reconciliation(customer_user, posted_invoice):
    """Test partial payment reconciliation sets status to 'partial'."""
    payment = PaymentService.record_payment(
        customer_id=customer_user.customer_id,
        amount=Decimal("40.00"),
        status="completed",
        invoice_id=posted_invoice.id
    )
    db.session.commit()

    inv = db.session.get(Invoice, posted_invoice.id)
    assert inv.status == "partial"
    assert inv.amount_paid == Decimal("40.00")
    assert inv.balance_due == Decimal("60.00")


def test_multi_invoice_allocation(customer_user):
    """Test allocating one payment across multiple invoices."""
    inv1 = BillingService.create_invoice(
        customer_id=customer_user.customer_id,
        invoice_date=date.today(),
        due_date=date.today(),
        lines=[{"description": "Inv 1", "quantity": 1, "unit_price": 60.00}],
        status="posted"
    )
    inv2 = BillingService.create_invoice(
        customer_id=customer_user.customer_id,
        invoice_date=date.today(),
        due_date=date.today(),
        lines=[{"description": "Inv 2", "quantity": 1, "unit_price": 40.00}],
        status="posted"
    )
    db.session.commit()

    # Record unallocated lump-sum payment of $100
    payment = PaymentService.record_payment(
        customer_id=customer_user.customer_id,
        amount=Decimal("100.00"),
        status="completed"
    )
    db.session.commit()

    # Allocate across inv1 and inv2
    alloc_res = PaymentService.allocate_payment(
        payment_id=payment.id,
        allocations=[
            {"invoice_id": inv1.id, "amount": 60.00},
            {"invoice_id": inv2.id, "amount": 40.00}
        ]
    )

    assert alloc_res["total_allocated_now"] == 100.00
    assert alloc_res["remaining_unallocated"] == 0.00

    inv1_reloaded = db.session.get(Invoice, inv1.id)
    inv2_reloaded = db.session.get(Invoice, inv2.id)
    assert inv1_reloaded.status == "paid"
    assert inv2_reloaded.status == "paid"


def test_forbidden_cross_customer_allocation(customer_user, posted_invoice):
    """Test that allocating payment to another customer's invoice is forbidden."""
    from backend.models import User
    other_user = User(email="third.user@subflow.io", first_name="3rd", last_name="User", role="customer")
    other_user.set_password("SubFlow#Customer2026!")
    db.session.add(other_user)
    db.session.flush()

    other_customer = Customer(
        user_id=other_user.id,
        company_name="Different Co",
        contact_name="Bob",
        email=other_user.email
    )
    db.session.add(other_customer)
    db.session.commit()

    # Payment belongs to other_customer
    pay = PaymentService.record_payment(
        customer_id=other_customer.id,
        amount=Decimal("50.00"),
        status="completed"
    )
    db.session.commit()

    # Attempt to allocate to posted_invoice (which belongs to customer_user)
    with pytest.raises(ValueError, match="Cross-customer allocation is forbidden"):
        PaymentService.allocate_payment(
            payment_id=pay.id,
            allocations=[{"invoice_id": posted_invoice.id, "amount": 50.00}]
        )


def test_allocation_exceeding_balance_rejected(customer_user, posted_invoice):
    """Test that allocating more than invoice balance_due is rejected."""
    pay = PaymentService.record_payment(
        customer_id=customer_user.customer_id,
        amount=Decimal("200.00"),
        status="completed"
    )
    db.session.commit()

    # Invoice balance is 100.00, attempting to allocate 150.00
    with pytest.raises(ValueError, match="exceeds invoice"):
        PaymentService.allocate_payment(
            payment_id=pay.id,
            allocations=[{"invoice_id": posted_invoice.id, "amount": 150.00}]
        )


def test_duplicate_invoice_id_in_allocation_cannot_exceed_balance(customer_user, posted_invoice):
    """Test that repeating the same invoice_id in one allocation call cannot bypass balance_due."""
    pay = PaymentService.record_payment(
        customer_id=customer_user.customer_id,
        amount=Decimal("200.00"),
        status="completed"
    )
    db.session.commit()

    with pytest.raises(ValueError, match="exceeds invoice"):
        PaymentService.allocate_payment(
            payment_id=pay.id,
            allocations=[
                {"invoice_id": posted_invoice.id, "amount": 80.00},
                {"invoice_id": posted_invoice.id, "amount": 80.00},
            ]
        )


def test_cannot_record_payment_against_draft_or_cancelled_invoice(customer_user):
    """Recording payment directly against draft or cancelled invoice must be rejected."""
    draft_inv = BillingService.create_invoice(
        customer_id=customer_user.customer_id,
        invoice_date=date.today(),
        due_date=date.today(),
        lines=[{"description": "Draft Service", "quantity": 1, "unit_price": 50.00}],
        status="draft"
    )
    cancelled_inv = BillingService.create_invoice(
        customer_id=customer_user.customer_id,
        invoice_date=date.today(),
        due_date=date.today(),
        lines=[{"description": "Cancelled Service", "quantity": 1, "unit_price": 50.00}],
        status="cancelled"
    )
    db.session.commit()

    with pytest.raises(ValueError, match="draft invoice"):
        PaymentService.record_payment(
            customer_id=customer_user.customer_id,
            amount=Decimal("50.00"),
            invoice_id=draft_inv.id,
            status="completed"
        )

    with pytest.raises(ValueError, match="cancelled invoice"):
        PaymentService.record_payment(
            customer_id=customer_user.customer_id,
            amount=Decimal("50.00"),
            invoice_id=cancelled_inv.id,
            status="completed"
        )


def test_pending_payment_completion_auto_allocates_and_refund_restores_overdue(client, admin_token, customer_user):
    """
    1. Create an overdue invoice (due in the past).
    2. Record a pending payment linked to it -> invoice stays overdue.
    3. Confirm payment settlement (pending -> completed) -> auto-allocates & invoice becomes paid.
    4. Refund payment (completed -> refunded) -> allocation removed & invoice reverts to overdue.
    """
    from datetime import timedelta
    past_due = date.today() - timedelta(days=5)
    overdue_inv = BillingService.create_invoice(
        customer_id=customer_user.customer_id,
        invoice_date=past_due - timedelta(days=30),
        due_date=past_due,
        lines=[{"description": "Overdue Item", "quantity": 1, "unit_price": 120.00}],
        status="overdue"
    )
    db.session.commit()

    headers = {"Authorization": f"Bearer {admin_token}"}

    # Verify payable filter includes overdue invoice
    payable_res = client.get(
        f"/api/v1/invoices?customer_id={customer_user.customer_id}&payable=true",
        headers=headers
    )
    assert payable_res.status_code == 200
    assert any(i["id"] == overdue_inv.id for i in payable_res.json["data"]["items"])

    # Record pending payment
    rec_res = client.post("/api/v1/payments", headers=headers, json={
        "customer_id": customer_user.customer_id,
        "invoice_id": overdue_inv.id,
        "amount": 120.00,
        "payment_method": "bank_transfer",
        "status": "pending",
    })
    assert rec_res.status_code == 201
    pay_id = rec_res.json["data"]["id"]
    assert rec_res.json["data"]["allocated_amount"] == 0.0

    inv_mid = db.session.get(Invoice, overdue_inv.id)
    assert inv_mid.status == "overdue"
    assert inv_mid.balance_due == Decimal("120.00")

    # Confirm settlement
    settle_res = client.patch(
        f"/api/v1/payments/{pay_id}/status",
        headers=headers,
        json={"status": "completed"}
    )
    assert settle_res.status_code == 200
    assert settle_res.json["data"]["status"] == "completed"
    assert settle_res.json["data"]["allocated_amount"] == 120.00

    db.session.expire_all()
    inv_paid = db.session.get(Invoice, overdue_inv.id)
    assert inv_paid.status == "paid"
    assert inv_paid.balance_due == Decimal("0.00")

    # Refund payment -> restores overdue status
    refund_res = client.post(
        f"/api/v1/payments/{pay_id}/refund",
        headers=headers,
        json={"reason": "Customer requested refund"}
    )
    assert refund_res.status_code == 200
    assert refund_res.json["data"]["status"] == "refunded"
    assert refund_res.json["data"]["allocations"] == []

    db.session.expire_all()
    inv_reverted = db.session.get(Invoice, overdue_inv.id)
    assert inv_reverted.status == "overdue"
    assert inv_reverted.amount_paid == Decimal("0.00")
    assert inv_reverted.balance_due == Decimal("120.00")


def test_customer_self_service_pay_invoice_and_isolation(client, admin_token, customer_user, customer_token):
    """Customers can pay their own posted/overdue invoices via /payments/pay, but not others'."""
    own_inv = BillingService.create_invoice(
        customer_id=customer_user.customer_id,
        invoice_date=date.today(),
        due_date=date.today(),
        lines=[{"description": "Self-Service Plan", "quantity": 1, "unit_price": 75.00}],
        status="posted"
    )
    other_cust = Customer(
        company_name="Other Co",
        contact_name="Other",
        email="other.pay@subflow.io",
    )
    db.session.add(other_cust)
    db.session.flush()
    other_inv = BillingService.create_invoice(
        customer_id=other_cust.id,
        invoice_date=date.today(),
        due_date=date.today(),
        lines=[{"description": "Other Plan", "quantity": 1, "unit_price": 90.00}],
        status="posted"
    )
    db.session.commit()

    cust_headers = {"Authorization": f"Bearer {customer_token}"}

    # Forbidden to pay another customer's invoice
    forbid_res = client.post("/api/v1/payments/pay", headers=cust_headers, json={
        "invoice_id": other_inv.id,
        "amount": 90.00,
        "payment_method": "credit_card",
    })
    assert forbid_res.status_code == 403

    # Allowed to pay own invoice (partial then remaining)
    pay1 = client.post("/api/v1/payments/pay", headers=cust_headers, json={
        "invoice_id": own_inv.id,
        "amount": 25.00,
        "payment_method": "credit_card",
    })
    assert pay1.status_code == 201
    assert pay1.json["data"]["invoice"]["status"] == "partial"
    assert pay1.json["data"]["invoice"]["balance_due"] == 50.00

    # Summary endpoint reflects customer's completed payment
    sum_res = client.get("/api/v1/payments/summary", headers=cust_headers)
    assert sum_res.status_code == 200
    assert sum_res.json["data"]["total_collected"] == 25.00

    # Invoice payments alias works
    inv_pay_res = client.get(f"/api/v1/invoices/{own_inv.id}/payments", headers=cust_headers)
    assert inv_pay_res.status_code == 200
    assert len(inv_pay_res.json["data"]) == 1

    # Remove allocation as admin restores invoice balance
    alloc_id = inv_pay_res.json["data"][0]["allocation_id"]
    pay_id = inv_pay_res.json["data"][0]["payment_id"]
    del_res = client.delete(
        f"/api/v1/payments/{pay_id}/allocations/{alloc_id}",
        headers={"Authorization": f"Bearer {admin_token}"}
    )
    assert del_res.status_code == 200
    assert del_res.json["data"]["unallocated_amount"] == 25.00
    db.session.expire_all()
    assert db.session.get(Invoice, own_inv.id).status == "posted"


def test_update_invoice_payment_status_helper(customer_user, posted_invoice):
    """Ensure invoice_service.update_invoice_payment_status works without AttributeError."""
    from backend.services.invoice_service import update_invoice_payment_status
    pay = PaymentService.record_payment(
        customer_id=customer_user.customer_id,
        amount=Decimal("60.00"),
        status="completed",
    )
    db.session.flush()
    db.session.add(PaymentAllocation(
        payment_id=pay.id,
        invoice_id=posted_invoice.id,
        amount_allocated=Decimal("60.00"),
    ))
    db.session.commit()

    updated = update_invoice_payment_status(db.session.get(Invoice, posted_invoice.id))
    assert updated.status == "partial"
    assert updated.amount_paid == Decimal("60.00")
    assert updated.balance_due == Decimal("40.00")
