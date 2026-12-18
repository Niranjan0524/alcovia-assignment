import express from "express";
import { errorHandler } from "./middleware/errorHandler.js";

export function createApp(store) {
  const app = express();
  app.disable("x-powered-by");
  app.locals.store = store;
  app.use(express.json());
  return app;
}

export function installErrorHandler(app) {
  app.use(errorHandler);
  return app;
}
