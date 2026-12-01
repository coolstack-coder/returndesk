// Database CLI.
//   npm run db:migrate   apply pending migrations
//   npm run db:seed      wipe ReturnDesk data and load the demo desk
//   npm run db:setup     both, in order (what you want on a fresh machine)
//   npm run db:deploy    migrate, and seed only if the desk is empty
//                        (runs on every deploy; never wipes real data)
import "dotenv/config";
import { Client } from "pg";
import { migrate } from "../db/migrate";
import { seed } from "../db/seed";

async function isEmpty(url: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM return_requests");
    return rows[0].n === 0;
  } finally {
    await client.end();
  }
}

async function main() {
  const command = process.argv[2];
  // DDL is happier on a direct connection than through a transaction pooler,
  // so prefer the unpooled URL when the host provides one (Neon/Vercel do).
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Copy .env.example to .env and fill it in.");

  switch (command) {
    case "migrate":
      return migrate(url);
    case "seed":
      return seed(url);
    case "setup":
      await migrate(url);
      return seed(url);
    case "deploy":
      await migrate(url);
      if (await isEmpty(url)) await seed(url);
      else console.log("desk already has data, skipping seed");
      return;
    default:
      throw new Error(`Unknown command "${command}". Use migrate, seed, setup or deploy.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
