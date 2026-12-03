import { redirect, createFileRoute } from "@tanstack/react-router";
import { KitchenPage } from "./kitchen";

export const Route = createFileRoute("/kds")({
  beforeLoad: ({ context }) => {
    if (typeof window !== "undefined" && !context?.sessionUser?.id) {
      throw redirect({ to: "/login" });
    }
  },
  component: () => <KitchenPage defaultTab="KDS" />,
});
