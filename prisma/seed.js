import { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
const db = new PrismaClient();
try {
  if (!process.env.DEMO_KEY || process.env.DEMO_KEY.length < 32)
    throw Error("Set DEMO_KEY before seeding");
  await db.$transaction([
    db.policy.createMany({
      data: ["fixed", "sliding", "token"].map((algorithm) => ({
        name: "demo-" + algorithm,
        algorithm,
        capacity: 5,
        seconds: 60,
      })),
      skipDuplicates: true,
    }),
    db.client.createMany({
      data: [
        {
          name: "demo",
          policyName: "demo-sliding",
          digest: createHash("sha256")
            .update(process.env.DEMO_KEY)
            .digest("hex"),
        },
      ],
      skipDuplicates: true,
    }),
  ]);
} finally {
  await db.$disconnect();
}
