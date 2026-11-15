/**
 * Seed a local-only SUPER_ADMIN + ensure inventory fixtures for UI testing.
 * Refuses to run unless DATABASE_URL/DIRECT_URL are the Docker test DB.
 */
import { spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/lib/auth/password";

/** Local Docker test only — never use against Production / Supabase. */
const EMAIL = process.env.LOCAL_UI_TEST_EMAIL?.trim() || "ui-admin@wego.local.test";
const PASSWORD = process.env.LOCAL_UI_TEST_PASSWORD?.trim() ?? "";
if (!PASSWORD) {
  throw new Error(
    "Set LOCAL_UI_TEST_PASSWORD in the shell (do not commit passwords). Example: $env:LOCAL_UI_TEST_PASSWORD='...'",
  );
}

function assertLocal() {
  const r = spawnSync(process.execPath, ["scripts/assert-local-test-db.mjs"], {
    env: process.env,
    encoding: "utf8",
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.status !== 0) {
    throw new Error("Refusing seed — not the local test database");
  }
}

async function main() {
  assertLocal();
  const prisma = new PrismaClient();
  try {
    const passwordHash = await hashPassword(PASSWORD);
    const user = await prisma.user.upsert({
      where: { email: EMAIL },
      create: {
        fullName: "UI Local Admin",
        email: EMAIL,
        passwordHash,
        role: "SUPER_ADMIN",
        isActive: true,
        mustChangePassword: false,
        language: "ar",
      },
      update: {
        passwordHash,
        role: "SUPER_ADMIN",
        isActive: true,
        mustChangePassword: false,
        fullName: "UI Local Admin",
      },
    });

    let locA = await prisma.inventoryLocation.findFirst({ where: { name: "TEST-LOC-A" } });
    let locB = await prisma.inventoryLocation.findFirst({ where: { name: "TEST-LOC-B" } });
    if (!locA) {
      locA = await prisma.inventoryLocation.create({
        data: { name: "TEST-LOC-A", locationType: "WAREHOUSE", displayOrder: 1 },
      });
    }
    if (!locB) {
      locB = await prisma.inventoryLocation.create({
        data: { name: "TEST-LOC-B", locationType: "STORE", displayOrder: 2 },
      });
    }

    const names = ["Alpha Flour", "Beta Sugar", "Gamma Oil", "Delta Yeast"];
    const products = [];
    for (let i = 0; i < names.length; i++) {
      const name = `TEST-${names[i]}`;
      const p = await prisma.inventoryProduct.upsert({
        where: { name },
        create: {
          name,
          nameHe: names[i]!,
          nameAr: names[i]!,
          unit: "kg",
          displayOrder: i + 1,
          minimumQuantity: 5,
        },
        update: { displayOrder: i + 1 },
      });
      products.push(p);
    }

    for (const loc of [locA, locB]) {
      let order = 1;
      for (const p of products) {
        await prisma.inventoryProductOnLocation.upsert({
          where: {
            inventoryProductId_locationId: {
              inventoryProductId: p.id,
              locationId: loc.id,
            },
          },
          create: {
            inventoryProductId: p.id,
            locationId: loc.id,
            displayOrder: order,
            minimumQuantity: 5,
          },
          update: { displayOrder: order },
        });
        order += 1;
      }
    }

    // Clear active exclusions so UI starts clean
    await prisma.inventoryCountExclusion.updateMany({
      where: { isRemoved: true },
      data: { isRemoved: false, restoredAt: new Date(), restoredById: user.id },
    });

    console.log(
      JSON.stringify(
        {
          ok: true,
          email: EMAIL,
          passwordSet: true,
          passwordFromEnv: Boolean(process.env.LOCAL_UI_TEST_PASSWORD?.trim()),
          userId: user.id,
          locations: [locA.name, locB.name],
          products: products.map((p) => p.name),
          note: "Password not printed. Default is local-only; override via LOCAL_UI_TEST_PASSWORD.",
        },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
