import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, installErrorHandler } from "./app.js";
import { registerToolRoutes } from "./routes/tools.routes.js";
import { loadDataStore } from "./services/dataStore.js";

export async function startServer() {
  const store = await loadDataStore();
  const app = createApp(store);
  registerToolRoutes(app);
  installErrorHandler(app);
  const port = Number(process.env.PORT) || 3000;
  const server = await new Promise((resolve) => {
    const listening = app.listen(port, () => {
      console.log(`Alcovia tools API listening on ${port}`);
      resolve(listening);
    });
  });
  return { app, store, server };
}

const executedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const modulePath = fileURLToPath(import.meta.url);
if (executedPath === modulePath) {
  startServer().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
