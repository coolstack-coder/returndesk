// Database CLI.
//   npm run db:migrate   apply pending migrations
//   npm run db:seed      wipe ReturnDesk data and load the demo desk
//   npm run db:setup     both, in order (what you want on a fresh machine)
import "dotenv/config";
import { migrate } from "../db/migrate";
import { seed } from "../db/seed";

async function main() {
  const command = process.argv[2];
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Copy .env.example to .env and fill it in.");

  if (command === "migrate" || command === "setup") await migrate(url);
  if (command === "seed" || command === "setup") await seed(url);
  if (!["migrate", "seed", "setup"].includes(command ?? "")) {
    throw new Error(`Unknown command "${command}". Use migrate, seed or setup.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
