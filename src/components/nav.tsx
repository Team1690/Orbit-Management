"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, type ComponentType, type SVGProps } from "react";
import { ThemeToggle } from "./theme-toggle";
import {
  CalendarIcon,
  CarIcon,
  ClipboardIcon,
  GridIcon,
  HomeIcon,
  LogoutIcon,
  MentorIcon,
  OrbitLogo,
  ScanIcon,
  SlidersIcon,
  UserIcon,
  UsersIcon,
} from "./icons";

type NavLink = { href: string; label: string; icon: ComponentType<SVGProps<SVGSVGElement>> };

const HOME_LINK: NavLink = { href: "/", label: "Home", icon: HomeIcon };
const CALENDAR_LINK: NavLink = { href: "/calendar", label: "Calendar", icon: CalendarIcon };
const MENTORS_LINK: NavLink = { href: "/mentors", label: "Mentors", icon: MentorIcon };
const RIDES_LINK: NavLink = { href: "/rides", label: "Rides", icon: CarIcon };
const PROFILE_LINK: NavLink = { href: "/profile", label: "Profile", icon: UserIcon };

// Scan isn't a tab: it's the home screen's Check in card and the icon in the top bar.
const MEMBER_LINKS: NavLink[] = [HOME_LINK, CALENDAR_LINK, RIDES_LINK, MENTORS_LINK, PROFILE_LINK];

/** Subteam leads also get their subteam's page, after Home. */
const SUBTEAM_LEAD_LINKS: NavLink[] = [HOME_LINK, { href: "/subteam", label: "Subteam", icon: UsersIcon }, ...MEMBER_LINKS.slice(1)];

/** Mentors can offer students a ride home. */
const MENTOR_LINKS: NavLink[] = [HOME_LINK, CALENDAR_LINK, RIDES_LINK, MENTORS_LINK, PROFILE_LINK];

// Hours isn't a tab: the Members page sorts by hours and links to the full hours report.
const STAFF_LINKS: NavLink[] = [
  { href: "/dashboard", label: "Dashboard", icon: GridIcon },
  { href: "/members", label: "Members", icon: UsersIcon },
  { href: "/meetings", label: "Meetings", icon: ClipboardIcon },
  CALENDAR_LINK,
  RIDES_LINK,
  MENTORS_LINK,
];
const CAPTAIN_LINKS = STAFF_LINKS;

/**
 * Lead mentors: the captains' pages but Settings, plus Home for their one-tap check-in. Seven tabs don't
 * fit a phone, so there Calendar moves to the top bar.
 */
const LEAD_MENTOR_DESKTOP: NavLink[] = [HOME_LINK, ...STAFF_LINKS];
const LEAD_MENTOR_LINKS: NavLink[] = LEAD_MENTOR_DESKTOP.filter((l) => l !== CALENDAR_LINK);

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/** Touches that belong to the page itself: form fields, the camera, and anything that scrolls sideways. */
function swipeBlocked(target: EventTarget | null) {
  for (let el = target instanceof Element ? target : null; el && el !== document.body; el = el.parentElement) {
    if (el.matches("input, textarea, select, video, canvas, [data-no-swipe]")) return true;
    const { overflowX } = getComputedStyle(el);
    if ((overflowX === "auto" || overflowX === "scroll") && el.scrollWidth > el.clientWidth) return true;
  }
  return false;
}

/**
 * Phones: on a tab's page, swiping sideways opens the next or previous tab, like a native app. The page
 * follows the finger, and the new one slides in from the side it was swiped from. The screen edges are
 * left to the browser's own back and forward swipes.
 */
