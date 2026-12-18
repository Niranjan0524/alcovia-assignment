import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp, installErrorHandler } from "../src/app.js";
import { registerToolRoutes } from "../src/routes/tools.routes.js";
import { DEFAULT_ORIGINAL_DIR, loadDataStore } from "../src/services/dataStore.js";

export async function createTestApp() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alcovia-actions-"));
  const originalDir = path.join(dir, "original");
  const runtimeDir = path.join(dir, "runtime");
  await fs.cp(DEFAULT_ORIGINAL_DIR, originalDir, { recursive: true });
  const store = await loadDataStore({ originalDir, runtimeDir });
  const app = createApp(store);
  registerToolRoutes(app);
  installErrorHandler(app);
  return { app, store, dir, originalDir, runtimeDir };
}

export function callTool(app, tool, body) {
  return request(app).post(`/tools/${tool}`).send(body);
}
