import path from "node:path";
import "dotenv/config";
import { decryptSecret, encryptSecret } from "./control-plane-secrets.mjs";
import { createRunSqlRepositories } from "./repositories.mjs";

const args = parseArgs(process.argv.slice(2));
const oldSecret = stringOrEmpty(args.from ?? process.env.RUNSQL_CREDENTIAL_SECRET_OLD ?? process.env.RUNSQL_OLD_CREDENTIAL_SECRET);
const newSecret = stringOrEmpty(args.to ?? process.env.RUNSQL_CREDENTIAL_SECRET_NEW ?? process.env.RUNSQL_NEW_CREDENTIAL_SECRET);
const shouldWrite = Boolean(args.yes);
const dataDir = process.env.NL2SQL_DATA_DIR ?? path.join(process.cwd(), "server", "data");

if (!oldSecret || !newSecret) {
  fail(`Usage: npm run secrets:rotate -- --from <old-secret> --to <new-secret> [--yes]

Environment alternatives:
  RUNSQL_CREDENTIAL_SECRET_OLD=<old-secret>
  RUNSQL_CREDENTIAL_SECRET_NEW=<new-secret>

The command dry-runs by default. Add --yes to update stored DB principal credentials.`);
}

if (oldSecret === newSecret) fail("Old and new credential secrets are identical; nothing to rotate.");

const repositories = createRunSqlRepositories({ dataDir });

try {
  await repositories.initialize();
  const principals = await repositories.dbPrincipals.listAll();
  const now = new Date().toISOString();
  const updates = [];
  const skipped = [];

  for (const principal of principals) {
    const encryptedPassword = stringOrEmpty(principal?.encrypted_db_password);
    if (!encryptedPassword) {
      skipped.push({ id: principal?.id, reason: "empty_password" });
      continue;
    }
    let plaintext = "";
    try {
      plaintext = decryptSecret(encryptedPassword, { secret: oldSecret });
    } catch (error) {
      throw new Error(`Failed to decrypt DB principal ${principal?.id ?? "(unknown)"} with the old secret: ${error.message}`);
    }
    if (!plaintext) {
      skipped.push({ id: principal?.id, reason: "unsupported_ciphertext" });
      continue;
    }
    updates.push({
      ...principal,
      encrypted_db_password: encryptSecret(plaintext, { secret: newSecret }),
      updated_at: now
    });
  }

  if (shouldWrite) {
    for (const principal of updates) await repositories.dbPrincipals.upsert(principal);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        provider: repositories.provider,
        data_dir: dataDir,
        dry_run: !shouldWrite,
        scanned: principals.length,
        rotated: updates.length,
        skipped: skipped.length,
        skipped_reasons: skipped.reduce((summary, item) => {
          summary[item.reason] = (summary[item.reason] ?? 0) + 1;
          return summary;
        }, {}),
        next_step: shouldWrite
          ? "Update RUNSQL_CREDENTIAL_SECRET to the new secret and restart the API process."
          : "Re-run with --yes to write the rotated encrypted credentials."
      },
      null,
      2
    )
  );
} finally {
  await repositories.close?.();
}

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--yes") {
      parsed.yes = true;
      continue;
    }
    if (arg === "--from" || arg === "--to") {
      parsed[arg.slice(2)] = argv[index + 1] ?? "";
      index += 1;
    }
  }
  return parsed;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}