function useSwipeTabs(tabs: NavLink[], pathname: string) {
  const router = useRouter();
  // Set while a swiped-to page loads: 1 = the next tab, -1 = the previous one.
  const arriving = useRef(0);

  useEffect(() => {
    const dir = arriving.current;
    const main = document.querySelector("main");
    if (!dir || !main) return;
    arriving.current = 0;
    main.style.transition = "";
    main.style.transform = "";
    main.style.opacity = "";
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      main.animate([{ transform: `translateX(${dir * 48}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], {
        duration: 220,
        easing: "cubic-bezier(.2,.8,.2,1)",
      });
    }
  }, [pathname]);

  useEffect(() => {
    const index = tabs.findIndex((t) => t.href === pathname);
    const main = document.querySelector("main");
    if (index < 0 || !main) return;
    const prev = tabs[index - 1]?.href;
    const next = tabs[index + 1]?.href;
    if (prev) router.prefetch(prev);
    if (next) router.prefetch(next);
    const phone = window.matchMedia("(max-width: 767px)");
    let start: { x: number; y: number; t: number } | null = null;
    let horizontal: boolean | null = null;
    let dx = 0;
    let giveUp: number | undefined;

    const settle = () => {
      main.style.transition = "transform 200ms ease-out, opacity 200ms ease-out";
      main.style.transform = "";
      main.style.opacity = "";
    };
    const onStart = (e: TouchEvent) => {
      start = null;
      horizontal = null;
      dx = 0;
      if (!phone.matches || e.touches.length !== 1 || arriving.current) return;
      const t = e.touches[0];
      if (t.clientX < 24 || t.clientX > window.innerWidth - 24 || swipeBlocked(e.target)) return;
      start = { x: t.clientX, y: t.clientY, t: e.timeStamp };
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      if (e.touches.length !== 1) {
        start = null;
        if (horizontal) settle();
        return;
      }
      const t = e.touches[0];
      dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (horizontal === null) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        horizontal = Math.abs(dx) > Math.abs(dy) * 1.5;
        if (!horizontal) {
          start = null;
          return;
        }
      }
      const target = dx < 0 ? next : prev;
      main.style.transition = "none";
      // Follows the finger; barely moves where there's no tab to go to.
      main.style.transform = `translateX(${dx * (target ? 0.4 : 0.08)}px)`;
      main.style.opacity = target ? String(1 - Math.min(0.4, Math.abs(dx) / 700)) : "";
    };
    const onEnd = (e: TouchEvent) => {
      if (!start || !horizontal) {
        start = null;
        return;
      }
      const target = dx < 0 ? next : prev;
      const far = Math.abs(dx) > Math.min(110, window.innerWidth * 0.28);
      const flick = Math.abs(dx) > 45 && Math.abs(dx) / Math.max(1, e.timeStamp - start.t) > 0.5;
      start = null;
      if (!target || !(far || flick)) return settle();
      const dir = dx < 0 ? 1 : -1;
      arriving.current = dir;
      main.style.transition = "transform 140ms ease-in, opacity 140ms ease-in";
      main.style.transform = `translateX(${-dir * 64}px)`;
      main.style.opacity = "0";
      router.push(target);
      // If the page never comes (no connection), bring this one back.
      giveUp = window.setTimeout(() => {
        if (!arriving.current) return;
        arriving.current = 0;
        settle();
      }, 6000);
    };
    const onCancel = () => {
      if (start && horizontal) settle();
      start = null;
    };

    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: true });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", onCancel, { passive: true });
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
      window.clearTimeout(giveUp);
    };
  }, [tabs, pathname, router]);
}

export function Nav({
  name,
  role,
  subteamLead,
  leadMentor,
  teamName,
  logout,
}: {
  name: string;
  role: "member" | "captain" | "mentor";
  subteamLead: boolean;
  leadMentor: boolean;
  teamName: string;
  logout: () => Promise<void>;
}) {
  const pathname = usePathname();
  const captain = role === "captain";
  // Captains reach Profile from their home screen (and the desktop bar), keeping the phone tab bar free.
  const profile = PROFILE_LINK;
  const tabs = captain
    ? CAPTAIN_LINKS
    : leadMentor
      ? LEAD_MENTOR_LINKS
      : role === "mentor"
        ? MENTOR_LINKS
        : subteamLead
          ? SUBTEAM_LEAD_LINKS
          : MEMBER_LINKS;
  const desktop = captain
    ? [...CAPTAIN_LINKS, profile, { href: "/settings", label: "Settings", icon: SlidersIcon }]
    : leadMentor
      ? [...LEAD_MENTOR_DESKTOP, PROFILE_LINK]
      : tabs;
  useSwipeTabs(tabs, pathname);

  return (
    <>
      <header className="safe-top sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4 sm:px-6">
          <Link href={captain ? "/dashboard" : "/"} className="flex min-w-0 items-center gap-2">
            <OrbitLogo />
            <span className="truncate font-bold tracking-tight text-slate-900">{teamName}</span>
          </Link>

          <nav className="ml-4 hidden items-center gap-1 md:flex">
            {desktop.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`rounded-lg px-3 py-2 text-sm font-medium ${
                  isActive(pathname, l.href) ? "bg-brand-50 text-brand-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                {l.label}
              </Link>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-1">
            {captain && (
              <>
                <Link href="/" className="btn btn-ghost btn-sm hidden md:inline-flex">
                  My day
                </Link>
                <Link href="/" className="btn btn-ghost btn-sm md:hidden" aria-label="My day">
                  <HomeIcon />
                </Link>
                <Link href="/settings" className="btn btn-ghost btn-sm md:hidden" aria-label="Settings">
                  <SlidersIcon />
                </Link>
              </>
            )}
            {leadMentor && (
              <>
                <Link href="/calendar" className="btn btn-ghost btn-sm md:hidden" aria-label="Calendar">
                  <CalendarIcon />
                </Link>
                <Link href="/profile" className="btn btn-ghost btn-sm md:hidden" aria-label="Profile">
                  <UserIcon />
                </Link>
              </>
            )}
            {role !== "mentor" && (captain || pathname !== "/scan") && (
              <Link href="/scan" className="btn btn-ghost btn-sm" aria-label="Scan check-in code">
                <ScanIcon />
                <span className="hidden sm:inline">Scan</span>
              </Link>
            )}
            <span className="hidden px-2 text-sm text-slate-500 lg:inline">{name}</span>
            <ThemeToggle />
            <form action={logout}>
              <button type="submit" className="btn btn-ghost btn-sm" aria-label="Log out" title="Log out">
                <LogoutIcon />
              </button>
            </form>
          </div>
        </div>
      </header>

      {/* Bottom tab bar on phones, like a native app */}
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur md:hidden">
        <div className="mx-auto flex max-w-md">
          {tabs.map((l) => {
            const active = isActive(pathname, l.href);
            const Icon = l.icon;
            return (
              <Link
                key={l.href}
                href={l.href}
                className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium ${active ? "text-brand-600" : "text-slate-500"}`}
              >
                <Icon width={22} height={22} />
                {l.label}
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}
