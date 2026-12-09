import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient } from "../generated/prisma/client";
import { env } from "./env";

// Pool dibuat sendiri supaya ukurannya bisa diatur (DATABASE_POOL_SIZE) dan
// statistiknya bisa dipantau saat load test. prisma.$disconnect() ikut menutupnya.
const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_SIZE,
});

const adapter = new PrismaPg(pool, { disposeExternalPool: true });
const prisma = new PrismaClient({ adapter });

export { pool, prisma };
