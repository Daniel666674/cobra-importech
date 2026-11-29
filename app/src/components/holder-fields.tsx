"use client";
import { useState } from "react";

export type HolderValue = { name: string; doc: string; rel: string; phone: string };
export const EMPTY_HOLDER: HolderValue = { name: "", doc: "", rel: "Familiar", phone: "" };
/** Formas de pago donde la financiación puede estar a nombre de otra persona. */
export const FINANCED = new Set(["Addi", "Vanti", "Tarjeta crédito"]);
const RELS = ["Familiar", "Esposo(a) / pareja", "Padre / madre", "Hijo(a)", "Hermano(a)", "Amigo(a)", "Empresa", "Otro"];

/**
 * «¿Está a nombre de otra persona?»: para Addi y otras financiaciones cuya cuenta es de un familiar o tercero,
 * distinto a quien figura en la factura. Queda en el comprobante, en el historial y en la búsqueda.
 */
export function HolderFields({ value, onChange, label = "Addi" }: { value: HolderValue | null; onChange: (v: HolderValue | null) => void; label?: string }) {
  const [open, setOpen] = useState(!!value);
  const on = open || !!value;
  return (
    <div className="col-span-3 rounded-lg border border-dashed border-line p-2.5">
      <label className="flex cursor-pointer items-center gap-2 text-[13px] font-semibold">
        <input type="checkbox" className="!w-auto" checked={on} onChange={(e) => { setOpen(e.target.checked); onChange(e.target.checked ? value ?? EMPTY_HOLDER : null); }} />
        {label} a nombre de otra persona (no es quien figura en la factura)
      </label>
      {on && value && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <input className="col-span-2" placeholder={`Nombre completo del titular de ${label}`} aria-label={`Titular de ${label}`} value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
          <input placeholder="Cédula del titular" aria-label="Cédula del titular" value={value.doc} onChange={(e) => onChange({ ...value, doc: e.target.value })} />
          <select aria-label="Parentesco con el cliente" value={value.rel} onChange={(e) => onChange({ ...value, rel: e.target.value })}>{RELS.map((r) => <option key={r}>{r}</option>)}</select>
          <input className="col-span-2" placeholder="Celular del titular (opcional)" aria-label="Celular del titular" value={value.phone} onChange={(e) => onChange({ ...value, phone: e.target.value })} />
          <p className="note col-span-2">Queda escrito en el comprobante, en el historial de la venta y se puede buscar con Ctrl + K.</p>
        </div>
      )}
    </div>
  );
}
