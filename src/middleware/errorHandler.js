import { AppError, fail, MESSAGES } from "../utils/response.js";

export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status).json(fail(err.code, err.message));
    return;
  }
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    res.status(400).json(fail("invalid_request", "Request body must be valid JSON."));
    return;
  }
  console.error(err);
  res.status(500).json(fail("internal_error", MESSAGES.internal));
}
