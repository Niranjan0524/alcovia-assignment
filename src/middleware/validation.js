import { AppError } from "../utils/response.js";
import { requestEnvelopeSchema, toolSchemas } from "../schemas/requestSchemas.js";

export function formatZodError(error) {
  return error.issues
    .map((issue) => {
      if (issue.code === "unrecognized_keys") {
        return `Unexpected field: ${issue.keys.join(", ")}`;
      }
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

export function parseEnvelope(body) {
  const parsed = requestEnvelopeSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError("invalid_request", formatZodError(parsed.error));
  }
  return parsed.data;
}

export function parseToolArgs(toolName, args) {
  const schema = toolSchemas[toolName];
  if (!schema) {
    throw new AppError("not_found", `Unknown tool: ${toolName}`);
  }
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    throw new AppError("invalid_request", formatZodError(parsed.error));
  }
  return parsed.data;
}
