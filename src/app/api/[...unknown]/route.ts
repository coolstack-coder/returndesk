import { ApiError } from "@/server/errors";
import { errorResponse } from "@/server/http";

// Without this, an unknown /api path falls through to Next's HTML 404 page.
// API clients should always get the JSON error shape.
const notFound = (req: Request) =>
  errorResponse(new ApiError(404, "NOT_FOUND", `No API route for ${req.method} ${new URL(req.url).pathname}`));

export { notFound as GET, notFound as POST, notFound as PATCH, notFound as PUT, notFound as DELETE };
