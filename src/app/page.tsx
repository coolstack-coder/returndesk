import { Suspense } from "react";
import { ReturnsDesk } from "@/components/returns-desk";

export default function HomePage() {
  // useSearchParams needs a Suspense boundary above it.
  return (
    <Suspense>
      <ReturnsDesk />
    </Suspense>
  );
}
