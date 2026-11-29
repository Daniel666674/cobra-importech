"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { searchAction } from "@/app/actions/search";
import type { HitGroup } from "@/server/search";

export type PaletteNav = { href: string; label: string; icon: string };
const OPEN_EVENT = "abrir-buscador";

/** Botón que abre la búsqueda global (para celular y tableta, donde no hay teclado). */
export function SearchButton({ className = "" }: { className?: string }) {
  return (
    <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_EVENT))} className={`btn sm ${className}`} aria-label="Buscar en todo el sistema (Ctrl + K)">
      🔍 <span className="flex-1 text-left">Buscar</span> <kbd className="hidden rounded border border-line px-1 text-[10.5px] text-t3 lg:inline">Ctrl K</kbd>
    </button>
  );
}

type Row = { key: string; icon: string; title: string; sub?: string; href: string; badge?: string };

/**
 * Búsqueda global con Ctrl + K (⌘ + K en Mac): ventas, clientes, productos, IMEI, aliadas, técnicos, taller, reclamos y todas las pantallas.
 * La tienen todos los usuarios; cada uno ve lo que su rol le permite abrir.
 */
export function CommandPalette({ nav }: { nav: PaletteNav[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [groups, setGroups] = useState<HitGroup[]>([]);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(0);
  const req = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const show = useCallback(() => { setOpen(true); setSel(0); setTimeout(() => input.current?.focus(), 0); }, []);
  const hide = useCallback(() => { setOpen(false); setQ(""); setGroups([]); setBusy(false); req.current++; }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((o) => { if (o) { setQ(""); setGroups([]); return false; } setSel(0); setTimeout(() => input.current?.focus(), 0); return true; }); }
      else if (e.key === "Escape") hide();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, show);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener(OPEN_EVENT, show); };
  }, [hide, show]);

  const onType = (v: string) => {
    setQ(v); setSel(0);
    if (timer.current) clearTimeout(timer.current);
    if (v.trim().length < 2) { req.current++; setGroups([]); setBusy(false); return; }
    setBusy(true);
    const mine = ++req.current;
    timer.current = setTimeout(async () => {
      try { const g = await searchAction(v); if (mine === req.current) setGroups(g); } catch { if (mine === req.current) setGroups([]); }
      if (mine === req.current) setBusy(false);
    }, 180);
  };

  const needle = q.trim().toLowerCase();
  const pages = useMemo(() => nav.filter((n) => !needle || n.label.toLowerCase().includes(needle)).slice(0, needle ? 5 : 30), [nav, needle]);
  const sections = useMemo(() => {
    const out: { title: string; rows: Row[] }[] = [];
    for (const g of groups) out.push({ title: `${g.icon} ${g.title}`, rows: g.hits.map((h) => ({ key: `${g.key}:${h.id}`, icon: g.icon, title: h.title, sub: h.sub, href: h.href, badge: h.badge })) });
    if (pages.length) out.push({ title: needle ? "↗ Ir a una pantalla" : "↗ Ir a", rows: pages.map((n) => ({ key: `p:${n.href}`, icon: n.icon, title: n.label, href: n.href })) });
    return out;
  }, [groups, pages, needle]);
  const flat = sections.flatMap((s) => s.rows);
  const go = (r: Row | undefined) => { if (!r) return; hide(); router.push(r.href); };

  if (!open) return null;
  let idx = -1;
  return (
    <div className="no-print fixed inset-0 z-[70] flex items-start justify-center bg-black/40 p-3 pt-[8vh]" role="dialog" aria-modal="true" aria-label="Búsqueda global" onMouseDown={(e) => { if (e.target === e.currentTarget) hide(); }}>
      <div className="flex max-h-[80vh] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-line bg-card shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <span aria-hidden>🔍</span>
          <input
            ref={input} value={q} onChange={(e) => onType(e.target.value)} autoComplete="off" spellCheck={false}
            placeholder="Busca una venta, cliente, IMEI, producto, Addi, aliada…" aria-label="Buscar en todo el sistema" className="!border-0 !p-0 !shadow-none !ring-0"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(flat.length - 1, s + 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              else if (e.key === "Enter") { e.preventDefault(); go(flat[sel]); }
            }}
          />
          {busy && <span className="note">buscando…</span>}
          <button type="button" className="btn sm" onClick={hide} aria-label="Cerrar búsqueda">Esc</button>
        </div>
        <div className="overflow-y-auto p-2" role="listbox">
          {needle.length >= 2 && !busy && groups.length === 0 && <p className="note px-3 py-3">Sin resultados para «{q.trim()}». Prueba con el número de factura (FV-2889), el nombre o celular del cliente, parte del IMEI o el nombre del titular de Addi.</p>}
          {sections.map((s) => (
            <div key={s.title} className="mb-1">
              <h4 className="px-3 pb-1 pt-2 text-[10.5px] font-bold uppercase tracking-widest text-t3">{s.title}</h4>
              {s.rows.map((r) => {
                idx++;
                const me = idx;
                return (
                  <button key={r.key} type="button" role="option" aria-selected={sel === me} onMouseEnter={() => setSel(me)} onClick={() => go(r)}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${sel === me ? "bg-accent/10" : ""}`}>
                    <span className="w-5 text-center" aria-hidden>{r.icon}</span>
                    <span className="min-w-0 flex-1"><b className="block truncate text-[13.5px]">{r.title}</b>{r.sub && <span className="note block truncate">{r.sub}</span>}</span>
                    {r.badge && <span className="chip gray">{r.badge}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-3 border-t border-line px-4 py-2 text-[11.5px] text-t3"><span>↑↓ moverte</span><span>Enter abrir</span><span>Esc cerrar</span><span className="ml-auto">Ctrl K abre y cierra</span></div>
      </div>
    </div>
  );
}
