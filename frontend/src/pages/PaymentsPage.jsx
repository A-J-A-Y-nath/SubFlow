import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  CreditCard,
  Plus,
  Search,
  RefreshCw,
  Layers,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Trash2,
  Wand2,
  X,
  Clock,
  AlertTriangle
} from "lucide-react";
import subflowService from "../services/subflowService";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "../components/ui/Table";
import Badge from "../components/ui/Badge";
import Button from "../components/ui/Button";
import Input from "../components/ui/Input";
import Modal from "../components/ui/Modal";
import EmptyState from "../components/common/EmptyState";
import LoadingSpinner from "../components/common/LoadingSpinner";
import Alert from "../components/common/Alert";
import { formatCurrency, formatDate } from "../lib/utils";
import { useAuth } from "../hooks/useAuth";

const INITIAL_RECORD_FORM = () => ({
  customer_id: "",
  amount: "",
  currency: "USD",
  payment_method: "credit_card",
  status: "completed",
  transaction_reference: "",
  invoice_id: "",
  notes: "",
  payment_date: new Date().toISOString().split("T")[0]
});

function formatCustomerOption(c) {
  const label = c.company_name || c.contact_name || c.email || `Customer #${c.id}`;
  const detail =
    c.company_name && c.contact_name
      ? ` (${c.contact_name})`
      : c.email && c.email !== label
      ? ` (${c.email})`
      : "";
  return `${label}${detail}`;
}

