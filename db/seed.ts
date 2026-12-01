// Fills a migrated database with a realistic, deterministic desk:
// 36 live-looking requests covering every status and every reason, notes on
// many of them, a full status history for each, plus one removed request so
// the soft delete is visible in the data.
//
// It wipes the three ReturnDesk tables first, so it is safe to re-run.

import { Client } from "pg";
import { REASONS, type Reason, type Resolution, type Status } from "../src/lib/domain/returns";

const CUSTOMERS = [
  ["Aarav Sharma", "aarav.sharma@example.com", "+91 98200 11223"],
  ["Diya Patel", "diya.patel@example.com", "+91 99870 44556"],
  ["Kabir Mehta", "kabir.mehta@example.com", null],
  ["Ananya Iyer", "ananya.iyer@example.com", "+91 90040 77889"],
  ["Rohan Gupta", "rohan.gupta@example.com", "+91 98330 12121"],
  ["Meera Nair", "meera.nair@example.com", null],
  ["Vihaan Reddy", "vihaan.reddy@example.com", "+91 97690 34343"],
  ["Ishita Banerjee", "ishita.b@example.com", "+91 98190 56565"],
  ["Arjun Singh", "arjun.singh@example.com", "+91 99200 78787"],
  ["Saanvi Joshi", "saanvi.joshi@example.com", null],
  ["Reyansh Kulkarni", "reyansh.k@example.com", "+91 98670 90909"],
  ["Tara Fernandes", "tara.fernandes@example.com", "+91 90290 13579"],
] as const;

const ITEMS = [
  ["CUSH-ORTHO-01", "Orthopedic Seat Cushion", 1999],
  ["PIL-CERV-02", "Cervical Memory Foam Pillow", 2499],
  ["BACK-LUMB-03", "Lumbar Back Support", 1799],
  ["INS-ARCH-04", "Arch Support Insoles (Pair)", 999],
  ["SOCK-COMP-05", "Compression Socks (3 Pack)", 899],
  ["MAT-YOGA-06", "Anti-slip Yoga Mat", 1499],
  ["RST-WRIST-07", "Ergonomic Wrist Rest", 799],
  ["FOOT-REST-08", "Under-desk Foot Rest", 2199],
  ["BELT-POST-09", "Posture Corrector Belt", 1299],
] as const;

const AGENTS = ["Priya (Support)", "Nikhil (Support)", "Sana (Team Lead)"];

// Status plan: every status well represented, roughly the shape of a real desk.
const PLAN: Status[] = [
  ...Array<Status>(8).fill("open"),
  ...Array<Status>(7).fill("in_review"),
  ...Array<Status>(7).fill("approved"),
  ...Array<Status>(6).fill("rejected"),
  ...Array<Status>(8).fill("completed"),
];

// The path each status took to get where it is (rule 1).
const PATHS: Record<Status, Status[]> = {
  open: ["open"],
  in_review: ["open", "in_review"],
  approved: ["open", "in_review", "approved"],
  rejected: ["open", "in_review", "rejected"],
  completed: ["open", "in_review", "approved", "completed"],
};

const RESOLUTION_CYCLE: Resolution[] = ["refund", "replacement", "store_credit", "refund"];

const NOTE_LINES: Record<Reason, string[]> = {
  damaged: [
    "Customer shared photos; the outer cover is torn along the seam.",
    "Courier confirmed the parcel arrived with a crushed corner.",
  ],
  wrong_item: [
    "Warehouse picked the wrong SKU. Confirmed against the packing slip.",
    "Customer received the right product in the wrong colour.",
  ],
  size_issue: ["Customer measured and the size chart was followed; still too small.", "Offered to swap for one size up."],
  not_as_described: [
    "Firmness does not match the listing description. Raised with the catalogue team.",
    "Listing photos show a removable cover; the shipped unit has none.",
  ],
  changed_mind: ["Item unused, tags intact, within the 15 day window.", "Customer found a cheaper alternative. Item is sealed."],
};

const DAY = 86_400_000;

