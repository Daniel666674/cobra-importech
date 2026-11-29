"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { DRAFT_EVENT, draftKey, readDraftInfo, type DraftInfo } from "@/lib/draft";

/** Aviso en todas las pantallas: «Tienes una venta sin terminar», con enlace para continuarla. */
export function DraftReminder({ userId }: { userId: string }) {
  const path = usePathname();
  const [d, setD] = useState<DraftInfo | null>(null);
  useEffect(() => {
    const read = () => setD(readDraftInfo(userId));
    read();
    window.addEventListener(DRAFT_EVENT, read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener(DRAFT_EVENT, read); window.removeEventListener("storage", read); };
  }, [userId, path]);
  if (!d || d.n === 0 || path.startsWith("/venta") && !path.startsWith("/ventas")) return null;
  return (
    <div role="status" className="no-print mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[13px] text-amber-900">
      <span>📝 Tienes una <b>venta sin terminar</b> ({d.n} {d.n === 1 ? "producto" : "productos"}, guardada {new Date(d.t).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}).</span>
      <Link href="/venta" className="btn sm primary">Continuar la venta</Link>
      <button type="button" className="btn sm" onClick={() => { try { localStorage.removeItem(draftKey(userId)); } catch {} window.dispatchEvent(new Event(DRAFT_EVENT)); }}>Descartar</button>
    </div>
  );
}
