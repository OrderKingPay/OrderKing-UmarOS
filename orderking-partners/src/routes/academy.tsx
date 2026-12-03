import { redirect, createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/academy")({
  beforeLoad: ({ context }) => {
    if (typeof window !== "undefined" && !context?.sessionUser?.id) {
      throw redirect({ to: "/login" });
    }
  },
  component: AcademyPage
});

function AcademyPage() {
  return <Navigate to="/support" replace />;
}
