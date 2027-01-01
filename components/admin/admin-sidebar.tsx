"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowLeft, BarChart3, Clapperboard, Cpu, Film, Images, Layers, Paintbrush, Podcast, Replace, Shield, SlidersHorizontal, Sparkles, UserRoundCog, Users,
} from "lucide-react";

/** Model Jutsu and Viggle Remake are left out since 1 January 2027: Remplacer does their work. Their pages still answer at /admin/studio/modeljutsu and /admin/studio/remake. */
export const NAV_GROUPS = [
  { title: "Créer", items: [
    { href: "/admin/studio", label: "Image et vidéo", icon: Sparkles },
  ] },
  { title: "Studios", items: [
    { href: "/admin/studio/replace", label: "Remplacer", icon: Replace },
    { href: "/admin/single-take", label: "Plan unique", icon: Clapperboard },
    { href: "/admin/podcast-multishot", label: "Podcast multi-plans", icon: Podcast },
  ] },
  { title: "Bibliothèque", items: [
    { href: "/admin/gallery", label: "Galerie", icon: Images },
  ] },
  { title: "Gestion", items: [
    { href: "/admin", label: "Tableau de bord", icon: BarChart3 },
    { href: "/admin/jobs", label: "Tous les travaux", icon: Film },
    { href: "/admin/users", label: "Utilisateurs", icon: Users },
    { href: "/admin/video-presenters", label: "Demandes de présentateurs", icon: UserRoundCog },
    { href: "/admin/engines", label: "Moteurs", icon: Cpu },
    { href: "/admin/modules", label: "Modules", icon: SlidersHorizontal },
    { href: "/admin/template", label: "Apparence du site", icon: Paintbrush },
  ] },
];

/** The longest link the address starts with, so a studio does not also light up its parent. */
export function activeHref(pathname: string): string | undefined {
  return NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href))
    .filter((href) => pathname === href || (href !== "/admin" && pathname.startsWith(`${href}/`)))
    .sort((a, b) => b.length - a.length)[0];
}

/** `renders`: how many renders are running or waiting to be looked at. */
export function AdminSidebar({ email, renders, onRenders }: { email: string; renders?: { running: number; waiting: number }; onRenders?: () => void }) {
  const active = activeHref(usePathname() ?? "");

  return (
    <aside className="fixed left-0 top-0 z-40 flex h-screen w-56 flex-col border-r border-border/40 bg-card/30 backdrop-blur-sm">
      <div className="flex items-center gap-2 px-5 pb-3 pt-5">
        <Shield className="h-5 w-5 text-red-400" />
        <span className="text-sm font-bold tracking-tight">Administration</span>
      </div>

      {onRenders && (
        <div className="px-3 pb-2">
          <button type="button" onClick={onRenders} className="flex w-full items-center gap-3 rounded-lg border border-border/60 px-3 py-2 text-sm font-medium transition-colors hover:bg-muted/50">
            <Layers className="h-4 w-4" /> Rendus
            <span className="ml-auto flex gap-1 text-xs">
              {!!renders?.running && <span className="rounded-full bg-primary px-1.5 py-0.5 text-primary-foreground" title="En cours">{renders.running}</span>}
              {!!renders?.waiting && <span className="rounded-full bg-amber-400 px-1.5 py-0.5 text-black" title="À regarder">{renders.waiting}</span>}
            </span>
          </button>
        </div>
      )}

      <nav aria-label="Administration" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {NAV_GROUPS.map(({ title, items }) => (
          <div key={title} className="pt-3">
            <p className="px-3 pb-1 text-xs font-medium text-muted-foreground">{title}</p>
            {items.map(({ href, label, icon: Icon }) => (
              <Link key={href} href={href} aria-current={href === active ? "page" : undefined}
                className={`flex items-center gap-3 rounded-lg px-3 py-1.5 text-sm transition-colors ${
                  href === active ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"}`}>
                <Icon className="h-4 w-4 shrink-0" />{label}
              </Link>))}
          </div>))}
      </nav>

      <div className="space-y-2 border-t border-border/40 px-4 py-3">
        <Link href="/home" className="flex items-center gap-2 text-xs text-muted-foreground transition-colors hover:text-foreground">
          <ArrowLeft className="h-3 w-3" /> Retour à l&apos;espace client
        </Link>
        <p className="truncate text-[10px] text-muted-foreground/60">{email}</p>
      </div>
    </aside>
  );
}
