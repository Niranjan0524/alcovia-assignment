export const ERROR_STATUS = {
  forbidden: 403,
  not_found: 404,
  invalid_request: 400,
  needs_clarification: 422,
  internal_error: 500,
};

export const MESSAGES = {
  forbidden: "You are not authorized to access this resource.",
  internal: "An unexpected error occurred.",
};

export class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = ERROR_STATUS[code] ?? 500;
  }
}

export class StartupError extends Error {
  constructor(message) {
    super(message);
    this.name = "StartupError";
  }
}

export function ok(data) {
  return { ok: true, data };
}

export function fail(code, message) {
  return { ok: false, error: { code, message } };
}
