import "dotenv/config";
import express from "express";
// Forwards errors thrown in async handlers to the error middleware
import "express-async-errors";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { clerkMiddleware } from "@clerk/express";

import routes from "./routes";
import { errorHandler } from "./middleware/error.middleware";

const app = express();

// Behind the host's proxy (Vercel, Render, Railway...): trust the first hop so
// req.ip is the visitor's address. Needed for per-IP rate limits and the
// playback log. Set TRUST_PROXY=0 when running without a proxy.
app.set("trust proxy", Number(process.env.TRUST_PROXY ?? 1));

// Security headers
app.use(helmet());

// CORS: restrict to known frontend origins in production
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",").map((o) => o.trim())
  : "*";

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  }),
);

// HTTP request logging (skip in test)
if (process.env.NODE_ENV !== "test") {
  app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
}

// Body parsing
// Keep the raw bytes as well: webhook signatures are computed over the
// exact body that was sent, not over re-serialised JSON.
app.use(
  express.json({
    limit: "1mb",
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
    },
  }),
);

// Auth
app.use(clerkMiddleware());

// Routes
app.use("/", routes);

// Unknown routes
app.use((_req, res) => {
  res.status(404).json({ success: false, error: "Not found" });
});

// Global error handler (must be last)
app.use(errorHandler);

// Last line of defence: log instead of crashing on a stray rejection
process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection]", reason);
});

export default app;
