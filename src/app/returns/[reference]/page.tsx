import { ReturnDetailView } from "@/components/return-detail";

export default async function ReturnPage({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;
  return <ReturnDetailView reference={decodeURIComponent(reference)} />;
}
