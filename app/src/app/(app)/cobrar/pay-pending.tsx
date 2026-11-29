"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { payPendingAction } from "@/app/actions/sales";
import { ComboSelect } from "@/components/combo-select";
import { DateField } from "@/components/date-field";
import { FINANCED, HolderFields, type HolderValue } from "@/components/holder-fields";
import { MoneyInput } from "@/components/money-input";
import { fmt } from "@/lib/format";

/** Registra un pago de un saldo pendiente: cuánto, con qué forma de pago, en qué fecha entró y (si aplica) banco, referencia y titular de Addi. */
export function PayPending({ id, pending, methods, banks }: { id: string; pending: number; methods: string[]; banks: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(pending));
  const [method, setMethod] = useState(methods[0]);
  const [date, setDate] = useState<number | null>(null);
  const [bank, setBank] = useState("");
  const [ref, setRef] = useState("");
  const [holder, setHolder] = useState<HolderValue | null>(null);
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  if (!open) return <button className="btn sm primary" onClick={() => setOpen(true)}>Registrar pago</button>;
  const left = pending - (+amount || 0);
  const save = () => start(async () => {
    setErr("");
    const r = await payPendingAction(id, { amount, method, ...(date ? { date } : {}), bank: method === "Transferencia" ? bank : "", ref, holder: FINANCED.has(method) ? holder : null });
    if (r.ok) { setOpen(false); router.refresh(); } else setErr(r.error);
  });
  return (
    <div className="grid min-w-[270px] gap-2">
      <div className="grid grid-cols-2 gap-2">
        <div><label className="lb" htmlFor={`pp-a-${id}`}>Valor que paga</label><MoneyInput id={`pp-a-${id}`} value={amount} onChange={setAmount} /></div>
        <div><label className="lb" htmlFor={`pp-m-${id}`}>Forma de pago</label><select id={`pp-m-${id}`} value={method} onChange={(e) => setMethod(e.target.value)}>{methods.map((m) => <option key={m}>{m}</option>)}</select></div>
      </div>
      <DateField id={`pp-d-${id}`} label="Fecha en que entró el pago" value={date} maxDays={0} onChange={setDate} quick={[["Hoy", 0], ["Ayer", -1]]} clearable hint="Vacío = hoy, ahora" />
      {method === "Transferencia" && <ComboSelect ariaLabel="Banco de la transferencia" value={bank} options={banks} placeholder="¿A qué banco entró? (opcional)" onChange={setBank} />}
      <input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={80} placeholder="Referencia o nota (opcional)" aria-label="Referencia del pago" />
      {FINANCED.has(method) && <div className="grid grid-cols-3"><HolderFields value={holder} onChange={setHolder} label={method} /></div>}
      <p className="note">{left > 0 ? `Después de este pago quedan ${fmt(left)} por cobrar.` : left === 0 ? "Con este pago la venta queda saldada." : ""}</p>
      <div className="flex gap-2">
        <button className="btn sm primary" disabled={busy || !(+amount > 0) || +amount > pending} onClick={save}>{busy ? "Guardando…" : "Guardar pago"}</button>
        <button className="btn sm" onClick={() => setOpen(false)}>Cancelar</button>
      </div>
      {err && <span role="alert" className="chip bad !whitespace-normal">{err}</span>}
    </div>
  );
}
