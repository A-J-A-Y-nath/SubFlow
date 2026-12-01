"""
Invoices Routes — SubFlow
Full lifecycle: list, create, detail, issue/confirm, cancel, recurring billing, and receivables analytics.
Customers see only their own invoices.
"""
from datetime import datetime, date, timezone, timedelta
from decimal import Decimal
from flask import Blueprint, request, g
from sqlalchemy import or_
from backend.extensions import db
from backend.models.invoice import Invoice, InvoiceLine
from backend.models.customer import Customer
from backend.models.subscription import Subscription
from backend.models.audit_log import AuditLog
from backend.services.billing_service import BillingService
from backend.services.analytics_service import AnalyticsService
from backend.services.invoice_service import (
    create_invoice_manual,
    confirm_invoice,
    cancel_invoice,
    mark_overdue_invoices,
)
from backend.utils.response import api_response, api_error
from backend.utils.pagination import paginate_query, get_pagination_params
from backend.utils.decorators import role_required, ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER

invoices_bp = Blueprint("invoices", __name__, url_prefix="/invoices")


def _customer_id_for_user(user) -> int | None:
    if not user:
        return None
    if user.role == ROLE_CUSTOMER:
        if hasattr(user, "customer_profile") and user.customer_profile:
            return user.customer_profile.id
        linked = Customer.query.filter_by(user_id=user.id).first()
        return linked.id if linked else -1
    return None


def _get_customer_id_for_current_user() -> int | None:
    return _customer_id_for_user(getattr(g, "current_user", None))


@invoices_bp.route("", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER)
def list_invoices():
    page, per_page = get_pagination_params()
    query = Invoice.query

    user = g.current_user
    if user.role == ROLE_CUSTOMER:
        cid = _customer_id_for_user(user)
        if cid is None or cid == -1:
            return api_response(data={"items": [], "total": 0, "page": page, "per_page": per_page, "pages": 0}, message="No customer profile linked")
        query = query.filter_by(customer_id=cid)
    else:
        customer_id_param = request.args.get("customer_id", type=int)
        if customer_id_param:
            query = query.filter_by(customer_id=customer_id_param)

    status = request.args.get("status")
    if status and status.lower() != "all":
        statuses = [s.strip().lower() for s in status.split(",") if s.strip()]
        if len(statuses) == 1:
            query = query.filter(Invoice.status == statuses[0])
        elif len(statuses) > 1:
            query = query.filter(Invoice.status.in_(statuses))

    payable = request.args.get("payable")
    if payable and payable.lower() in ("true", "1"):
        query = query.filter(
            Invoice.status.in_(["posted", "partial", "overdue"]),
            Invoice.balance_due > 0,
        )

    subscription_id = request.args.get("subscription_id", type=int)
    if subscription_id:
        query = query.filter_by(subscription_id=subscription_id)

    is_overdue = request.args.get("is_overdue")
    if is_overdue and is_overdue.lower() in ("true", "1"):
        today = date.today()
        query = query.filter(
            or_(
                Invoice.status == "overdue",
                (Invoice.status.in_(["posted", "partial"])) & (Invoice.due_date < today) & (Invoice.balance_due > 0)
            )
        )

    search = request.args.get("search", "").strip()
    if search:
        search_pattern = f"%{search}%"
        query = query.outerjoin(Customer).filter(
            or_(
                Invoice.invoice_number.ilike(search_pattern),
                Customer.company_name.ilike(search_pattern)
            )
        )

    query = query.order_by(Invoice.invoice_date.desc(), Invoice.id.desc())
    result = paginate_query(query, page, per_page)
    return api_response(data=result, message="Invoices retrieved successfully")


