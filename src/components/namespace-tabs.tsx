"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { useApi } from "@/lib/client";

import { cx } from "./ui";

const TABS = [
  { segment: "documents", label: "Documents" },
  { segment: "search", label: "Search" },
  { segment: "chat", label: "Chat" },
  { segment: "metrics", label: "Metrics" },
];

export const NamespaceTabs = ({ namespaceId }: { namespaceId: string }) => {
  const pathname = usePathname();
  const { data } = useApi<{ name: string }>(`/namespaces/${namespaceId}`);

  return (
    <div className="mb-6 border-b border-stone-200">
      <p className="text-stone-500">
        <Link href="/" className="hover:underline">
          Namespaces
        </Link>{" "}
        / <span className="text-stone-800">{data?.name ?? "…"}</span>
      </p>
      <nav className="mt-3 flex gap-5">
        {TABS.map((tab) => {
          const href = `/n/${namespaceId}/${tab.segment}`;
          const active = pathname.startsWith(href);
          return (
            <Link
              key={tab.segment}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cx(
                "-mb-px border-b-2 pb-2.5 font-medium",
                active
                  ? "border-accent text-accent"
                  : "border-transparent text-stone-500 hover:text-stone-800",
              )}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
};
