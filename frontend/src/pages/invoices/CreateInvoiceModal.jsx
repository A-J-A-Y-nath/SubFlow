import React, { useState, useEffect } from "react";
import { Plus, Trash2, Calendar, Tag } from "lucide-react";
import Modal from "../../components/ui/Modal";
import Input from "../../components/ui/Input";
import Button from "../../components/ui/Button";
import Alert from "../../components/common/Alert";
import subflowService from "../../services/subflowService";
import { formatCurrency } from "../../lib/utils";

const TAX_RATE = 0.18;
const emptyLine = () => ({ product_id: "", description: "", quantity: 1, unit_price: "", discount_percent: 0 });

export function CreateInvoiceModal({ isOpen, onClose, onSuccess }) {
  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);
  const [subscriptions, setSubscriptions] = useState([]);
  const [form, setForm] = useState({
    customer_id: "",
    subscription_id: "",
    invoice_date: new Date().toISOString().slice(0, 10),
    due_date: "",
    payment_terms: "",
    coupon_code: "",
    notes: "",
  });
  const [couponInfo, setCouponInfo] = useState(null);
  const [couponErr, setCouponErr] = useState(null);
  const [lines, setLines] = useState([emptyLine()]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    Promise.all([
      subflowService.getCustomers({ per_page: 100 }).catch(() => ({ data: { items: [] } })),
      subflowService.getProducts({ per_page: 100 }).catch(() => ({ data: { items: [] } })),
    ]).then(([c, p]) => {
      setCustomers(Array.isArray(c?.data) ? c.data : c?.data?.items || []);
      setProducts(Array.isArray(p?.data) ? p.data : p?.data?.items || []);
    });
  }, [isOpen]);

  // Load subscriptions when customer changes
  useEffect(() => {
    if (!form.customer_id) { setSubscriptions([]); return; }
    subflowService.getSubscriptions({ customer_id: form.customer_id, per_page: 50 })
      .then((res) => {
        const items = Array.isArray(res?.data) ? res.data : res?.data?.items || [];
        setSubscriptions(items.filter((s) => s.status === "active"));
      })
      .catch(() => setSubscriptions([]));
  }, [form.customer_id]);

  const handleLineProductChange = (idx, productId) => {
    const prod = products.find((p) => String(p.id) === String(productId));
    setLines((prev) =>
      prev.map((l, i) =>
        i === idx
          ? { ...l, product_id: productId, description: prod?.name || l.description, unit_price: prod?.default_price ?? l.unit_price }
          : l
      )
    );
  };

  const updateLine = (idx, field, value) =>
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, [field]: value } : l)));
  const addLine = () => setLines((prev) => [...prev, emptyLine()]);
  const removeLine = (idx) => setLines((prev) => prev.filter((_, i) => i !== idx));

  const selectedCustomer = customers.find((c) => String(c.id) === String(form.customer_id));
  const activeCurrency = selectedCustomer?.currency || "USD";

  const totals = lines.reduce(
    (acc, l) => {
      const qty = parseFloat(l.quantity) || 0;
      const price = parseFloat(l.unit_price) || 0;
      const disc = parseFloat(l.discount_percent) || 0;
      const gross = qty * price;
      const discAmt = gross * (disc / 100);
      acc.subtotal += gross;
      acc.discount += discAmt;
      return acc;
    },
    { subtotal: 0, discount: 0 }
  );
  const couponDisc = couponInfo?.calculated_discount ? parseFloat(couponInfo.calculated_discount) : 0;
  const totalDiscount = totals.discount + couponDisc;
  const taxable = Math.max(0, totals.subtotal - totalDiscount);
  const tax = taxable * TAX_RATE;
  const total = taxable + tax;

  const handleApplyCoupon = async () => {
    if (!form.coupon_code.trim()) return;
    setCouponErr(null);
    setCouponInfo(null);
    try {
      const eligible = Math.max(0, totals.subtotal - totals.discount);
      const res = await subflowService.validateCoupon(form.coupon_code.trim(), { amount: eligible });
      if (res.success) {
        setCouponInfo(res.data);
      }
    } catch (err) {
      setCouponErr(err.message || "Coupon is invalid.");
    }
  };

  const handleCustomerSelect = (customerId) => {
    const cust = customers.find((c) => String(c.id) === String(customerId));
    let nextDue = form.due_date;
    if (cust && form.invoice_date) {
      const d = new Date(form.invoice_date);
      d.setDate(d.getDate() + (cust.payment_terms_days || 30));
      if (!isNaN(d.getTime())) {
        nextDue = d.toISOString().slice(0, 10);
      }
    }
    setForm({ ...form, customer_id: customerId, subscription_id: "", due_date: nextDue });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);
    try {
      const res = await subflowService.createInvoice({
        ...form,
        customer_id: parseInt(form.customer_id),
        subscription_id: form.subscription_id ? parseInt(form.subscription_id) : null,
        coupon_code: form.coupon_code.trim() || undefined,
        lines: lines.map((l) => ({
          product_id: l.product_id ? parseInt(l.product_id) : null,
          description: l.description,
          quantity: parseFloat(l.quantity),
          unit_price: parseFloat(l.unit_price),
          discount_percent: parseFloat(l.discount_percent) || 0,
        })),
      });
      onSuccess?.(res.data);
      onClose();
      setLines([emptyLine()]);
      setCouponInfo(null);
      setCouponErr(null);
      setForm({ customer_id: "", subscription_id: "", invoice_date: new Date().toISOString().slice(0, 10), due_date: "", payment_terms: "", coupon_code: "", notes: "" });
    } catch (err) {
      setError(err.message || "Failed to create invoice.");
    } finally {
      setIsLoading(false);
    }
  };

  const selectClass =
    "w-full rounded-lg bg-slate-900/90 border border-slate-700/80 px-3.5 py-2.5 text-sm text-slate-100 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500";

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="New Invoice"
      description="Manually issue an invoice for a customer. For recurring billing use the Billing Cycle."
      maxWidth="max-w-3xl"
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {error && <Alert type="error" message={error} onClose={() => setError(null)} />}

        {/* Customer + Subscription */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">Customer *</label>
            <select className={selectClass} value={form.customer_id}
              onChange={(e) => handleCustomerSelect(e.target.value)} required>
              <option value="">Select customer…</option>
              {customers.map((c) => {
                const label = c.company_name || c.contact_name || c.email || `Customer #${c.id}`;
                const detail = c.company_name && c.contact_name ? ` (${c.contact_name})` : (c.email && c.email !== label ? ` (${c.email})` : "");
                return (
                  <option key={c.id} value={c.id}>
                    {label}{detail}
                  </option>
                );
              })}
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">Subscription (optional)</label>
            <select className={selectClass} value={form.subscription_id}
              onChange={(e) => setForm({ ...form, subscription_id: e.target.value })}
              disabled={!form.customer_id}>
              <option value="">None (manual invoice)</option>
              {subscriptions.map((s) => (
                <option key={s.id} value={s.id}>{s.subscription_number}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Dates */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input label="Invoice Date *" type="date" icon={Calendar} value={form.invoice_date}
            onChange={(e) => setForm({ ...form, invoice_date: e.target.value })} required />
          <Input label="Due Date *" type="date" icon={Calendar} value={form.due_date}
            onChange={(e) => setForm({ ...form, due_date: e.target.value })} required />
        </div>

        {/* Line Items */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Line Items *</span>
            <button type="button" onClick={addLine}
              className="flex items-center gap-1.5 text-xs text-brand-400 hover:text-brand-300 font-medium transition">
              <Plus className="w-3.5 h-3.5" /> Add Line
            </button>
          </div>
          <div className="rounded-xl border border-slate-800 overflow-hidden">
            <div className="grid grid-cols-12 gap-2 px-3 py-2 bg-slate-800/60 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <div className="col-span-4">Product</div>
              <div className="col-span-3">Description</div>
              <div className="col-span-1 text-right">Qty</div>
              <div className="col-span-2 text-right">Unit Price</div>
              <div className="col-span-1 text-right">Disc%</div>
              <div className="col-span-1" />
            </div>
            {lines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 px-3 py-2 border-t border-slate-800 items-center">
                <div className="col-span-4">
                  <select className={`${selectClass} text-xs py-1.5`} value={line.product_id}
                    onChange={(e) => handleLineProductChange(idx, e.target.value)}>
                    <option value="">None…</option>
                    {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
                <div className="col-span-3">
                  <input className={`${selectClass} text-xs py-1.5`} placeholder="Description"
                    value={line.description} onChange={(e) => updateLine(idx, "description", e.target.value)} required />
                </div>
                <div className="col-span-1">
                  <input type="number" min="0.01" step="0.01" className={`${selectClass} text-xs py-1.5 text-right`}
                    value={line.quantity} onChange={(e) => updateLine(idx, "quantity", e.target.value)} required />
                </div>
                <div className="col-span-2">
                  <input type="number" min="0" step="0.01" className={`${selectClass} text-xs py-1.5 text-right`}
                    value={line.unit_price} onChange={(e) => updateLine(idx, "unit_price", e.target.value)} required />
                </div>
                <div className="col-span-1">
                  <input type="number" min="0" max="100" step="0.01" className={`${selectClass} text-xs py-1.5 text-right`}
                    value={line.discount_percent} onChange={(e) => updateLine(idx, "discount_percent", e.target.value)} />
                </div>
                <div className="col-span-1 flex justify-end">
                  {lines.length > 1 && (
                    <button type="button" onClick={() => removeLine(idx)}
                      className="p-1 rounded text-slate-500 hover:text-rose-400 transition">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
            {/* Totals */}
            <div className="px-3 py-3 bg-slate-800/40 border-t border-slate-700 grid grid-cols-2 gap-2 text-xs">
              {[
                ["Subtotal", formatCurrency(totals.subtotal, activeCurrency)],
                ["Discount", `−${formatCurrency(totalDiscount, activeCurrency)}`],
                ["18% GST",  formatCurrency(tax, activeCurrency)],
                ["Total",    formatCurrency(total, activeCurrency)],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between col-span-1">
                  <span className={`text-slate-400 ${label === "Total" ? "font-semibold text-white" : ""}`}>{label}:</span>
                  <span className={`font-semibold ${label === "Total" ? "text-white text-sm" : "text-slate-200"}`}>{value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Coupon Code */}
        <div className="space-y-1.5">
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
            Promo / Coupon Code (optional)
          </label>
          <div className="flex gap-2">
            <Input
              icon={Tag}
              placeholder="e.g. SAVE20"
              value={form.coupon_code}
              onChange={(e) => {
                setForm({ ...form, coupon_code: e.target.value.toUpperCase() });
                setCouponInfo(null);
                setCouponErr(null);
              }}
              className="flex-1"
            />
            <Button type="button" variant="outline" size="sm" onClick={handleApplyCoupon}>
              Validate
            </Button>
          </div>
          {couponErr && <p className="text-[11px] text-rose-400">{couponErr}</p>}
          {couponInfo && (
            <p className="text-[11px] text-emerald-400">
              Coupon {couponInfo.code} applied: −{formatCurrency(couponInfo.calculated_discount, activeCurrency)}
            </p>
          )}
        </div>

        {/* Notes */}
        <div className="space-y-1.5">
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">Notes</label>
          <textarea className={`${selectClass} h-14 resize-none text-xs`} placeholder="Payment instructions or notes…"
            value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        </div>

        <div className="flex items-center justify-end gap-3 pt-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={isLoading}>Cancel</Button>
          <Button type="submit" variant="primary" size="sm" isLoading={isLoading}>Issue Invoice</Button>
        </div>
      </form>
    </Modal>
  );
}

export default CreateInvoiceModal;
