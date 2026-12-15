import { eq, sql } from "drizzle-orm";
import { z } from "@/lib/zod-es";
import { MAX_COP, parseCop } from "@/lib/money";
import type { Db } from "@/db";
import { counters, feed, itemEvents } from "@/db/schema";

export type Actor = { id: string; name: string; perms: string[]; locked: boolean; /** Sede del usuario (vacío = todas). */ branch?: string };

export class AppError extends Error {
  constructor(message: string, public code: "forbidden" | "invalid" | "conflict" | "notfound" = "invalid") {
    super(message);
  }
}

export const can = (a: Actor, perm: string) => a.locked || a.perms.includes(perm);
export function need(a: Actor, perm: string) {
  if (!can(a, perm)) throw new AppError("No tienes permiso para esta acción", "forbidden");
}

/** Siguiente número de una secuencia, de forma atómica. */
export async function nextCounter(db: Db, key: string): Promise<number> {
  const rows = await db
    .insert(counters)
    .values({ key, value: 1 })
    .onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } })
    .returning({ v: counters.value });
  return rows[0].v;
}

export const firstName = (a: Actor) => a.name.split(" ")[0];

export async function addEvent(db: Db, itemId: string, a: Actor | null, title: string, detail = "", tone = "") {
  await db.insert(itemEvents).values({ itemId, t: Date.now(), title, detail, tone, by: a ? firstName(a) : "Sistema" });
}

export async function logFeed(db: Db, a: Actor | null, type: string, ic: string, x: string) {
  await db.insert(feed).values({ t: Date.now(), type, ic, x, by: a ? a.name : "Sistema" });
}

/** «Campo: antes → después» solo de lo que cambió (para el registro de actividad). */
export function diffText(before: Record<string, unknown>, after: Record<string, unknown>, labels: Record<string, string>, show: (k: string, v: unknown) => string = (_k, v) => (v === "" || v == null ? "—" : String(v))): string[] {
  const out: string[] = [];
  for (const [k, label] of Object.entries(labels)) {
    if (!(k in after) || after[k] === undefined) continue;
    const a = before[k], b = after[k];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const sh = (v: unknown) => { const t = show(k, v); return t.length > 60 ? t.slice(0, 57) + "…" : t; };
    out.push(`${label}: ${esc(sh(a))} → ${esc(sh(b))}`);
  }
  return out;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export { eq };

/**
 * Valor en pesos para los esquemas: tolera puntos, comas, «$» y espacios; quita centavos; rechaza con mensaje claro
 * lo que no es número o pasa del tope. `label` va en los mensajes («el precio de venta», «el costo»…).
 */
export const copField = (label: string, min = 0, empty?: number) =>
  z.preprocess((v) => (v === "" || v == null ? (empty ?? NaN) : parseCop(v)), z.number({ error: `Escribe ${label} (solo números, ej. 1.500.000)` })
    .int().min(min, min > 0 ? `Escribe ${label} (mayor a $0)` : `${label[0].toUpperCase() + label.slice(1)} no puede ser negativo`)
    .max(MAX_COP, `${label[0].toUpperCase() + label.slice(1)} es demasiado grande (máximo $2.000.000.000)`));
