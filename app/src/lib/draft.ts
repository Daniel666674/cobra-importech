/** Borrador de la venta que se está armando: queda guardado en este equipo para retomarlo si se sale antes de cobrar. */
export const draftKey = (userId: string) => `venta-borrador:${userId}`;
export const DRAFT_EVENT = "venta-borrador-cambio";
export type DraftInfo = { t: number; n: number };
export function readDraftInfo(userId: string): DraftInfo | null {
  try {
    const raw = localStorage.getItem(draftKey(userId));
    if (!raw) return null;
    const d = JSON.parse(raw) as { t?: number; lines?: unknown[]; customs?: unknown[]; trades?: unknown[] };
    const n = (d.lines?.length ?? 0) + (d.customs?.length ?? 0) + (d.trades?.length ?? 0);
    return typeof d.t === "number" ? { t: d.t, n } : null;
  } catch { return null; }
}
