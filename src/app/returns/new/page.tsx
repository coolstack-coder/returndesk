"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { emptyForm, ReturnForm } from "@/components/return-form";
import { api } from "@/lib/client/api";
import type { ReturnDetail } from "@/lib/client/types";

export default function NewReturnPage() {
  const router = useRouter();
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href="/" className="text-sm text-slate-500 hover:text-slate-800">
        ← Back to the desk
      </Link>
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Raise a return request</h1>
        <p className="text-sm text-slate-500">A reference number is generated automatically once it is saved.</p>
      </div>
      <div className="card p-4 sm:p-6">
        <ReturnForm
          initial={emptyForm}
          submitLabel="Raise request"
          onCancel={() => router.push("/")}
          onSubmit={async (values) => {
            const res = await api<{ data: ReturnDetail }>("/api/returns", {
              method: "POST",
              body: JSON.stringify(values),
            });
            router.push(`/returns/${res.data.reference}`);
          }}
        />
      </div>
    </div>
  );
}
