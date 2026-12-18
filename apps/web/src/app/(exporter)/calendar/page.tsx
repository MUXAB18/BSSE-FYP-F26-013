import type { Metadata } from "next";
import { CalendarPage } from "@/features/calendar";

export const metadata: Metadata = { title: "Calendar" };

export default function Page() {
  return <CalendarPage />;
}
