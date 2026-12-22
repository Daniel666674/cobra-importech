import { DAY } from "./format";
import type { Hold } from "@/db/schema";

export const holdPaid = (h: Hold | null) => (h ? h.abono : 0);
/** Precio total del apartado: la suma fijada al crearlo (apartados de varios equipos), o el precio de este equipo (apartados viejos de uno solo). */
export const holdTotal = (price: number, h: Hold | null) => h?.total ?? price;
export const holdBal = (price: number, h: Hold | null) => Math.max(0, holdTotal(price, h) - holdPaid(h));
export const holdLeft = (h: Hold, now = Date.now()) => Math.ceil((h.expires - now) / DAY);
/** Abono mínimo: % del precio redondeado a $1.000. */
export const holdMin = (price: number, pct: number) => Math.round((price * (pct || 20)) / 100 / 1000) * 1000;
/** Ids de todos los equipos del mismo apartado (incluye `selfId` si el hold no trae `items`, por compatibilidad con apartados viejos de un solo equipo). */
export const holdGroup = (h: Hold, selfId: string) => (h.items?.length ? h.items : [selfId]);