export function PaymentsPage() {
  const { user, isCustomer } = useAuth();
  const isStaffOrAdmin = user?.role === "admin" || user?.role === "staff";

  // Data state
  const [payments, setPayments] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [summaryStats, setSummaryStats] = useState({
    total_collected: 0,
    completed_count: 0,
    pending_count: 0,
    pending_amount: 0,
    unallocated_total: 0,
    avg_receipt_size: 0
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  // Filters & Pagination
  const [statusFilter, setStatusFilter] = useState("all");
  const [methodFilter, setMethodFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);

  // Record Payment Modal
  const [isRecordOpen, setIsRecordOpen] = useState(false);
  const [customers, setCustomers] = useState([]);
  const [customerInvoices, setCustomerInvoices] = useState([]);
  const [recordForm, setRecordForm] = useState(INITIAL_RECORD_FORM);
  const [recordError, setRecordError] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Detail & Allocation Modal
  const [selectedPayment, setSelectedPayment] = useState(null);
  const [unpaidInvoices, setUnpaidInvoices] = useState([]);
  const [allocationInputs, setAllocationInputs] = useState({});
  const [isAllocating, setIsAllocating] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [confirmRefund, setConfirmRefund] = useState(false);
  const [refundReason, setRefundReason] = useState("");
  const [detailError, setDetailError] = useState(null);
  const [detailSuccess, setDetailSuccess] = useState(null);

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Reset page when filters change
  useEffect(() => {
    setPage(1);
  }, [statusFilter, methodFilter, debouncedSearch]);

  const fetchSummary = useCallback(async () => {
    try {
      const res = await subflowService.getPaymentsSummary();
      if (res.success && res.data) {
        setSummaryStats(res.data);
      }
    } catch {
      // Non-blocking fallback
    }
  }, []);

  const fetchPayments = useCallback(async () => {
    try {
      setError(null);
      const params = { page, per_page: 15 };
      if (statusFilter !== "all") params.status = statusFilter;
      if (methodFilter !== "all") params.payment_method = methodFilter;
      if (debouncedSearch) params.search = debouncedSearch;

      const res = await subflowService.getPayments(params);
      if (res.success) {
        setPayments(res.data?.items || []);
        setPagination(res.data?.pagination || null);
      }
    } catch (err) {
      setError(err.message || "Failed to load payment transactions.");
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [page, statusFilter, methodFilter, debouncedSearch]);

  useEffect(() => {
    fetchPayments();
  }, [fetchPayments]);

  useEffect(() => {
    fetchSummary();
  }, [fetchSummary]);

  const refreshAll = () => {
    setIsRefreshing(true);
    fetchPayments();
    fetchSummary();
  };

  // Load payable invoices (posted, partial, overdue with balance_due > 0) for customer
  const loadPayableInvoicesForCustomer = async (customerId) => {
    if (!customerId) return [];
    const res = await subflowService.getInvoices({
      customer_id: customerId,
      payable: "true",
      per_page: 100
    });
    if (res.success) {
      const items = res.data?.items || [];
      // Sort overdue / oldest due_date first
      return items
        .filter((i) => parseFloat(i.balance_due) > 0)
        .sort((a, b) => new Date(a.due_date || 0) - new Date(b.due_date || 0));
    }
    return [];
  };

  // Open record modal
  const openRecordModal = async () => {
    setRecordError(null);
    setRecordForm(INITIAL_RECORD_FORM());
    setCustomerInvoices([]);
    setIsRecordOpen(true);
    try {
      const custRes = await subflowService.getInvoicingCustomers();
      if (custRes.success) {
        const custList = custRes.data || [];
        setCustomers(custList);
        if (custList.length > 0) {
          await handleCustomerChange(String(custList[0].id), custList);
        }
      }
    } catch (e) {
      setRecordError(e.message || "Failed to load customers.");
    }
  };

  const handleCustomerChange = async (customerId, custListOverride = null) => {
    const list = custListOverride || customers;
    const cust = list.find((c) => String(c.id) === String(customerId));
    setRecordForm((prev) => ({
      ...prev,
      customer_id: customerId,
      invoice_id: "",
      amount: "",
      currency: cust?.currency || prev.currency || "USD"
    }));
    if (!customerId) {
      setCustomerInvoices([]);
      return;
    }
    try {
      const openInvoices = await loadPayableInvoicesForCustomer(customerId);
      setCustomerInvoices(openInvoices);
    } catch {
      setCustomerInvoices([]);
    }
  };

  const handleInvoiceSelectInRecord = (invoiceId) => {
    const inv = customerInvoices.find((i) => String(i.id) === String(invoiceId));
    setRecordForm((prev) => ({
      ...prev,
      invoice_id: invoiceId,
      amount: inv ? String(inv.balance_due) : prev.amount,
      currency: inv?.currency || prev.currency
    }));
  };

  // Submit payment record
  const handleRecordSubmit = async (e) => {
    e.preventDefault();
    setRecordError(null);
    if (!recordForm.customer_id || !recordForm.amount || parseFloat(recordForm.amount) <= 0) {
      setRecordError("Please select a customer and enter a valid payment amount greater than zero.");
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        customer_id: parseInt(recordForm.customer_id, 10),
        amount: parseFloat(recordForm.amount),
        currency: recordForm.currency,
        payment_method: recordForm.payment_method,
        status: recordForm.status,
        transaction_reference: recordForm.transaction_reference.trim() || null,
        invoice_id: recordForm.invoice_id ? parseInt(recordForm.invoice_id, 10) : null,
        notes: recordForm.notes.trim() || null,
        payment_date: recordForm.payment_date
      };

      const res = await subflowService.recordPayment(payload);
      if (res.success) {
        setSuccessMsg(`Payment ${res.data?.payment_number} recorded successfully!`);
        setIsRecordOpen(false);
        setRecordForm(INITIAL_RECORD_FORM());
        fetchPayments();
        fetchSummary();
      }
    } catch (err) {
      setRecordError(err.message || "Failed to record payment transaction.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // View payment & load allocation data
  const handleViewPayment = async (paymentId, preserveAlerts = false) => {
    if (!preserveAlerts) {
      setDetailError(null);
      setDetailSuccess(null);
    }
    setConfirmRefund(false);
    setRefundReason("");
    try {
      const res = await subflowService.getPayment(paymentId);
      if (res.success) {
        setSelectedPayment(res.data);
        setAllocationInputs({});

        if (isStaffOrAdmin && res.data.status === "completed" && res.data.unallocated_amount > 0) {
          const openInvoices = await loadPayableInvoicesForCustomer(res.data.customer_id);
          setUnpaidInvoices(openInvoices);
        } else {
          setUnpaidInvoices([]);
        }
      }
    } catch (err) {
      setError(err.message || "Failed to load payment transaction details.");
    }
  };

  // Live allocation sums inside detail modal
  const allocationPreview = useMemo(() => {
    if (!selectedPayment) return { totalAllocating: 0, remaining: 0 };
    const totalAllocating = Object.values(allocationInputs).reduce((sum, v) => {
      const n = parseFloat(v);
      return sum + (Number.isFinite(n) && n > 0 ? n : 0);
    }, 0);
    const available = parseFloat(selectedPayment.unallocated_amount || 0);
    return {
      totalAllocating: Math.round(totalAllocating * 100) / 100,
      remaining: Math.round((available - totalAllocating) * 100) / 100
    };
  }, [allocationInputs, selectedPayment]);

  const handleSetMaxForInvoice = (inv) => {
    if (!selectedPayment) return;
    const otherAllocated = Object.entries(allocationInputs).reduce((sum, [id, val]) => {
      if (String(id) === String(inv.id)) return sum;
      const n = parseFloat(val);
      return sum + (Number.isFinite(n) && n > 0 ? n : 0);
    }, 0);
    const availableLeft = Math.max(0, parseFloat(selectedPayment.unallocated_amount || 0) - otherAllocated);
    const canAlloc = Math.round(Math.min(parseFloat(inv.balance_due), availableLeft) * 100) / 100;
    setAllocationInputs((prev) => ({ ...prev, [inv.id]: canAlloc > 0 ? String(canAlloc) : "" }));
  };

  const handleAutoDistribute = () => {
    if (!selectedPayment || unpaidInvoices.length === 0) return;
    let remaining = parseFloat(selectedPayment.unallocated_amount || 0);
    const nextInputs = {};
    for (const inv of unpaidInvoices) {
      if (remaining <= 0) break;
      const due = parseFloat(inv.balance_due || 0);
      if (due <= 0) continue;
      const alloc = Math.round(Math.min(due, remaining) * 100) / 100;
      if (alloc > 0) {
        nextInputs[inv.id] = String(alloc);
        remaining = Math.round((remaining - alloc) * 100) / 100;
      }
    }
    setAllocationInputs(nextInputs);
  };

  // Submit allocations
  const handleAllocateSubmit = async () => {
    setDetailError(null);
    setDetailSuccess(null);
    const allocationsToSubmit = Object.entries(allocationInputs)
      .map(([invId, amt]) => ({ invoice_id: parseInt(invId, 10), amount: parseFloat(amt) }))
      .filter((a) => Number.isFinite(a.amount) && a.amount > 0);

    if (allocationsToSubmit.length === 0) {
      setDetailError("Please specify an amount greater than zero for at least one invoice.");
      return;
    }

    if (allocationPreview.remaining < -0.001) {
      setDetailError("Total allocated amount exceeds the payment's available unallocated balance.");
      return;
    }

    setIsAllocating(true);
    try {
      const res = await subflowService.allocatePayment(selectedPayment.id, allocationsToSubmit);
      if (res.success) {
        setDetailSuccess("Payment allocated and invoice balances updated!");
        await handleViewPayment(selectedPayment.id, true);
        fetchPayments();
        fetchSummary();
      }
    } catch (err) {
      setDetailError(err.message || "Allocation failed.");
    } finally {
      setIsAllocating(false);
    }
  };

  const handleRemoveAllocation = async (allocId) => {
    if (!selectedPayment) return;
    setDetailError(null);
    setDetailSuccess(null);
    setIsAllocating(true);
    try {
      const res = await subflowService.removePaymentAllocation(selectedPayment.id, allocId);
      if (res.success) {
        setDetailSuccess("Allocation removed and invoice balance recalculated.");
        await handleViewPayment(selectedPayment.id, true);
        fetchPayments();
        fetchSummary();
      }
    } catch (err) {
      setDetailError(err.message || "Failed to remove allocation.");
    } finally {
      setIsAllocating(false);
    }
  };

  const handleStatusTransition = async (newStatus, reason = null) => {
    if (!selectedPayment) return;
    setDetailError(null);
    setDetailSuccess(null);
    setIsUpdatingStatus(true);
    try {
      const res = await subflowService.updatePaymentStatus(selectedPayment.id, newStatus, reason);
      if (res.success) {
        const msg =
          newStatus === "refunded"
            ? "Payment refunded and all linked invoice balances restored."
            : `Payment marked as ${newStatus}.`;
        setDetailSuccess(msg);
        setConfirmRefund(false);
        setRefundReason("");
        await handleViewPayment(selectedPayment.id, true);
        fetchPayments();
        fetchSummary();
      }
    } catch (err) {
      setDetailError(err.message || "Failed to update payment status.");
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const renderAllocationBadge = (pay) => {
    if (pay.status === "pending") {
      return <span className="text-[11px] text-amber-400">Awaiting clearance</span>;
    }
    if (pay.status === "failed" || pay.status === "refunded") {
      return <span className="text-[11px] text-slate-500">—</span>;
    }
    const unalloc = parseFloat(pay.unallocated_amount || 0);
    const alloc = parseFloat(pay.allocated_amount || 0);
    if (unalloc <= 0.005) {
      return <span className="text-[11px] text-emerald-400 font-medium">Fully Settled</span>;
    }
    if (alloc > 0) {
      return (
        <span className="text-[11px] text-amber-300 font-medium">
          {formatCurrency(unalloc, pay.currency)} unallocated
        </span>
      );
    }
    return <span className="text-[11px] text-amber-400 font-medium">Unallocated</span>;
  };

  return (
    <div className="space-y-6">
      {/* Top Summary KPI Strip (Server-accurate across all pages) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800">
          <span className="text-[11px] font-medium text-slate-400 uppercase tracking-wider">
            {isCustomer ? "My Total Paid" : "Total Collected Receipts"}
          </span>
          <p className="text-xl font-bold text-emerald-400 mt-1">
            {formatCurrency(summaryStats.total_collected)}
          </p>
          <span className="text-[10px] text-slate-500">
            From {summaryStats.completed_count} completed {summaryStats.completed_count === 1 ? "receipt" : "receipts"}
          </span>
        </div>

        <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800">
          <span className="text-[11px] font-medium text-slate-400 uppercase tracking-wider">
            {isCustomer ? "Settled Payments" : "Unallocated Credit"}
          </span>
          <p className="text-xl font-bold text-white mt-1">
            {isCustomer ? summaryStats.completed_count : formatCurrency(summaryStats.unallocated_total)}
          </p>
          <span className="text-[10px] text-slate-500">
            {isCustomer ? "Confirmed transactions" : "Completed funds ready to apply"}
          </span>
        </div>

        <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800">
          <span className="text-[11px] font-medium text-slate-400 uppercase tracking-wider">
            {isCustomer ? "Pending Settlements" : "Pending Clearance"}
          </span>
          <p className="text-xl font-bold text-amber-400 mt-1">
            {summaryStats.pending_count}
          </p>
          <span className="text-[10px] text-slate-500">
            {summaryStats.pending_amount > 0
              ? `${formatCurrency(summaryStats.pending_amount)} awaiting settlement`
              : "No pending transactions"}
          </span>
        </div>

        <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800">
          <span className="text-[11px] font-medium text-slate-400 uppercase tracking-wider">
            {isCustomer ? "Avg Payment Size" : "Avg Receipt Size"}
          </span>
          <p className="text-xl font-bold text-brand-400 mt-1">
            {formatCurrency(summaryStats.avg_receipt_size)}
          </p>
          <span className="text-[10px] text-slate-500">Average completed transaction</span>
        </div>
      </div>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-white">
            {isCustomer ? "My Payment Receipts" : "Payment Transactions & Reconciliation"}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {isCustomer
              ? "Review settled payments, transaction receipts, and invoice balance allocations"
              : "Record receipts, settle pending transfers, allocate across invoices, and process refunds"}
          </p>
        </div>

        {isStaffOrAdmin && (
          <Button variant="primary" size="sm" onClick={openRecordModal}>
            <Plus className="w-4 h-4 mr-1.5" />
            Record Payment
          </Button>
        )}
      </div>

      {/* Notifications */}
      {error && <Alert type="error" message={error} onClose={() => setError(null)} />}
      {successMsg && <Alert type="success" message={successMsg} onClose={() => setSuccessMsg(null)} />}

      {/* Filters and Search Bar */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 p-3 rounded-xl bg-slate-900/80 border border-slate-800">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            placeholder="Search payment #, ref, or customer..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-8 py-1.5 text-xs bg-slate-950 border border-slate-800 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-brand-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
              title="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 overflow-x-auto pb-1 md:pb-0">
          {/* Method Filter */}
          <select
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value)}
            className="px-2.5 py-1 rounded-lg text-xs bg-slate-950 border border-slate-800 text-slate-300 focus:outline-none focus:border-brand-500"
          >
            <option value="all">All Methods</option>
            <option value="credit_card">Credit Card</option>
            <option value="bank_transfer">Bank Transfer</option>
            <option value="stripe">Stripe Gateway</option>
            <option value="cash">Cash / Cheque</option>
            <option value="other">Other</option>
          </select>

          {/* Status Pills */}
          <div className="flex items-center gap-1">
            {["all", "completed", "pending", "failed", "refunded"].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1 rounded-lg text-xs font-medium capitalize whitespace-nowrap transition-all ${
                  statusFilter === st
                    ? "bg-brand-600 text-white shadow"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          <Button
            variant="ghost"
            size="sm"
            onClick={refreshAll}
            className="p-1.5"
            title="Refresh List"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-slate-400 ${isRefreshing ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      {/* Main Table */}
      {isLoading ? (
        <LoadingSpinner message="Loading payment transactions..." />
      ) : payments.length === 0 ? (
        <EmptyState
          title="No Payment Transactions Found"
          description={
            statusFilter !== "all" || methodFilter !== "all" || debouncedSearch
              ? "No payments match your current filter criteria."
              : isCustomer
              ? "No payment transactions have been recorded on your account yet. Open an invoice to make a payment."
              : "Customer payment transactions processed via credit card, bank transfer, or cash will be recorded here."
          }
          icon={CreditCard}
          actionText={isStaffOrAdmin ? "Record New Payment" : undefined}
          onAction={isStaffOrAdmin ? openRecordModal : undefined}
        />
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Payment #</TableHead>
                {isStaffOrAdmin && <TableHead>Customer</TableHead>}
                <TableHead>Target Invoice</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Transaction Ref</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Allocation</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Date</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payments.map((pay) => (
                <TableRow
                  key={pay.id}
                  onClick={() => handleViewPayment(pay.id)}
                  className="cursor-pointer hover:bg-slate-800/40 transition"
                >
                  <TableCell className="font-mono text-xs font-semibold text-brand-400">
                    {pay.payment_number}
                  </TableCell>
                  {isStaffOrAdmin && (
                    <TableCell className="font-medium text-white">{pay.customer_name || "Client"}</TableCell>
                  )}
                  <TableCell className="font-mono text-xs text-slate-400">
                    {pay.invoice_number || (pay.allocations_count > 0 ? `${pay.allocations_count} invoice(s)` : "Unlinked")}
                  </TableCell>
                  <TableCell className="text-xs capitalize text-slate-300">
                    {pay.payment_method?.replace("_", " ") || "Card"}
                  </TableCell>
                  <TableCell className="font-mono text-xs text-slate-500">
                    {pay.transaction_reference || "—"}
                  </TableCell>
                  <TableCell className="font-semibold text-emerald-400">
                    {formatCurrency(pay.amount, pay.currency)}
                  </TableCell>
                  <TableCell>{renderAllocationBadge(pay)}</TableCell>
                  <TableCell>
                    <Badge status={pay.status}>{pay.status}</Badge>
                  </TableCell>
                  <TableCell className="text-xs text-slate-400">{formatDate(pay.payment_date)}</TableCell>
                  <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleViewPayment(pay.id)}
                      className="text-xs py-1 px-2.5 h-auto text-slate-300 hover:text-white"
                    >
                      {isStaffOrAdmin ? "View & Reconcile" : "View Receipt"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          {pagination && pagination.total_pages > 1 && (
            <div className="flex items-center justify-between text-xs text-slate-400 pt-2">
              <span>
                Page {pagination.page} of {pagination.total_pages} — {pagination.total_items} total
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => setPage((p) => p - 1)}
                  disabled={!pagination.has_prev}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 disabled:opacity-40 hover:border-slate-500 transition"
                >
                  Previous
                </button>
                <button
                  onClick={() => setPage((p) => p + 1)}
                  disabled={!pagination.has_next}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 disabled:opacity-40 hover:border-slate-500 transition"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Record Payment Modal */}
      {isRecordOpen && (
        <Modal
          isOpen={isRecordOpen}
          onClose={() => setIsRecordOpen(false)}
          title="Record Payment Receipt"
          description="Log a customer payment and optionally settle an outstanding or overdue invoice."
          maxWidth="max-w-xl"
        >
          <form onSubmit={handleRecordSubmit} className="space-y-4">
            {recordError && (
              <Alert type="error" message={recordError} onClose={() => setRecordError(null)} />
            )}

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Paying Customer <span className="text-rose-400">*</span>
              </label>
              <select
                value={recordForm.customer_id}
                onChange={(e) => handleCustomerChange(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-brand-500"
                required
              >
                <option value="">Select customer...</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {formatCustomerOption(c)}
                  </option>
                ))}
              </select>
            </div>

            {/* Target Invoice */}
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Target Invoice (Posted / Partial / Overdue)
              </label>
              <select
                value={recordForm.invoice_id}
                onChange={(e) => handleInvoiceSelectInRecord(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-brand-500"
                disabled={!recordForm.customer_id}
              >
                <option value="">Leave Unallocated (Apply Across Invoices Later)</option>
                {customerInvoices.map((inv) => (
                  <option key={inv.id} value={inv.id}>
                    {inv.invoice_number} [{inv.status.toUpperCase()}] — Due:{" "}
                    {formatCurrency(inv.balance_due, inv.currency)} (Total:{" "}
                    {formatCurrency(inv.total_amount, inv.currency)})
                  </option>
                ))}
              </select>
              <span className="text-[10px] text-slate-500 mt-1 block">
                {customerInvoices.length === 0 && recordForm.customer_id
                  ? "No unpaid posted/overdue invoices for this customer — payment will be saved as unallocated credit."
                  : "Selecting an invoice auto-fills its remaining balance due."}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Payment Amount ({recordForm.currency}) <span className="text-rose-400">*</span>
                </label>
                <Input
                  type="number"
                  placeholder="0.00"
                  step="0.01"
                  min="0.01"
                  value={recordForm.amount}
                  onChange={(e) => setRecordForm({ ...recordForm, amount: e.target.value })}
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">Payment Method</label>
                <select
                  value={recordForm.payment_method}
                  onChange={(e) => setRecordForm({ ...recordForm, payment_method: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-brand-500"
                >
                  <option value="credit_card">Credit Card</option>
                  <option value="bank_transfer">Bank Transfer / ACH</option>
                  <option value="stripe">Stripe Online</option>
                  <option value="cash">Cash / Cheque</option>
                  <option value="other">Other</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">Status</label>
                <select
                  value={recordForm.status}
                  onChange={(e) => setRecordForm({ ...recordForm, status: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-brand-500"
                >
                  <option value="completed">Completed (Settled)</option>
                  <option value="pending">Pending Clearance</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">Payment Date</label>
                <Input
                  type="date"
                  value={recordForm.payment_date}
                  onChange={(e) => setRecordForm({ ...recordForm, payment_date: e.target.value })}
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">Transaction Ref</label>
                <Input
                  placeholder="e.g. ch_3M5qJ..."
                  value={recordForm.transaction_reference}
                  onChange={(e) => setRecordForm({ ...recordForm, transaction_reference: e.target.value })}
                />
              </div>
            </div>

            {recordForm.status === "pending" && (
              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-center gap-2">
                <Clock className="w-4 h-4 shrink-0 text-amber-400" />
                Pending payments are logged without updating invoice balances until confirmed as Completed.
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Notes</label>
              <textarea
                rows={2}
                value={recordForm.notes}
                onChange={(e) => setRecordForm({ ...recordForm, notes: e.target.value })}
                placeholder="Optional payment or reconciliation memo..."
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-brand-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-800">
              <Button type="button" variant="ghost" onClick={() => setIsRecordOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={isSubmitting}>
                {isSubmitting ? "Recording..." : "Record Payment"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Payment Detail & Reconciliation Modal */}
      {selectedPayment && (
        <Modal
          isOpen={Boolean(selectedPayment)}
          onClose={() => setSelectedPayment(null)}
          title={`Payment Receipt — ${selectedPayment.payment_number}`}
          description={`${selectedPayment.customer_name || "Customer"} • ${selectedPayment.payment_method?.replace("_", " ").toUpperCase()} • ${formatDate(selectedPayment.payment_date)}`}
          maxWidth="max-w-3xl"
        >
          <div className="space-y-5">
            {detailError && (
              <Alert type="error" message={detailError} onClose={() => setDetailError(null)} />
            )}
            {detailSuccess && (
              <Alert type="success" message={detailSuccess} onClose={() => setDetailSuccess(null)} />
            )}

            {/* Payment Summary Header */}
            <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <span className="text-slate-500 uppercase font-medium block">Status</span>
                <div className="mt-1">
                  <Badge status={selectedPayment.status}>{selectedPayment.status}</Badge>
                </div>
              </div>
              <div>
                <span className="text-slate-500 uppercase font-medium">Collected Amount</span>
                <p className="text-base font-bold text-emerald-400 mt-0.5">
                  {formatCurrency(selectedPayment.amount, selectedPayment.currency)}
                </p>
              </div>
              <div>
                <span className="text-slate-500 uppercase font-medium">Allocated Funds</span>
                <p className="text-base font-semibold text-white mt-0.5">
                  {formatCurrency(selectedPayment.allocated_amount || 0, selectedPayment.currency)}
                </p>
              </div>
              <div>
                <span className="text-slate-500 uppercase font-medium">Unallocated Balance</span>
                <p className="text-base font-bold text-amber-400 mt-0.5">
                  {formatCurrency(selectedPayment.unallocated_amount || 0, selectedPayment.currency)}
                </p>
              </div>
            </div>

            {/* Metadata & Notes */}
            {(selectedPayment.transaction_reference || selectedPayment.notes) && (
              <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-800 text-xs space-y-1">
                {selectedPayment.transaction_reference && (
                  <p className="text-slate-400">
                    <strong className="text-slate-300">Transaction Ref:</strong>{" "}
                    <span className="font-mono text-slate-200">{selectedPayment.transaction_reference}</span>
                  </p>
                )}
                {selectedPayment.notes && (
                  <p className="text-slate-400 whitespace-pre-line">
                    <strong className="text-slate-300">Notes:</strong> {selectedPayment.notes}
                  </p>
                )}
              </div>
            )}

            {/* Staff/Admin Lifecycle Controls */}
            {isStaffOrAdmin && (selectedPayment.status === "pending" || selectedPayment.status === "failed" || selectedPayment.status === "completed") && (
              <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-300">Payment Lifecycle Actions</span>
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedPayment.status === "pending" && (
                      <>
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => handleStatusTransition("completed")}
                          isLoading={isUpdatingStatus}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                          Confirm Settlement
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => handleStatusTransition("failed", "Marked failed by staff")}
                          isLoading={isUpdatingStatus}
                        >
                          <XCircle className="w-3.5 h-3.5 mr-1.5" />
                          Mark Failed
                        </Button>
                      </>
                    )}
                    {selectedPayment.status === "failed" && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleStatusTransition("pending", "Reopened for retry")}
                        isLoading={isUpdatingStatus}
                      >
                        <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                        Retry as Pending
                      </Button>
                    )}
                    {selectedPayment.status === "completed" && !confirmRefund && (
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => setConfirmRefund(true)}
                        disabled={isUpdatingStatus}
                      >
                        <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                        Refund Payment
                      </Button>
                    )}
                  </div>
                </div>

                {confirmRefund && (
                  <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 space-y-2.5">
                    <div className="flex items-start gap-2 text-xs text-rose-200">
                      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <span>
                        Refunding this payment will reverse all {selectedPayment.allocations?.length || 0} invoice allocation(s) and reopen affected invoice balances.
                      </span>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <Input
                        placeholder="Refund reason (optional)..."
                        value={refundReason}
                        onChange={(e) => setRefundReason(e.target.value)}
                        className="flex-1 text-xs"
                      />
                      <div className="flex gap-2">
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => handleStatusTransition("refunded", refundReason || "Refunded")}
                          isLoading={isUpdatingStatus}
                        >
                          Confirm Refund
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmRefund(false)}
                          disabled={isUpdatingStatus}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Existing Allocations List */}
            <div>
              <h4 className="text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">
                Settled Invoices ({selectedPayment.allocations?.length || 0})
              </h4>
              {selectedPayment.allocations && selectedPayment.allocations.length > 0 ? (
                <div className="rounded-xl border border-slate-800 overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-900 border-b border-slate-800 text-slate-400 uppercase font-medium">
                      <tr>
                        <th className="py-2.5 px-3">Invoice #</th>
                        <th className="py-2.5 px-3">Invoice Status</th>
                        <th className="py-2.5 px-3">Invoice Total</th>
                        <th className="py-2.5 px-3 text-right">Amount Allocated</th>
                        <th className="py-2.5 px-3">Allocation Date</th>
                        {isStaffOrAdmin && <th className="py-2.5 px-3 text-right">Action</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800 bg-slate-950">
                      {selectedPayment.allocations.map((alloc) => (
                        <tr key={alloc.id}>
                          <td className="py-2.5 px-3 font-mono font-semibold text-brand-400">
                            {alloc.invoice_number || `Invoice #${alloc.invoice_id}`}
                          </td>
                          <td className="py-2.5 px-3">
                            {alloc.invoice_status ? (
                              <Badge status={alloc.invoice_status}>{alloc.invoice_status}</Badge>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-300">
                            {formatCurrency(alloc.invoice_total, alloc.currency || selectedPayment.currency)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-emerald-400">
                            +{formatCurrency(alloc.amount_allocated, alloc.currency || selectedPayment.currency)}
                          </td>
                          <td className="py-2.5 px-3 text-slate-400">{formatDate(alloc.created_at)}</td>
                          {isStaffOrAdmin && (
                            <td className="py-2.5 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleRemoveAllocation(alloc.id)}
                                disabled={isAllocating}
                                className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition"
                                title="Unallocate from this invoice"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-xs text-slate-500 italic p-3 rounded-lg bg-slate-900/50 border border-slate-800">
                  {selectedPayment.status === "refunded"
                    ? "Allocations were reversed when this payment was refunded."
                    : "This payment has not yet been allocated to any invoice."}
                </p>
              )}
            </div>

            {/* Allocate Unallocated Balance Section (Staff/Admin) */}
            {isStaffOrAdmin && selectedPayment.status === "completed" && selectedPayment.unallocated_amount > 0 && (
              <div className="p-4 rounded-xl bg-slate-900/80 border border-brand-500/30 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h5 className="text-xs font-bold text-white flex items-center gap-1.5">
                      <Layers className="w-4 h-4 text-brand-400" />
                      Allocate Remaining Balance ({formatCurrency(selectedPayment.unallocated_amount, selectedPayment.currency)})
                    </h5>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Distribute available funds against this customer's posted, partial, or overdue invoices.
                    </p>
                  </div>
                  {unpaidInvoices.length > 0 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleAutoDistribute}
                      className="text-[11px] h-7"
                    >
                      <Wand2 className="w-3 h-3 mr-1" />
                      Auto-Distribute (Oldest First)
                    </Button>
                  )}
                </div>

                {unpaidInvoices.length > 0 ? (
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {unpaidInvoices.map((inv) => (
                      <div
                        key={inv.id}
                        className="flex flex-wrap items-center justify-between gap-3 p-2.5 rounded-lg bg-slate-950 border border-slate-800"
                      >
                        <div className="text-xs flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-brand-400">{inv.invoice_number}</span>
                          <Badge status={inv.status}>{inv.status}</Badge>
                          <span className="text-slate-400">Due: {formatDate(inv.due_date)}</span>
                          <span className="text-amber-400 font-semibold">
                            Balance: {formatCurrency(inv.balance_due, inv.currency)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            type="number"
                            placeholder="0.00"
                            min="0.01"
                            max={inv.balance_due}
                            step="0.01"
                            value={allocationInputs[inv.id] || ""}
                            onChange={(e) =>
                              setAllocationInputs({ ...allocationInputs, [inv.id]: e.target.value })
                            }
                            className="w-28 text-right text-xs"
                          />
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => handleSetMaxForInvoice(inv)}
                            className="text-[10px] py-1 px-2 h-auto"
                          >
                            Max
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 italic">No open unpaid invoices found for this customer.</p>
                )}

                {unpaidInvoices.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-xs">
                    <div className="flex items-center gap-4">
                      <span className="text-slate-400">
                        Allocating:{" "}
                        <strong className="text-white">
                          {formatCurrency(allocationPreview.totalAllocating, selectedPayment.currency)}
                        </strong>
                      </span>
                      <span className={allocationPreview.remaining < 0 ? "text-rose-400 font-semibold" : "text-slate-400"}>
                        Remaining after:{" "}
                        <strong>
                          {formatCurrency(allocationPreview.remaining, selectedPayment.currency)}
                        </strong>
                      </span>
                    </div>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handleAllocateSubmit}
                      disabled={isAllocating || allocationPreview.totalAllocating <= 0 || allocationPreview.remaining < -0.001}
                    >
                      {isAllocating ? "Allocating..." : "Apply Allocation"}
                    </Button>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-800">
              <Button variant="secondary" size="sm" onClick={() => setSelectedPayment(null)}>
                Close
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default PaymentsPage;
