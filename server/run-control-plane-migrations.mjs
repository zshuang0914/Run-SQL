import path from "node:path";
import "dotenv/config";
import { createRunSqlRepositories } from "./repositories.mjs";

const dataDir = process.env.NL2SQL_DATA_DIR ?? path.join(process.cwd(), "server", "data");
const repositories = createRunSqlRepositories({ dataDir });

try {
  await repositories.initialize();
  console.log(
    JSON.stringify(
      {
        ok: true,
        provider: repositories.provider,
        data_dir: dataDir,
        message:
          repositories.provider === "mysql"
            ? "MySQL control-plane migrations are up to date."
            : "JSON repository provider does not require schema migrations."
      },
      null,
      2
    )
  );
} finally {
  await repositories.close?.();
}
