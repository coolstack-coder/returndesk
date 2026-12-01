import Link from "next/link";

export default function NotFound() {
  return (
    <div className="card mx-auto max-w-md p-8 text-center">
      <p className="font-medium">This page does not exist.</p>
      <Link href="/" className="mt-2 inline-block text-sm font-medium text-indigo-600 hover:text-indigo-800">
        Back to the desk
      </Link>
    </div>
  );
}