export async function seed(connectionString: string, { log = true } = {}) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("TRUNCATE return_status_events, return_notes, return_requests RESTART IDENTITY");
    await client.query("ALTER SEQUENCE return_reference_seq RESTART WITH 10001");

    const now = Date.now();
    let inserted = 0;
    let notes = 0;

    const insert = async (opts: {
      i: number;
      status: Status;
      orderNumber: string;
      item: (typeof ITEMS)[number];
      reason: Reason;
      ageDays: number;
      deleted?: boolean;
    }) => {
      const { i, status, orderNumber, item, reason, ageDays } = opts;
      const [name, email, phone] = CUSTOMERS[i % CUSTOMERS.length];
      const quantity = (i % 3) + 1;
      const path = PATHS[status];
      const createdAt = new Date(now - ageDays * DAY + (i % 7) * 3_600_000);
      const stepAt = (step: number) => new Date(createdAt.getTime() + step * 0.6 * DAY);
      const lastAt = stepAt(path.length - 1);

      const approved = status === "approved" || status === "completed";
      const resolution = approved ? RESOLUTION_CYCLE[i % RESOLUTION_CYCLE.length] : null;
      const refund = resolution === "refund" ? (item[2] * quantity).toFixed(2) : null;
      const decidedIndex = path.findIndex((s) => s === "approved" || s === "rejected");
      const decidedAt = decidedIndex >= 0 ? stepAt(decidedIndex) : null;

      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO return_requests
           (customer_name, customer_email, customer_phone, order_number, item_sku, item_name, quantity, reason,
            status, resolution, refund_amount, created_at, updated_at, decided_at, deleted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         RETURNING id`,
        [
          name,
          email,
          phone,
          orderNumber,
          item[0],
          item[1],
          quantity,
          reason,
          status,
          resolution,
          refund,
          createdAt,
          lastAt,
          decidedAt,
          opts.deleted ? new Date(lastAt.getTime() + DAY) : null,
        ],
      );
      const id = rows[0].id;
      inserted++;

      for (let step = 0; step < path.length; step++) {
        await client.query(
          `INSERT INTO return_status_events (request_id, from_status, to_status, created_at) VALUES ($1,$2,$3,$4)`,
          [id, step === 0 ? null : path[step - 1], path[step], stepAt(step)],
        );
      }

      // Roughly two thirds of requests get notes; later-stage ones get more.
      if (i % 3 !== 2) {
        const lines = NOTE_LINES[reason];
        const count = Math.min(path.length, lines.length + 1);
        for (let n = 0; n < count; n++) {
          const body =
            n < lines.length
              ? lines[n]
              : status === "rejected"
                ? "Rejected: outside the return window and the item shows signs of use. Customer informed by email."
                : "Pickup scheduled with the courier. Customer has the reference number.";
          await client.query(
            `INSERT INTO return_notes (request_id, author, body, created_at) VALUES ($1,$2,$3,$4)`,
            [id, AGENTS[(i + n) % AGENTS.length], body, new Date(createdAt.getTime() + (n + 0.3) * 0.5 * DAY)],
          );
          notes++;
        }
      }
    };

    for (let i = 0; i < PLAN.length; i++) {
      await insert({
        i,
        status: PLAN[i],
        orderNumber: `ORD-${240101 + i * 7}`,
        item: ITEMS[i % ITEMS.length],
        reason: REASONS[i % REASONS.length],
        ageDays: 40 - i,
      });
    }

    // Rule 3 in the data: an order whose first request was completed and
    // which now has a fresh, open request for the same item.
    const repeatOrder = `ORD-${240101 + (PLAN.length - 1) * 7}`;
    await insert({
      i: PLAN.length,
      status: "open",
      orderNumber: repeatOrder,
      item: ITEMS[(PLAN.length - 1) % ITEMS.length],
      reason: "damaged",
      ageDays: 1,
    });

    // Rule 5 in the data: removed from the desk, still in the table.
    await insert({
      i: PLAN.length + 1,
      status: "rejected",
      orderNumber: "ORD-239999",
      item: ITEMS[0],
      reason: "changed_mind",
      ageDays: 45,
      deleted: true,
    });

    await client.query("COMMIT");
    if (log) console.log(`seeded ${inserted} requests (1 removed from the desk) and ${notes} notes`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}
