from datetime import datetime, timezone
from decimal import Decimal
from flask import Blueprint, request, g
from sqlalchemy import or_
from backend.extensions import db
from backend.models.payment import Payment, PaymentAllocation
from backend.models.invoice import Invoice
from backend.models.customer import Customer
from backend.services.payment_service import PaymentService
from backend.utils.response import api_response, api_error
from backend.utils.pagination import paginate_query, get_pagination_params
from backend.utils.decorators import role_required, ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER

payments_bp = Blueprint("payments", __name__, url_prefix="/payments")


def _get_customer_id_for_current_user() -> int | None:
    if not hasattr(g, "current_user") or not g.current_user:
        return None
    if g.current_user.role == ROLE_CUSTOMER:
        if g.current_user.customer_profile:
            return g.current_user.customer_profile.id
        linked = Customer.query.filter_by(user_id=g.current_user.id).first()
        return linked.id if linked else -1
    return None


@payments_bp.route("/summary", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER)
def get_payments_summary():
    """
    Return aggregate payment KPIs (total collected, pending, unallocated, average receipt).
    Strictly scoped to own customer for customer users.
    """
    cust_id_override = _get_customer_id_for_current_user()
    if cust_id_override is not None:
        customer_id = cust_id_override
    else:
        customer_id = request.args.get("customer_id", type=int)

    stats = PaymentService.get_overview_stats(customer_id=customer_id)
    return api_response(data=stats, message="Payment summary retrieved successfully")


@payments_bp.route("", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER)
def list_payments():
    """
    List payments with method, status, search, and customer filtering.
    Enforces customer isolation (customers only see their own payment history).
    """
    page, per_page = get_pagination_params()
    query = Payment.query

    # RBAC customer isolation
    cust_id_override = _get_customer_id_for_current_user()
    if cust_id_override is not None:
        query = query.filter_by(customer_id=cust_id_override)
    else:
        customer_id = request.args.get("customer_id", type=int)
        if customer_id:
            query = query.filter_by(customer_id=customer_id)

    status = request.args.get("status")
    if status and status.lower() != "all":
        query = query.filter_by(status=status.lower())

    payment_method = request.args.get("payment_method")
    if payment_method and payment_method.lower() != "all":
        query = query.filter_by(payment_method=payment_method.lower())

    # Search filter (payment_number, transaction_reference, customer name/email)
    search = request.args.get("search", "").strip()
    if search:
        search_pattern = f"%{search}%"
        query = query.outerjoin(Customer).filter(
            or_(
                Payment.payment_number.ilike(search_pattern),
                Payment.transaction_reference.ilike(search_pattern),
                Customer.company_name.ilike(search_pattern),
                Customer.contact_name.ilike(search_pattern),
            )
        )

    query = query.order_by(Payment.payment_date.desc(), Payment.id.desc())
    result = paginate_query(query, page, per_page)
    return api_response(data=result, message="Payments retrieved successfully")


@payments_bp.route("/<int:payment_id>", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER)
def get_payment(payment_id: int):
    """
    Retrieve detailed payment transaction with allocations and unallocated amounts.
    """
    payment = Payment.query.get_or_404(payment_id)

    # Customer isolation
    cust_id = _get_customer_id_for_current_user()
    if cust_id is not None and payment.customer_id != cust_id:
        return api_error(code="FORBIDDEN", message="You are not authorized to view this payment", status_code=403)

    summary = PaymentService.get_payment_summary(payment.id)
    return api_response(data=summary, message="Payment details retrieved")


