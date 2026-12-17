"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { retryFailedMailAction, sendReceiptEmailAction } from "@/app/actions/sales";

export function MailRow({ id, email }: { id: string; email: string }) {
  const router = useRouter();
  const [to, setTo] = useState(email);
  const [msg, setMsg] = useState("");
  const [busy, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <input type="email" className="!w-48" placeholder="correo" aria-label="Correo del cliente" value={to} onChange={(e) => setTo(e.target.value)} />
      <button className="btn sm" disabled={busy || !to.trim()} onClick={() => start(async () => { const r = await sendReceiptEmailAction(id, to); if (r.ok) router.refresh(); else setMsg(r.error); })}>📧 Enviar</button>
      {msg && <span role="alert" className="note text-red-t">{msg}</span>}
    </div>
  );
}

export function RetryAll({ n }: { n: number }) {
  const router = useRouter();
  const [msg, setMsg] = useState("");
  const [busy, start] = useTransition();
  return (
    <div className="flex items-center gap-2">
      {msg && <span className="note">{msg}</span>}
      <button className="btn primary" disabled={busy} onClick={() => start(async () => { const r = await retryFailedMailAction(); setMsg(r.ok ? `Se enviaron ${r.data.ok} de ${r.data.tried}` : r.error); router.refresh(); })}>🔁 Reintentar {n} fallido(s)</button>
    </div>
  );
}
