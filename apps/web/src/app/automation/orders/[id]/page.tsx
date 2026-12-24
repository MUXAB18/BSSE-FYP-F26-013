import { OrderPage } from "@/features/automation/orders";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <OrderPage id={id} />;
}

export const instant = false;
