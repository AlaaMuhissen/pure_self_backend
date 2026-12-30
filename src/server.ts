import "dotenv/config";
import app from "./app";
import { warnAboutPendingMigrations } from "./db/migrationCheck";

const PORT = process.env.PORT || 8080;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  void warnAboutPendingMigrations();
});