@payments_bp.route("", methods=["POST"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def record_payment():
    """
    Record customer payment receipt and optionally allocate to an invoice.
    """
    data = request.get_json(silent=True) or {}

    customer_id = data.get("customer_id")
    if not customer_id:
        return api_error(code="VALIDATION_ERROR", message="Customer ID is required", status_code=422)

    amount = data.get("amount")
    if amount is None or amount == "":
        return api_error(code="VALIDATION_ERROR", message="Payment amount is required", status_code=422)

    try:
        p_date = datetime.fromisoformat(data["payment_date"]) if data.get("payment_date") else datetime.now(timezone.utc)
        if p_date.tzinfo is None:
            p_date = p_date.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        return api_error(code="INVALID_DATE", message="Invalid payment_date format", status_code=422)

    try:
        payment = PaymentService.record_payment(
            customer_id=int(customer_id),
            amount=amount,
            payment_method=data.get("payment_method") or "credit_card",
            status=data.get("status") or "completed",
            payment_date=p_date,
            transaction_reference=data.get("transaction_reference"),
            invoice_id=int(data["invoice_id"]) if data.get("invoice_id") else None,
            notes=data.get("notes"),
            currency=data.get("currency"),
            user_id=g.current_user.id
        )
        db.session.commit()
        return api_response(
            data=PaymentService.get_payment_summary(payment.id),
            message="Payment recorded successfully",
            status_code=201
        )
    except ValueError as ve:
        db.session.rollback()
        return api_error(code="VALIDATION_ERROR", message=str(ve), status_code=422)
    except Exception as e:
        db.session.rollback()
        return api_error(code="PAYMENT_ERROR", message=str(e), status_code=500)


@payments_bp.route("/pay", methods=["POST"])
@role_required(ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER)
def pay_invoice():
    """
    Self-service or staff invoice payment endpoint.
    Allows customers to pay their own posted/partial/overdue invoices directly.
    Expects: { "invoice_id": int, "amount": number (optional, defaults to balance_due),
               "payment_method": str, "transaction_reference": str, "notes": str }
    """
    data = request.get_json(silent=True) or {}
    invoice_id = data.get("invoice_id")
    if not invoice_id:
        return api_error(code="VALIDATION_ERROR", message="invoice_id is required", status_code=422)

    invoice = db.session.get(Invoice, int(invoice_id))
    if not invoice:
        return api_error(code="NOT_FOUND", message="Invoice not found", status_code=404)

    cust_id = _get_customer_id_for_current_user()
    if cust_id is not None and invoice.customer_id != cust_id:
        return api_error(code="FORBIDDEN", message="You are not authorized to pay this invoice", status_code=403)

    if invoice.status in ("draft", "cancelled"):
        return api_error(
            code="INVALID_STATUS",
            message=f"Cannot pay a {invoice.status} invoice",
            status_code=422
        )

    balance_due = Decimal(str(invoice.balance_due or 0))
    if balance_due <= Decimal("0.00") or invoice.status == "paid":
        return api_error(code="ALREADY_PAID", message="This invoice is already fully paid", status_code=422)

    amount = data.get("amount")
    if amount is None or amount == "":
        amount = balance_due
    else:
        try:
            amt_dec = Decimal(str(amount))
        except Exception:
            return api_error(code="VALIDATION_ERROR", message="Invalid payment amount", status_code=422)
        if amt_dec <= Decimal("0.00"):
            return api_error(code="VALIDATION_ERROR", message="Payment amount must be greater than zero", status_code=422)
        if amt_dec > balance_due:
            return api_error(
                code="VALIDATION_ERROR",
                message=f"Payment amount ({amt_dec}) cannot exceed invoice balance due ({balance_due})",
                status_code=422
            )

    # Customers always record direct settled payments as completed (or pending for bank_transfer if requested, default completed)
    method = (data.get("payment_method") or "credit_card").lower().strip()
    if g.current_user.role == ROLE_CUSTOMER:
        status = "completed"
    else:
        status = (data.get("status") or "completed").lower().strip()

    try:
        payment = PaymentService.record_payment(
            customer_id=invoice.customer_id,
            amount=amount,
            payment_method=method,
            status=status,
            payment_date=datetime.now(timezone.utc),
            transaction_reference=data.get("transaction_reference"),
            invoice_id=invoice.id,
            notes=data.get("notes") or f"Payment for {invoice.invoice_number}",
            currency=invoice.currency,
            user_id=g.current_user.id
        )
        db.session.commit()
        return api_response(
            data={
                "payment": PaymentService.get_payment_summary(payment.id),
                "invoice": db.session.get(Invoice, invoice.id).to_dict(),
            },
            message=f"Payment {payment.payment_number} recorded for {invoice.invoice_number}",
            status_code=201
        )
    except ValueError as ve:
        db.session.rollback()
        return api_error(code="VALIDATION_ERROR", message=str(ve), status_code=422)
    except Exception as e:
        db.session.rollback()
        return api_error(code="PAYMENT_ERROR", message=str(e), status_code=500)


@payments_bp.route("/<int:payment_id>/status", methods=["PATCH"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def update_payment_status(payment_id: int):
    """
    Update payment status (e.g. pending -> completed/failed, completed -> refunded).
    Automatically allocates linked invoice on completion, or reverses allocations on refund.
    """
    data = request.get_json(silent=True) or {}
    new_status = data.get("status")
    if not new_status:
        return api_error(code="VALIDATION_ERROR", message="status is required", status_code=422)

    try:
        payment = PaymentService.update_payment_status(
            payment_id=payment_id,
            new_status=new_status,
            reason=data.get("reason"),
            user_id=g.current_user.id
        )
        return api_response(
            data=PaymentService.get_payment_summary(payment.id),
            message=f"Payment status updated to '{payment.status}'"
        )
    except ValueError as ve:
        db.session.rollback()
        return api_error(code="VALIDATION_ERROR", message=str(ve), status_code=422)
    except Exception as e:
        db.session.rollback()
        return api_error(code="PAYMENT_ERROR", message=str(e), status_code=500)


@payments_bp.route("/<int:payment_id>/refund", methods=["POST"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def refund_payment(payment_id: int):
    """Convenience endpoint to refund a completed payment and reverse its invoice allocations."""
    data = request.get_json(silent=True) or {}
    try:
        payment = PaymentService.update_payment_status(
            payment_id=payment_id,
            new_status="refunded",
            reason=data.get("reason") or "Refunded by staff",
            user_id=g.current_user.id
        )
        return api_response(
            data=PaymentService.get_payment_summary(payment.id),
            message=f"Payment {payment.payment_number} refunded and invoice balances reconciled"
        )
    except ValueError as ve:
        db.session.rollback()
        return api_error(code="VALIDATION_ERROR", message=str(ve), status_code=422)
    except Exception as e:
        db.session.rollback()
        return api_error(code="PAYMENT_ERROR", message=str(e), status_code=500)


@payments_bp.route("/<int:payment_id>/allocate", methods=["POST"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def allocate_payment(payment_id: int):
    """
    Allocates available payment funds across one or more customer invoices.
    Expects JSON body: { "allocations": [ { "invoice_id": 1, "amount": 100.00 } ] }
    """
    data = request.get_json(silent=True) or {}
    allocations = data.get("allocations")
    if not allocations or not isinstance(allocations, list):
        return api_error(code="VALIDATION_ERROR", message="Allocations list is required", status_code=422)

    try:
        result = PaymentService.allocate_payment(
            payment_id=payment_id,
            allocations=allocations,
            user_id=g.current_user.id
        )
        return api_response(data=result, message="Payment successfully allocated")
    except ValueError as ve:
        db.session.rollback()
        return api_error(code="ALLOCATION_ERROR", message=str(ve), status_code=422)
    except Exception as e:
        db.session.rollback()
        return api_error(code="INTERNAL_SERVER_ERROR", message=str(e), status_code=500)


@payments_bp.route("/<int:payment_id>/allocations/<int:allocation_id>", methods=["DELETE"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def remove_allocation(payment_id: int, allocation_id: int):
    """
    Removes an individual payment allocation and recalculates the affected invoice's balance and status.
    """
    try:
        summary = PaymentService.remove_allocation(
            payment_id=payment_id,
            allocation_id=allocation_id,
            user_id=g.current_user.id
        )
        return api_response(data=summary, message="Allocation removed and invoice reconciled")
    except ValueError as ve:
        db.session.rollback()
        return api_error(code="ALLOCATION_ERROR", message=str(ve), status_code=422)
    except Exception as e:
        db.session.rollback()
        return api_error(code="INTERNAL_SERVER_ERROR", message=str(e), status_code=500)


@payments_bp.route("/invoice/<int:invoice_id>", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER)
def get_invoice_payments(invoice_id: int):
    """
    Retrieves all payment transactions and allocations for a specific invoice.
    """
    invoice = Invoice.query.get_or_404(invoice_id)
    cust_id = _get_customer_id_for_current_user()
    if cust_id is not None and invoice.customer_id != cust_id:
        return api_error(code="FORBIDDEN", message="Unauthorized access to invoice payments", status_code=403)

    allocations = (
        PaymentAllocation.query.filter_by(invoice_id=invoice.id)
        .order_by(PaymentAllocation.created_at.desc())
        .all()
    )
    result = [
        {
            "allocation_id": a.id,
            "payment_id": a.payment_id,
            "payment_number": a.payment.payment_number if a.payment else None,
            "payment_method": a.payment.payment_method if a.payment else None,
            "transaction_reference": a.payment.transaction_reference if a.payment else None,
            "payment_date": a.payment.payment_date.isoformat() if a.payment and a.payment.payment_date else None,
            "amount_allocated": float(a.amount_allocated),
            "payment_status": a.payment.status if a.payment else None
        }
        for a in allocations
    ]
    return api_response(data=result, message="Invoice payment history retrieved")
