"use client";
import { useState } from "react";
import { MoveMany } from "./move-many";
import { PickList, type PickRow } from "./pick-list";

export function TrasladarTabs({ sedes, defaultSede, items, mainBranch, cats, defaultFrom }: { sedes: string[]; defaultSede: string; items: PickRow[]; mainBranch: string; cats: string[]; defaultFrom: string }) {
  const [tab, setTab] = useState<"lista" | "codigos">("lista");
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        {([["lista", "✅ Elegir de la lista"], ["codigos", "⌨️ Escribir o escanear códigos"]] as const).map(([k, l]) => (
          <button key={k} type="button" aria-pressed={tab === k} className={`btn sm ${tab === k ? "primary" : ""}`} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === "lista"
        ? <PickList items={items} sedes={sedes} mainBranch={mainBranch} defaultFrom={defaultFrom} defaultTo={defaultSede} cats={cats} />
        : <MoveMany sedes={sedes} defaultSede={defaultSede} />}
    </div>
  );
}
