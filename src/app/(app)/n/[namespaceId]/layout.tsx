import { NamespaceTabs } from "@/components/namespace-tabs";

export default async function NamespaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ namespaceId: string }>;
}) {
  const { namespaceId } = await params;
  return (
    <>
      <NamespaceTabs namespaceId={namespaceId} />
      {children}
    </>
  );
}