@invoices_bp.route("/customers", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def get_invoicing_customers():
    customers = Customer.query.filter_by(is_active=True).order_by(Customer.company_name.asc()).all()
    return api_response(data=[c.to_dict() for c in customers], message="Customers retrieved")


@invoices_bp.route("/active-subscriptions", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def get_invoicing_subscriptions():
    customer_id = request.args.get("customer_id", type=int)
    query = Subscription.query.filter_by(status="active")
    if customer_id:
        query = query.filter_by(customer_id=customer_id)
    subs = query.order_by(Subscription.id.desc()).all()
    return api_response(data=[s.to_dict() for s in subs], message="Subscriptions retrieved")


@invoices_bp.route("/<int:invoice_id>", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER)
def get_invoice(invoice_id: int):
    invoice = Invoice.query.get_or_404(invoice_id)
    user = g.current_user
    if user.role == ROLE_CUSTOMER:
        cid = _customer_id_for_user(user)
        if invoice.customer_id != cid:
            return api_error("FORBIDDEN", "Access denied to this invoice", status_code=403)

    data = invoice.to_dict()
    allocations_list = [
        {
            "id": a.id,
            "payment_id": a.payment_id,
            "payment_number": a.payment.payment_number if a.payment else None,
            "payment_date": a.payment.payment_date.isoformat() if a.payment and a.payment.payment_date else None,
            "payment_method": a.payment.payment_method if a.payment else None,
            "amount_allocated": float(a.amount_allocated),
            "allocated_amount": float(a.amount_allocated),
            "created_at": a.created_at.isoformat() if a.created_at else None
        }
        for a in invoice.payment_allocations
    ]
    data["allocations"] = allocations_list
    data["payment_allocations"] = allocations_list
    return api_response(data=data, message="Invoice details retrieved")


@invoices_bp.route("/<int:invoice_id>/payments", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER)
def get_invoice_payments_alias(invoice_id: int):
    """Alias for GET /payments/invoice/<invoice_id> used by frontend subflowService."""
    from backend.models.payment import PaymentAllocation
    invoice = Invoice.query.get_or_404(invoice_id)
    user = g.current_user
    if user.role == ROLE_CUSTOMER:
        cid = _customer_id_for_user(user)
        if invoice.customer_id != cid:
            return api_error("FORBIDDEN", "Unauthorized access to invoice payments", status_code=403)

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


@invoices_bp.route("", methods=["POST"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def create_invoice():
    data = request.get_json(silent=True) or {}
    invoice, err = create_invoice_manual(data, g.current_user)
    if err:
        return err
    return api_response(data=invoice.to_dict(), message="Invoice created successfully", status_code=201)


@invoices_bp.route("/<int:invoice_id>/issue", methods=["POST"])
@invoices_bp.route("/<int:invoice_id>/confirm", methods=["POST"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def issue_invoice(invoice_id: int):
    invoice = Invoice.query.get_or_404(invoice_id)
    invoice, err = confirm_invoice(invoice, g.current_user)
    if err:
        return err
    return api_response(data=invoice.to_dict(), message="Invoice confirmed and posted")


@invoices_bp.route("/<int:invoice_id>/cancel", methods=["POST"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def cancel_invoice_route(invoice_id: int):
    invoice = Invoice.query.get_or_404(invoice_id)
    invoice, err = cancel_invoice(invoice, g.current_user)
    if err:
        return err
    return api_response(data=invoice.to_dict(), message="Invoice cancelled")


@invoices_bp.route("/<int:invoice_id>/status", methods=["PATCH"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def update_invoice_status(invoice_id: int):
    invoice = Invoice.query.get_or_404(invoice_id)
    data = request.get_json(silent=True) or {}
    new_status = data.get("status")
    if not new_status:
        return api_error("MISSING_FIELD", "status is required", status_code=422)
    if new_status in ("posted", "issued"):
        invoice, err = confirm_invoice(invoice, g.current_user)
        if err:
            return err
        return api_response(data=invoice.to_dict(), message="Invoice posted successfully")
    elif new_status == "cancelled":
        invoice, err = cancel_invoice(invoice, g.current_user)
        if err:
            return err
        return api_response(data=invoice.to_dict(), message="Invoice cancelled")
    else:
        return api_error("INVALID_STATUS", f"Unsupported status transition to '{new_status}'", status_code=422)



@invoices_bp.route("/from-subscription/<int:subscription_id>", methods=["POST"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def generate_from_subscription(subscription_id: int):
    sub = db.session.get(Subscription, subscription_id)
    if not sub:
        return api_error(code="NOT_FOUND", message="Subscription not found", status_code=404)

    if sub.status != "active":
        return api_error(
            code="INELIGIBLE_SUBSCRIPTION",
            message=f"Only active subscriptions can generate invoices. Current status: '{sub.status}'",
            status_code=400
        )

    customer = sub.customer
    inv_date = date.today()
    due_date = inv_date + timedelta(days=customer.payment_terms_days or 30)

    lines = []
    if sub.lines and len(sub.lines) > 0:
        for sl in sub.lines:
            lines.append({
                "product_id": sl.product_id,
                "description": sl.description or f"{sub.plan.name} Item",
                "quantity": sl.quantity,
                "unit_price": sl.unit_price,
                "discount_percent": sl.discount_percent
            })
    else:
        lines.append({
            "product_id": None,
            "description": f"{sub.plan.name} Recurring Service",
            "quantity": 1,
            "unit_price": float(sub.recurring_amount or sub.plan.base_price),
            "discount_percent": 0
        })

    try:
        from backend.services.invoice_service import compute_invoice_totals
        computed = compute_invoice_totals(lines)
        invoice = BillingService.create_invoice(
            customer_id=sub.customer_id,
            invoice_date=inv_date,
            due_date=due_date,
            lines=lines,
            subscription_id=sub.id,
            quotation_id=sub.quotation_id,
            tax_amount=computed["tax_amount"],
            status="posted",
            currency=sub.currency or "USD",
            payment_terms=f"Net {customer.payment_terms_days or 30}",
            notes=f"Generated from subscription {sub.subscription_number}",
            user_id=g.current_user.id
        )
        db.session.commit()
        return api_response(data=invoice.to_dict(), message="Invoice generated from subscription", status_code=201)
    except Exception as e:
        db.session.rollback()
        return api_error(code="GENERATION_FAILED", message=str(e), status_code=500)


@invoices_bp.route("/recurring-billing/run", methods=["POST"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def run_recurring_billing():
    data = request.get_json(silent=True) or {}
    target_date_str = data.get("target_date")
    target_date = date.fromisoformat(target_date_str) if target_date_str else date.today()
    dry_run = bool(data.get("dry_run", False))

    results = BillingService.generate_recurring_invoices(
        target_date=target_date,
        dry_run=dry_run,
        user_id=g.current_user.id
    )
    return api_response(data=results, message="Recurring billing job completed successfully")


@invoices_bp.route("/recurring-billing/preview", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF)
def preview_recurring_billing():
    target_date_str = request.args.get("target_date")
    target_date = date.fromisoformat(target_date_str) if target_date_str else date.today()

    results = BillingService.generate_recurring_invoices(
        target_date=target_date,
        dry_run=True,
        user_id=g.current_user.id
    )
    return api_response(data=results, message="Recurring billing preview generated")


@invoices_bp.route("/receivables/summary", methods=["GET"])
@role_required(ROLE_ADMIN, ROLE_STAFF, ROLE_CUSTOMER)
def get_receivables_summary():
    customer_id = _get_customer_id_for_current_user()
    summary = AnalyticsService.get_financial_summary(customer_id=customer_id)
    aging = AnalyticsService.get_aging_report(customer_id=customer_id)
    return api_response(
        data={"summary": summary, "aging": aging},
        message="Receivables summary loaded successfully"
    )


@invoices_bp.route("/mark-overdue", methods=["POST"])
@role_required(ROLE_ADMIN)
def mark_overdue_route():
    if mark_overdue_invoices:
        count = mark_overdue_invoices()
    else:
        today = date.today()
        overdue_invs = Invoice.query.filter(
            Invoice.status.in_(["posted", "partial"]),
            Invoice.due_date < today,
            Invoice.balance_due > 0
        ).all()
        for inv in overdue_invs:
            inv.status = "overdue"
        db.session.commit()
        count = len(overdue_invs)
    return api_response(data={"marked_overdue": count}, message=f"{count} invoices marked overdue")
