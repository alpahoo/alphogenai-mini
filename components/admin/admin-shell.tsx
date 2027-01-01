"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Layers, Menu, X } from "lucide-react";
import { RendersDrawer } from "@/components/renders/renders-drawer";
import { useRenders } from "@/components/renders/use-renders";
import { useStudioDark } from "@/lib/studio/theme";
import { AdminSidebar } from "./admin-sidebar";

/** Tools that fill the screen: the Studio family, and those already in the shared frame. */
const fillsScreen = (path: string) => path.startsWith("/admin/studio") || path === "/admin/single-take" || path === "/admin/podcast-multishot";
const square = "grid h-9 w-9 place-items-center rounded-lg border border-border/50 bg-background/90 text-muted-foreground";

/** What surrounds every admin page: the menu, and the renders within reach. */
export function AdminShell({ email, children }: { email: string; children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const [menuOpen, setMenuOpen] = useState(false);
  const [rendersOpen, setRendersOpen] = useState(false);
  const renders = useRenders(pathname);
  const [studioDark] = useStudioDark();
  const fullBleed = fillsScreen(pathname);
  useEffect(() => { setMenuOpen(false); setRendersOpen(false); }, [pathname]);

  const counts = { running: renders.groups.running.length, waiting: renders.groups.waiting.length };
  const openRenders = () => { setMenuOpen(false); setRendersOpen(true); void renders.refresh(); };
  const sidebar = <AdminSidebar email={email} renders={counts} onRenders={openRenders} />;

  return (
    <div className={fullBleed && studioDark ? "dark flex min-h-screen bg-background text-foreground" : "flex min-h-screen"}>
      <div className="hidden md:block">{sidebar}</div>
      {menuOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <button type="button" aria-label="Fermer le menu" className="absolute inset-0 bg-black/50" onClick={() => setMenuOpen(false)} />
          <div className="relative h-full w-56 bg-background">
            {sidebar}
            <button type="button" aria-label="Fermer le menu" onClick={() => setMenuOpen(false)} className="absolute left-[14.5rem] top-3 z-50 grid h-9 w-9 place-items-center rounded-lg bg-background/90 text-muted-foreground"><X className="h-4 w-4" /></button>
          </div>
        </div>
      )}
      <main className={fullBleed ? "flex h-[100dvh] min-w-0 flex-1 flex-col md:ml-56" : "min-w-0 flex-1 p-4 pt-16 md:ml-56 md:p-8"}>
        <div className={fullBleed ? "flex h-11 shrink-0 items-center gap-2 border-b border-border/40 px-3 md:hidden" : "fixed left-3 top-3 z-30 flex gap-2 md:hidden"}>
          <button type="button" aria-label="Ouvrir le menu" onClick={() => setMenuOpen(true)} className={square}><Menu className="h-4 w-4" /></button>
          <button type="button" aria-label={`Ouvrir les rendus : ${counts.running} en cours, ${counts.waiting} à regarder`} onClick={openRenders} className={`${square} relative`}>
            <Layers className="h-4 w-4" />
            {counts.running + counts.waiting > 0 && <span className={`absolute -right-1 -top-1 h-3 w-3 rounded-full ${counts.waiting ? "bg-amber-400" : "bg-primary"}`} />}
          </button>
        </div>
        {fullBleed ? <div className="min-h-0 flex-1">{children}</div> : children}
      </main>
      {rendersOpen && <RendersDrawer renders={renders} onClose={() => setRendersOpen(false)} />}
    </div>
  );
}
