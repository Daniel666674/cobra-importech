"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { moveItemsBranchAction } from "@/app/actions/inventory";
import { codeFor } from "@/components/scan-button";
import { ScanDialog } from "@/components/scan-dialog";

/** Un IMEI/serial o código de producto por línea (se puede escanear con el celular o la pistola, o pegar desde Excel). */
export function MoveMany({ sedes, defaultSede }: { sedes: string[]; defaultSede: string }) {
  const router = useRouter();
  const [branch, setBranch] = useState(defaultSede);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; t: string; skipped?: { ref: string; why: string }[] } | null>(null);
  const [busy, start] = useTransition();
  const [scanOpen, setScanOpen] = useState(false);
  const refs = [...new Set(text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
  return (
    <div className="card max-w-2xl space-y-3 p-4">
      <p className="note">Escribe, escanea o pega un IMEI/serial (o el código del producto, como <b>I-0123</b>) por línea. Para pasar solo una parte de un accesorio escribe <b>I-0123*5</b> (5 unidades); sin «*» pasan todas. Todos pasan a la sede que elijas y queda anotado en el historial de cada uno.</p>
      <div className="max-w-xs"><label className="lb" htmlFor="mv-sede">Pasan a la sede</label><select id="mv-sede" value={branch} onChange={(e) => setBranch(e.target.value)}>{sedes.map((b) => <option key={b}>{b}</option>)}</select></div>
      <textarea rows={10} aria-label="IMEI, seriales o códigos" placeholder={"356789123456789\n356111111111119\nP-204"} value={text} onChange={(e) => setText(e.target.value)} className="font-mono" />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn" onClick={() => setScanOpen(true)}>📷 Escanear varios con la cámara</button>
        <p className="note">{refs.length} producto{refs.length !== 1 ? "s" : ""} en la lista</p>
      </div>
      {scanOpen && (
        <ScanDialog
          multi
          onClose={() => setScanOpen(false)}
          onUse={(r) => {
            const code = codeFor(r, "serial");
            if (!code) return;
            setText((t) => (t.trim() ? t.trim() + "\n" + code : code));
          }}
        />
      )}
      {msg && <div role="status" className={`chip ${msg.ok ? "ok" : "bad"} !rounded-md !whitespace-normal`}>{msg.t}{msg.skipped?.length ? <ul className="mt-1 list-disc pl-5">{msg.skipped.map((s, i) => <li key={i}>{s.ref}: {s.why}</li>)}</ul> : null}</div>}
      <button className="btn primary" disabled={busy || !refs.length || !branch} onClick={() => start(async () => {
        const r = await moveItemsBranchAction({ branch, refs });
        if (r.ok) { setMsg({ ok: true, t: `${r.data.moved} trasladado${r.data.moved !== 1 ? "s" : ""} a ${branch}.${r.data.skipped.length ? " No se movieron:" : ""}`, skipped: r.data.skipped }); if (!r.data.skipped.length) setText(""); router.refresh(); }
        else setMsg({ ok: false, t: r.error });
      })}>Trasladar a {branch}</button>
    </div>
  );
}
