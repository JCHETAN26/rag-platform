"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import { cx } from "./ui";

const NavLink = ({ href, label }: { href: string; label: string }) => {
  const pathname = usePathname();
  const active = href === "/" ? pathname === "/" || pathname.startsWith("/n/") : pathname.startsWith(href);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cx(
        "rounded-md px-3 py-2 font-medium",
        active ? "bg-accent-soft text-accent" : "text-stone-600 hover:bg-stone-100",
      )}
    >
      {label}
    </Link>
  );
};

export const Sidebar = ({ email }: { email: string }) => {
  const router = useRouter();

  const signOut = async () => {
    await authClient.signOut();
    router.push("/login");
    router.refresh();
  };

  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-stone-200 bg-white p-3">
      <Link href="/" className="px-3 py-2 font-semibold tracking-tight">
        rag-platform
      </Link>
      <nav className="mt-3 flex flex-col gap-1">
        <NavLink href="/" label="Namespaces" />
        <NavLink href="/keys" label="API keys" />
      </nav>
      <div className="mt-auto border-t border-stone-200 px-3 pt-3">
        <p className="truncate text-stone-500" title={email}>
          {email}
        </p>
        <button
          onClick={signOut}
          className="mt-1 font-medium text-stone-700 hover:underline"
        >
          Sign out
        </button>
      </div>
    </aside>
  );
};
