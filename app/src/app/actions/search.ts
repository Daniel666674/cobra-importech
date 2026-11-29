"use server";
import { getDb } from "@/db";
import { getMe } from "@/server/auth";
import { toActor } from "@/server/session";
import { globalSearch, type HitGroup } from "@/server/search";

/** Búsqueda global (Ctrl + K). No refresca rutas: solo lee. */
export async function searchAction(q: string): Promise<HitGroup[]> {
  const me = await getMe();
  if (!me || me.mustChange) return [];
  return globalSearch(await getDb(), toActor(me), q);
}
