import type { Metadata } from "next";
import { Forecast } from "@/features/forecast";

export const metadata: Metadata = { title: "Forecast" };

export default function Page() {
  return <Forecast />;
}
