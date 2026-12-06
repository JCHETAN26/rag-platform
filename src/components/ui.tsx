import type { ComponentProps, ReactNode } from "react";

const cx = (...classes: (string | false | null | undefined)[]) =>
  classes.filter(Boolean).join(" ");

export const Button = ({
  variant = "primary",
  className,
  ...props
}: ComponentProps<"button"> & { variant?: "primary" | "secondary" | "danger" }) => (
  <button
    {...props}
    className={cx(
      "inline-flex h-9 items-center justify-center rounded-md px-3.5 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50",
      variant === "primary" && "bg-accent text-white hover:bg-accent/90",
      variant === "secondary" &&
        "border border-stone-300 bg-white text-stone-800 hover:bg-stone-50",
      variant === "danger" &&
        "border border-stone-300 bg-white text-red-700 hover:bg-red-50",
      className,
    )}
  />
);

const fieldClass =
  "w-full rounded-md border border-stone-300 bg-white px-3 py-2 placeholder:text-stone-400 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent";

export const Input = ({ className, ...props }: ComponentProps<"input">) => (
  <input {...props} className={cx(fieldClass, "h-9 py-0", className)} />
);

export const Textarea = ({ className, ...props }: ComponentProps<"textarea">) => (
  <textarea {...props} className={cx(fieldClass, className)} />
);

export const Select = ({ className, ...props }: ComponentProps<"select">) => (
  <select {...props} className={cx(fieldClass, "h-9 py-0", className)} />
);

export const Label = ({
  children,
  text,
}: {
  children: ReactNode;
  text: string;
}) => (
  <label className="flex flex-col gap-1.5">
    <span className="font-medium text-stone-700">{text}</span>
    {children}
  </label>
);

export const Card = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    {...props}
    className={cx("rounded-lg border border-stone-200 bg-white", className)}
  />
);

export const PageHeader = ({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) => (
  <div className="mb-6 flex items-start justify-between gap-4">
    <div>
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      {description && <p className="mt-1 text-stone-500">{description}</p>}
    </div>
    {action}
  </div>
);

export const ErrorText = ({ children }: { children: ReactNode }) =>
  children ? (
    <p role="alert" className="text-red-700">
      {children}
    </p>
  ) : null;

export const EmptyState = ({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) => (
  <div className="rounded-lg border border-dashed border-stone-300 px-6 py-12 text-center">
    <p className="font-medium">{title}</p>
    {children && <p className="mt-1 text-stone-500">{children}</p>}
  </div>
);

const STATUS_STYLES: Record<string, string> = {
  QUEUED: "bg-stone-100 text-stone-700",
  PROCESSING: "bg-amber-100 text-amber-800",
  COMPLETED: "bg-accent-soft text-accent",
  FAILED: "bg-red-100 text-red-800",
};

const STATUS_LABELS: Record<string, string> = {
  QUEUED: "Queued",
  PROCESSING: "Processing",
  COMPLETED: "Ready",
  FAILED: "Failed",
};

export const StatusBadge = ({ status }: { status: string }) => (
  <span
    className={cx(
      "inline-flex rounded-full px-2 py-0.5 text-xs font-medium",
      STATUS_STYLES[status] ?? STATUS_STYLES.QUEUED,
    )}
  >
    {STATUS_LABELS[status] ?? status}
  </span>
);

export { cx };
